import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../db/src/schema";
import { fv2DbSkip, withDb, type TestDb } from "../finance-v2/__tests__/with-db";
import { DueEmailService } from "./due-email.service";

/** Daily due-payments email (0104) against a throwaway Postgres schema; the email sender is stubbed. */

const DAY = "2026-12-01";
const A = 9401; // account holder with dues
const B = 9402; // switched off
const E = 9403; // employee of A

describe("due payments email (real Postgres)", { skip: fv2DbSkip }, () => {
  let t: TestDb;
  let svc: DueEmailService;
  const sent: Array<{ to: string; name: string; date: string; lines: any[] }> = [];
  const q = async (s: string, p: unknown[] = []) => (await t.pool.query(s, p)).rows;
  const env: Record<string, string | undefined> = {};

  before(async () => {
    for (const k of ["DUE_EMAIL_USERS", "DUE_EMAIL_REDIRECT"]) env[k] = process.env[k];
    delete process.env.DUE_EMAIL_USERS; delete process.env.DUE_EMAIL_REDIRECT;
    t = await withDb({ legacy: "full", migrate: false });
    await t.apply(join(__dirname, "../../../db/drizzle/0104_due_payment_email.sql"));
    const db = drizzle(t.pool, { schema }) as any;
    const email = { sendDuePaymentsDigest: async (to: string, name: string, p: any) => { sent.push({ to, name, ...p }); return true; } } as any;
    svc = new DueEmailService(db, email);
    for (const [id, mail, owner] of [[A, "a@x.test", null], [B, "b@x.test", null], [E, "e@x.test", A]] as const) {
      await q(`insert into users (id, email, password_hash, name, owner_user_id) values ($1, $2, 'x', $3, $4)`, [id, mail, `U${id}`, owner]);
    }
    await q(`update users set due_email_enabled = false where id = $1`, [B]);
    for (const uid of [A, B]) {
      const [p] = await q(`insert into properties (user_id, name) values ($1, 'برج النخيل') returning id`, [uid]);
      const [u] = await q(`insert into units (property_id, unit_number) values ($1, '12') returning id`, [p.id]);
      const [tn] = await q(`insert into tenants (user_id, name) values ($1, 'سالم') returning id`, [uid]);
      const [c] = await q(`insert into contracts (user_id, contract_number, tenant_id, tenant_name, start_date, end_date, monthly_rent, status) values ($1, $2, $3, 'سالم', '2026-01-01', '2026-12-31', 1000, 'active') returning id`, [uid, `C-${uid}`, tn.id]);
      await q(`insert into contract_units (contract_id, unit_id) values ($1, $2)`, [c.id, u.id]);
      // due today: full, part-paid, paid, deposit, other day
      await q(`insert into payments (user_id, contract_id, amount, due_date, status) values ($1, $2, 1000, $3, 'pending')`, [uid, c.id, DAY]);
      const [pp] = await q(`insert into payments (user_id, contract_id, amount, due_date, status) values ($1, $2, 500, $3, 'partially_paid') returning id`, [uid, c.id, DAY]);
      await q(`insert into payment_collections (user_id, payment_id, amount, collected_date) values ($1, $2, 200, $3)`, [uid, pp.id, DAY]);
      await q(`insert into payments (user_id, contract_id, amount, due_date, status) values ($1, $2, 700, $3, 'paid')`, [uid, c.id, DAY]);
      await q(`insert into payments (user_id, contract_id, amount, due_date, status, description) values ($1, $2, 900, $3, 'pending', 'تأمين (وديعة)')`, [uid, c.id, DAY]);
      await q(`insert into payments (user_id, contract_id, amount, due_date, status) values ($1, $2, 1000, '2026-12-02', 'pending')`, [uid, c.id]);
    }
  });

  after(async () => {
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await t?.drop();
  });

  beforeEach(async () => { sent.length = 0; await q(`delete from due_email_log`); });

  it("finds the open installments due that day, after part payments, for switched-on holders only", async () => {
    const acc = await svc.accountsDue(DAY);
    assert.deepEqual(acc.map((a) => a.userId), [A]);
    assert.deepEqual(acc[0]!.lines.map((l) => l.remaining).sort((x, y) => x - y), [300, 1000]);
    assert.equal(acc[0]!.lines[0]!.place, "برج النخيل · 12");
    assert.equal(acc[0]!.lines[0]!.tenantName, "سالم");
  });

  it("sends one email per account, once a day", async () => {
    const r1 = await svc.runFor(DAY);
    assert.deepEqual([r1.sent, r1.failed], [1, 0]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, "a@x.test");
    const r2 = await svc.runFor(DAY);
    assert.equal(r2.sent, 0);
    assert.equal(sent.length, 1);
    const [log] = await q(`select payments, sent from due_email_log where user_id = $1`, [A]);
    assert.deepEqual([log.payments, log.sent], [2, true]);
  });

  it("honours the staging allow-list and redirect", async () => {
    process.env.DUE_EMAIL_USERS = "1";
    assert.equal((await svc.runFor(DAY)).accounts, 0);
    process.env.DUE_EMAIL_USERS = String(A);
    process.env.DUE_EMAIL_REDIRECT = "qa@x.test";
    await svc.runFor(DAY);
    assert.equal(sent[0]!.to, "qa@x.test");
    delete process.env.DUE_EMAIL_USERS; delete process.env.DUE_EMAIL_REDIRECT;
  });

  it("the admin check can build a switched-off account's email", async () => {
    const [b] = await svc.accountsDue(DAY, B);
    assert.equal(b?.lines.length, 2);
  });
});
