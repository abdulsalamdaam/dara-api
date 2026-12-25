import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fv2DbSkip, withDb, type TestDb } from "../__tests__/with-db";
import { withTx } from "../db";
import { toHalalas } from "../money";
import { riyadhToday } from "../dates";
import { PeriodsService } from "../periods.service";
import { ChartService } from "../chart.service";
import { JournalRepository, type LineInput } from "../journal.repository";
import { CoreReportsService } from "./core-reports.service";
import { AgencyReportsService } from "./agency-reports.service";

/**
 * The agency reports R1–R4 (accountant phase 2/3, report pages 7–8) on a
 * synthetic office modelled on the report's test account: landlord One
 * (5%, 9,000 collected into trust in November, 800 expense, 7,000 paid out,
 * a 3,000 deposit held) and a VAT-registered landlord Two (October rent
 * already run: COM-000001 300, transferred to the office). Every total is
 * checked by hand AND against the ledger: R1 Σ due = 2121, R2 trust = 1114
 * and its parts, R3 issued = 4210 for the year, R4 buckets = open remaining.
 * All data is synthetic.
 */
const U = 7601; // the office (المكاتب العقارية)
const A = 7602; // an عقاري account

describe("finance v2 agency reports R1–R4 (real Postgres)", { skip: fv2DbSkip }, () => {
  let t: TestDb;
  let repo: JournalRepository;
  let svc: AgencyReportsService;
  let core: CoreReportsService;
  let acc: Record<string, number> = {};
  let nSrc = 0;
  const ids: Record<string, number> = {};
  const q = (sql: string, p: unknown[] = []) => t.pool.query(sql, p);
  const one = async (sql: string, p: unknown[]) => Number((await q(sql, p)).rows[0].id);
  type X = Partial<LineInput>;
  const L = (code: string, side: "dr" | "cr", amt: string, x: X = {}): LineInput =>
    ({ accountId: acc[code], [side === "dr" ? "debit" : "credit"]: toHalalas(amt), ...x });
  const post = (date: string, rule: string, lines: LineInput[], src: { type?: string; id?: number } = {}, origin: "auto" | "manual" | "opening" = "auto") =>
    withTx(t.pool, (c) => repo.post(c, {
      userId: U, entryDate: date, origin, sourceType: src.type ?? "test", sourceId: src.id ?? ++nSrc, event: "posted", lines, payload: { rule },
    }));

  before(async () => {
    t = await withDb({ legacy: "full" });
    repo = new JournalRepository(new PeriodsService(t.pool));
    svc = new AgencyReportsService(t.pool);
    core = new CoreReportsService(t.pool);
    const chart = new ChartService(t.pool);
    for (const [u, plan] of [[U, "professional"], [A, "basic"]] as const) {
      await q(`insert into users (id, email, password_hash, name, user_type, package_plan) values ($1, $2, 'x', 'Synthetic Office', 'company', $3)`,
        [u, `fv2-agency-${u}@example.test`, plan]);
      await q(`insert into finance_settings (account_user_id, finance_v2_enabled, accounting_mode, ledger_started_at, commission_basis, agency_collections_to_trust)
               values ($1, true, 'manager', now(), 'collected', true)`, [u]);
      await withTx(t.pool, (c) => chart.seedChart(c, u));
    }
    await q(`insert into finance_commission_settings (account_user_id, collected_from) values ($1, '2026-10-01')`, [U]);
    acc = Object.fromEntries((await q(`select code, id from accounts where user_id = $1`, [U])).rows.map((r: any) => [r.code, r.id]));
    ids.opBank = await one(`insert into bank_accounts (user_id, kind, name_ar, is_trust, is_default, gl_account_id) values ($1, 'bank', 'Operating', false, true, $2) returning id`, [U, acc["1113"]]);
    ids.trust = await one(`insert into bank_accounts (user_id, kind, name_ar, is_trust, is_default, gl_account_id) values ($1, 'bank', 'Trust', true, false, $2) returning id`, [U, acc["1114"]]);

    ids.H = await one(`insert into owners (user_id, name, is_account_holder) values ($1, 'Office Holder', true) returning id`, [U]);
    ids.O1 = await one(`insert into owners (user_id, name) values ($1, 'Landlord One') returning id`, [U]);
    ids.O2 = await one(`insert into owners (user_id, name, tax_number) values ($1, 'Landlord Two', '300000000000003') returning id`, [U]);
    ids.P1 = await one(`insert into properties (user_id, name, owner_id, management_fee_percent) values ($1, 'Building One', $2, 5) returning id`, [U, ids.O1]);
    ids.P2 = await one(`insert into properties (user_id, name, owner_id, management_fee_percent) values ($1, 'Mall Two', $2, 5) returning id`, [U, ids.O2]);
    const unit = (p: number, n: string) => one(`insert into units (property_id, unit_number) values ($1, $2) returning id`, [p, n]);
    ids.U101 = await unit(ids.P1, "101"); ids.U102 = await unit(ids.P1, "102"); ids.S1 = await unit(ids.P2, "S1");
    for (const n of ["T1", "T2", "T3"]) ids[n] = await one(`insert into tenants (user_id, name) values ($1, $2) returning id`, [U, `Tenant ${n}`]);
    const contract = async (key: string, tenant: string, unitKey: string) => {
      ids[key] = await one(
        `insert into contracts (user_id, contract_number, tenant_id, tenant_name, start_date, end_date, monthly_rent, status)
         values ($1, $2, $3, $4, '2026-10-01', '2027-09-30', 3000, 'active') returning id`, [U, `EQ-${key}`, ids[tenant], `Tenant ${tenant}`]);
      await q(`insert into contract_units (contract_id, unit_id) values ($1, $2)`, [ids[key], ids[unitKey]]);
    };
    await contract("C1", "T1", "U101");
    await contract("C2", "T2", "U102");
    await contract("C3", "T3", "S1");

    const d = (c: string, tenant: string, prop: string, owner: string): X => ({ contractId: ids[c], tenantId: ids[tenant], propertyId: ids[prop], ownerId: ids[owner] });
    const c1 = d("C1", "T1", "P1", "O1"), c2 = d("C2", "T2", "P1", "O1"), c3 = d("C3", "T3", "P2", "O2");

    // Landlord Two, October: 6,000 collected into trust, the October run issued COM-000001 (300), transferred to the office.
    await post("2026-10-05", "E03", [L("1114", "dr", "6000.00", c3), L("1122", "cr", "6000.00", c3), L("2122", "dr", "6000.00", c3), L("2121", "cr", "6000.00", c3)]);
    ids.COM = await one(`insert into simple_invoices (user_id, number, type, kind, status, client, subtotal, total, issue_date)
                         values ($1, 'COM-000001', 'invoice', 'commission', 'confirmed', $2::jsonb, 300, 300, '2026-10-31') returning id`,
      [U, JSON.stringify({ kind: "landlord", ownerId: ids.O2 })]);
    await post("2026-10-31", "E15", [L("2121", "dr", "300.00", { ownerId: ids.O2, propertyId: ids.P2 }), L("4210", "cr", "300.00", { ownerId: ids.O2, propertyId: ids.P2, vatCategory: "O" })],
      { type: "simple_invoice", id: ids.COM });
    ids.RUN = await one(
      `insert into finance_commission_runs (user_id, owner_id, month, document_id, collected, base, net, vat, total, vat_registered, detail, origin)
       values ($1, $2, '2026-10-01', $3, 6000, 6000, 300, 0, 300, false, $4::jsonb, 'manual') returning id`,
      [U, ids.O2, ids.COM, JSON.stringify([{ propertyId: ids.P2, propertyName: "Mall Two", collected: "6000.00", base: "6000.00", pct: "5.00", source: "property", commission: "300.00", deferred: null }])]);
    const [octLine] = (await q(
      `select l.id, l.entry_id from journal_lines l join accounts a on a.id = l.account_id where l.user_id = $1 and a.code = '2121' and l.contract_id = $2`, [U, ids.C3])).rows;
    await q(`insert into finance_commission_run_items (run_id, user_id, line_id, entry_id, property_id, gross, base) values ($1, $2, $3, $4, $5, 6000, 6000)`,
      [ids.RUN, U, octLine.id, octLine.entry_id, ids.P2]);
    ids.TR = await one(`insert into finance_commission_transfers (user_id, number, transfer_date, amount, from_bank_account_id, to_bank_account_id)
                        values ($1, 'CT-000001', '2026-11-02', 300, $2, $3) returning id`, [U, ids.trust, ids.opBank]);
    await post("2026-11-02", "E15T", [L("1113", "dr", "300.00"), L("1114", "cr", "300.00")], { type: "commission_transfer", id: ids.TR });

    // Landlord One, November: 9,000 collected into trust, an 800 expense paid from trust, 7,000 paid out; a 3,000 deposit held.
    await post("2026-11-03", "E03", [L("1114", "dr", "9000.00", c1), L("1122", "cr", "9000.00", c1), L("2122", "dr", "9000.00", c1), L("2121", "cr", "9000.00", c1)]);
    await post("2026-11-10", "E18", [L("2121", "dr", "800.00", { ownerId: ids.O1, propertyId: ids.P1 }), L("1114", "cr", "800.00", { ownerId: ids.O1, propertyId: ids.P1 })]);
    await post("2026-11-20", "E19", [L("2121", "dr", "7000.00", { ownerId: ids.O1 }), L("1114", "cr", "7000.00", { ownerId: ids.O1 })]);
    await post("2026-11-01", "E09", [L("1114", "dr", "3000.00", c2), L("2141", "cr", "3000.00", c2)]);

    // The payment schedule (R4), as of 25 Nov 2026.
    const pay = async (c: string, amount: string, due: string, opts: { vat?: boolean; status?: string; description?: string | null } = {}) => one(
      `insert into payments (user_id, contract_id, amount, due_date, status, description, vat_enabled) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [U, ids[c], amount, due, opts.status ?? "pending", opts.description ?? null, opts.vat ?? false]);
    ids.p34500 = await pay("C3", "34500.00", "2026-11-01", { vat: true });               // overdue 24 days, 30,000 + VAT
    ids.p9000 = await pay("C2", "9000.00", "2026-11-02", { status: "partially_paid" });  // 3,000 collected → 6,000 left, overdue
    await q(`insert into payment_collections (user_id, payment_id, amount, collected_date) values ($1, $2, 3000, '2026-11-02')`,
      [U, ids.p9000]);
    await pay("C1", "3000.00", "2026-12-01");                                           // 0–30
    await pay("C1", "3000.00", "2027-01-01");                                           // 31–60
    await pay("C1", "3000.00", "2027-02-01");                                           // 61–90
    await pay("C1", "3000.00", "2027-06-01");                                           // beyond 90
    await pay("C1", "3000.00", "2026-10-01", { status: "paid" });                       // paid: not open
    await pay("C2", "3000.00", "2026-11-01", { description: "تأمين (وديعة)" });          // the deposit: not rent
  });
  after(async () => { await t?.drop(); });

  /** closing credit − debit of an account on the trial balance at `to`. */
  const tbCredit = async (to: string, code: string) => {
    const tb: any = await core.trialBalance(U, { from: "2026-01-01", to });
    const r = tb.rows.find((x: any) => x.code === code);
    return r ? toHalalas(r.closingCredit) - toHalalas(r.closingDebit) : 0;
  };

  describe("R1 landlord dues", () => {
    it("per landlord: collected − expenses − commission − paid = due; expected commission; available = due − expected", async () => {
      const r: any = await svc.landlordDues(U, { asOf: "2026-11-25", lang: "en" });
      assert.equal(r.applicable, true);
      const one = r.rows.find((x: any) => x.ownerId === ids.O1);
      assert.deepEqual(
        [one.opening, one.collected, one.expenses, one.commissions, one.paid, one.other, one.due, one.expectedCommission, one.available],
        ["0.00", "9000.00", "800.00", "0.00", "7000.00", "0.00", "1200.00", "450.00", "750.00"]);
      assert.deepEqual(one.properties.map((p: any) => p.name), ["Building One"]);
      const two = r.rows.find((x: any) => x.ownerId === ids.O2);
      assert.deepEqual([two.collected, two.commissions, two.due, two.expectedCommission, two.available], ["6000.00", "300.00", "5700.00", "0.00", "5700.00"]);
      assert.equal(r.rows.some((x: any) => x.ownerId === ids.H), false, "the account holder is principal: no dues");
      assert.deepEqual([r.totals.due, r.totals.expectedCommission, r.totals.available], ["6900.00", "450.00", "6450.00"]);
    });

    it("the total due equals the 2121 balance (trial balance), with the difference 0", async () => {
      const r: any = await svc.landlordDues(U, { asOf: "2026-11-25" });
      assert.equal(toHalalas(r.totals.due), await tbCredit("2026-11-25", "2121"));
      assert.deepEqual(r.check, { ledger: "6900.00", total: "6900.00", difference: "0.00", balanced: true });
    });

    it("as of an earlier date, by landlord and only with dues; the monthly detail opens where the previous month closed", async () => {
      const oct: any = await svc.landlordDues(U, { asOf: "2026-10-31" });
      assert.equal(oct.check.ledger, "5700.00");
      assert.equal(oct.check.balanced, true);
      const only: any = await svc.landlordDues(U, { asOf: "2026-10-31", onlyDue: "1" });
      assert.deepEqual(only.rows.map((x: any) => x.ownerId), [ids.O2], "landlord One had nothing due on 31 Oct");
      const m: any = await svc.landlordDues(U, { asOf: "2026-11-25", ownerId: ids.O2, monthly: "1" });
      const months = m.rows[0].months;
      const o = months.find((x: any) => x.month === "2026-10"), n = months.find((x: any) => x.month === "2026-11");
      assert.deepEqual([o.opening, o.collected, o.commissions, o.closing], ["0.00", "6000.00", "300.00", "5700.00"]);
      assert.deepEqual([n.opening, n.closing], ["5700.00", "5700.00"]);
      assert.equal(m.check.ledger, "5700.00");
    });

    it("a property filter ties to 2121 on that property's lines", async () => {
      const r: any = await svc.landlordDues(U, { asOf: "2026-11-25", propertyId: ids.P1 });
      assert.equal(r.check.balanced, true);
      // The payout carries no property: on the property's lines the landlord's figure is 9,000 − 800.
      assert.equal(r.check.ledger, "8200.00");
    });

    it("an عقاري plan gets the plan-upgrade 403", async () => {
      await assert.rejects(svc.landlordDues(A, {}), (e: any) => e.getStatus?.() === 403 && e.getResponse().code === "PLAN_UPGRADE_REQUIRED");
    });
  });

  describe("R2 trust breakdown", () => {
    it("1114 = landlord dues (2121) + tenant deposits (2141) + office money in trust; difference 0, covered", async () => {
      const r: any = await svc.trustBreakdown(U, { asOf: "2026-11-25", lang: "en" });
      assert.equal(r.applicable, true);
      assert.equal(toHalalas(r.trustBalance), -(await tbCredit("2026-11-25", "1114")));
      assert.equal(r.trustBalance, "9900.00");
      assert.deepEqual(r.parts, { landlordDues: "6900.00", deposits: "3000.00", transit: "0.00", unpaidBills: "0.00", tenantCredits: "0.00", officeInTrust: "0.00", opening: "0.00", required: "9900.00" });
      assert.equal(toHalalas(r.parts.landlordDues), await tbCredit("2026-11-25", "2121"));
      assert.equal(toHalalas(r.parts.deposits), await tbCredit("2026-11-25", "2141"));
      assert.deepEqual([r.difference, r.status, r.check.balanced], ["0.00", "covered", true]);
      assert.deepEqual(r.counts, { landlords: 2, contracts: 1 });
      const rows = r.rows.map((x: any) => [x.type, x.party, x.account, x.amount]);
      assert.deepEqual(rows, [
        ["landlord_due", "Landlord Two", "2121", "5700.00"],
        ["landlord_due", "Landlord One", "2121", "1200.00"],
        ["deposit", "Tenant T2", "2141", "3000.00"],
      ]);
      assert.equal(r.rows.find((x: any) => x.type === "deposit").contractNumber, "EQ-C2");
      assert.equal(r.rows.reduce((s: number, x: any) => s + toHalalas(x.amount), 0), toHalalas(r.parts.required));
    });

    it("before the commission transfer the office's 300 is held in trust and still ties", async () => {
      const r: any = await svc.trustBreakdown(U, { asOf: "2026-11-01" });
      // 6,000 − 0 transferred; 2121 = 5,700 + the office's commission 300 still in trust; Nov money not in yet.
      assert.deepEqual([r.trustBalance, r.parts.landlordDues, r.parts.officeInTrust, r.parts.deposits, r.difference], ["9000.00", "5700.00", "300.00", "3000.00", "0.00"]);
      assert.equal(r.rows.find((x: any) => x.type === "office").amount, "300.00");
    });

    it("the trust-account filter picks one account's balance; an operating account is refused", async () => {
      const r: any = await svc.trustBreakdown(U, { asOf: "2026-11-25", bankAccountId: ids.trust });
      assert.equal(r.selectedBalance, "9900.00");
      await assert.rejects(svc.trustBreakdown(U, { bankAccountId: ids.opBank }), (e: any) => e.getResponse().error === "NOT_A_TRUST_ACCOUNT");
    });
  });

  describe("R3 commissions", () => {
    it("issued from 4210 with the run's base and rate, transferred from trust; expected from the run's plan", async () => {
      const r: any = await svc.commissions(U, { year: 2026, lang: "en" });
      const issued = r.rows.find((x: any) => x.status !== "expected" && x.ownerId === ids.O2 && x.month === "2026-10");
      assert.deepEqual([issued.propertyName, issued.collectedBase, issued.pct, issued.commission, issued.vat, issued.status, issued.transferred],
        ["Mall Two", "6000.00", "5.00", "300.00", "0.00", "transferred", "300.00"]);
      assert.deepEqual(issued.documents.map((x: any) => x.number), ["COM-000001"]);
      const exp = r.rows.find((x: any) => x.status === "expected");
      assert.deepEqual([exp.month, exp.ownerId, exp.propertyName, exp.collectedBase, exp.pct, exp.commission, exp.vat],
        ["2026-11", ids.O1, "Building One", "9000.00", "5.00", "450.00", null]);
      assert.deepEqual([r.cards.issued, r.cards.expected, r.cards.expectedMonth, r.cards.transferred, r.cards.averageRate], ["300.00", "450.00", "2026-11", "300.00", "5.00"]);
      if (riyadhToday().startsWith("2026-11")) {
        const none = r.rows.find((x: any) => x.status === "no_collection");
        assert.deepEqual([none.ownerId, none.propertyName, none.commission, none.pct], [ids.O2, "Mall Two", "0.00", "5.00"]);
      }
    });

    it("issued for the year equals the 4210 balance for the period", async () => {
      const r: any = await svc.commissions(U, { year: 2026 });
      assert.equal(toHalalas(r.check.ledger), await tbCredit("2026-12-31", "4210"));
      assert.deepEqual(r.check, { ledger: "300.00", issued: "300.00", difference: "0.00", balanced: true });
      const other: any = await svc.commissions(U, { year: 2025 });
      assert.deepEqual([other.check.ledger, other.rows.filter((x: any) => x.status !== "expected").length], ["0.00", 0]);
    });

    it("status and landlord filters narrow the rows, not the check", async () => {
      const r: any = await svc.commissions(U, { year: 2026, status: "expected" });
      assert.deepEqual(r.rows.map((x: any) => x.status), ["expected"]);
      assert.equal(r.check.issued, "300.00");
      const one: any = await svc.commissions(U, { year: 2026, ownerId: ids.O1 });
      assert.equal(one.check.ledger, "0.00");
      assert.equal(one.rows.every((x: any) => x.ownerId === ids.O1), true);
    });

    it("an عقاري plan gets the plan-upgrade 403 (R2 and R3 too)", async () => {
      await assert.rejects(svc.commissions(A, {}), (e: any) => e.getStatus?.() === 403);
      await assert.rejects(svc.trustBreakdown(A, {}), (e: any) => e.getStatus?.() === 403);
    });
  });

  describe("R4 expected collections", () => {
    it("buckets the open installments: overdue / 0–30 / 31–60 / 61–90, with commission and landlord net", async () => {
      const r: any = await svc.expectedCollections(U, { asOf: "2026-11-25", lang: "en" });
      assert.equal(r.showCommission, true);
      assert.deepEqual(r.buckets.map((b: any) => [b.key, b.amount, b.count, b.commission, b.landlordNet]), [
        ["overdue", "40500.00", 2, "1800.00", "38700.00"],
        ["d0_30", "3000.00", 1, "150.00", "2850.00"],
        ["d31_60", "3000.00", 1, "150.00", "2850.00"],
        ["d61_90", "3000.00", 1, "150.00", "2850.00"],
      ]);
      assert.deepEqual([r.totals.amount, r.totals.count, r.totals.commission], ["49500.00", 5, "2250.00"]);
      assert.deepEqual([r.later.amount, r.later.count], ["3000.00", 1]);
      const first = r.rows[0];
      assert.deepEqual([first.dueDate, first.daysLate, first.status, first.contractNumber, first.ownerName, first.amount],
        ["2026-11-01", 24, "overdue", "EQ-C3", "Landlord Two", "34500.00"]);
      assert.deepEqual([r.rows[1].amount, r.rows[1].collected, r.rows[1].installment], ["6000.00", "3000.00", "9000.00"]);
    });

    it("the buckets add up to the open remaining of the schedule", async () => {
      const r: any = await svc.expectedCollections(U, { asOf: "2026-11-25" });
      assert.deepEqual(r.check, { openRemaining: "52500.00", buckets: "52500.00", difference: "0.00", balanced: true });
    });

    it("filters by landlord; an عقاري plan sees amounts only", async () => {
      const r: any = await svc.expectedCollections(U, { asOf: "2026-11-25", ownerId: ids.O2 });
      assert.deepEqual([r.totals.amount, r.totals.count], ["34500.00", 1]);
      const aq: any = await svc.expectedCollections(A, {});
      assert.equal(aq.showCommission, false);
      assert.equal(aq.totals.commission, null);
    });
  });
});
