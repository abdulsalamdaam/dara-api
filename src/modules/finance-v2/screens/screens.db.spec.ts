import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../../db/src/schema";
import { fv2DbSkip } from "../__tests__/with-db";
import { enableV2, legacyEnv, seedAccount, userOf, type LegacyEnv, type Seed } from "../__tests__/legacy-env";
import { riyadhToday } from "../dates";
import { toHalalas } from "../money";
import { sqlOf } from "../hooks/sql";
import { ReconciliationService } from "../reports/reconciliation.service";
import { legacyAccountingFor } from "../reports/legacy-accounting";
import { ControlChecksService } from "../controls.service";
import { JournalQueryService } from "../journal-query.service";
import { Fv2ScreensService } from "./screens.service";
import { landlordPayableByOwner } from "./landlords-overview";

/**
 * Accountant phase 2/3 screens on a throwaway Postgres (synthetic data only; nothing is sent anywhere).
 *
 * Manager mode, the mandatory trust account (1114). The agent landlord's tenant pays 3,000 (into trust), the
 * landlord is paid 1,000. Proven:
 *  - landlords list: Σ «المستحق» = the 2121 balance (the reconciliation line), his row = 2121 on his lines,
 *    available = due − expected commission; the trust card = the 1114 balance; the account holder is not listed;
 *  - landlord page: the same figures, this month's collected / paid, his property and contract;
 *  - monthly close: eight ordered steps with states read from the services;
 *  - document view: the receipt by source and the payout by entry id, with a balanced journal entry.
 */
