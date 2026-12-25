import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fv2DbSkip } from "../__tests__/with-db";
import { enableV2, legacyEnv, seedAccount, userOf, type LegacyEnv } from "../__tests__/legacy-env";
import { riyadhToday } from "../dates";
import { ArAgingService } from "../reports/aging.service";
import { AcctReportsService } from "../reports/acct-reports.service";
import { BankAccountsService } from "../tier1/bank-accounts.service";
import { clientMoneyPosition } from "../client-money";
import { FinanceHomeService } from "./home.service";

/**
 * GET /finance/v2/home (accountant phase 2, screens 01 / 09), synthetic data only. The trust card must tie to the
 * ledger: balance = 1114, landlords due = 2121, deposits = 2141 (both credit balances), difference = balance − what
 * R16 expects; "available" = 2121 − the expected commission; overdue and the next 30 days come from the AR aging.
 */
const today = riyadhToday();
const firstOf = (n: number) => { const [y, m] = today.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
const lastOf = (n: number) => { const d = new Date(`${firstOf(n + 1)}T00:00:00Z`); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
const PERMS = ["reports.view", "payments.view", "payments.write", "invoices.view", "invoices.write", "expenses.write", "expenses.approve", "contracts.view", "contracts.write", "accounting.view", "accounting.write", "accounting.approve"];
const userFor = (id: number) => ({ ...userOf(id), permissions: PERMS });

async function drain(env: LegacyEnv, u: number) {
  await env.recognizer.runAccount(u);
  for (let i = 0; i < 12; i++) { const r = await env.worker.runAccount(u); if (!r || r.posted + r.skipped + r.failed + r.retry === 0) break; }
}

describe("fv2 accounting home (real Postgres)", { skip: fv2DbSkip }, () => {
  let env: LegacyEnv;
  let home: FinanceHomeService;
  const gl = async (u: number, code: string) => (await env.q(
    `select coalesce(sum(l.debit - l.credit), 0)::text as b from journal_lines l join accounts a on a.id = l.account_id where l.user_id = $1 and a.code = $2`, [u, code]))[0].b as string;
  const neg = (s: string) => (s.startsWith("-") ? s.slice(1) : s === "0.00" ? "0.00" : `-${s}`);
  const installments = async (contractId: number) =>
    (await env.q(`select id, to_char(due_date,'YYYY-MM-DD') as due from payments where contract_id = $1 and deleted_at is null and description is distinct from 'تأمين (وديعة)' order by due_date`, [contractId]));

  before(async () => {
    env = await legacyEnv("wired");
    const pool = env.t.pool as any;
    home = new FinanceHomeService(pool, new ArAgingService(pool), new BankAccountsService(pool), new AcctReportsService(pool));
  });
  after(async () => { await env?.t.drop(); });

  it("office: the trust card ties to 1114 / 2121 / 2141, available = 2121 − expected commission, overdue from the aging", async () => {
    const U = 7101; const user = userFor(U);
    const s = await seedAccount(env, U); await enableV2(env, U, "manager");
    const c: any = await env.contracts.create(user, {
      unitIds: [s.unitA1], tenantId: s.tenant, tenantName: "Synthetic Tenant", startDate: firstOf(-1), endDate: lastOf(10),
      monthlyRent: "1000", paymentFrequency: "monthly", vatEnabled: false,
      depositAmount: "2000", depositStatus: "collected", depositMethod: "bank_transfer", depositDueDate: today,
    });
    const inst = await installments(c.id);
    const thisMonth = inst.find((i: any) => i.due === firstOf(0));
    assert.ok(thisMonth, JSON.stringify(inst));
    await env.payments.addCollection(user, String(thisMonth.id), { amount: "1000", collectedDate: today, method: "bank_transfer" });
    await drain(env, U);

    const r: any = await home.home(U, {});
    assert.equal(r.variant, "office");
    // The trust card is the ledger.
    assert.equal(r.trust.balance, await gl(U, "1114"));
    assert.equal(r.trust.landlordsDue, neg(await gl(U, "2121")));
    assert.equal(r.trust.deposits, neg(await gl(U, "2141")));
    assert.equal(r.trust.deposits, "2000.00");
    assert.ok(Number(r.trust.landlordsDue) > 0, `the collected rent is owed to the landlord: ${JSON.stringify(r.trust)}`);
    assert.equal(r.trust.balance, "3000.00", "deposit + rent, both into trust");
    const pos = await clientMoneyPosition(env.t.pool as any, U, today);
    assert.equal(r.trust.expected, (pos.expected / 100).toFixed(2));
    assert.equal(Number(r.trust.difference), Number(r.trust.balance) - Number(r.trust.expected));
    assert.equal(r.trust.covered, Number(r.trust.difference) >= 0);
    assert.equal(r.trust.covered, true, JSON.stringify(r.trust));
    // Available to pay the landlords: 2121 less what the next commission run will take.
    assert.equal(r.available.landlordsDue, r.trust.landlordsDue);
    assert.equal(Number(r.available.available), Number(r.available.landlordsDue) - Number(r.available.expectedCommission));
    // Last month's installment is overdue, this month's is paid.
    assert.equal(r.overdue.amount, "1000.00");
    assert.equal(r.overdue.tenants, 1);
    assert.equal(r.overdue.oldest.dueDate, firstOf(-1));
    assert.ok(r.overdue.oldestDays > 0);
    // Next month's installment is ahead (inside 30 days unless today is the 1st of a 31-day month).
    const next = inst.find((i: any) => i.due === firstOf(1));
    const days = (Date.parse(`${firstOf(1)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
    if (next && days <= 30) {
      assert.equal(r.expected30.next.dueDate, firstOf(1));
      assert.equal(r.expected30.amount, "1000.00");
    }
    // Sidebar badges and the to-do list come from the same figures.
    assert.equal(r.badges.landlords, r.available.landlordsDue);
    assert.equal(r.badges.tenants, r.overdue.amount);
    assert.ok(r.todo.some((t: any) => t.key === "overdue" && t.amount === "1000.00"));
    // Recent movements: the deposit and the rent, both into trust.
    assert.ok(r.recent.length >= 2, JSON.stringify(r.recent));
    assert.ok(r.recent.every((x: any) => x.account === "trust"), JSON.stringify(r.recent));
    // The cash card: the trust account's balance is the trust card's.
    assert.equal(r.cash.trust, r.trust.balance);
    assert.equal(r.aqari, null);
  });

  it("عقاري (Owner mode): the month on the cash basis by property; no trust card", async () => {
    const U = 7102; const user = userFor(U);
    const s = await seedAccount(env, U); await enableV2(env, U, "owner");
    await env.q(`update finance_settings set rent_revenue_basis = 'cash' where account_user_id = $1`, [U]);
    const c: any = await env.contracts.create(user, {
      unitIds: [s.unitH1], tenantId: s.tenant, tenantName: "Synthetic Tenant", startDate: firstOf(0), endDate: lastOf(11),
      monthlyRent: "1500", paymentFrequency: "monthly", vatEnabled: false,
    });
    const [first] = await installments(c.id);
    await env.payments.addCollection(user, String(first.id), { amount: "1500", collectedDate: today, method: "bank_transfer" });
    await drain(env, U);
    await drain(env, U); // rent becomes revenue on the pass after its collection is posted

    const r: any = await home.home(U, {});
    assert.equal(r.variant, "aqari");
    assert.equal(r.trust, null);
    assert.equal(r.available, null);
    assert.equal(r.aqari.collected, "1500.00");
    assert.equal(Number(r.aqari.net), Number(r.aqari.collected) - Number(r.aqari.expenses));
    const villa = r.aqari.properties.find((p: any) => p.propertyId === s.propH);
    assert.equal(villa?.collected, "1500.00", JSON.stringify(r.aqari.properties));
    assert.equal(r.aqari.occupancy.units, 3);
    assert.equal(r.aqari.occupancy.leased, 1);
    // The cash card's bank figure is the ledger's own-bank balance.
    assert.equal(r.cash.bank, await gl(U, "1113"));
    assert.equal(r.overdue.amount, "0.00");
  });
});
