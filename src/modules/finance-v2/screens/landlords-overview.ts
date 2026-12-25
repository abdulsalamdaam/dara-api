import { fromHalalas, toHalalas } from "../money";
import type { Sql } from "../hooks/sql";
import type { Fv2Pool } from "../db";
import { clientMoneyPosition } from "../client-money";
import { expectedCommission, monthLabel } from "../commission-run";
import { riyadhToday } from "../dates";

/**
 * Accountant phase 3, screen 02 «المؤجرين» and screen 03 «صفحة المؤجر» (report
 * 30 Nov 2026, pp. 11). No new money math: every figure is read from what
 * already exists and is already reconciled —
 *
 *  - the landlord-dues computation (`GET /reports/accounting` under v2, i.e.
 *    legacy + overrides/landlord-dues.ts): collected, expenses, commission
 *    booked, journals, transferred, remaining (= «المستحق»), the expected
 *    commission of the month-end run and `available`. Its `remaining` per
 *    landlord is what R3 compares with 2121, so Σ due = the 2121 balance
 *    (shown on the screen as the reconciliation line, proven in
 *    screens.db.spec.ts);
 *  - the client-money position (client-money.ts, the one behind R16 and the
 *    trust guard) for the trust card;
 *  - the commission runs table for «عمولات الإدارة» by month.
 *
 * Account-holder landlords (principal) and Owner mode have no 2121: left out.
 */

const H = (n: unknown) => toHalalas(Number(n ?? 0).toFixed(2));
const S = (h: number) => fromHalalas(h);

export interface LandlordOverviewRow {
  ownerId: number;
  name: string;
  type: string | null;
  taxNumber: string | null;
  vatRegistered: boolean;
  /** The landlord's own management fee %, else null (each property may override it). */
  commissionPct: string | null;
  properties: number;
  units: number;
  collected: string;
  /** Maintenance + expenses + supplier bills charged to him. */
  expenses: string;
  /** Commission already booked against his dues (E15/E36 − credit), from the dues report. */
  commission: string;
  /** Opening / manual journal lines on his 2121. */
  journals: string;
  paidOut: string;
  /** The dues report's `remaining`: net − transferred. Σ = 2121. */
  due: string;
  expectedCommission: string;
  available: string;
}

export interface LandlordsOverview {
  generatedAt: string;
  mode: string | null;
  applicable: boolean;
  rows: LandlordOverviewRow[];
  totals: Omit<LandlordOverviewRow, "ownerId" | "name" | "type" | "taxNumber" | "vatRegistered" | "commissionPct">;
  ledger: { landlordPayable: string; difference: string; reconciled: boolean };
  trust: {
    applicable: boolean;
    notApplicable: string | null;
    trustBalance: string;
    landlordsDue: string;
    deposits: string;
    transit: string;
    /** Credited to tenants on rent already collected, held until refunded or applied. */
    tenantCredits: string;
    officeInTrust: string;
    /** trust balance − what it should hold (R16). 0 = «مغطّى». */
    difference: string;
    covered: boolean;
  };
  commissions: Array<{ month: string; label: { ar: string; en: string }; collected: string; net: string; total: string; landlords: number; status: "issued" | "expected" }>;
}

type LegacyFn = (scope: number) => Promise<any>;

async function settingsMode(q: Sql, scope: number): Promise<string | null> {
  const [s] = await q.rows(`select accounting_mode as mode from finance_settings where account_user_id = $1`, [scope]);
  return s?.mode ?? null;
}

/** 2121 balance per agent landlord (credit − debit), halalas, all dates. Account holders excluded. */
export async function landlordPayableByOwner(q: Sql, scope: number, asOf?: string): Promise<Map<number | null, number>> {
  const rows = await q.rows(
    `select l.owner_id, sum(l.credit - l.debit)::text as b
       from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
       left join owners o on o.id = l.owner_id and o.user_id = l.user_id
      where l.user_id = $1 and a.system_key = 'landlord_payable' and not coalesce(o.is_account_holder, false)
        and ($2::date is null or l.entry_date <= $2::date)
      group by 1`, [scope, asOf ?? null]);
  return new Map(rows.map((r: any) => [r.owner_id == null ? null : Number(r.owner_id), toHalalas(r.b)]));
}

