import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { contractsTable } from "@dara/database";
import { fv2DbSkip, withDb, type TestDb } from "../modules/finance-v2/__tests__/with-db";
import { withTx } from "../modules/finance-v2/db";
import { toHalalas } from "../modules/finance-v2/money";
import { PeriodsService } from "../modules/finance-v2/periods.service";
import { ChartService } from "../modules/finance-v2/chart.service";
import { JournalRepository } from "../modules/finance-v2/journal.repository";
import { StatementsService } from "../modules/finance-v2/reports/statements.service";
import { tenantContractsWhere } from "./tenant-contracts";

/**
 * Accounting launch (Dec 2026): a tenant's statement and their contracts in the
 * app when the lease held only a name at first, and the one-time grant of the
 * accounting permission keys. Synthetic rows only.
 */
const U = 7601;
const OTHER = 7602;

describe("accounting launch (real Postgres)", { skip: fv2DbSkip }, () => {
  let t: TestDb;
  const q = async (sql: string, p: unknown[] = []) => (await t.pool.query(sql, p)).rows as any[];
  const id = async (sql: string, p: unknown[]) => Number((await q(sql, p))[0].id);
  const lease = (u: number, no: string, tenantId: number | null, phone: string | null) =>
    id(`insert into contracts (user_id, contract_number, tenant_id, tenant_name, tenant_phone, start_date, end_date, monthly_rent, payment_frequency)
        values ($1, $2, $3, 'Synthetic Tenant', $4, '2026-11-01', '2027-10-31', '1000', 'monthly') returning id`, [u, no, tenantId, phone]);

  before(async () => {
    t = await withDb({ legacy: "full" });
    for (const u of [U, OTHER]) {
      await q(`insert into users (id, email, password_hash, name, user_type) values ($1, $2, 'x', 'Synthetic Co', 'company')`, [u, `launch-${u}@example.test`]);
    }
  });
  after(async () => { await t?.drop(); });

  it("the tenant statement includes what was posted before the lease was linked to the tenant", async () => {
    await q(`insert into finance_settings (account_user_id, finance_v2_enabled, accounting_mode) values ($1, true, 'manager')`, [U]);
    await withTx(t.pool, (c) => new ChartService(t.pool).seedChart(c, U));
    const acc = Object.fromEntries((await q(`select code, id from accounts where user_id = $1`, [U])).map((r) => [r.code, r.id]));
    const repo = new JournalRepository(new PeriodsService(t.pool));
    let n = 0;
    const post = (date: string, contractId: number, tenantId: number | undefined, dr: string, cr: string, amt: string) =>
      withTx(t.pool, (c) => repo.post(c, {
        userId: U, entryDate: date, origin: "auto", sourceType: "test", sourceId: ++n, event: "posted", payload: {},
        lines: [{ accountId: acc[dr], debit: toHalalas(amt), contractId, tenantId }, { accountId: acc[cr], credit: toHalalas(amt), contractId, tenantId }],
      } as any));

    const named = await lease(U, "C-1", null, null);
    const stranger = await lease(U, "C-2", null, null);
    await post("2026-11-01", named, undefined, "1121", "4110", "1000.00");
    await post("2026-11-05", named, undefined, "1113", "1121", "400.00");
    await post("2026-11-07", stranger, undefined, "1121", "4110", "777.00"); // still name-only: nobody's statement
    const tenant = await id(`insert into tenants (user_id, name) values ($1, 'Synthetic Tenant') returning id`, [U]);
    await q(`update contracts set tenant_id = $2 where id = $1`, [named, tenant]);
    await post("2026-12-14", named, tenant, "1121", "4110", "1000.00");

    const r: any = await new StatementsService(t.pool).tenantLedger(U, { tenantId: String(tenant), from: "2026-11-01", to: "2026-12-31" });
    assert.deepEqual(r.lines.map((l: any) => [l.date, l.charge, l.credit, l.balance]), [
      ["2026-11-01", "1000.00", "0.00", "1000.00"],
      ["2026-11-05", "0.00", "400.00", "600.00"],
      ["2026-12-14", "1000.00", "0.00", "1600.00"],
    ]);
    const late: any = await new StatementsService(t.pool).tenantLedger(U, { tenantId: String(tenant), from: "2026-12-01", to: "2026-12-31" });
    assert.equal(late.opening, "600.00", "the opening balance counts them too");
    assert.equal(late.closing, r.closing);
  });

  it("the app shows a tenant every contract of theirs, linked or by phone, and nobody else's", async () => {
    const me = await id(`insert into tenants (user_id, name, phone) values ($1, 'A', '500000001') returning id`, [U]);
    const linkedNoPhone = await lease(U, "C-10", me, null);
    const linkedOtherPhone = await lease(U, "C-11", me, "0500000001");
    const byPhone = await lease(U, "C-12", null, "500000001");
    await lease(U, "C-13", null, "500000002");
    await lease(OTHER, "C-14", null, "500000001");
    const db = drizzle(t.pool as any);
    const ids = async (x: any) => (await db.select({ id: contractsTable.id }).from(contractsTable).where(tenantContractsWhere(x))).map((r) => r.id).sort((a, b) => a - b);
    assert.deepEqual(await ids({ id: me, userId: U, phone: "500000001" }), [linkedNoPhone, linkedOtherPhone, byPhone]);
    assert.deepEqual(await ids({ id: me, userId: U, phone: null }), [linkedNoPhone, linkedOtherPhone]);
  });

  it("0109 gives custom roles the access they had, once", async () => {
    const role = (key: string, perms: string[]) => id(`insert into roles (key, label_ar, label_en, permissions, company_id) values ($1, 'x', 'x', $2::jsonb, $3) returning id`, [key, JSON.stringify(perms), U]);
    const viewer = await role("emp_custom_v", ["reports.view", "payments.view"]);
    const full = await role("emp_custom_f", ["reports.view", "invoices.view", "invoices.write", "invoices.delete", "expenses.write", "expenses.approve", "payments.write"]);
    const none = await role("emp_custom_n", ["contracts.view", "reports.view"]);
    const acct = async (r: number) => ((await q(`select permissions as p from roles where id = $1`, [r]))[0].p as string[]).filter((k) => k.startsWith("accounting.")).sort();
    const file = join(__dirname, "../../db/drizzle/0109_accounting_permissions.sql");
    await t.apply(file);
    assert.deepEqual(await acct(viewer), ["accounting.view"]);
    assert.deepEqual(await acct(full), ["accounting.approve", "accounting.settings", "accounting.view", "accounting.write"]);
    assert.deepEqual(await acct(none), []);
    await q(`update roles set permissions = '["reports.view","payments.view"]'::jsonb where id = $1`, [viewer]);
    await t.apply(file);
    assert.deepEqual(await acct(viewer), [], "a key the account removed is not handed back");
  });
});
