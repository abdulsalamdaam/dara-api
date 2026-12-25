import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { FV2_POOL, type Fv2Pool } from "../db";
import { fromHalalas, toHalalas, vatSplit } from "../money";
import { riyadhToday } from "../dates";
import { isoDate } from "../audit";
import { sqlOf, type Sql } from "../hooks/sql";
import { installmentNature } from "../hooks/classify";
import { clientMoneyPosition, tenantCreditsByOwner } from "../client-money";
import {
  collectedLines, commissionSettings, commissionVat, expectedCommission, landlordInfo, planLandlord, rateResolver,
} from "../commission-run";
import { anyCollectedProperty } from "../commission-basis";
import { effectiveFeeForProperty, effectiveRate, pctOf, scopeAllowsCommission } from "../commission";
import { commissionCarriesVat } from "../account-seller";
import { planUpgradeRequiredBody } from "../../../common/plan-features";
import { fyStartOf, riyadhNow } from "./core-math";
import { bad, contractDims, DEPOSIT_DESC, h, langOf, namesOf, scopedFilters, settingsOf, type Lang } from "./common";
import {
  addDues, averageRate, collectionBucket, COLLECTION_BUCKETS, daysUntil, duesColumn, duesView, emptyDues, fifoCover,
  type CollectionBucket, type DuesFigures,
} from "./agency-math";

/**
 * The agency reports of the accountant's phase 2/3 report (pages 6–8):
 *
 *  R1 «مستحقات المؤجرين»  GET /finance/v2/reports/landlord-dues
 *     Per agent landlord as of a date: every 2121 line classified into opening,
 *     collected, expenses, commission, paid and adjustments; due = Σ = his 2121
 *     balance (so the total is the ledger's 2121, checked in the response);
 *     expected commission = `expectedCommission` (the payout screen's rule);
 *     available = due − expected.
 *  R2 «تفصيل حساب الأمانات»  GET /finance/v2/reports/trust-breakdown
 *     The trust balance (1114) against what it must hold, from
 *     `clientMoneyPosition` (the same math as control check R16 and the trust
 *     guard): landlord dues per landlord, tenant deposits per contract, less
 *     transit, landlord bills still unpaid, office money in trust and the
 *     opening difference.
 *  R3 «العمولات»  GET /finance/v2/reports/commissions
 *     Per month × landlord × property: commission issued (the 4210 lines of the
 *     year, so Σ issued = 4210 for the period), commission the next run will
 *     take (the run's own plan) and agent properties with nothing collected this
 *     month; transfers out of trust matched to the issued commission oldest first.
 *  R4 «التحصيلات المتوقعة»  GET /finance/v2/reports/expected-collections
 *     The open installments (amount − collections − what Ejar reported part
 *     paid) by bucket: overdue, 0–30, 31–60, 61–90 days; with the office's
 *     expected commission and the landlord's net on plans with commission.
 *
 * R1–R3 are agency accounting: a plan without commission (عقاري) gets the
 * plan-upgrade 403. Read-only; every query is scoped to the account.
 */

const AGENCY_LOCK_AR = "مستحقات المؤجرين وحساب الأمانات والعمولات متاحة في باقة «المكاتب العقارية» وباقة «الشركات».";

type Row = Record<string, any>;
const S = (n: number) => fromHalalas(n);

@Injectable()
export class AgencyReportsService {
  constructor(@Inject(FV2_POOL) private readonly pool: Fv2Pool) {}

  private get q(): Sql {
    return sqlOf(this.pool);
  }

  private async assertAgency(scope: number): Promise<void> {
    if (!(await scopeAllowsCommission(this.q, scope))) {
      throw new ForbiddenException({ ...planUpgradeRequiredBody("accounting"), message: AGENCY_LOCK_AR });
    }
  }

  private async base(scope: number, report: string, lang: Lang, params: Row) {
    const s = await settingsOf(this.pool, scope);
    return { s, head: { report, lang, mode: s.mode, generatedAt: riyadhNow(), params } };
  }

  // ───────────────────────────── R1 landlord dues ─────────────────────────────

