import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../../db/src/schema";
import { fv2DbSkip } from "../__tests__/with-db";
import { enableV2, legacyEnv, seedAccount, userOf, type LegacyEnv, type Seed } from "../__tests__/legacy-env";
import { riyadhToday } from "../dates";
import { toHalalas } from "../money";
import { ReconciliationService } from "../reports/reconciliation.service";
import { legacyAccountingFor } from "../reports/legacy-accounting";
import { ControlChecksService } from "../controls.service";
import { JournalQueryService } from "../journal-query.service";
import { ManualJournalsService } from "../manual-journals.service";
import { JournalRepository } from "../journal.repository";
import { PeriodsService } from "../periods.service";
import { ArAgingService } from "../reports/aging.service";
import { Fv2ScreensService } from "./screens.service";
import { FinanceHomeService } from "../home/home.service";
import { BankAccountsService } from "../tier1/bank-accounts.service";
import { AcctReportsService } from "../reports/acct-reports.service";

/**
 * The accountant's review of phases 2 and 3 (30 Nov 2026), on a throwaway Postgres (synthetic data only):
 *  - banks card in / out leave out an entry reversed in the same month and its reversal (عقاري note 3);
 *  - the trust card carries every part of what trust should hold, so its lines add up to the balance (office note 1);
 *  - the landlord page's month expenses net a reversed expense (office note 2);
 *  - AR aging names the tenant of a contract whose tenant is only a name (office note 3);
 *  - the home's recent movements name the account each entry moved (office note 4).
 */
