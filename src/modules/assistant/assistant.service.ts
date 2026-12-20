import { BadRequestException, BeforeApplicationShutdown, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { createAuxPool, getPool } from "@dara/database";
import { syncAssistantRole } from "./assistant.db-role";
import { STABLE_SYSTEM, dynamicSystem } from "./assistant.prompt";
import { ASSISTANT_TOOLS, runTool, toolLabel, toolResultText } from "./assistant.tools";
import { githubConfigured } from "./assistant.code";
import { MAX_UPLOADS_PER_MESSAGE, prepareUpload } from "./assistant.uploads";

/** Attachments of one chat, raw bytes, all resent every turn — keep them under the API's request size. */
const MAX_SESSION_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * The admin assistant: chats with Claude that can read Dara (database, logs, code) and make files,
 * and can change nothing.
 *
 * A message is answered in the background: the POST stores it and returns at once, the agent loop
 * (Claude → tools → Claude …) appends every step to `assistant_messages`, and the console polls
 * the session. Each reply's cost is stored with it; when this month's total reaches the cap
 * (ASSISTANT_MONTHLY_CAP_USD, default $50) no further call is made until the month turns.
 */

export const DEFAULT_MODEL = "claude-opus-5-5";
const MAX_STEPS = 14;
const MAX_TOKENS = 32_000;
/** A chat whose last request was this big should be continued in a new chat. */
const CONTEXT_LIMIT = 350_000;
/** A running chat touches updated_at every HEARTBEAT_MS; one silent for STALE_RUN_MS lost its server (a deploy). */
const HEARTBEAT_MS = 20_000;
const STALE_RUN_MS = 90_000;
const STALE_SQL = `(status = 'running' and updated_at < now() - interval '90 seconds')`;

/** USD per million tokens: input, output, cache read, cache write (5-minute). */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-sonnet-5": [2, 10, 0.2, 2.5],
  "claude-sonnet-4-6": [3, 15, 0.3, 3.75],
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-8": [5, 25, 0.5, 6.25],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
  "claude-fable-5-2": [8, 40, 0.2, 10],
};
const priceOf = (model: string) => PRICES[model] ?? PRICES[Object.keys(PRICES).find((k) => model.startsWith(k)) ?? ""] ?? [10, 50, 1, 12.5];

export function costUsd(models: string[], u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  // A refusal fallback can bill part of a turn on another model; price the whole turn at the dearer one.
  const p = models.map(priceOf).reduce((a, b) => (b[1] > a[1] ? b : a));
  return ((u.input_tokens ?? 0) * p[0] + (u.output_tokens ?? 0) * p[1] + (u.cache_read_input_tokens ?? 0) * p[2] + (u.cache_creation_input_tokens ?? 0) * p[3]) / 1_000_000;
}

const envLabel = () => {
  const url = process.env.DATABASE_URL ?? "";
  if (url.includes("d449y09yue9iiqkxfjmb9ymf")) return "STAGING (a copy of production data)";
  if (url.includes("qsihs45oexmpmiy7m237kict")) return "PRODUCTION";
  return process.env.ASSISTANT_ENV_LABEL || "Dara's database";
};

export interface StaffUser { id: number; role: string; email: string }

@Injectable()
export class AssistantService implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown {
  private readonly log = new Logger("AdminAssistant");
  private roPool: pg.Pool | null = null;
  private roleReady = false;
  private client: Anthropic | null = null;
  private readonly running = new Set<number>();
  private heartbeat: NodeJS.Timeout | null = null;

  get model() { return process.env.ASSISTANT_MODEL || DEFAULT_MODEL; }
  get capUsd() { const n = Number(process.env.ASSISTANT_MONTHLY_CAP_USD); return Number.isFinite(n) && n > 0 ? n : 50; }
  private get apiKey() { return process.env.ASSISTANT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || ""; }
  private get pool() { return getPool(); }

