import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkAssistantSql, SENSITIVE_COLUMN } from "./assistant.db-role";
import { costUsd, toDisplay } from "./assistant.service";
import { sanitizeHtml, ASSISTANT_TOOLS } from "./assistant.tools";

describe("checkAssistantSql", () => {
  const ok = ["select 1", "SELECT id from users limit 5;", "with a as (select 1) select * from a", "select name from users where name = 'delete'"];
  const no = [
    "delete from users", "update users set name='x'", "select 1; select 2", "insert into x values (1)",
    "with x as (delete from contracts returning *) select * from x", "select set_config('role','postgres',false)",
    "select pg_advisory_lock(1)", "copy users to stdout", "drop table users", "select pg_sleep(100)", "", "explain select 1",
  ];
  for (const q of ok) it(`allows: ${q}`, () => assert.equal(checkAssistantSql(q).ok, true));
  for (const q of no) it(`refuses: ${q || "(empty)"}`, () => assert.equal(checkAssistantSql(q).ok, false));
  it("a comment cannot hide a second statement", () => assert.equal(checkAssistantSql("select 1 -- ;\n; delete from x").ok, false));
});

describe("SENSITIVE_COLUMN", () => {
  for (const c of ["password", "password_hash", "otp_code", "refresh_token", "private_key", "api_key", "iban", "csid"]) {
    it(`hides ${c}`, () => assert.equal(SENSITIVE_COLUMN.test(c), true));
  }
  for (const c of ["name", "email", "amount", "created_at", "status"]) it(`keeps ${c}`, () => assert.equal(SENSITIVE_COLUMN.test(c), false));
});

describe("costUsd", () => {
  it("prices Sonnet 5.5 per million tokens", () => {
    const c = costUsd(["claude-sonnet-5-5"], { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 });
    assert.equal(Math.round(c * 100) / 100, 2 + 1 + 0.1);
  });
  it("an unknown model is priced high, never free", () => assert.ok(costUsd(["mystery"], { output_tokens: 1_000_000 }) >= 40));
});

describe("tools are read-only", () => {
  it("has no tool that names a write", () => {
    for (const t of ASSISTANT_TOOLS) assert.doesNotMatch(t.name, /(update|delete|insert|send|approve|refund|write|deploy|remove)/);
  });
});

describe("sanitizeHtml", () => {
  it("drops scripts, handlers and frames", () => {
    const s = sanitizeHtml(`<div onclick="x()">a</div><script>alert(1)</script><iframe src="x"></iframe><a href="javascript:x">b</a>`);
    assert.doesNotMatch(s, /script|onclick|iframe|javascript:/i);
  });
});

describe("toDisplay", () => {
  it("shows text and tool lines, hides thinking and SQL", () => {
    const items = toDisplay([
      { seq: 1, role: "user", content: [{ type: "text", text: "كم عميل؟" }], cost: 0, stop_reason: null, created_at: "" },
      { seq: 2, role: "assistant", content: [{ type: "thinking", thinking: "" }, { type: "tool_use", id: "t1", name: "query_database", input: { sql: "select count(*) from users", purpose: "عدد العملاء" } }], cost: 0.01, stop_reason: "tool_use", created_at: "" },
      { seq: 3, role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{}" }], cost: 0, stop_reason: null, created_at: "" },
      { seq: 4, role: "assistant", content: [{ type: "text", text: "١٢ عميل" }], cost: 0.01, stop_reason: "end_turn", created_at: "" },
    ]);
    assert.deepEqual(items.map((i) => i.type), ["user", "tool", "assistant"]);
    assert.equal(items[1].label, "عدد العملاء");
    assert.equal(JSON.stringify(items).includes("select count"), false);
  });
});
