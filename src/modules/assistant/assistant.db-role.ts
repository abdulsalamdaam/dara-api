import type pg from "pg";

/**
 * The assistant's database access: a NOLOGIN role that can SELECT and nothing else.
 *
 * The API connects as a superuser, so a SQL filter alone would be a promise, not a
 * lock. Every assistant query instead runs as
 *
 *   BEGIN READ ONLY; SET LOCAL ROLE dara_assistant_ro; SET LOCAL statement_timeout …; <one SELECT>; ROLLBACK
 *
 * and Postgres itself refuses anything the role was not granted:
 *  - no INSERT/UPDATE/DELETE/DDL (no grant, and the transaction is READ ONLY),
 *  - no table in BLOCKED_TABLES at all (secrets, OTPs, settings, the assistant's own chats),
 *  - in every other table, no column whose name looks secret (SENSITIVE_COLUMN) — those tables are
 *    granted column by column, so `select *` on them fails and the model has to name safe columns,
 *  - no server-file / signal / replication functions (the role has none of those memberships).
 *
 * The grants are rebuilt on every boot, so a table added later is covered by the same rule.
 */
export const ASSISTANT_DB_ROLE = "dara_assistant_ro";

export const BLOCKED_TABLES = new Set([
  "zatca_credentials", "phone_otp_tokens", "email_otp_tokens", "app_settings",
  "assistant_sessions", "assistant_messages", "assistant_files", "assistant_uploads",
]);

/** Column names that never leave the database through the assistant. */
export const SENSITIVE_COLUMN =
  /(password|passwd|otp|secret|token|private_?key|priv_?key|api_?key|csid|certificate|binary_security|cvv|card_?number|iban|signature|refresh|session_?key|salt|hash)/i;

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Create the role if missing and (re)apply SELECT grants table by table. Returns tables granted. */
export async function syncAssistantRole(client: pg.PoolClient): Promise<{ full: number; partial: number; blocked: number }> {
  await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ASSISTANT_DB_ROLE}') THEN
        CREATE ROLE ${ASSISTANT_DB_ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
      END IF;
    END $$;`);
  // The connecting user must be a member to SET ROLE to it.
  await client.query(`GRANT ${ASSISTANT_DB_ROLE} TO CURRENT_USER`).catch(() => undefined);
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ASSISTANT_DB_ROLE}`);
  await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${ASSISTANT_DB_ROLE}`);
  await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM ${ASSISTANT_DB_ROLE}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ASSISTANT_DB_ROLE}`);

  const { rows } = await client.query<{ table_name: string; column_name: string }>(`
    select c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type in ('BASE TABLE', 'VIEW')
    order by c.table_name, c.ordinal_position`);
  const byTable = new Map<string, string[]>();
  for (const r of rows) {
    if (!byTable.has(r.table_name)) byTable.set(r.table_name, []);
    byTable.get(r.table_name)!.push(r.column_name);
  }
  let full = 0, partial = 0, blocked = 0;
  for (const [table, cols] of byTable) {
    if (BLOCKED_TABLES.has(table)) { blocked++; continue; }
    const safe = cols.filter((c) => !SENSITIVE_COLUMN.test(c));
    if (!safe.length) { blocked++; continue; }
    if (safe.length === cols.length) {
      await client.query(`GRANT SELECT ON ${ident(table)} TO ${ASSISTANT_DB_ROLE}`);
      full++;
    } else {
      await client.query(`GRANT SELECT (${safe.map(ident).join(", ")}) ON ${ident(table)} TO ${ASSISTANT_DB_ROLE}`);
      partial++;
    }
  }
  return { full, partial, blocked };
}

/**
 * Text-level refusals, before the query ever reaches Postgres. Not the lock (the role is);
 * these stop things the role would allow but we never want: session-level side effects that
 * outlive the ROLLBACK on a pooled connection, and role switching.
 */
const FORBIDDEN = /\b(set_config|pg_advisory\w*|pg_sleep\w*|dblink\w*|lo_\w+|pg_read\w*|pg_ls\w*|pg_stat_file|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_notify|copy|grant|revoke|alter|drop|truncate|insert|update|delete|create|vacuum|reindex|cluster|listen|notify|lock|reset|discard|prepare|execute|call|do)\b/i;

export function checkAssistantSql(raw: string): { ok: true; sql: string } | { ok: false; error: string } {
  let sql = String(raw ?? "").trim();
  // Comments could hide a second statement from a reader; drop them.
  sql = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  sql = sql.replace(/;+\s*$/, "").trim();
  if (!sql) return { ok: false, error: "empty query" };
  if (sql.length > 8000) return { ok: false, error: "query too long (max 8000 characters)" };
  if (sql.includes(";")) return { ok: false, error: "only one statement is allowed (no ';')" };
  if (!/^(select|with)\b/i.test(sql)) return { ok: false, error: "only SELECT / WITH … SELECT queries are allowed" };
  // Strip string literals before the keyword check, so a WHERE name = 'delete' still works.
  const bare = sql.replace(/'(?:[^']|'')*'/g, "''");
  const m = bare.match(FORBIDDEN);
  if (m) return { ok: false, error: `'${m[0]}' is not allowed — this assistant can only read` };
  return { ok: true, sql };
}

export const MAX_ROWS = 200;

/** Run one checked SELECT as the read-only role. Never commits; the connection is cleaned before release. */
export async function runAssistantQuery(pool: pg.Pool, raw: string, timeoutMs = 8000) {
  const checked = checkAssistantSql(raw);
  if (checked.ok === false) return { ok: false as const, error: checked.error };
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL ROLE ${ASSISTANT_DB_ROLE}`);
    await client.query(`SET LOCAL statement_timeout = ${Math.max(1000, Math.min(20000, timeoutMs))}`);
    await client.query(`SET LOCAL idle_in_transaction_session_timeout = 30000`);
    // Wrapping it makes it one expression (a data-modifying WITH is refused inside a sub-select)
    // and caps the rows. `values: []` forces the extended protocol: one statement, never several.
    const res = await client.query({ text: `select * from (${checked.sql}\n) as _q limit ${MAX_ROWS + 1}`, values: [] });
    const truncated = res.rows.length > MAX_ROWS;
    const rows = res.rows.slice(0, MAX_ROWS).map((r) => maskRow(r));
    return { ok: true as const, columns: res.fields.map((f) => f.name), rows, rowCount: rows.length, truncated };
  } catch (err: any) {
    return { ok: false as const, error: String(err?.message || err).slice(0, 500) };
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

/** Second layer: any result column that looks secret is blanked, whatever the alias trick. */
function maskRow(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = SENSITIVE_COLUMN.test(k) ? "[hidden]" : v;
  return out;
}