const U = 6541;
const today = riyadhToday();
const firstOf = (n: number) => {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
const lastOf = (n: number) => { const d = new Date(`${firstOf(n + 1)}T00:00:00Z`); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
const PERMS = ["reports.view", "payments.view", "payments.write", "invoices.view", "invoices.write", "expenses.write", "expenses.approve", "contracts.view", "contracts.write", "invoices.delete", "accounting.view", "accounting.write", "accounting.approve", "accounting.settings"];
const holder = { ...userOf(U), permissions: PERMS, ownerScopeId: null } as any;

async function drain(env: LegacyEnv) {
  await env.recognizer.runAccount(U);
  for (let i = 0; i < 12; i++) {
    const r = await env.worker.runAccount(U);
    if (!r || r.posted + r.skipped + r.failed + r.retry === 0) break;
  }
}

describe("fv2 accountant review 30 Nov 2026: banks in/out, trust lines, landlord expenses, aging names, recent accounts", { skip: fv2DbSkip }, () => {
  let env: LegacyEnv;
  let s: Seed;
  let svc: Fv2ScreensService;
  let home: FinanceHomeService;
  let mj: ManualJournalsService;
  let jq: JournalQueryService;
  let acc: Record<string, number>;
  let contractId: number;
  let contractId2: number;

  const post = async (lines: any[], memo: string) => {
    const d = await mj.create(U, holder, { entryDate: today, memo, lines });
    await mj.submit(U, holder, d.id);
    return (await mj.approve(U, holder, d.id)) as any;
  };

  before(async () => {
    env = await legacyEnv("wired");
    s = await seedAccount(env, U);
    await enableV2(env, U, "manager");
    const legacy = legacyAccountingFor(drizzle(env.t.pool, { schema }));
    const recon = new ReconciliationService(env.t.pool as any, legacy);
    jq = new JournalQueryService(env.t.pool as any, env.engine);
    svc = new Fv2ScreensService(env.t.pool as any, new ControlChecksService(env.t.pool as any, recon), jq, undefined, legacy);
    const aging = new ArAgingService(env.t.pool as any);
    home = new FinanceHomeService(env.t.pool as any, aging, new BankAccountsService(env.t.pool as any), new AcctReportsService(env.t.pool as any));
    const periods = new PeriodsService(env.t.pool);
    mj = new ManualJournalsService(env.t.pool, new JournalRepository(periods), periods);
    acc = Object.fromEntries((await env.q(`select code, id from accounts where user_id = $1`, [U])).map((r: any) => [r.code, r.id]));

    const c: any = await env.contracts.create(holder, {
      unitIds: [s.unitA1], tenantId: s.tenant, tenantName: "Synthetic Named Tenant",
      startDate: firstOf(-1), endDate: lastOf(10), monthlyRent: "3000", paymentFrequency: "monthly", vatEnabled: false,
    });
    contractId = c.id;
    const c2: any = await env.contracts.create(holder, {
      unitIds: [s.unitA2], tenantId: s.tenant, tenantName: "Second Named Tenant",
      startDate: firstOf(-1), endDate: lastOf(10), monthlyRent: "2000", paymentFrequency: "monthly", vatEnabled: false,
    });
    contractId2 = c2.id;
    await drain(env);

    // An office expense of 1,150 posted and reversed this month, then the 115 that stuck.
    const wrong = await post([{ accountId: acc["5190"], debit: "1150.00", credit: "0" }, { accountId: acc["1113"], debit: "0", credit: "1150.00" }], "Synthetic maintenance (wrong)");
    await jq.reverse(U, holder, wrong.postedEntryId, { date: today, reason: "posted in error" });
    await post([{ accountId: acc["5190"], debit: "115.00", credit: "0" }, { accountId: acc["1113"], debit: "0", credit: "115.00" }], "Synthetic maintenance");
  });

  after(async () => { await env?.t.drop(); });

  it("banks card: in / out leave out the reversed entry and its reversal; the balance still moves by the 115 that stuck", async () => {
    const b: any = await svc.banks(U);
    const office = b.cards.find((c: any) => c.glCode === "1113");
    assert.ok(office, "office bank card");
    assert.equal(office.inMonth, "0.00", "the reversal's 1,150 debit is not money in");
    assert.equal(office.outMonth, "115.00", "only the expense that stuck is money out");
    const [g] = await env.q(`select coalesce(sum(l.debit - l.credit),0)::text as v from journal_lines l where l.user_id = $1 and l.account_id = $2`, [U, acc["1113"]]);
    assert.equal(toHalalas(office.balance), toHalalas(g.v));
  });

  it("trust card: landlords due + deposits + unpaid landlord bills − transit + office money + opening = what trust should hold", async () => {
    const b: any = await svc.banks(U);
    assert.equal(b.trust.applicable, true);
    const parts = toHalalas(b.trust.landlordsDue) + toHalalas(b.trust.deposits) + toHalalas(b.trust.unpaidBills) - toHalalas(b.trust.transit)
      + toHalalas(b.trust.officeInTrust) + toHalalas(b.trust.opening) + toHalalas(b.trust.tenantCredits);
    assert.equal(parts, toHalalas(b.trust.expected));
    assert.equal(toHalalas(b.trust.trustBalance) - toHalalas(b.trust.expected), toHalalas(b.trust.difference));
  });

  it("landlord page: a reversed landlord expense nets out of the month's expenses (counted under the reversed entry's rule)", async () => {
    // A landlord expense (E18 on his 2121) and its reversal, as the expense screens post them; read through the page.
    const c = await (env.t.pool as any).connect();
    try {
      await c.query("begin");
      const q1 = async (sql: string, p: unknown[]) => (await c.query(sql, p)).rows;
      const [e] = await q1(
        `insert into journal_entries (user_id, entry_no, entry_date, original_date, period_id, origin, source_type, source_id, event, memo, status, total, payload)
         select $1, 'SPEC-E18', $2::date, $2::date, p.id, 'auto', 'expense', 990001, 'posted', 'Synthetic landlord repair', 'posted', 300, '{"rule":"E18"}'::jsonb
           from fiscal_periods p where p.user_id = $1 and $2::date between p.starts_on and p.ends_on returning id, period_id`, [U, today]);
      const lp = acc["2121"], bank = acc["1114"] ?? acc["1113"];
      await q1(`insert into journal_lines (user_id, entry_id, line_no, entry_date, account_id, debit, credit, owner_id) values
                 ($1, $2, 1, $3::date, $4, 300, 0, $6), ($1, $2, 2, $3::date, $5, 0, 300, null)`, [U, e.id, today, lp, bank, s.agent]);
      const [r] = await q1(
        `insert into journal_entries (user_id, entry_no, entry_date, original_date, period_id, origin, source_type, source_id, event, memo, status, total, payload, reversal_of)
         values ($1, 'SPEC-E18-R', $2::date, $2::date, $3, 'reversal', 'expense', 990001, 'reversed', 'Reversal', 'posted', 300, '{}'::jsonb, $4) returning id`,
        [U, today, e.period_id, e.id]);
      await q1(`insert into journal_lines (user_id, entry_id, line_no, entry_date, account_id, debit, credit, owner_id) values
                 ($1, $2, 1, $3::date, $4, 0, 300, $6), ($1, $2, 2, $3::date, $5, 300, 0, null)`, [U, r.id, today, lp, bank, s.agent]);
      await c.query("commit");
    } catch (err) { await c.query("rollback"); throw err; } finally { c.release(); }
    const p = await svc.landlord(U, s.agent);
    assert.equal(p.month.expenses, "0.00", "the 300 and its reversal net to zero");
  });

  it("AR aging: a contract whose tenant is only a name is listed under that name, not «—»", async () => {
    await env.q(`update contracts set tenant_id = null where id = $1`, [contractId]);
    const aging = new ArAgingService(env.t.pool as any);
    const r: any = await aging.arAging(U, { asOf: lastOf(0) });
    const row = r.rows.find((x: any) => x.tenantId == null && x.items.some((it: any) => it.contractId === contractId));
    assert.ok(row, JSON.stringify(r.rows.map((x: any) => [x.tenantId, x.tenantName])));
    assert.equal(row.tenantName, "Synthetic Named Tenant");
  });

  it("AR aging (3 Dec 2026, note 2): two contracts whose tenant is only a name are two rows, each under its own name", async () => {
    await env.q(`update contracts set tenant_id = null where id = any($1::int[])`, [[contractId, contractId2]]);
    const aging = new ArAgingService(env.t.pool as any);
    const r: any = await aging.arAging(U, { asOf: lastOf(0) });
    const names = r.rows.filter((x: any) => x.tenantId == null).map((x: any) => x.tenantName).sort();
    assert.deepEqual(names, ["Second Named Tenant", "Synthetic Named Tenant"]);
  });

  it("trust-available (3 Dec 2026, note 1): forBills is the landlord's money in trust held for his bills — never the tenants' deposits", async () => {
    const { trustAvailability } = await import("../trust-guard");
    const a: any = await trustAvailability(env.t.pool as any, U, s.agent);
    if (!a.landlord) return; // R16 does not apply to this seed (no trust account): nothing to hold
    assert.ok(toHalalas(a.landlord.forBills) <= toHalalas(a.landlord.inTrust) - toHalalas(a.landlord.deposits) + 1, JSON.stringify(a.landlord));
    assert.ok(toHalalas(a.landlord.forBills) >= 0);
  });

  it("home (3 Dec 2026, note 4): the reconcile counter counts uploaded statement lines only — none uploaded, none to reconcile", async () => {
    const h: any = await home.home(U, { lang: "ar" });
    assert.equal(h.unreconciled.total, 0);
  });

  it("home: recent movements name the account each entry moved", async () => {
    const h: any = await home.home(U, { lang: "ar" });
    const moved = h.recent.find((x: any) => x.memo === "Synthetic maintenance");
    assert.ok(moved, JSON.stringify(h.recent.map((x: any) => x.memo)));
    assert.equal(moved.accounts.length, 1);
    const [b] = await env.q(`select id, name_ar from bank_accounts where user_id = $1 and gl_account_id = $2`, [U, acc["1113"]]);
    assert.deepEqual([moved.accounts[0].id, moved.accounts[0].name], [Number(b.id), b.name_ar]);
  });
});
