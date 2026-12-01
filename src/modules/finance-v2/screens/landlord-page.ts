import { NotFoundException } from "@nestjs/common";
import { fromHalalas, toHalalas } from "../money";
import type { Sql } from "../hooks/sql";
import type { Fv2Pool } from "../db";
import { riyadhToday } from "../dates";
import { monthLabel } from "../commission-run";
import { commissionsByMonth, landlordsOverview, type LandlordOverviewRow } from "./landlords-overview";

/**
 * Screen 03 «صفحة المالك» (accountant report, p. 11): the header, the figures
 * (the same row the landlords list shows: the dues report), his properties and
 * contracts, a month-by-month summary of his 2121 sub-ledger, his commission
 * runs and an activity list. The movements tab itself is the existing landlord
 * statement report (GET /finance/v2/reports/landlord-statement), so the page
 * reads its running balance from the very source the PDF is built from.
 */

const S = (h: number) => fromHalalas(h);

export interface LandlordPage {
  landlord: { id: number; name: string; type: string | null; taxNumber: string | null; vatRegistered: boolean; commissionPct: string | null; isAccountHolder: boolean };
  /** The dues row (null for the account holder / Owner mode: no 2121). */
  figures: LandlordOverviewRow | null;
  /** This month on his 2121 (Riyadh month of `today`). */
  month: { month: string; collected: string; expenses: string; paidOut: string };
  ledgerBalance: string;
  properties: Array<{
    id: number; name: string; commissionPct: string | null; units: number;
    contracts: Array<{ id: number; number: string; tenantName: string | null; status: string; startDate: string; endDate: string; unitNumbers: string[] }>;
  }>;
  monthly: Array<{ month: string; label: { ar: string; en: string }; credit: string; debit: string; closing: string }>;
  commissions: Awaited<ReturnType<typeof commissionsByMonth>>;
  activity: Array<{ at: string; kind: "payout" | "commission" | "bill" | "expense" | "entry"; text: string; amount: string | null; entryId: number | null; number: string | null }>;
}