  async landlordDues(scope: number, q: Row = {}) {
    await this.assertAgency(scope);
    const lang = langOf(q.lang);
    const asOf = q.asOf ? isoDate(q.asOf, "asOf") : riyadhToday();
    const f = await scopedFilters(this.pool, scope, q, ["ownerId", "propertyId"]);
    const onlyDue = q.onlyDue === true || q.onlyDue === "1" || q.onlyDue === "true";
    const monthly = q.monthly === true || q.monthly === "1" || q.monthly === "true";
    const { s, head } = await this.base(scope, "landlord-dues", lang, { asOf, ...f, onlyDue, monthly });
    const from = fyStartOf(asOf, s.startMonth);
    const empty = { rows: [], totals: null, check: { ledger: "0.00", total: "0.00", difference: "0.00", balanced: true } };
    if (s.mode === "owner") return { ...head, params: { ...head.params, from }, applicable: false, notApplicable: "owner_mode", ...empty };

    const p: unknown[] = [scope, asOf];
    let where = "";
    if (f.ownerId != null) { p.push(f.ownerId); where += ` and l.owner_id = $${p.length}`; }
    if (f.propertyId != null) { p.push(f.propertyId); where += ` and l.property_id = $${p.length}`; }
    const lines = await this.q.rows(
      `select l.owner_id, to_char(l.entry_date, 'YYYY-MM') as month, coalesce(e.payload->>'rule', r.payload->>'rule') as rule,
              coalesce(r.origin, e.origin) as root_origin, sum(l.credit - l.debit)::text as amt
         from journal_lines l
         join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
         left join journal_entries r on r.id = e.reversal_of and r.user_id = e.user_id
         join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key = 'landlord_payable' and l.entry_date <= $2::date${where}
        group by 1, 2, 3, 4`, p);
    const [ledger] = await this.q.rows(
      `select coalesce(sum(l.credit - l.debit), 0)::text as v from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key = 'landlord_payable' and l.entry_date <= $2::date${where}`, p);

    type Acc = { all: DuesFigures; before: DuesFigures; months: Map<string, DuesFigures> };
    const by = new Map<number | null, Acc>();
    for (const x of lines) {
      const o = x.owner_id == null ? null : Number(x.owner_id);
      let a = by.get(o);
      if (!a) by.set(o, (a = { all: emptyDues(), before: emptyDues(), months: new Map() }));
      const col = duesColumn(x.rule, x.root_origin);
      const v = h(x.amt);
      a.all[col] += v;
      const startMonth = from.slice(0, 7);
      if (x.month < startMonth) a.before[col] += v;
      else {
        const m = a.months.get(x.month) ?? emptyDues();
        m[col] += v;
        a.months.set(x.month, m);
      }
    }
    // Landlords with properties but no line yet show too (an agent landlord at 0), unless a filter narrows.
    const owners = await this.q.rows(
      `select o.id, o.name from owners o
        where o.user_id = $1 and not coalesce(o.is_account_holder, false) and o.deleted_at is null
          and ($2::int is null or o.id = $2::int)
          and ($3::int is null or exists (select 1 from properties pp where pp.id = $3::int and pp.owner_id = o.id and pp.user_id = o.user_id))`,
      [scope, f.ownerId ?? null, f.propertyId ?? null]);
    for (const o of owners) if (!by.has(Number(o.id))) by.set(Number(o.id), { all: emptyDues(), before: emptyDues(), months: new Map() });
    const ids = [...by.keys()].filter((x): x is number => x != null);
    const names = await namesOf(this.pool, scope, "owners", ids);
    const props = ids.length ? await this.q.rows(
      `select id, name, owner_id from properties where user_id = $1 and owner_id = any($2::int[]) order by name, id`, [scope, ids]) : [];
    const expected = await expectedCommission(this.q, scope, asOf);
    const months: string[] = [];
    for (let m = from.slice(0, 7); m <= asOf.slice(0, 7); ) {
      months.push(m);
      const [y, mm] = m.split("-").map(Number);
      m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
    }

    let allDue = 0;
    const rows = [...by.entries()].map(([ownerId, a]) => {
      const v = duesView(a.all);
      allDue += v.due;
      const exp = ownerId != null ? (expected.get(ownerId)?.total ?? 0) : 0;
      let run = duesView(a.before).due;
      const detail = monthly ? months.map((m) => {
        const mv = duesView(a.months.get(m) ?? emptyDues());
        const opening = run;
        run += mv.due;
        return {
          month: m, opening: S(opening), collected: S(mv.collected), expenses: S(mv.expenses), commissions: S(mv.commissions),
          paid: S(mv.paid), other: S(mv.other), closing: S(run),
        };
      }) : undefined;
      return {
        ownerId, ownerName: ownerId != null ? names.get(ownerId) ?? null : null,
        properties: props.filter((x: any) => Number(x.owner_id) === ownerId).map((x: any) => ({ id: Number(x.id), name: x.name })),
        raw: { ...v, expected: exp, available: v.due - exp },
        ...(detail ? { months: detail } : {}),
      };
    });
    const shown = rows
      .filter((r) => !onlyDue || r.raw.due > 0)
      .sort((a, b) => (a.ownerId == null ? 1 : b.ownerId == null ? -1 : b.raw.due - a.raw.due || String(a.ownerName).localeCompare(String(b.ownerName))));
    const tot = shown.reduce((t, r) => ({
      opening: t.opening + r.raw.opening, collected: t.collected + r.raw.collected, expenses: t.expenses + r.raw.expenses,
      commissions: t.commissions + r.raw.commissions, paid: t.paid + r.raw.paid, other: t.other + r.raw.other, due: t.due + r.raw.due,
      expected: t.expected + r.raw.expected, available: t.available + r.raw.available,
    }), { opening: 0, collected: 0, expenses: 0, commissions: 0, paid: 0, other: 0, due: 0, expected: 0, available: 0 });
    const fig = (x: typeof tot) => ({
      opening: S(x.opening), collected: S(x.collected), expenses: S(x.expenses), commissions: S(x.commissions), paid: S(x.paid),
      other: S(x.other), due: S(x.due), expectedCommission: S(x.expected), available: S(x.available),
    });
    const led = h(ledger?.v);
    return {
      ...head, params: { ...head.params, from }, applicable: true, notApplicable: null,
      rows: shown.map(({ raw, ...r }) => ({ ...r, ...fig(raw) })),
      totals: fig(tot),
      /** Σ due of every landlord (before «لهم مستحقات فقط») against the 2121 balance with the same filters. */
      check: { ledger: S(led), total: S(allDue), difference: S(allDue - led), balanced: allDue === led },
    };
  }