  async onModuleInit() {
    // Deploys overlap: the old container may still be answering while this one boots, so only
    // runs whose heartbeat has stopped are given up on here (getSession/listSessions do the same later).
    await this.pool.query(`update assistant_sessions set status = 'error', last_error = 'interrupted' where ${STALE_SQL}`).catch(() => undefined);
    this.heartbeat = setInterval(() => {
      if (!this.running.size) return;
      this.pool.query(`update assistant_sessions set updated_at = now() where id = any($1::int[]) and status = 'running'`, [[...this.running]]).catch(() => undefined);
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
    const client = await this.pool.connect().catch(() => null);
    if (!client) return;
    try {
      const r = await syncAssistantRole(client);
      this.roleReady = true;
      this.log.log(`read-only role ready: ${r.full} tables, ${r.partial} with hidden columns, ${r.blocked} blocked`);
    } catch (err: any) {
      this.log.error(`read-only role setup failed — database questions are disabled: ${err?.message || err}`);
    } finally {
      client.release();
    }
  }

  onModuleDestroy() { if (this.heartbeat) clearInterval(this.heartbeat); }

  /** Stopping (a deploy): close our in-flight chats now instead of leaving them "running". */
  async beforeApplicationShutdown() {
    if (!this.running.size) return;
    await this.pool.query(`update assistant_sessions set status = 'error', last_error = 'interrupted' where id = any($1::int[]) and status = 'running'`, [[...this.running]]).catch(() => undefined);
  }

  private ro() { return (this.roPool ??= createAuxPool(2, "assistant read-only pool")); }
  private anthropic() {
    if (!this.apiKey) throw new BadRequestException({ error: "المساعد غير مفعّل بعد — لا يوجد مفتاح Claude API على الخادم.", code: "ASSISTANT_NOT_CONFIGURED" });
    return (this.client ??= new Anthropic({ apiKey: this.apiKey, maxRetries: 2, timeout: 300_000 }));
  }

  /* ----------------------------------------------------------------- reads */

  async monthSpend(): Promise<number> {
    const { rows } = await this.pool.query<{ s: string }>(`
      select coalesce(sum(cost_usd), 0)::text as s from assistant_messages
      where created_at >= (date_trunc('month', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')`);
    return Number(rows[0]?.s ?? 0);
  }

  async config(user: StaffUser) {
    const spend = await this.monthSpend();
    return {
      configured: !!this.apiKey,
      databaseReady: this.roleReady,
      githubConfigured: githubConfigured(),
      model: this.model,
      capUsd: this.capUsd,
      monthSpendUsd: round(spend),
      capReached: spend >= this.capUsd,
      canViewAll: user.role === "super_admin",
    };
  }

  async usage(user: StaffUser) {
    const spend = await this.monthSpend();
    const base = { capUsd: this.capUsd, monthSpendUsd: round(spend), remainingUsd: round(Math.max(0, this.capUsd - spend)) };
    if (user.role !== "super_admin") {
      const { rows } = await this.pool.query<{ s: string }>(`
        select coalesce(sum(m.cost_usd), 0)::text as s from assistant_messages m join assistant_sessions s on s.id = m.session_id
        where s.user_id = $1 and m.created_at >= (date_trunc('month', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')`, [user.id]);
      return { ...base, mineUsd: round(Number(rows[0]?.s ?? 0)) };
    }
    const byUser = await this.pool.query(`
      select s.user_id as "userId", u.name, u.email, count(distinct s.id)::int as sessions,
             count(*) filter (where m.role = 'assistant')::int as replies,
             round(coalesce(sum(m.cost_usd), 0), 4)::float8 as "costUsd"
      from assistant_messages m join assistant_sessions s on s.id = m.session_id left join users u on u.id = s.user_id
      where m.created_at >= (date_trunc('month', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')
      group by s.user_id, u.name, u.email order by "costUsd" desc`);
    const byDay = await this.pool.query(`
      select to_char(m.created_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD') as day, round(sum(m.cost_usd), 4)::float8 as "costUsd"
      from assistant_messages m where m.created_at >= now() - interval '31 days' group by 1 order by 1`);
    const tokens = await this.pool.query(`
      select coalesce(sum(input_tokens), 0)::bigint::text as input, coalesce(sum(output_tokens), 0)::bigint::text as output,
             coalesce(sum(cache_read_tokens), 0)::bigint::text as "cacheRead", coalesce(sum(cache_write_tokens), 0)::bigint::text as "cacheWrite"
      from assistant_messages where created_at >= (date_trunc('month', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')`);
    const t = tokens.rows[0] ?? {};
    return {
      ...base,
      byUser: byUser.rows,
      byDay: byDay.rows,
      tokens: { input: Number(t.input ?? 0), output: Number(t.output ?? 0), cacheRead: Number(t.cacheRead ?? 0), cacheWrite: Number(t.cacheWrite ?? 0) },
    };
  }

  async listSessions(user: StaffUser, scope: "mine" | "all") {
    const all = scope === "all" && user.role === "super_admin";
    await this.pool.query(`update assistant_sessions set status = 'error', last_error = 'interrupted' where ${STALE_SQL}`).catch(() => undefined);
    const { rows } = await this.pool.query(`
      select s.id, s.user_id as "userId", u.name as "userName", u.email as "userEmail", s.title, s.status,
             s.created_at as "createdAt", s.updated_at as "updatedAt",
             round(coalesce((select sum(cost_usd) from assistant_messages m where m.session_id = s.id), 0), 4)::float8 as "costUsd"
      from assistant_sessions s left join users u on u.id = s.user_id
      where ($1::boolean or s.user_id = $2)
      order by s.updated_at desc limit 300`, [all, user.id]);
    return rows;
  }

  private async sessionFor(user: StaffUser, id: number, write = false) {
    const { rows } = await this.pool.query(
      `select s.*, u.name as user_name, u.email as user_email from assistant_sessions s left join users u on u.id = s.user_id where s.id = $1`, [id]);
    const s = rows[0];
    if (!s) throw new NotFoundException();
    const own = s.user_id === user.id;
    // Nobody but a super_admin sees someone else's chat — and nobody posts into another's chat.
    if (!own && (write || user.role !== "super_admin")) throw new NotFoundException();
    return s;
  }

  async getSession(user: StaffUser, id: number) {
    const s = await this.sessionFor(user, id);
    if (s.status === "running" && !this.running.has(s.id) && Date.now() - new Date(s.updated_at).getTime() > STALE_RUN_MS) {
      await this.pool.query(`update assistant_sessions set status = 'error', last_error = 'interrupted' where id = $1 and status = 'running'`, [s.id]);
      s.status = "error"; s.last_error = "interrupted";
    }
    const msgs = await this.pool.query(`select seq, role, content, cost_usd::float8 as cost, stop_reason, created_at from assistant_messages where session_id = $1 order by seq`, [id]);
    const files = await this.pool.query(`select id, kind, title, created_at as "createdAt" from assistant_files where session_id = $1 order by id`, [id]);
    const ups = await this.pool.query(`select id, name, kind, size_bytes as size from assistant_uploads where session_id = $1`, [id]);
    return {
      id: s.id, userId: s.user_id, userName: s.user_name, userEmail: s.user_email, title: s.title,
      status: s.status, lastError: s.last_error, createdAt: s.created_at, updatedAt: s.updated_at,
      readOnly: s.user_id !== user.id,
      costUsd: round(msgs.rows.reduce((a: number, m: any) => a + Number(m.cost || 0), 0)),
      items: toDisplay(msgs.rows, new Map(ups.rows.map((u: any) => [u.id, { id: u.id, name: u.name, kind: u.kind, size: u.size }]))),
      files: files.rows,
    };
  }

  async getFile(user: StaffUser, fileId: number) {
    const { rows } = await this.pool.query(`select id, session_id, kind, title, body, created_at from assistant_files where id = $1`, [fileId]);
    const f = rows[0];
    if (!f) throw new NotFoundException();
    await this.sessionFor(user, f.session_id); // same visibility as the chat it belongs to
    return { id: f.id, sessionId: f.session_id, kind: f.kind, title: f.title, createdAt: f.created_at, ...f.body };
  }

  /** The bytes of an attachment, for whoever may read its chat (or its owner before it is sent). */
  async getUpload(user: StaffUser, id: number) {
    const { rows } = await this.pool.query(`select id, user_id, session_id, name, media_type, data from assistant_uploads where id = $1`, [id]);
    const u = rows[0];
    if (!u) throw new NotFoundException();
    if (u.session_id) await this.sessionFor(user, u.session_id);
    else if (u.user_id !== user.id) throw new NotFoundException();
    return { name: u.name as string, mediaType: u.media_type as string, data: u.data as Buffer };
  }

  /* ---------------------------------------------------------------- writes */

  async upload(user: StaffUser, file: { originalname: string; mimetype: string; buffer: Buffer } | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException({ error: "الملف مطلوب" });
    // multer reads the name as latin1; browsers send UTF-8 (Arabic file names).
    const name = Buffer.from(file.originalname || "file", "latin1").toString("utf8");
    let p;
    try { p = await prepareUpload(name, file.mimetype, file.buffer); }
    catch (e: any) { throw new BadRequestException({ error: String(e?.message || e) }); }
    const { rows } = await this.pool.query<{ id: number }>(
      `insert into assistant_uploads (user_id, name, media_type, kind, size_bytes, data) values ($1, $2, $3, $4, $5, $6) returning id`,
      [user.id, p.name, p.mediaType, p.kind, p.data.length, p.data]);
    return { id: rows[0].id, name: p.name, kind: p.kind, size: p.data.length };
  }

  async createSession(user: StaffUser, text?: string, uploadIds?: unknown) {
    const ids = cleanIds(uploadIds);
    const { rows } = await this.pool.query<{ id: number }>(
      `insert into assistant_sessions (user_id, title) values ($1, $2) returning id`, [user.id, titleOf(text)]);
    const id = rows[0].id;
    if ((text && text.trim()) || ids.length) await this.postMessage(user, id, text ?? "", ids);
    return { id };
  }

  async postMessage(user: StaffUser, sessionId: number, text: string, uploadIds?: unknown) {
    const msg = String(text ?? "").trim();
    const ids = cleanIds(uploadIds);
    if (!msg && !ids.length) throw new BadRequestException({ error: "اكتب سؤالك أولاً" });
    if (ids.length > MAX_UPLOADS_PER_MESSAGE) throw new BadRequestException({ error: `حد أقصى ${MAX_UPLOADS_PER_MESSAGE} مرفقات في الرسالة` });
    if (msg.length > 20_000) throw new BadRequestException({ error: "الرسالة طويلة جداً" });
    const s = await this.sessionFor(user, sessionId, true);
    this.anthropic();
    if ((await this.monthSpend()) >= this.capUsd) {
      throw new ForbiddenException({ error: `بلغ المساعد حد الإنفاق الشهري ($${this.capUsd}). يعود للعمل أول الشهر القادم، أو تواصل مع عبدالسلام.`, code: "ASSISTANT_CAP_REACHED" });
    }
    const last = await this.pool.query(`select input_tokens + cache_read_tokens + cache_write_tokens as ctx from assistant_messages where session_id = $1 and role = 'assistant' order by seq desc limit 1`, [sessionId]);
    if (Number(last.rows[0]?.ctx ?? 0) > CONTEXT_LIMIT) {
      throw new BadRequestException({ error: "هذه المحادثة أصبحت طويلة جداً — ابدأ محادثة جديدة.", code: "ASSISTANT_CHAT_TOO_LONG" });
    }
    if (ids.length) {
      const own = await this.pool.query<{ id: number; size: number }>(
        `select id, size_bytes as size from assistant_uploads where id = any($1::int[]) and user_id = $2 and (session_id is null or session_id = $3)`,
        [ids, user.id, sessionId]);
      if (own.rowCount !== ids.length) throw new BadRequestException({ error: "مرفق غير موجود — أعد رفعه" });
      const used = await this.pool.query<{ s: string }>(`select coalesce(sum(size_bytes), 0)::text as s from assistant_uploads where session_id = $1`, [sessionId]);
      const adding = own.rows.reduce((a, r) => a + Number(r.size), 0);
      if (Number(used.rows[0]?.s ?? 0) + adding > MAX_SESSION_UPLOAD_BYTES) {
        throw new BadRequestException({ error: "مرفقات هذه المحادثة تجاوزت 20 ميغابايت — ابدأ محادثة جديدة لهذه الملفات", code: "ASSISTANT_UPLOADS_FULL" });
      }
    }
    // One run per chat at a time.
    const claim = await this.pool.query(
      `update assistant_sessions set status = 'running', last_error = null, updated_at = now(),
              title = case when title = '' then $2 else title end
       where id = $1 and (status <> 'running' or updated_at < now() - interval '90 seconds') returning id`, [sessionId, titleOf(msg) || "مرفقات"]);
    if (!claim.rowCount) throw new BadRequestException({ error: "المساعد ما زال يعمل على رسالتك السابقة", code: "ASSISTANT_BUSY" });
    await this.repairDangling(sessionId);
    if (ids.length) await this.pool.query(`update assistant_uploads set session_id = $1 where id = any($2::int[])`, [sessionId, ids]);
    // Attachments are stored as references and expanded on every request (see expand()).
    await this.append(sessionId, "user", [
      ...ids.map((id) => ({ type: "dara_upload", id })),
      ...(msg ? [{ type: "text", text: msg }] : [{ type: "text", text: "(see the attached files)" }]),
    ]);
    const me = await this.pool.query(`select name from users where id = $1`, [user.id]);
    const name = me.rows[0]?.name || user.email;
    this.running.add(sessionId);
    void this.run(sessionId, { id: user.id, role: user.role, name })
      .catch((err) => this.log.error(`run ${sessionId} crashed: ${err?.message || err}`))
      .finally(() => this.running.delete(sessionId));
    return { ok: true, sessionId: s.id };
  }

  /** Replace each stored attachment reference with the block Claude reads. Same bytes every time → cache hits. */
  private async expand(sessionId: number, rows: Array<{ role: string; content: any }>) {
    const needs = rows.some((r) => r.role === "user" && Array.isArray(r.content) && r.content.some((b: any) => b?.type === "dara_upload"));
    const ups = new Map<number, { name: string; media_type: string; kind: string; data: Buffer }>();
    if (needs) {
      const { rows: u } = await this.pool.query(`select id, name, media_type, kind, data from assistant_uploads where session_id = $1`, [sessionId]);
      for (const x of u) ups.set(x.id, x);
    }
    return rows.map((r) => {
      if (r.role !== "user" || !Array.isArray(r.content) || !needs) return { role: r.role, content: r.content };
      return {
        role: r.role,
        content: r.content.flatMap((b: any) => {
          if (b?.type !== "dara_upload") return [b];
          const u = ups.get(Number(b.id));
          if (!u) return [{ type: "text", text: "[an attachment that is no longer available]" }];
          if (u.kind === "image") return [
            { type: "text", text: `[attached image id=${b.id} «${u.name}» — use it in a design with <dara-image id="${b.id}">]` },
            { type: "image", source: { type: "base64", media_type: u.media_type, data: u.data.toString("base64") } },
          ];
          if (u.kind === "pdf") return [{ type: "document", title: u.name, source: { type: "base64", media_type: "application/pdf", data: u.data.toString("base64") } }];
          return [{ type: "document", title: u.name, source: { type: "text", media_type: "text/plain", data: u.data.toString("utf8") } }];
        }),
      };
    });
  }

  /** A run cut short after Claude asked for tools leaves tool calls with no result; the API refuses that history. */
  private async repairDangling(sessionId: number) {
    const { rows } = await this.pool.query<{ role: string; content: any }>(
      `select role, content from assistant_messages where session_id = $1 order by seq desc limit 1`, [sessionId]);
    const last = rows[0];
    if (!last || last.role !== "assistant" || !Array.isArray(last.content)) return;
    const calls = last.content.filter((b: any) => b?.type === "tool_use");
    if (!calls.length) return;
    await this.append(sessionId, "user", calls.map((c: any) => ({ type: "tool_result", tool_use_id: c.id, content: "not run (the previous reply was interrupted)", is_error: true })));
  }

  private async append(sessionId: number, role: "user" | "assistant", content: unknown, meta?: {
    model?: string; stop?: string | null; usage?: any; cost?: number;
  }) {
    const u = meta?.usage ?? {};
    await this.pool.query(`
      insert into assistant_messages (session_id, seq, role, content, model, stop_reason, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
      values ($1, coalesce((select max(seq) from assistant_messages where session_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [sessionId, role, JSON.stringify(content), meta?.model ?? null, meta?.stop ?? null,
        u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, meta?.cost ?? 0]);
    await this.pool.query(`update assistant_sessions set updated_at = now() where id = $1`, [sessionId]);
  }

  /** The agent loop. Append-only: every request is the stored history plus what this step adds. */
  private async run(sessionId: number, who: { id: number; role: string; name: string }) {
    const client = this.anthropic();
    const model = this.model;
    const fallback = /^claude-(opus-5|fable-5|sonnet-5-5)/.test(model);
    const system: Anthropic.Beta.BetaTextBlockParam[] = [
      { type: "text", text: STABLE_SYSTEM, cache_control: { type: "ephemeral" } },
      { type: "text", text: dynamicSystem({ name: who.name, role: who.role, env: envLabel(), now: new Date() }) },
    ];
    let finalError: string | null = null;
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        if ((await this.monthSpend()) >= this.capUsd) { finalError = "cap"; break; }
        const hist = await this.pool.query<{ role: "user" | "assistant"; content: any }>(
          `select role, content from assistant_messages where session_id = $1 order by seq`, [sessionId]);
        const messages = (await this.expand(sessionId, hist.rows)) as Anthropic.Beta.BetaMessageParam[];

        const res = await client.beta.messages.stream({
          model,
          max_tokens: MAX_TOKENS,
          system,
          tools: ASSISTANT_TOOLS,
          messages,
          // Reasoning blocks are bound to the exact system prompt + tools they were made with; after a
          // deploy changes either, drop the old blocks instead of failing the whole chat.
          thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
          output_config: { effort: (process.env.ASSISTANT_EFFORT as any) || "high" },
          cache_control: { type: "ephemeral" },
          betas: ["thinking-binding-controls-2026-08-01", ...(fallback ? ["server-side-fallback-2026-07-01"] : [])],
          ...(fallback ? { fallbacks: "default" as const } : {}),
        } as any).finalMessage();

        const cost = costUsd([model, res.model], res.usage as any);
        await this.append(sessionId, "assistant", res.content, { model: res.model, stop: res.stop_reason, usage: res.usage, cost });

        if (res.stop_reason !== "tool_use") {
          if (res.stop_reason === "refusal") finalError = "refusal";
          break;
        }
        const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        const ctx = { appPool: this.pool, roPool: this.ro(), sessionId, userId: who.id, roleReady: this.roleReady };
        const outcomes = await Promise.all(calls.map((c) => runTool(c.name, c.input, ctx)));
        // All results in ONE user message, in the order of the calls.
        await this.append(sessionId, "user", calls.map((c, i) => ({
          type: "tool_result", tool_use_id: c.id, content: toolResultText(outcomes[i].result),
          ...(outcomes[i].isError ? { is_error: true } : {}),
        })));
        if (step === MAX_STEPS - 1) finalError = "steps";
      }
    } catch (err: any) {
      finalError = describe(err);
      this.log.warn(`session ${sessionId}: ${finalError}`);
    }
    await this.pool.query(`update assistant_sessions set status = $2, last_error = $3, updated_at = now() where id = $1`,
      [sessionId, finalError && !["refusal"].includes(finalError) ? "error" : "idle", finalError]);
  }
}

const cleanIds = (v: unknown): number[] =>
  Array.from(new Set((Array.isArray(v) ? v : []).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))).slice(0, 20);
const round = (n: number) => Math.round(n * 10000) / 10000;
const titleOf = (t?: string) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 80);

function describe(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "auth";
  if (err instanceof Anthropic.RateLimitError) return "rate_limit";
  if (err instanceof Anthropic.BadRequestError) {
    const m = String(err.message || "");
    if (/credit balance|spend limit|billing/i.test(m)) return "billing";
    return `bad_request: ${m.slice(0, 300)}`;
  }
  if (err instanceof Anthropic.APIConnectionError) return "connection";
  if (err instanceof Anthropic.APIError) return `api_${err.status ?? "error"}: ${String(err.message).slice(0, 200)}`;
  return `error: ${String((err as Error)?.message ?? err).slice(0, 200)}`;
}

/**
 * The chat as the console shows it: the person's words, Claude's text, and one line per tool call
 * (its purpose, never the SQL or HTML), with the file a tool made. Thinking blocks are not shown.
 */
export function toDisplay(
  rows: Array<{ seq: number; role: string; content: any; cost: number; stop_reason: string | null; created_at: string }>,
  uploads: Map<number, { id: number; name: string; kind: string; size: number }> = new Map(),
) {
  const results = new Map<string, { isError: boolean; fileId?: number }>();
  for (const r of rows) {
    if (r.role !== "user" || !Array.isArray(r.content)) continue;
    for (const b of r.content) {
      if (b?.type !== "tool_result") continue;
      let fileId: number | undefined;
      try { const j = JSON.parse(String(b.content)); if (j?.saved && j?.file_id) fileId = Number(j.file_id); } catch { /* text */ }
      results.set(b.tool_use_id, { isError: !!b.is_error, fileId });
    }
  }
  const items: any[] = [];
  for (const r of rows) {
    const blocks = Array.isArray(r.content) ? r.content : [];
    if (r.role === "user") {
      const atts = blocks.filter((b: any) => b?.type === "dara_upload").map((b: any) => uploads.get(Number(b.id)) ?? { id: Number(b.id), name: "?", kind: "text", size: 0 });
      let text = blocks.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n").trim();
      if (atts.length && text === "(see the attached files)") text = "";
      if (text || atts.length) items.push({ type: "user", seq: r.seq, text, attachments: atts, at: r.created_at });
      continue;
    }
    for (const b of blocks) {
      if (b?.type === "text" && String(b.text).trim()) items.push({ type: "assistant", seq: r.seq, text: b.text, at: r.created_at });
      else if (b?.type === "tool_use") {
        const res = results.get(b.id);
        items.push({ type: "tool", seq: r.seq, ...toolLabel(b.name, b.input), done: !!res, error: res?.isError ?? false, fileId: res?.fileId ?? null, at: r.created_at });
      }
    }
    if (r.stop_reason === "refusal") items.push({ type: "notice", seq: r.seq, code: "refusal", at: r.created_at });
    if (r.stop_reason === "max_tokens") items.push({ type: "notice", seq: r.seq, code: "max_tokens", at: r.created_at });
  }
  return items;
}