export async function landlordsOverview(q: Sql, pool: Fv2Pool, scope: number, legacy: LegacyFn, today = riyadhToday()): Promise<LandlordsOverview> {
  const mode = await settingsMode(q, scope);
  const owners = await q.rows(
    `select o.id, o.name, o.type::text as type, nullif(trim(coalesce(o.tax_number, '')), '') as tax_number, o.management_fee_percent::text as pct,
            coalesce(o.is_account_holder, false) as holder,
            (select count(*)::int from properties p where p.user_id = o.user_id and p.owner_id = o.id and p.deleted_at is null) as props,
            (select count(*)::int from units u join properties p on p.id = u.property_id where p.user_id = o.user_id and p.owner_id = o.id and p.deleted_at is null) as units
       from owners o where o.user_id = $1 and o.deleted_at is null`, [scope]);
  const byId = new Map<number, any>(owners.map((o: any) => [Number(o.id), o]));
  const holders = new Set(owners.filter((o: any) => o.holder === true).map((o: any) => Number(o.id)));

  const empty = () => ({ collected: 0, expenses: 0, commission: 0, journals: 0, paidOut: 0, due: 0, expectedCommission: 0, available: 0 });
  const acc = new Map<number, ReturnType<typeof empty>>();
  const applicable = mode === "manager";
  if (applicable) {
    const rep = await legacy(scope);
    for (const r of rep?.landlordStatement ?? []) {
      if (r.ownerId == null || holders.has(Number(r.ownerId))) continue;
      const a = acc.get(Number(r.ownerId)) ?? empty();
      a.collected += H(r.rentCollected);
      a.expenses += H(r.maintenance) + H(r.expenses) + H(r.vendorBills);
      a.commission += H(r.commission);
      a.journals += H(r.journals);
      acc.set(Number(r.ownerId), a);
    }
    for (const d of rep?.landlordDues ?? []) {
      if (d.ownerId == null || holders.has(Number(d.ownerId))) continue;
      const a = acc.get(Number(d.ownerId)) ?? empty();
      a.paidOut += H(d.transferred);
      a.due += H(d.remaining);
      a.expectedCommission += H(d.expectedCommission);
      a.available += H(d.available);
      acc.set(Number(d.ownerId), a);
    }
    // Same as R3: a payout to a landlord the dues report has no row for still lowers what he is owed.
    const listed = new Set(acc.keys());
    const payouts = await q.rows(
      `select owner_id, sum(amount)::text as amt from landlord_payouts where user_id = $1 and deleted_at is null and owner_id is not null group by 1`, [scope]);
    for (const p of payouts) {
      const id = Number(p.owner_id);
      if (listed.has(id) || holders.has(id)) continue;
      const a = empty();
      a.paidOut = toHalalas(p.amt);
      a.due = -a.paidOut;
      a.available = a.due;
      acc.set(id, a);
    }
    // Every agent landlord shows, even with nothing yet (the mock lists «مؤجر مسجل ضريبياً» at zeros).
    for (const o of owners) if (!o.holder && !acc.has(Number(o.id))) acc.set(Number(o.id), empty());
  }

  const rows: LandlordOverviewRow[] = [...acc.entries()].map(([id, a]) => {
    const o = byId.get(id);
    return {
      ownerId: id, name: o?.name ?? "—", type: o?.type ?? null, taxNumber: o?.tax_number ?? null, vatRegistered: !!o?.tax_number,
      commissionPct: o?.pct != null ? String(Number(o.pct)) : null, properties: Number(o?.props ?? 0), units: Number(o?.units ?? 0),
      collected: S(a.collected), expenses: S(a.expenses), commission: S(a.commission), journals: S(a.journals), paidOut: S(a.paidOut),
      due: S(a.due), expectedCommission: S(a.expectedCommission), available: S(a.available),
    };
  }).sort((x, y) => toHalalas(y.due) - toHalalas(x.due) || x.name.localeCompare(y.name));

  const sum = (k: keyof ReturnType<typeof empty>) => S([...acc.values()].reduce((t, a) => t + a[k], 0));
  const totals = {
    properties: rows.reduce((t, r) => t + r.properties, 0), units: rows.reduce((t, r) => t + r.units, 0),
    collected: sum("collected"), expenses: sum("expenses"), commission: sum("commission"), journals: sum("journals"), paidOut: sum("paidOut"),
    due: sum("due"), expectedCommission: sum("expectedCommission"), available: sum("available"),
  };
  const lp = applicable ? [...(await landlordPayableByOwner(q, scope)).values()].reduce((t, v) => t + v, 0) : 0;
  const dueTotal = [...acc.values()].reduce((t, a) => t + a.due, 0);

  const cm = applicable ? await clientMoneyPosition(pool, scope, today, mode) : null;
  const trust = cm && cm.applicable
    ? {
      applicable: true, notApplicable: null, trustBalance: S(cm.trustBal), landlordsDue: S(cm.lp), deposits: S(cm.dep), transit: S(cm.transit), tenantCredits: S(cm.tenantCredits),
      officeInTrust: S(cm.officeInTrust), difference: S(cm.trustBal - cm.expected), covered: cm.trustBal - cm.expected === 0,
    }
    : { applicable: false, notApplicable: cm?.notApplicable ?? (applicable ? null : "owner_mode"), trustBalance: "0.00", landlordsDue: "0.00", deposits: "0.00", transit: "0.00", tenantCredits: "0.00", officeInTrust: "0.00", difference: "0.00", covered: false };

  return {
    generatedAt: new Date().toISOString(), mode, applicable, rows, totals,
    ledger: { landlordPayable: S(lp), difference: S(dueTotal - lp), reconciled: dueTotal === lp },
    trust,
    commissions: applicable ? await commissionsByMonth(q, scope, today) : [],
  };
}