  // ───────────────────────────── R2 trust breakdown ─────────────────────────────

  async trustBreakdown(scope: number, q: Row = {}) {
    await this.assertAgency(scope);
    const lang = langOf(q.lang);
    const asOf = q.asOf ? isoDate(q.asOf, "asOf") : riyadhToday();
    const bankId = q.bankAccountId != null && q.bankAccountId !== "" ? Number(q.bankAccountId) : null;
    if (bankId != null && (!Number.isSafeInteger(bankId) || bankId <= 0)) throw bad("BAD_ID", "bankAccountId must be an id");
    const { s, head } = await this.base(scope, "trust-breakdown", lang, { asOf, ...(bankId != null ? { bankAccountId: bankId } : {}) });

    const accts = await this.q.rows(
      `select b.id, b.name_ar, b.name_en, a.code, b.gl_account_id,
              coalesce((select sum(l.debit - l.credit) from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id and l.entry_date <= $2::date), 0)::text as bal
         from bank_accounts b left join accounts a on a.id = b.gl_account_id and a.user_id = b.user_id
        where b.user_id = $1 and b.is_trust and b.gl_account_id is not null order by b.id`, [scope, asOf]);
    // Two bank rows may share one GL account: its balance counts once.
    const seen = new Set<number>();
    const trustAccounts = accts.map((x: any) => {
      const first = !seen.has(Number(x.gl_account_id));
      seen.add(Number(x.gl_account_id));
      return { bankAccountId: Number(x.id), name: lang === "en" ? x.name_en || x.name_ar : x.name_ar, code: x.code ?? null, balance: S(h(x.bal)), countsOnce: first };
    });
    if (bankId != null && !trustAccounts.some((a) => a.bankAccountId === bankId)) throw bad("NOT_A_TRUST_ACCOUNT", "bankAccountId is not a trust account of this account");

    const pos = await clientMoneyPosition(this.pool, scope, asOf, s.mode);
    if (!pos.applicable) {
      return { ...head, applicable: false, notApplicable: pos.notApplicable, trustAccounts, rows: [], unexplained: [], parts: null, check: null };
    }
    const codes = new Map<string, string>((await this.q.rows(
      `select system_key, code from accounts where user_id = $1 and system_key in ('landlord_payable','deposits_held','cash_in_transit','trust_bank')`, [scope]))
      .map((x: any) => [x.system_key, x.code]));
    const rows: Row[] = [];

    // Landlord dues (2121) per landlord.
    const ownerIds = [...pos.byOwner.keys()];
    const owners = await namesOf(this.pool, scope, "owners", ownerIds);
    const props = ownerIds.length ? await this.q.rows(
      `select owner_id, string_agg(name, '، ' order by name) as names from properties where user_id = $1 and owner_id = any($2::int[]) group by 1`, [scope, ownerIds]) : [];
    const propsOf = new Map<number, string>(props.map((x: any) => [Number(x.owner_id), x.names]));
    let lpAttributed = 0;
    let landlords = 0;
    for (const [o, p] of [...pos.byOwner.entries()].sort((a, b) => b[1].lp - a[1].lp)) {
      if (p.lp === 0) continue;
      lpAttributed += p.lp;
      landlords++;
      rows.push({ type: "landlord_due", ownerId: o, party: owners.get(o) ?? null, place: propsOf.get(o) ?? null, contractId: null, account: codes.get("landlord_payable") ?? "2121", amount: S(p.lp) });
    }
    if (pos.lp - lpAttributed !== 0) {
      rows.push({ type: "landlord_due", ownerId: null, party: null, place: null, contractId: null, account: codes.get("landlord_payable") ?? "2121", amount: S(pos.lp - lpAttributed) });
    }

    // Tenant deposits (2141) per contract.
    const deps = await this.q.rows(
      `select l.contract_id, l.tenant_id, sum(l.credit - l.debit)::text as amt
         from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key = 'deposits_held' and l.entry_date <= $2::date
        group by 1, 2 having sum(l.credit - l.debit) <> 0 order by 1 nulls last`, [scope, asOf]);
    const dims = await contractDims(this.pool, scope);
    const tenants = await namesOf(this.pool, scope, "tenants", deps.map((x: any) => x.tenant_id ?? dims.get(x.contract_id)?.tenantId).filter((x: any) => x != null));
    const cids = deps.map((x: any) => x.contract_id).filter((x: any) => x != null);
    const units = cids.length ? await this.q.rows(
      `select cu.contract_id, pr.name as property, string_agg(u.unit_number, '، ' order by u.unit_number) as units
         from contract_units cu join units u on u.id = cu.unit_id join properties pr on pr.id = u.property_id and pr.user_id = $1
        where cu.contract_id = any($2::int[]) group by 1, 2`, [scope, cids]) : [];
    const placeOf = new Map<number, string>(units.map((x: any) => [Number(x.contract_id), [x.property, x.units].filter(Boolean).join(" · ")]));
    const contracts = new Set<number>();
    for (const x of deps) {
      const c = x.contract_id != null ? dims.get(Number(x.contract_id)) : undefined;
      const tid = x.tenant_id ?? c?.tenantId ?? null;
      if (x.contract_id != null) contracts.add(Number(x.contract_id));
      rows.push({
        type: "deposit", ownerId: c?.ownerId ?? null, tenantId: tid, party: tid != null ? tenants.get(Number(tid)) ?? c?.tenantName ?? null : c?.tenantName ?? null,
        contractId: x.contract_id ?? null, contractNumber: c?.number ?? null,
        place: x.contract_id != null ? placeOf.get(Number(x.contract_id)) ?? null : null, account: codes.get("deposits_held") ?? "2141", amount: S(h(x.amt)),
      });
    }

    // Agent cash in transit (Ejar) is not in trust yet: it is taken off what trust must hold.
    for (const [o, p] of pos.byOwner) {
      if (p.transit) rows.push({ type: "transit", ownerId: o, party: owners.get(o) ?? null, place: null, contractId: null, account: codes.get("cash_in_transit") ?? "1116", amount: S(-p.transit) });
    }
    const transitAttributed = [...pos.byOwner.values()].reduce((t, p) => t + p.transit, 0);
    if (pos.transit - transitAttributed !== 0) rows.push({ type: "transit", ownerId: null, party: null, place: null, contractId: null, account: codes.get("cash_in_transit") ?? "1116", amount: S(-(pos.transit - transitAttributed)) });
    // Landlord bills still unpaid: charged to his 2121, the cash still in trust until the supplier is paid.
    const billOwners = await namesOf(this.pool, scope, "owners", pos.bills.map((b: any) => Number(b.owner_id)));
    for (const b of pos.bills) {
      rows.push({ type: "bill", ownerId: Number(b.owner_id), party: billOwners.get(Number(b.owner_id)) ?? null, place: b.number ?? null, contractId: null, account: "2111", amount: S(h(b.open)) });
    }
    // Credited to tenants on rent already collected (off the landlord's 2121): held for them until refunded or applied.
    if (pos.tenantCredits) {
      const credits = await tenantCreditsByOwner(this.pool, scope, asOf);
      const names = await namesOf(this.pool, scope, "owners", [...credits.keys()].filter((o): o is number => o != null));
      for (const [o, v] of credits) {
        rows.push({ type: "tenant_credit", ownerId: o, party: o != null ? names.get(o) ?? null : null, place: null, contractId: null, account: codes.get("landlord_payable") ?? "2121", amount: S(v) });
      }
    }
    if (pos.officeInTrust) rows.push({ type: "office", ownerId: null, party: null, place: null, contractId: null, account: null, amount: S(pos.officeInTrust) });
    if (pos.opening) rows.push({ type: "opening", ownerId: null, party: null, place: null, contractId: null, account: null, amount: S(pos.opening) });

    const required = pos.expected;
    const difference = pos.trustBal - required;
    const selected = bankId != null ? trustAccounts.find((a) => a.bankAccountId === bankId)! : null;
    return {
      ...head, applicable: true, notApplicable: null,
      trustAccounts,
      trustBalance: S(pos.trustBal),
      selectedBalance: selected ? selected.balance : null,
      parts: {
        landlordDues: S(pos.lp), deposits: S(pos.dep), transit: S(-pos.transit), unpaidBills: S(pos.unpaidBills), tenantCredits: S(pos.tenantCredits),
        officeInTrust: S(pos.officeInTrust), opening: S(pos.opening), required: S(required),
      },
      counts: { landlords, contracts: contracts.size },
      difference: S(difference),
      /** covered: trust holds at least what it must (a surplus is office money not yet transferred); shortfall: client money is missing. */
      status: difference >= 0 ? "covered" : "shortfall",
      rows,
      unexplained: pos.unexplained.map((u) => ({ ...u, trust: S(u.trust), liability: S(u.liability), difference: S(u.difference) })),
      check: { ledger: S(pos.trustBal), required: S(required), difference: S(difference), balanced: difference === 0 },
    };
  }

