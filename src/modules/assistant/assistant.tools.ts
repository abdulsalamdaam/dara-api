import { expandBrandTags } from "./assistant.brand";
import type Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { BLOCKED_TABLES, SENSITIVE_COLUMN, runAssistantQuery } from "./assistant.db-role";
import { CODE_REPOS, findFiles, listCode, readCode, searchCode } from "./assistant.code";

/**
 * Every tool the assistant has. All of them read, except the two that save a file the assistant
 * made into its own table — there is no tool that writes to Dara's data, sends anything or deploys.
 */
const repo = { type: "string", enum: [...CODE_REPOS] } as const;

export const ASSISTANT_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "describe_database",
    description: "List the database tables (with approximate row counts), or the columns of one table. Hidden (secret) columns and tables are not listed. Use before querying a table you have not described yet.",
    input_schema: {
      type: "object",
      properties: { table: { type: ["string", "null"], description: "A table name, or null for the list of tables." } },
      required: ["table"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "query_database",
    description: "Run ONE read-only PostgreSQL SELECT (or WITH … SELECT) against Dara's database. At most 200 rows come back; aggregate and LIMIT. Writes, multiple statements and secret columns are refused by the database.",
    input_schema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "One SELECT statement, no trailing semicolon needed." },
        purpose: { type: "string", description: "In a few words, in the user's language, what this query looks for (shown to the user)." },
      },
      required: ["sql", "purpose"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "find_code_files",
    description: "Find source files whose path contains a text (case-insensitive), in one Dara repo.",
    input_schema: {
      type: "object",
      properties: { repo, pattern: { type: "string" } },
      required: ["repo", "pattern"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "list_code",
    description: "List a folder of a Dara repo ('' for the root).",
    input_schema: {
      type: "object",
      properties: { repo, path: { type: "string" } },
      required: ["repo", "path"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "read_code_file",
    description: "Read a source file (with line numbers) from a Dara repo, optionally a line range.",
    input_schema: {
      type: "object",
      properties: {
        repo, path: { type: "string" },
        start_line: { type: ["integer", "null"] }, end_line: { type: ["integer", "null"] },
      },
      required: ["repo", "path", "start_line", "end_line"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "search_code",
    description: "Full-text search for code in a Dara repo (GitHub code search). Needs the GitHub token; if it is missing use find_code_files + read_code_file.",
    input_schema: {
      type: "object",
      properties: { repo, query: { type: "string" } },
      required: ["repo", "query"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "create_document",
    description: "Save a document the user can open and download: a PDF (report, letter, summary) or a visual design (screen mockup, poster, social image). Give a complete self-contained HTML page following the file rules in your instructions. Use <dara-logo> and <dara-pattern> for the real brand assets, and <dara-image id='N'> for an image the user attached in this chat.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short file title in the user's language." },
        kind: { type: "string", enum: ["pdf", "design"] },
        html: { type: "string" },
      },
      required: ["title", "kind", "html"], additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "create_spreadsheet",
    description: "Save an Excel file the user can download. One or more sheets; every cell is a string (write numbers as plain digits).",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        sheets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              headers: { type: "array", items: { type: "string" } },
              rows: { type: "array", items: { type: "array", items: { type: "string" } } },
            },
            required: ["name", "headers", "rows"], additionalProperties: false,
          },
        },
      },
      required: ["title", "sheets"], additionalProperties: false,
    },
    strict: true,
  },
];

export interface ToolContext {
  /** The app's own pool — schema listing and saving files only. */
  appPool: pg.Pool;
  /** The pool the read-only role runs on. */
  roPool: pg.Pool;
  sessionId: number;
  userId: number;
  roleReady: boolean;
}

export interface ToolOutcome { result: unknown; isError: boolean; fileId?: number }

const MAX_RESULT_CHARS = 40_000;