/** «عمولات الإدارة»: the issued runs per month (newest first, 6 months) and, on top, what the current month's run would take so far. */
export async function commissionsByMonth(q: Sql, scope: number, today = riyadhToday(), ownerId: number | null = null) {
  const out: LandlordsOverview["commissions"] = [];
  const has = (await q.rows(`select to_regclass('finance_commission_runs') is not null as ok`))[0]?.ok === true;
  if (!has) return out;
  const exp = await expectedCommission(q, scope, today);
  const planned = [...exp.entries()].filter(([o]) => ownerId == null || o === ownerId).reduce((t, [, x]) => t + x.planned, 0);
  const month = today.slice(0, 7);
  if (planned > 0) out.push({ month, label: monthLabel(month), collected: "0.00", net: S(planned), total: S(planned), landlords: ownerId != null ? 1 : [...exp.values()].filter((x) => x.planned > 0).length, status: "expected" });
  const rows = await q.rows(
    `select to_char(month,'YYYY-MM') as month, sum(collected)::text as collected, sum(net)::text as net, sum(total)::text as total, count(distinct owner_id)::int as n
       from finance_commission_runs where user_id = $1 and status <> 'reversed' and ($2::int is null or owner_id = $2::int)
      group by 1 order by 1 desc limit 6`, [scope, ownerId]);
  for (const r of rows) out.push({ month: r.month, label: monthLabel(r.month), collected: S(toHalalas(r.collected)), net: S(toHalalas(r.net)), total: S(toHalalas(r.total)), landlords: r.n, status: "issued" });
  return out;
}