  // ───────────────────────────── R3 commissions ─────────────────────────────

  async commissions(scope: number, q: Row = {}) {
    await this.assertAgency(scope);
    const lang = langOf(q.lang);
    const today = riyadhToday();
    const year = q.year != null && q.year !== "" ? Number(q.year) : Number(today.slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad("BAD_YEAR", "year must be a four-digit year");
    const f = await scopedFilters(this.pool, scope, q, ["ownerId"]);
    const status = ["expected", "issued", "transferred", "no_collection"].includes(q.status) ? String(q.status) : "all";
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const { s, head } = await this.base(scope, "commissions", lang, { year, from, to, ...f, status });
    const ownerId = f.ownerId ?? null;

    // Issued: every 4210 line to the year end (oldest first, for the transfer match), its VAT (2151 of the same entry).
    const issuedRaw = await this.q.rows(
      `with ent as (
         select distinct l.entry_id from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
          where l.user_id = $1 and a.system_key = 'commission_revenue' and l.entry_date <= $2::date)
       select l.entry_id::text as entry_id, to_char(l.entry_date, 'YYYY-MM') as month, to_char(min(l.entry_date) over (partition by l.entry_id), 'YYYY-MM-DD') as d,
              l.owner_id, l.property_id, a.system_key, (l.credit - l.debit)::text as amt,
              e.source_type, e.source_id, coalesce(r.source_type, e.source_type) as root_type, coalesce(r.source_id, e.source_id) as root_id
         from journal_lines l join ent on ent.entry_id = l.entry_id
         join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
         left join journal_entries r on r.id = e.reversal_of and r.user_id = e.user_id
         join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key in ('commission_revenue', 'output_vat')
        order by l.entry_date, l.entry_id, l.id`, [scope, to]);
    // The document behind each entry: a commission invoice / credit note, or the collection of one.
    const docIds = new Set<number>();
    for (const x of issuedRaw) if (x.root_type === "simple_invoice") docIds.add(Number(x.root_id));
    const colIds = [...new Set(issuedRaw.filter((x: any) => x.root_type === "payment_collection").map((x: any) => Number(x.root_id)))];
    const colDoc = new Map<number, number>();
    if (colIds.length) {
      for (const c of await this.q.rows(`select id, invoice_id from payment_collections where user_id = $1 and id = any($2::int[])`, [scope, colIds])) {
        if (c.invoice_id != null) { colDoc.set(Number(c.id), Number(c.invoice_id)); docIds.add(Number(c.invoice_id)); }
      }
    }
    const docs = new Map<number, { number: string; id: number }>(docIds.size ? (await this.q.rows(
      `select id, number from simple_invoices where user_id = $1 and id = any($2::int[])`, [scope, [...docIds]])).map((d: any) => [Number(d.id), { id: Number(d.id), number: d.number }]) : []);
    // A run's per-property detail (collected before VAT and the rate) for the invoices the monthly run issued.
    const runs = docIds.size ? await this.q.rows(
      `select document_id, credit_document_id, to_char(month, 'YYYY-MM') as month, detail from finance_commission_runs where user_id = $1 and (document_id = any($2::int[]) or credit_document_id = any($2::int[]))`,
      [scope, [...docIds]]) : [];
    const runOf = new Map<number, { month: string; detail: any[]; credit: boolean }>();
    for (const r of runs) {
      if (r.document_id != null) runOf.set(Number(r.document_id), { month: r.month, detail: r.detail ?? [], credit: false });
      if (r.credit_document_id != null) runOf.set(Number(r.credit_document_id), { month: r.month, detail: r.detail ?? [], credit: true });
    }

    type Issued = { key: string; month: string; date: string; ownerId: number | null; propertyId: number | null; net: number; vat: number; base: number | null; pct: string | null; docs: Map<number, string> };
    const issued = new Map<string, Issued>();
    const ownerOfEntry = new Map<string, { o: number | null; p: number | null }>();
    for (const x of issuedRaw) if (x.system_key === "commission_revenue" && !ownerOfEntry.has(x.entry_id)) ownerOfEntry.set(x.entry_id, { o: x.owner_id == null ? null : Number(x.owner_id), p: x.property_id == null ? null : Number(x.property_id) });
    const seenEntryProp = new Set<string>();
    for (const x of issuedRaw) {
      // VAT lines may carry no dimension: they follow the entry's commission line.
      const dim = x.system_key === "commission_revenue" ? { o: x.owner_id == null ? null : Number(x.owner_id), p: x.property_id == null ? null : Number(x.property_id) } : ownerOfEntry.get(x.entry_id)!;
      const key = `${x.month}|${dim.o ?? "-"}|${dim.p ?? "-"}`;
      let it = issued.get(key);
      if (!it) issued.set(key, (it = { key, month: x.month, date: x.d, ownerId: dim.o, propertyId: dim.p, net: 0, vat: 0, base: null, pct: null, docs: new Map() }));
      const v = h(x.amt);
      if (x.system_key === "commission_revenue") it.net += v; else it.vat += v;
      const docId = x.root_type === "simple_invoice" ? Number(x.root_id) : x.root_type === "payment_collection" ? colDoc.get(Number(x.root_id)) : undefined;
      if (docId != null && docs.has(docId)) it.docs.set(docId, docs.get(docId)!.number);
      if (x.system_key === "commission_revenue" && docId != null && runOf.has(docId) && !seenEntryProp.has(`${x.entry_id}|${dim.p}`)) {
        seenEntryProp.add(`${x.entry_id}|${dim.p}`);
        const run = runOf.get(docId)!;
        // An entry whose commission line carries no property (one line for the landlord) takes the run's whole detail:
        // the November row showed no property and no base (accountant, 3 Dec 2026, note 9).
        const ds = dim.p == null
          ? run.detail.filter((y: any) => !y.deferred)
          : run.detail.filter((y: any) => (y.propertyId ?? null) === dim.p && !y.deferred).slice(0, 1);
        if (ds.length) {
          const sign = toHalalas(x.amt) < 0 ? -1 : 1;
          it.base = (it.base ?? 0) + sign * ds.reduce((t: number, y: any) => t + toHalalas(String(y.base)), 0);
          it.pct = ds.length === 1 ? (ds[0].pct ?? it.pct) : it.pct;
          if (dim.p == null && it.propertyId == null && ds.length === 1 && ds[0].propertyId != null) it.propertyId = Number(ds[0].propertyId);
        }
      }
    }
    // Transfers out of trust, matched oldest issued first (gross: the commission and its VAT left the landlord's money).
    const all = [...issued.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key.localeCompare(b.key)));
    const [tr] = await this.q.rows(
      `select coalesce(sum(amount), 0)::text as total, coalesce(sum(amount) filter (where transfer_date >= $2::date), 0)::text as in_year
         from finance_commission_transfers where user_id = $1 and status = 'posted' and transfer_date <= $3::date`, [scope, from, to]);
    const cover = fifoCover(all.map((x) => x.net + x.vat), h(tr?.total));
    const coveredBy = new Map(all.map((x, i) => [x.key, cover[i]]));

    // Rates per property (for the expected and the no-collection rows, and an issued row with no run detail).
    const allProps = await this.q.rows(
      `select p.id, p.name, p.owner_id from properties p join owners o on o.id = p.owner_id and o.user_id = p.user_id
        where p.user_id = $1 and not coalesce(o.is_account_holder, false) and ($2::int is null or p.owner_id = $2::int)`, [scope, ownerId]);
    const rateCache = new Map<number, string | null>();
    const rateOf = async (pid: number | null, oid: number | null): Promise<string | null> => {
      if (pid == null) {
        if (oid == null) return null;
        const [o] = await this.q.rows(`select management_fee_percent::text as pct from owners where id = $1 and user_id = $2`, [oid, scope]);
        return effectiveRate(null, o?.pct ?? null).pct;
      }
      if (!rateCache.has(pid)) rateCache.set(pid, (await effectiveFeeForProperty(this.q, scope, pid))?.pct ?? null);
      return rateCache.get(pid) ?? null;
    };

    type Out = { month: string; ownerId: number | null; propertyId: number | null; base: number | null; pct: string | null; net: number; vat: number | null; docs: Array<{ id: number; number: string }>; status: string; transferred: number };
    const out: Out[] = [];
    for (const it of all) {
      if (it.month < `${year}-01`) continue;
      if (ownerId != null && it.ownerId !== ownerId) continue;
      const covered = coveredBy.get(it.key) ?? 0;
      const gross = it.net + it.vat;
      out.push({
        month: it.month, ownerId: it.ownerId, propertyId: it.propertyId, base: it.base, pct: it.pct ?? (await rateOf(it.propertyId, it.ownerId)),
        net: it.net, vat: it.vat, docs: [...it.docs.entries()].map(([id, number]) => ({ id, number })),
        status: gross > 0 && covered >= gross ? "transferred" : "issued", transferred: covered,
      });
    }

    // Expected: what the next run would take on what is collected so far (the run's own plan, per property).
    let expectedNet = 0;
    let expectedVat = 0;
    let expectedMonth: string | null = null;
    const cs = await commissionSettings(this.q, scope);
    const runsCollected = !!cs && cs.enabled && cs.ledgerStarted && cs.mode === "manager" && (cs.basis === "collected" || (await anyCollectedProperty(this.q, scope)));
    if (runsCollected && s.mode === "manager") {
      const lines = (await collectedLines(this.q, scope, cs!.collectedFrom, today, ownerId)).filter((l) => l.entryDate <= to);
      const owners = [...new Set(lines.map((l) => l.ownerId))];
      const info = await landlordInfo(this.q, scope, owners);
      const { rateFor } = await rateResolver(this.q, scope, lines, info);
      const vatRegistered = await commissionCarriesVat(this.q, scope);
      for (const o of owners) {
        const plan = planLandlord(o, lines, rateFor(o), vatRegistered);
        if (plan.skip) continue;
        for (const pp of plan.properties) {
          if (pp.deferred) continue;
          const ls = lines.filter((l) => l.ownerId === o && l.propertyId === pp.propertyId);
          const month = ls.reduce((m, l) => (l.entryDate > m ? l.entryDate : m), "").slice(0, 7) || today.slice(0, 7);
          if (month < `${year}-01`) continue;
          // The VAT the run will add, by the same rule as the run and the home card (accountant round 4, 10 Dec:
          // the home card showed the expected commission with VAT, this report without).
          const vat = vatRegistered ? commissionVat(pp.commission) : 0;
          expectedNet += pp.commission;
          expectedVat += vat;
          if (!expectedMonth || month > expectedMonth) expectedMonth = month;
          out.push({
            month, ownerId: o, propertyId: pp.propertyId, base: pp.base, pct: pp.pct, net: pp.commission,
            vat: vatRegistered ? vat : null, docs: [], status: "expected", transferred: 0,
          });
        }
      }
    }

    // Agent properties with a rate and an active lease but nothing collected (and nothing issued) this month.
    if (today.slice(0, 4) === String(year)) {
      const month = today.slice(0, 7);
      const active = new Set<number>((await this.q.rows(
        `select distinct u.property_id from contracts c join contract_units cu on cu.contract_id = c.id join units u on u.id = cu.unit_id
          where c.user_id = $1 and c.deleted_at is null and c.status::text = 'active'`, [scope])).map((x: any) => Number(x.property_id)));
      for (const p of allProps) {
        const pid = Number(p.id);
        const oid = Number(p.owner_id);
        if (!active.has(pid) || out.some((r) => r.month === month && r.ownerId === oid && r.propertyId === pid)) continue;
        const pct = await rateOf(pid, oid);
        if (pct == null || toHalalas(pct) <= 0) continue;
        out.push({ month, ownerId: oid, propertyId: pid, base: 0, pct, net: 0, vat: null, docs: [], status: "no_collection", transferred: 0 });
      }
    }

    const ownerNames = await namesOf(this.pool, scope, "owners", out.map((r) => r.ownerId!).filter((x) => x != null));
    const propNames = await namesOf(this.pool, scope, "properties", out.map((r) => r.propertyId!).filter((x) => x != null));
    out.sort((a, b) => (a.month !== b.month ? (a.month < b.month ? 1 : -1)
      : String(ownerNames.get(a.ownerId!) ?? "").localeCompare(String(ownerNames.get(b.ownerId!) ?? "")) || (a.propertyId ?? 0) - (b.propertyId ?? 0)));

    const issuedRows = out.filter((r) => r.status === "issued" || r.status === "transferred");
    const issuedNet = issuedRows.reduce((t, r) => t + r.net, 0);
    const withBase = out.filter((r) => r.base != null && r.base > 0 && (r.status !== "no_collection"));
    const avg = averageRate(withBase.reduce((t, r) => t + r.net, 0), withBase.reduce((t, r) => t + (r.base ?? 0), 0));
    const [led] = await this.q.rows(
      `select coalesce(sum(l.credit - l.debit), 0)::text as v from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key = 'commission_revenue' and l.entry_date between $2::date and $3::date and ($4::int is null or l.owner_id = $4::int)`,
      [scope, from, to, ownerId]);
    const ledger = h(led?.v);
    const visible = status === "all" ? out : out.filter((r) => r.status === status);
    return {
      ...head,
      rows: visible.map((r) => ({
        month: r.month, ownerId: r.ownerId, ownerName: r.ownerId != null ? ownerNames.get(r.ownerId) ?? null : null,
        propertyId: r.propertyId, propertyName: r.propertyId != null ? propNames.get(r.propertyId) ?? null : null,
        collectedBase: r.base == null ? null : S(r.base), pct: r.pct, commission: S(r.net), vat: r.vat == null ? null : S(r.vat),
        documents: r.docs, status: r.status, transferred: S(r.transferred),
      })),
      totals: {
        collectedBase: S(visible.reduce((t, r) => t + (r.base ?? 0), 0)), commission: S(visible.reduce((t, r) => t + r.net, 0)),
        vat: S(visible.reduce((t, r) => t + (r.vat ?? 0), 0)), transferred: S(visible.reduce((t, r) => t + r.transferred, 0)),
      },
      cards: {
        issued: S(issuedNet), expected: S(expectedNet), expectedVat: S(expectedVat), expectedGross: S(expectedNet + expectedVat), expectedMonth,
        transferred: S(h(tr?.in_year)), averageRate: avg,
      },
      /** Σ issued (4210 lines of the year, landlord filter applied) against the 4210 balance for the period. */
      check: { ledger: S(ledger), issued: S(issuedNet), difference: S(issuedNet - ledger), balanced: issuedNet === ledger },
    };
  }