export function toolResultText(result: unknown): string {
  let s = typeof result === "string" ? result : JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  if (s.length > MAX_RESULT_CHARS) s = s.slice(0, MAX_RESULT_CHARS) + `\n…[truncated — ${s.length - MAX_RESULT_CHARS} more characters; narrow the request]`;
  return s;
}

/** Strip anything executable from a document before it is stored; the viewer also sandboxes it. */
export function sanitizeHtml(html: string): string {
  return String(html ?? "")
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/<\/?(iframe|object|embed|base|meta|link|form)[^>]*>/gi, "")
    .slice(0, 400_000);
}

const MAX_DOC_CHARS = 12 * 1024 * 1024;

/** <dara-image id="N" …> → <img src="data:…"> with the bytes of image N, if it was attached in this same chat. */
async function expandImageTags(html: string, ctx: ToolContext): Promise<string> {
  const tags = [...html.matchAll(/<dara-image\b[^>]*?>(\s*<\/dara-image>)?/gi)];
  if (!tags.length) return html;
  const ids = [...new Set(tags.map((m) => Number((m[0].match(/\bid\s*=\s*["']?(\d+)/i) || [])[1])).filter((n) => n > 0))];
  const { rows } = ids.length
    ? await ctx.appPool.query<{ id: number; media_type: string; data: Buffer }>(
        `select id, media_type, data from assistant_uploads where session_id = $1 and kind = 'image' and id = any($2::int[])`, [ctx.sessionId, ids])
    : { rows: [] as Array<{ id: number; media_type: string; data: Buffer }> };
  const byId = new Map(rows.map((r) => [r.id, `data:${r.media_type};base64,${r.data.toString("base64")}`]));
  return html.replace(/<dara-image\b[^>]*?>(\s*<\/dara-image>)?/gi, (t) => {
    const id = Number((t.match(/\bid\s*=\s*["']?(\d+)/i) || [])[1]);
    const src = byId.get(id);
    if (!src) return "";
    const pick = (name: string) => (t.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i")) || [])[1] ?? "";
    const style = pick("style").replace(/url\s*\(|expression\s*\(|[<>"]/gi, "");
    const cls = pick("class").replace(/[^\w\s-]/g, "");
    const alt = pick("alt").replace(/[<>"]/g, "");
    return `<img src="${src}" alt="${alt}"${cls ? ` class="${cls}"` : ""}${style ? ` style="${style}"` : ""}>`;
  });
}

export async function runTool(name: string, input: any, ctx: ToolContext): Promise<ToolOutcome> {
  try {
    switch (name) {
      case "describe_database": return { result: await describeDatabase(ctx, input?.table ?? null), isError: false };
      case "query_database": {
        if (!ctx.roleReady) return { result: "The read-only database role is not ready, so the database cannot be queried right now. Tell the user to contact Abdulsalam.", isError: true };
        const r = await runAssistantQuery(ctx.roPool, String(input?.sql ?? ""));
        return r.ok ? { result: r, isError: false } : { result: r.error, isError: true };
      }
      case "find_code_files": return { result: await findFiles(input.repo, input.pattern), isError: false };
      case "list_code": return { result: await listCode(input.repo, input.path), isError: false };
      case "read_code_file": return { result: await readCode(input.repo, input.path, input.start_line, input.end_line), isError: false };
      case "search_code": return { result: await searchCode(input.repo, input.query), isError: false };
      case "create_document": {
        const kind = input?.kind === "design" ? "design" : "pdf";
        const title = String(input?.title ?? "").slice(0, 160) || (kind === "pdf" ? "مستند" : "تصميم");
        let html = expandBrandTags(sanitizeHtml(input?.html));
        html = await expandImageTags(html, ctx);
        if (html.length > MAX_DOC_CHARS) return { result: "the design is too large with these images — use fewer or smaller attached images", isError: true };
        if (html.length < 20) return { result: "the html is empty", isError: true };
        const { rows } = await ctx.appPool.query<{ id: number }>(
          `insert into assistant_files (session_id, user_id, kind, title, body) values ($1, $2, $3, $4, $5) returning id`,
          [ctx.sessionId, ctx.userId, kind, title, JSON.stringify({ html })],
        );
        return { result: { saved: true, file_id: rows[0].id, kind, title, note: "The user now sees this file as a card under your reply." }, isError: false, fileId: rows[0].id };
      }
      case "create_spreadsheet": {
        const title = String(input?.title ?? "").slice(0, 160) || "جدول";
        const sheets = (Array.isArray(input?.sheets) ? input.sheets : []).slice(0, 10).map((s: any) => ({
          name: String(s?.name ?? "Sheet").slice(0, 31),
          headers: (Array.isArray(s?.headers) ? s.headers : []).map((h: any) => String(h ?? "")).slice(0, 60),
          rows: (Array.isArray(s?.rows) ? s.rows : []).slice(0, 20_000).map((r: any) => (Array.isArray(r) ? r : []).slice(0, 60).map((c: any) => String(c ?? ""))),
        }));
        if (!sheets.length) return { result: "no sheets given", isError: true };
        const { rows } = await ctx.appPool.query<{ id: number }>(
          `insert into assistant_files (session_id, user_id, kind, title, body) values ($1, $2, 'sheet', $3, $4) returning id`,
          [ctx.sessionId, ctx.userId, title, JSON.stringify({ sheets })],
        );
        return { result: { saved: true, file_id: rows[0].id, title, sheets: sheets.length }, isError: false, fileId: rows[0].id };
      }
      default: return { result: `unknown tool ${name}`, isError: true };
    }
  } catch (err: any) {
    return { result: String(err?.message || err).slice(0, 500), isError: true };
  }
}

async function describeDatabase(ctx: ToolContext, table: string | null) {
  if (!table) {
    const { rows } = await ctx.appPool.query<{ name: string; rows: string; comment: string | null }>(`
      select c.relname as name, greatest(c.reltuples, 0)::bigint::text as rows, obj_description(c.oid) as comment
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'v', 'p')
      order by c.relname`);
    return {
      tables: rows.filter((r) => !BLOCKED_TABLES.has(r.name)).map((r) => ({ table: r.name, approxRows: Number(r.rows), ...(r.comment ? { comment: r.comment.slice(0, 200) } : {}) })),
    };
  }
  const t = String(table).trim();
  if (BLOCKED_TABLES.has(t)) return { table: t, hidden: true, note: "This table is not available to the assistant." };
  const { rows } = await ctx.appPool.query<{ column_name: string; data_type: string; is_nullable: string; comment: string | null }>(`
    select c.column_name, c.data_type, c.is_nullable,
           col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) as comment
    from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = $1
    order by c.ordinal_position`, [t]);
  if (!rows.length) return { table: t, error: "no such table — call describe_database with null to list tables" };
  const visible = rows.filter((r) => !SENSITIVE_COLUMN.test(r.column_name));
  return {
    table: t,
    hiddenColumns: rows.length - visible.length,
    selectStarAllowed: visible.length === rows.length,
    columns: visible.map((r) => ({ name: r.column_name, type: r.data_type, nullable: r.is_nullable === "YES", ...(r.comment ? { comment: r.comment.slice(0, 200) } : {}) })),
  };
}

/** A short label of a tool call for the chat UI (no SQL, no HTML). */
export function toolLabel(name: string, input: any): { name: string; label: string } {
  switch (name) {
    case "query_database": return { name, label: String(input?.purpose ?? "").slice(0, 160) };
    case "describe_database": return { name, label: input?.table ? String(input.table) : "" };
    case "find_code_files": return { name, label: `${input?.repo ?? ""}: ${input?.pattern ?? ""}` };
    case "list_code": case "read_code_file": return { name, label: `${input?.repo ?? ""}/${input?.path ?? ""}` };
    case "search_code": return { name, label: `${input?.repo ?? ""}: ${input?.query ?? ""}` };
    case "create_document": case "create_spreadsheet": return { name, label: String(input?.title ?? "") };
    default: return { name, label: "" };
  }
}