const U = 6521;
const today = riyadhToday();
const firstOf = (monthsFromNow: number) => {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + monthsFromNow, 1)).toISOString().slice(0, 10);
};
const lastOf = (monthsFromNow: number) => {
  const d = new Date(`${firstOf(monthsFromNow + 1)}T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const PERMS = ["reports.view", "payments.view", "payments.write", "invoices.view", "invoices.write", "expenses.write", "expenses.approve", "contracts.view", "contracts.write", "accounting.view", "accounting.write", "accounting.approve"];
const user = { ...userOf(U), permissions: PERMS };

async function drain(env: LegacyEnv) {
  await env.recognizer.runAccount(U);
  for (let i = 0; i < 12; i++) {
    const r = await env.worker.runAccount(U);
    if (!r || r.posted + r.skipped + r.failed + r.retry === 0) break;
  }
}

describe("fv2 accountant screens: landlords, landlord page, monthly close, document view (real Postgres)", { skip: fv2DbSkip }, () => {
  let env: LegacyEnv;
  let s: Seed;
  let svc: Fv2ScreensService;
  let collectionId: number;
  let payoutId: number;

  before(async () => {
    env = await legacyEnv("wired");
    s = await seedAccount(env, U);
    await enableV2(env, U, "manager");
    const legacy = legacyAccountingFor(drizzle(env.t.pool, { schema }));
    const recon = new ReconciliationService(env.t.pool as any, legacy);
    svc = new Fv2ScreensService(env.t.pool as any, new ControlChecksService(env.t.pool as any, recon), new JournalQueryService(env.t.pool as any, env.engine), undefined, legacy);
    const c: any = await env.contracts.create(user, {
      unitIds: [s.unitA1], tenantId: s.tenant, tenantName: "Synthetic Tenant",
      startDate: firstOf(0), endDate: lastOf(11), monthlyRent: "3000", paymentFrequency: "monthly", vatEnabled: false,
    });
    const [p] = await env.q(`select id from payments where contract_id = $1 and deleted_at is null order by due_date limit 1`, [c.id]);
    await env.payments.addCollection(user, String(p.id), { amount: "3000", collectedDate: today, method: "cash" });
    await drain(env);
    collectionId = Number((await env.q(`select id from payment_collections where user_id = $1 order by id limit 1`, [U]))[0].id);
    const out: any = await env.reports.createPayout(user, { ownerId: s.agent, amount: "1000", method: "bank_transfer", transferDate: today, requestId: "screens-spec-1" });
    payoutId = Number(out.id ?? out.payout?.id ?? (await env.q(`select id from landlord_payouts where user_id = $1 order by id desc limit 1`, [U]))[0].id);
    await drain(env);
  });

  after(async () => { await env?.t.drop(); });

  it("landlords list: Σ due = the 2121 balance; his row = his 2121 lines; available = due − expected commission; holder not listed", async () => {
    const o = await svc.landlords(U);
    assert.equal(o.applicable, true);
    const lp = await landlordPayableByOwner(sqlOf(env.t.pool as any), U);
    const ledger = [...lp.values()].reduce((t, v) => t + v, 0);
    assert.equal(toHalalas(o.ledger.landlordPayable), ledger);
    assert.equal(toHalalas(o.totals.due), ledger, "Σ المستحق = رصيد 2121");
    assert.equal(o.ledger.reconciled, true);
    assert.equal(o.ledger.difference, "0.00");
    assert.ok(!o.rows.some((r) => r.ownerId === s.holder), "the account holder (principal) has no 2121");
    const a = o.rows.find((r) => r.ownerId === s.agent)!;
    assert.deepEqual([a.collected, a.paidOut, a.due], ["3000.00", "1000.00", "2000.00"]);
    assert.equal(toHalalas(a.due), lp.get(s.agent));
    assert.equal(toHalalas(a.available), toHalalas(a.due) - toHalalas(a.expectedCommission));
    assert.deepEqual([a.properties, a.units, a.vatRegistered], [1, 2, true]);
  });

  it("trust card: the client-money position — its balance is the 1114 balance, landlords due + deposits as R16 reads them", async () => {
    const o = await svc.landlords(U);
    const [t] = await env.q(`select coalesce(sum(l.debit - l.credit), 0)::text as b from journal_lines l join accounts a on a.id = l.account_id where l.user_id = $1 and a.code = '1114'`, [U]);
    assert.equal(o.trust.applicable, true);
    assert.equal(o.trust.trustBalance, t.b);
    assert.equal(o.trust.trustBalance, "2000.00");
    assert.equal(o.trust.landlordsDue, "2000.00");
    assert.equal(o.trust.covered, true);
  });

  it("banks overview: a card per active account; the trust card's balance and month in/out are its 1114 lines; breakdown = R16 position", async () => {
    const b: any = await svc.banks(U);
    const trust = b.cards.find((c: any) => c.isTrust);
    assert.ok(trust, "the trust account has a card");
    assert.equal(trust.glCode, "1114");
    assert.deepEqual([trust.balance, trust.inMonth, trust.outMonth], ["2000.00", "3000.00", "1000.00"]);
    assert.equal(b.cards[0].isTrust, true, "trust first");
    assert.equal(b.trust.applicable, true);
    assert.equal(b.trust.trustBalance, trust.balance);
  });

  it("landlord page: same figures, this month's collected / paid, the 2121 balance, his property and contract; 404 for a foreign id", async () => {
    const p = await svc.landlord(U, s.agent);
    assert.equal(p.figures?.due, "2000.00");
    assert.equal(p.ledgerBalance, "2000.00");
    assert.deepEqual([p.month.collected, p.month.paidOut], ["3000.00", "1000.00"]);
    assert.equal(p.properties.length, 1);
    assert.equal(p.properties[0].contracts.length, 1);
    assert.deepEqual(p.properties[0].contracts[0].unitNumbers, ["A1"]);
    assert.ok(p.activity.some((x) => x.kind === "payout" && x.amount === "1000.00"));
    assert.equal(p.monthly[0].closing, "2000.00");
    await assert.rejects(() => svc.landlord(U, 99999999), (e: any) => e?.status === 404);
  });

  it("monthly close: eight ordered steps; postings done; the period cannot close before it ends", async () => {
    const m = await svc.monthClose(U, today.slice(0, 7));
    assert.deepEqual(m.steps.map((x) => x.key), ["dueInvoiced", "postings", "commission", "depreciation", "commissionTransfer", "bankRec", "controls", "close"]);
    assert.equal(m.total, 8);
    assert.equal(m.steps[1].status, "done");
    assert.equal(m.steps[3].status, "not_applicable", "no fixed assets");
    const close = m.steps[7];
    assert.equal(close.status, "locked");
    assert.equal(close.reason, "period_not_ended");
    // Commission: runnable from the month's last day, locked before it.
    const ended = m.end <= today;
    assert.equal(m.steps[2].status === "locked", !ended && m.steps[2].status !== "not_applicable");
    await assert.rejects(() => svc.monthClose(U, "2026-13"), (e: any) => e?.status === 400);
  });

  it("monthly close of an earlier month: step 8 is pending only when 1–7 are done or not applicable", async () => {
    const prev = firstOf(-1).slice(0, 7);
    const m = await svc.monthClose(U, prev);
    const prior = m.steps.slice(0, 7).every((x) => x.status === "done" || x.status === "not_applicable");
    const close = m.steps[7];
    if (close.status !== "not_applicable") assert.equal(close.status === "pending", prior, JSON.stringify(m.steps.map((x) => [x.key, x.status, x.reason])));
    assert.equal(m.done, m.steps.filter((x) => x.status === "done" || x.status === "not_applicable").length);
  });

  it("document view: the receipt by source — collection details, received into trust, balanced entry; the payout by entry id", async () => {
    const d: any = await svc.document(U, { sourceType: "payment_collection", sourceId: collectionId });
    assert.equal(d.header.kind, "receipt");
    assert.equal(d.collection.amount, "3000.00");
    assert.equal(d.collection.receivedInto?.isTrust, true);
    assert.equal(d.collection.landlord?.id, s.agent);
    const dr = d.entry.lines.reduce((t: number, l: any) => t + toHalalas(l.debit), 0);
    const cr = d.entry.lines.reduce((t: number, l: any) => t + toHalalas(l.credit), 0);
    assert.equal(dr, cr);
    assert.ok(d.related.some((r: any) => r.kind === "entry" && r.id === d.entryId));
    assert.ok(d.timeline.some((x: any) => x.kind === "posted"));
    const [pe] = await env.q(`select id from journal_entries where user_id = $1 and source_type = 'landlord_payout' and source_id = $2 order by id limit 1`, [U, payoutId]);
    const p: any = await svc.document(U, { entryId: pe.id });
    assert.equal(p.sourceType, "landlord_payout");
    assert.equal(p.header.total, "1000.00");
    await assert.rejects(() => svc.document(U, {}), (e: any) => e?.status === 400);
    await assert.rejects(() => svc.document(U, { entryId: 99999999 }), (e: any) => e?.status === 404);
  });
});