  // ───────────────────────────── R4 expected collections ─────────────────────────────

  async expectedCollections(scope: number, q: Row = {}) {
    const lang = langOf(q.lang);
    const asOf = q.asOf ? isoDate(q.asOf, "asOf") : riyadhToday();
    const f = await scopedFilters(this.pool, scope, q, ["ownerId", "propertyId"]);
    const { s, head } = await this.base(scope, "expected-collections", lang, { asOf, ...f });
    const showCommission = s.mode !== "owner" && (await scopeAllowsCommission(this.q, scope));
    const vatOnCommission = showCommission ? await commissionCarriesVat(this.q, scope) : false;

    const pays = await this.q.rows(
      `select p.id, p.contract_id, p.amount::text as amount, to_char(p.due_date, 'YYYY-MM-DD') as due, p.status::text as status,
              p.description, p.vat_enabled,
              coalesce((select sum(pc.amount) from payment_collections pc where pc.user_id = p.user_id and pc.payment_id = p.id), 0)::text as collected,
              coalesce((select sum(es.reported_amount) from finance_ejar_settlements es
                         where es.user_id = p.user_id and es.payment_id = p.id and es.reported_status = 'partially_paid'), 0)::text as ejar
         from payments p join contracts c on c.id = p.contract_id and c.user_id = p.user_id
        where p.user_id = $1 and p.deleted_at is null and not coalesce(p.is_demo, false) and c.deleted_at is null
          and c.status::text <> 'cancelled'
          and p.status::text not in ('paid', 'cancelled', 'settled_external')
          and coalesce(p.description, '') <> $2
          and not exists (select 1 from finance_write_offs w where w.user_id = p.user_id and p.id = any(w.payment_ids))
        order by p.due_date, p.id`, [scope, DEPOSIT_DESC]);
    const dims = await contractDims(this.pool, scope);
    const holders = new Set<number>((await this.q.rows(`select id from owners where user_id = $1 and is_account_holder`, [scope])).map((x: any) => Number(x.id)));
    const rateCache = new Map<string, string | null>();
    const rateOf = async (pid: number | null, oid: number | null) => {
      const k = `${pid ?? "-"}|${oid ?? "-"}`;
      if (!rateCache.has(k)) {
        let pct: string | null = null;
        if (pid != null) pct = (await effectiveFeeForProperty(this.q, scope, pid))?.pct ?? null;
        else if (oid != null) {
          const [o] = await this.q.rows(`select management_fee_percent::text as pct from owners where id = $1 and user_id = $2`, [oid, scope]);
          pct = effectiveRate(null, o?.pct ?? null).pct;
        }
        rateCache.set(k, pct);
      }
      return rateCache.get(k) ?? null;
    };

    type Item = { paymentId: number; due: string; bucket: CollectionBucket; days: number; c: ReturnType<typeof dims.get>; amount: number; installment: number; collected: number; commission: number; status: string };
    const items: Item[] = [];
    for (const p of pays) {
      const c = dims.get(Number(p.contract_id));
      if (!c) continue;
      // A terminated contract's installments after it ended are not owed.
      if (c.endedOn && (c.status === "terminated" || c.status === "cancelled") && p.due > c.endedOn) continue;
      if (f.ownerId != null && c.ownerId !== f.ownerId) continue;
      if (f.propertyId != null && c.propertyId !== f.propertyId) continue;
      const installment = h(p.amount);
      const collected = h(p.collected) + h(p.ejar);
      const amount = installment - collected;
      if (amount <= 0) continue;
      let commission = 0;
      if (showCommission && c.ownerId != null && !holders.has(c.ownerId) && installmentNature(p.description) === "rent") {
        const pct = await rateOf(c.propertyId, c.ownerId);
        if (pct != null && toHalalas(pct) > 0) {
          const base = p.vat_enabled ? vatSplit(amount).net : amount;
          const net = pctOf(base, pct);
          commission = net + (vatOnCommission ? commissionVat(net) : 0);
        }
      }
      const bucket = collectionBucket(asOf, p.due);
      const days = -daysUntil(asOf, p.due);
      items.push({
        paymentId: Number(p.id), due: p.due, bucket, days, c, amount, installment, collected, commission,
        status: bucket === "overdue" ? "overdue" : collected > 0 ? "partial" : "upcoming",
      });
    }

    const agg = (list: Item[]) => ({
      amount: S(list.reduce((t, x) => t + x.amount, 0)), count: list.length,
      commission: showCommission ? S(list.reduce((t, x) => t + x.commission, 0)) : null,
      landlordNet: showCommission ? S(list.reduce((t, x) => t + x.amount - x.commission, 0)) : null,
    });
    const shown = items.filter((x) => x.bucket !== "later");
    const ownerNames = await namesOf(this.pool, scope, "owners", items.map((x) => x.c!.ownerId!).filter((x) => x != null));
    const propNames = await namesOf(this.pool, scope, "properties", items.map((x) => x.c!.propertyId!).filter((x) => x != null));
    const tenantNames = await namesOf(this.pool, scope, "tenants", items.map((x) => x.c!.tenantId!).filter((x) => x != null));
    // The open remaining of the same installments, summed by the database (the buckets must add up to it).
    const [open] = await this.q.rows(
      `select coalesce(sum(greatest(x.r, 0)), 0)::text as v from (
         select p.id, p.contract_id, p.amount - coalesce((select sum(pc.amount) from payment_collections pc where pc.user_id = p.user_id and pc.payment_id = p.id), 0)
                - coalesce((select sum(es.reported_amount) from finance_ejar_settlements es where es.user_id = p.user_id and es.payment_id = p.id and es.reported_status = 'partially_paid'), 0) as r
           from payments p where p.user_id = $1 and p.id = any($2::int[])) x`, [scope, items.map((x) => x.paymentId)]);
    const all = items.reduce((t, x) => t + x.amount, 0);
    return {
      ...head,
      showCommission,
      buckets: COLLECTION_BUCKETS.map((k) => ({ key: k, ...agg(shown.filter((x) => x.bucket === k)) })),
      totals: agg(shown),
      later: agg(items.filter((x) => x.bucket === "later")),
      rows: shown.map((x) => ({
        paymentId: x.paymentId, dueDate: x.due, bucket: x.bucket, daysLate: x.bucket === "overdue" ? x.days : 0, status: x.status,
        tenantId: x.c!.tenantId, tenantName: x.c!.tenantId != null ? tenantNames.get(x.c!.tenantId) ?? x.c!.tenantName : x.c!.tenantName,
        contractId: x.c!.id, contractNumber: x.c!.number,
        ownerId: x.c!.ownerId, ownerName: x.c!.ownerId != null ? ownerNames.get(x.c!.ownerId) ?? null : null,
        propertyId: x.c!.propertyId, propertyName: x.c!.propertyId != null ? propNames.get(x.c!.propertyId) ?? null : null,
        installment: S(x.installment), collected: S(x.collected), amount: S(x.amount),
        commission: showCommission ? S(x.commission) : null, landlordNet: showCommission ? S(x.amount - x.commission) : null,
      })),
      /** Σ every bucket (overdue … 61–90 and beyond 90) against the open remaining of the same installments. */
      check: { openRemaining: S(h(open?.v)), buckets: S(all), difference: S(all - h(open?.v)), balanced: all === h(open?.v) },
    };
  }
}