export async function landlordPage(q: Sql, pool: Fv2Pool, scope: number, ownerId: number, legacy: (s: number) => Promise<any>, today = riyadhToday()): Promise<LandlordPage> {
  const [o] = await q.rows(
    `select id, name, type::text as type, nullif(trim(coalesce(tax_number, '')), '') as tax_number, management_fee_percent::text as pct,
            coalesce(is_account_holder, false) as holder
       from owners where id = $1 and user_id = $2 and deleted_at is null`, [ownerId, scope]);
  if (!o) throw new NotFoundException({ error: "OWNER_NOT_FOUND", message: "Landlord not found" });

  const overview = o.holder ? null : await landlordsOverview(q, pool, scope, legacy, today);
  const figures = overview?.rows.find((r) => r.ownerId === ownerId) ?? null;

  // His 2121 lines, by Riyadh month, with the running closing balance.
  const lines = await q.rows(
    `select to_char(l.entry_date,'YYYY-MM') as month, sum(l.credit)::text as cr, sum(l.debit)::text as dr
       from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
      where l.user_id = $1 and a.system_key = 'landlord_payable' and l.owner_id = $2
      group by 1 order by 1`, [scope, ownerId]);
  let bal = 0;
  const monthlyAsc = lines.map((r: any) => {
    const cr = toHalalas(r.cr), dr = toHalalas(r.dr);
    bal += cr - dr;
    return { month: r.month, label: monthLabel(r.month), credit: S(cr), debit: S(dr), closing: S(bal) };
  });

  // This month by posting rule (the statement's own classes): collected = E03 credits, expenses = E18/E38, paid = E19.
  // A reversal counts under the rule of the entry it reverses, so a corrected expense nets out (accountant 30 Nov
  // 2026, office note 2: 1,725 here against 575 in the list and R1 — the 1,150 maintenance and its reversal).
  const monthStart = `${today.slice(0, 7)}-01`;
  const RULE = `coalesce(o.payload->>'rule', e.payload->>'rule')`;
  const [m] = await q.rows(
    `select coalesce(sum(l.credit - l.debit) filter (where ${RULE} = 'E03'), 0)::text as collected,
            coalesce(sum(l.debit - l.credit) filter (where ${RULE} in ('E18','E38')), 0)::text as expenses,
            coalesce(sum(l.debit - l.credit) filter (where ${RULE} = 'E19'), 0)::text as paid
       from journal_lines l join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
       left join journal_entries o on o.id = e.reversal_of and o.user_id = e.user_id
       join accounts a on a.id = l.account_id and a.user_id = l.user_id
      where l.user_id = $1 and a.system_key = 'landlord_payable' and l.owner_id = $2 and l.entry_date between $3::date and $4::date`,
    [scope, ownerId, monthStart, today]);

  const props = await q.rows(
    `select p.id, p.name, p.management_fee_percent::text as pct,
            (select count(*)::int from units u where u.property_id = p.id) as units
       from properties p where p.user_id = $1 and p.owner_id = $2 and p.deleted_at is null order by p.name, p.id`, [scope, ownerId]);
  const contracts = props.length ? await q.rows(
    `select distinct on (c.id, u.property_id) c.id, c.contract_number, c.tenant_name, c.status::text as status,
            to_char(c.start_date,'YYYY-MM-DD') as start_date, to_char(c.end_date,'YYYY-MM-DD') as end_date, u.property_id,
            (select array_agg(u2.unit_number order by u2.unit_number) from contract_units cu2 join units u2 on u2.id = cu2.unit_id
              where cu2.contract_id = c.id and u2.property_id = u.property_id) as units
       from contracts c join contract_units cu on cu.contract_id = c.id join units u on u.id = cu.unit_id
      where c.user_id = $1 and c.deleted_at is null and u.property_id = any($2::int[])
      order by c.id, u.property_id`, [scope, props.map((p: any) => Number(p.id))]) : [];

  const activity: LandlordPage["activity"] = [];
  const entries = await q.rows(
    `select e.id, e.entry_no, to_char(e.entry_date,'YYYY-MM-DD') as d, e.memo, e.payload->>'rule' as rule, e.source_type, sum(l.credit - l.debit)::text as amt,
            coalesce(lp.number, si.number, sb.number) as doc_no
       from journal_lines l join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
       join accounts a on a.id = l.account_id and a.user_id = l.user_id
       left join finance_payout_vouchers lp on e.source_type = 'landlord_payout' and lp.payout_id = e.source_id and lp.user_id = e.user_id
       left join simple_invoices si on e.source_type = 'simple_invoice' and si.id = e.source_id and si.user_id = e.user_id
       left join supplier_bills sb on e.source_type = 'supplier_bill' and sb.id = e.source_id and sb.user_id = e.user_id
      where l.user_id = $1 and a.system_key = 'landlord_payable' and l.owner_id = $2
        and coalesce(e.payload->>'rule', '') in ('E19','E15','E36','E38','E18')
      group by e.id, e.entry_no, e.entry_date, e.memo, e.payload, e.source_type, lp.number, si.number, sb.number
      order by e.entry_date desc, e.id desc limit 30`, [scope, ownerId]);
  for (const e of entries) {
    const kind = e.rule === "E19" ? "payout" : e.rule === "E15" || e.rule === "E36" ? "commission" : e.rule === "E38" ? "bill" : "expense";
    activity.push({ at: e.d, kind, text: e.memo ?? e.entry_no, amount: S(Math.abs(toHalalas(e.amt))), entryId: Number(e.id), number: e.doc_no ?? e.entry_no });
  }

  return {
    landlord: {
      id: Number(o.id), name: o.name, type: o.type ?? null, taxNumber: o.tax_number ?? null, vatRegistered: !!o.tax_number,
      commissionPct: o.pct != null ? String(Number(o.pct)) : null, isAccountHolder: o.holder === true,
    },
    figures,
    month: { month: today.slice(0, 7), collected: S(toHalalas(m?.collected ?? "0")), expenses: S(toHalalas(m?.expenses ?? "0")), paidOut: S(toHalalas(m?.paid ?? "0")) },
    ledgerBalance: S(bal),
    properties: props.map((p: any) => ({
      id: Number(p.id), name: p.name, commissionPct: p.pct != null ? String(Number(p.pct)) : null, units: Number(p.units ?? 0),
      contracts: contracts.filter((c: any) => Number(c.property_id) === Number(p.id)).map((c: any) => ({
        id: Number(c.id), number: c.contract_number, tenantName: c.tenant_name ?? null, status: c.status, startDate: c.start_date, endDate: c.end_date,
        unitNumbers: (c.units ?? []).filter((x: any) => x != null).map(String),
      })),
    })),
    monthly: monthlyAsc.reverse().slice(0, 12),
    commissions: o.holder ? [] : await commissionsByMonth(q, scope, today, ownerId),
    activity,
  };
}
