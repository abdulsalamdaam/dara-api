import { Inject, Injectable, Optional } from "@nestjs/common";
import { Fv2ScreensService } from "../screens/screens.service"; // month-close progress
import { FV2_POOL, type Fv2Pool } from "../db";
import { fromHalalas } from "../money";
import { riyadhToday, lastDayOfMonth, parseIsoDate } from "../dates";
import { isoDate } from "../audit";
import { h, langOf, namesOf, settingsOf } from "../reports/common";
import { clientMoneyPosition } from "../client-money";
import { expectedCommission } from "../commission-run";
import { sqlOf } from "../hooks/sql";
import { installmentNature } from "../hooks/classify";
import { ArAgingService, type AgingItem } from "../reports/aging.service";
import { AcctReportsService } from "../reports/acct-reports.service";
import { BankAccountsService } from "../tier1/bank-accounts.service";

/**
 * GET /finance/v2/home — everything the Accounting home screen shows (accountant report §6, screens 01 / 09), in one
 * request. Read-only, and every figure comes from a service that already owns it, so the home can never disagree with
 * the screen its card opens:
 *
 *  - trust card        clientMoneyPosition (R16 and the trust guard): the trust bank balance, 2121, 2141 and what the
 *                      trust account should hold; `difference` = balance − expected, «مغطّى» when ≥ 0;
 *  - available         2121 − expectedCommission (the same figure the payout screen deducts);
 *  - overdue / 30 days ArAgingService.openItems (the AR aging sub-ledger);
 *  - controls          the last stored control-check run;
 *  - banks             BankAccountsService balances; bank lines still to reconcile (statement lines unmatched, and
 *                      ledger lines on a bank account after its last reconciled statement that no match covers);
 *  - close             the first open fiscal period (the next one the monthly close must shut);
 *  - Owner mode (عقاري) the month by property from AcctReportsService.propertyProfitability.
 *
 * Amounts are decimal strings (2 places); counts are integers.
 */

export type HomeVariant = "office" | "aqari";

const M = (n: number) => fromHalalas(Math.round(n));
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

@Injectable()
export class FinanceHomeService {
  constructor(
    @Inject(FV2_POOL) private readonly pool: Fv2Pool,
    private readonly aging: ArAgingService,
    private readonly banks: BankAccountsService,
    private readonly acct: AcctReportsService,
    @Optional() private readonly screens?: Fv2ScreensService,
  ) {}

  async home(scope: number, q: Record<string, any> = {}) {
    const lang = langOf(q.lang);
    const today = q.asOf ? isoDate(q.asOf, "asOf") : riyadhToday();
    const { y, m } = parseIsoDate(today);
    const month = today.slice(0, 7);
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${String(lastDayOfMonth(y, m)).padStart(2, "0")}`;
    const s = await settingsOf(this.pool, scope);
    const variant: HomeVariant = s.mode === "manager" ? "office" : "aqari";

    const [ar, ahead, banks, unreconciled, controls, close, drafts, recent, postingErrors] = await Promise.all([
      this.aging.openItems(scope, today),
      this.aging.openItems(scope, addDays(today, 90)),
      this.banks.list(scope),
      this.unreconciled(scope),
      this.latestControls(scope),
      this.nextClose(scope, today),
      this.draftDocuments(scope),
      this.recent(scope, 6, lang),
      this.postingErrors(scope),
    ]);

    // Month-close progress (n/8) from the monthly-close screen's own aggregator; best effort.
    if (close && this.screens) {
      try {
        // The month due for closing = the last month that has ended (the monthly-close screen opens on it too).
        const d = new Date(`${today}T00:00:00Z`);
        const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) === today;
        const target = lastDay ? today.slice(0, 7) : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
        if (target >= close.month) (close as any).month = target;
        const mc: any = await this.screens.monthClose(scope, (close as any).month);
        (close as any).stepsDone = mc.done; (close as any).stepsTotal = mc.total;
      } catch { /* the home still renders without it */ }
    }

    // ── Tenants: overdue now, and expected in the next 30 / 90 days ──
    const overdueItems = ar.items.filter((i) => i.remaining > 0 && i.dueDate < today);
    const overdueTenants = new Set(overdueItems.map((i) => (i.tenantId != null ? `t:${i.tenantId}` : `c:${i.contractId ?? i.id}`)));
    const oldest = overdueItems.reduce<AgingItem | null>((o, i) => (!o || i.dueDate < o.dueDate ? i : o), null);
    const upcomingItems = ahead.items
      .filter((i) => i.remaining > 0 && i.dueDate > today)
      .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.id - b.id));
    const in30 = upcomingItems.filter((i) => i.dueDate <= addDays(today, 30));
    const tenantIds = [...new Set([...overdueItems, ...upcomingItems.slice(0, 5)].map((i) => i.tenantId).filter((x): x is number => x != null))];
    const tenantNames = await namesOf(this.pool, scope, "tenants", tenantIds);
    const itemOut = (i: AgingItem) => ({
      type: i.type, id: i.id, number: i.number, contractId: i.contractId, tenantId: i.tenantId,
      tenantName: (i.tenantId != null ? tenantNames.get(i.tenantId) : null) ?? i.customer
        // finance-v2: a contract whose tenant is only a name (no tenants row) — «قريباً» showed «دفعة —» (accountant round 5, 13 Dec, عقاري 8)
        ?? (i.contractId != null ? ar.dims.get(i.contractId)?.tenantName ?? ahead.dims.get(i.contractId)?.tenantName : null) ?? null,
      propertyId: i.propertyId, dueDate: i.dueDate, remaining: M(i.remaining),
    });
    const overdue = {
      amount: M(overdueItems.reduce((t, i) => t + i.remaining, 0)),
      items: overdueItems.length,
      tenants: overdueTenants.size,
      oldestDays: oldest ? daysBetween(oldest.dueDate, today) : null,
      oldest: oldest ? itemOut(oldest) : null,
    };
    const expected30 = {
      amount: M(in30.reduce((t, i) => t + i.remaining, 0)),
      items: in30.length,
      next: in30[0] ? itemOut(in30[0]) : null,
    };

    // ── Banks and cash (GL balances as of today, from the bank-accounts service) ──
    const bankOut = banks.map((b) => ({ id: b.id, kind: b.kind, name: lang === "en" ? (b.nameEn || b.nameAr) : b.nameAr, isTrust: b.isTrust, balance: b.balance, glCode: b.glCode }));
    const sumOf = (f: (b: (typeof banks)[number]) => boolean) => M(banks.filter(f).reduce((t, b) => t + h(b.balance), 0));
    const cash = {
      bank: sumOf((b) => b.kind === "bank" && !b.isTrust),
      box: sumOf((b) => b.kind === "cash"),
      trust: sumOf((b) => b.isTrust),
      total: sumOf((b) => !b.isTrust),
      negative: bankOut.filter((b) => h(b.balance) < 0),
      accounts: bankOut,
    };

    // ── Office: trust, available to pay landlords, the office's income this month ──
    let trust: any = null, available: any = null, income: any = null;
    if (variant === "office") {
      const pos = await clientMoneyPosition(this.pool, scope, today, s.mode);
      if (pos.applicable) {
        const difference = pos.trustBal - pos.expected;
        trust = {
          balance: M(pos.trustBal), landlordsDue: M(pos.lp), deposits: M(pos.dep), transit: M(pos.transit), unpaidBills: M(pos.unpaidBills), tenantCredits: M(pos.tenantCredits),
          officeInTrust: M(pos.officeInTrust), opening: M(pos.opening), expected: M(pos.expected), difference: M(difference),
          covered: difference >= 0, unexplained: pos.unexplained.length,
        };
      } else {
        trust = { notApplicable: pos.notApplicable };
      }
      const exp = await expectedCommission(sqlOf(this.pool), scope, today);
      const expTotal = [...exp.values()].reduce((t, x) => t + x.total, 0);
      // Income counts the commission without its VAT (the VAT is owed to ZATCA, not earned); what leaves the
      // landlords' money is the gross (accountant round 4, 10 Dec: 764.75 here against 665 in the report).
      const expNet = [...exp.values()].reduce((t, x) => t + x.net, 0);
      const lp = pos.applicable ? pos.lp : await this.balanceOf(scope, "landlord_payable", today, true);
      available = { landlordsDue: M(lp), expectedCommission: M(expTotal), available: M(lp - expTotal), landlords: exp.size };
      const rev = await this.monthRevenue(scope, monthStart, monthEnd);
      income = {
        month, booked: M(rev.total), commission: M(rev.commission), agencyFee: M(rev.agencyFee), other: M(rev.total - rev.commission - rev.agencyFee),
        expectedCommission: M(expNet), total: M(rev.total + expNet), commissionRunOn: monthEnd,
      };
    }

    // ── Owner mode (عقاري): the month on the cash basis, by property ──
    let aqari: any = null;
    if (variant === "aqari") {
      const pp: any = await this.acct.propertyProfitability(scope, { from: monthStart, to: today, lang });
      const props = (pp.rows as any[]).filter((r) => r.propertyId != null);
      const collected = props.reduce((t, r) => t + h(r.collected), 0);
      const billed = props.reduce((t, r) => t + h(r.billed), 0);
      const expenses = (pp.rows as any[]).reduce((t, r) => t + h(r.expenses), 0);
      const units = props.reduce((t, r) => t + (r.units ?? 0), 0);
      const leased = props.reduce((t, r) => t + (r.leased ?? 0), 0);
      // The income statement's view of the same month (accrual: rent earned when due), and how much of the cash
      // collected was paid ahead for a later installment (accountant 30 Nov 2026, عقاري notes 1–2: the home said
      // 17,385 and 140% while the income statement said 12,385 — the 5,000 was December's installment paid early).
      const revenue = props.reduce((t, r) => t + h(r.revenue), 0) + (pp.rows as any[]).filter((r) => r.propertyId == null).reduce((t, r) => t + h(r.revenue), 0);
      const adv = await this.pool.query(
        `select coalesce(sum(pc.amount), 0)::text as v from payment_collections pc join payments p on p.id = pc.payment_id and p.user_id = pc.user_id
          where pc.user_id = $1 and pc.collected_date between $2::date and $3::date and p.due_date > $4::date and p.deleted_at is null`,
        [scope, monthStart, today, monthEnd]);
      const advance = Math.min(h(adv.rows[0]?.v ?? "0"), Math.max(0, collected));
      // The month's income statement straight from the ledger (accountant, 3 Dec 2026, عقاري 1 + 5: the home said
      // «accrual: 5,500» under a header «revenue on collection», and 2,000 expenses against 2,115 in the income statement —
      // the 115 is VAT that cannot be recovered, booked to 5500). Revenue and expenses are the revenue / expense
      // accounts of the month, the closing entry excluded, so the figure is the income statement's to the riyal.
      const pnl = await this.pool.query(
        `select coalesce(sum(l.credit - l.debit) filter (where a.type = 'revenue'), 0)::text as rev,
                coalesce(sum(l.debit - l.credit) filter (where a.type = 'expense'), 0)::text as exp
           from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
           join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
          where l.user_id = $1 and a.type in ('revenue', 'expense') and l.entry_date between $2::date and $3::date and e.origin <> 'closing'`,
        [scope, monthStart, today]);
      const ledgerRevenue = h(pnl.rows[0]?.rev ?? "0");
      const ledgerExpenses = h(pnl.rows[0]?.exp ?? "0");
      const shownExpenses = Math.max(expenses, ledgerExpenses);
      // Accountant round 3 (7 Dec 2026, عقاري 1 + 5 — the same card asked about in rounds 1 and 2): the cards mixed
      // three definitions (cash received this month 2,500 / 20%, the income statement 5,500, the invoice's 7,500 / 60%).
      // Now: «صافي الشهر» IS the income statement (ledger revenue − expenses); «إيجار محصّل» is what was paid toward
      // THIS month's dues whatever day it was paid (so December's installment paid on 30 Nov counts in December, like
      // the invoice and the revenue), with the part paid before the month named; properties use the ledger too.
      const dues = await this.pool.query(
        `select p.description, pc.amount::text as amount, (pc.collected_date < $2::date) as early
           from payment_collections pc join payments p on p.id = pc.payment_id and p.user_id = pc.user_id
          where pc.user_id = $1 and p.deleted_at is null and p.due_date between $2::date and $3::date and pc.collected_date <= $4::date`,
        [scope, monthStart, monthEnd, today]);
      let paidForDues = 0, paidEarly = 0;
      for (const r of dues.rows as Array<{ description: string | null; amount: string; early: boolean }>) {
        if (installmentNature(r.description) === "deposit") continue;
        paidForDues += h(r.amount);
        if (r.early) paidEarly += h(r.amount);
      }
      const monthRevenue = ledgerRevenue || revenue;
      aqari = {
        month, net: M(monthRevenue - shownExpenses), collected: M(collected), billed: M(billed),
        paidForDues: M(paidForDues), paidEarly: M(paidEarly), cashIn: M(collected),
        duesPct: billed > 0 ? Math.round((paidForDues * 100) / billed) : null,
        revenue: M(ledgerRevenue || revenue), incomeNet: M((ledgerRevenue || revenue) - shownExpenses), advance: M(advance), collectedForMonth: M(collected - advance),
        rentBasis: (await this.pool.query(`select to_jsonb(f) ->> 'rent_revenue_basis' as b from finance_settings f where f.account_user_id = $1`, [scope])).rows[0]?.b === "cash" ? "cash" : "accrual",
        collectionPct: billed > 0 ? Math.round((collected * 100) / billed) : null, expenses: M(shownExpenses),
        occupancy: { units, leased, vacant: Math.max(0, units - leased) },
        properties: props.map((r) => ({
          propertyId: r.propertyId, name: r.propertyName, collected: r.collected, revenue: r.revenue, expenses: r.expenses,
          net: M(h(r.revenue) - h(r.expenses)), units: r.units, leased: r.leased,
        })),
        upcoming: upcomingItems.slice(0, 3).map(itemOut),
      };
    }

    // ── «مطلوب منك» ──
    const todo: Array<{ key: string; count: number; amount?: string; target: string; tone: "red" | "amber" }> = [];
    if (drafts > 0) todo.push({ key: "draftInvoices", count: drafts, target: "v2Documents", tone: "red" });
    if (postingErrors > 0) todo.push({ key: "postingErrors", count: postingErrors, target: "postingErrors", tone: "red" });
    if (unreconciled.total > 0) todo.push({ key: "unreconciled", count: unreconciled.total, target: "banksCash", tone: "amber" });
    if (overdueItems.length > 0) todo.push({ key: "overdue", count: overdueTenants.size, amount: overdue.amount, target: "arAging", tone: "amber" });
    if (cash.negative.length > 0) todo.push({ key: "negativeBank", count: cash.negative.length, target: "banksCash", tone: "red" });
    if (controls && controls.failed > 0) todo.push({ key: "controls", count: controls.failed, target: "controls", tone: "red" });
    // finance-v2: only an ended month waits for closing; the current month is not a task yet (accountant round 5, 13 Dec).
    if (close && close.ended) todo.push({ key: "close", count: 1, target: "monthlyClose", tone: "amber" });

    return {
      asOf: today, month, variant, mode: s.mode,
      trust, available, income, overdue, expected30, controls, cash, unreconciled, close, drafts, postingErrors, todo, recent, aqari,
      badges: {
        landlords: available ? available.landlordsDue : null,
        tenants: overdue.amount,
        banks: unreconciled.total + cash.negative.length,
        bankNegative: cash.negative.length > 0,
        properties: aqari ? aqari.properties.length : null,
      },
    };
  }

  /** Σ (credit − debit) on the account with this system key up to `asOf` (credit-positive when `credit`), halalas. */
  private async balanceOf(scope: number, systemKey: string, asOf: string, credit: boolean): Promise<number> {
    const r = await this.pool.query(
      `select coalesce(sum(l.credit - l.debit), 0)::text as v from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
        where l.user_id = $1 and a.system_key = $2 and l.entry_date <= $3::date`, [scope, systemKey, asOf]);
    const v = h(r.rows[0]?.v ?? "0");
    return credit ? v : -v;
  }

  /** The office's revenue booked in the month (the closing entry excluded, as in the income statement), halalas. */
  private async monthRevenue(scope: number, from: string, to: string) {
    const r = await this.pool.query(
      `select coalesce(sum(l.credit - l.debit), 0)::text as total,
              coalesce(sum(l.credit - l.debit) filter (where a.system_key = 'commission_revenue'), 0)::text as com,
              coalesce(sum(l.credit - l.debit) filter (where a.system_key = 'agency_fee_revenue'), 0)::text as fee
         from journal_lines l join accounts a on a.id = l.account_id and a.user_id = l.user_id
         join journal_entries e on e.id = l.entry_id and e.user_id = l.user_id
        where l.user_id = $1 and a.type = 'revenue' and l.entry_date between $2::date and $3::date and e.origin <> 'closing'`, [scope, from, to]);
    const x = r.rows[0] ?? {};
    return { total: h(x.total ?? "0"), commission: h(x.com ?? "0"), agencyFee: h(x.fee ?? "0") };
  }

  /**
   * Bank lines still to reconcile, per active bank account (cash boxes are counted, not reconciled): statement lines
   * left unmatched, plus ledger lines on the account after its last reconciled statement that no match covers.
   */
  private async unreconciled(scope: number) {
    const r = await this.pool.query(
      `select b.id, coalesce(sl.n, 0)::int as statement, coalesce(jl.n, 0)::int as ledger
         from bank_accounts b
         left join lateral (select count(*) as n from bank_statement_lines x join bank_statements s on s.id = x.statement_id and s.user_id = x.user_id
                            where x.user_id = b.user_id and s.bank_account_id = b.id and s.status = 'open' and x.match_status = 'unmatched') sl on true
         left join lateral (select max(st.period_to) as d from bank_statements st where st.user_id = b.user_id and st.bank_account_id = b.id and st.status = 'reconciled') last on true
         left join lateral (select count(*) as n from journal_lines l
                             where l.user_id = b.user_id and l.account_id = b.gl_account_id and (last.d is null or l.entry_date > last.d)
                               and not exists (select 1 from bank_matches m where m.journal_line_id = l.id)
                               -- Ledger lines wait for a statement only once one was uploaded: before that the banks page shows 0
                               -- and the home showed "14 to reconcile" (accountant, 3 Dec 2026, note 4).
                               and exists (select 1 from bank_statements st2 where st2.user_id = b.user_id and st2.bank_account_id = b.id)) jl on true
        where b.user_id = $1 and b.is_active and b.kind = 'bank'`, [scope]);
    const byAccount = r.rows.map((x: any) => ({ bankAccountId: Number(x.id), statement: x.statement, ledger: x.ledger }));
    // The count is the banks page's: uploaded statement lines still unmatched (accountant, 3 Dec 2026, note 4 — the two
    // counters disagreed, 14 here and 0 there). The ledger side stays per account for whoever needs it.
    return { total: byAccount.reduce((t, x) => t + x.statement, 0), ledger: byAccount.reduce((t, x) => t + x.ledger, 0), byAccount };
  }

  private async latestControls(scope: number) {
    const r = await this.pool.query(
      `select to_char(as_of, 'YYYY-MM-DD') as as_of, ran_at, total, passed, failed, not_applicable
         from finance_control_runs where user_id = $1 order by ran_at desc, id desc limit 1`, [scope]);
    const x = r.rows[0];
    if (!x) return null;
    return { asOf: x.as_of, ranAt: new Date(x.ran_at).toISOString(), total: x.total, passed: x.passed, failed: x.failed, notApplicable: x.not_applicable };
  }

  /** The first open period that has started: the one the monthly close has to shut next. */
  private async nextClose(scope: number, today: string) {
    const r = await this.pool.query(
      `select id, fiscal_year, period_no, to_char(starts_on,'YYYY-MM-DD') as starts_on, to_char(ends_on,'YYYY-MM-DD') as ends_on, status
         from fiscal_periods fp where user_id = $1 and status = 'open' and starts_on <= $2::date
          -- finance-v2: accountant round 5 (13 Dec): months before the ledger's first entry never need closing (the
          -- close itself skips them since round 4), so the home must not point at them either.
          and ends_on >= coalesce((select min(e.entry_date) from journal_entries e where e.user_id = fp.user_id), $2::date)
        order by starts_on limit 1`, [scope, today]);
    const x = r.rows[0];
    if (!x) return null;
    return { periodId: Number(x.id), fiscalYear: x.fiscal_year, periodNo: x.period_no, month: String(x.starts_on).slice(0, 7), startsOn: x.starts_on, endsOn: x.ends_on, ended: x.ends_on < today };
  }

  private async draftDocuments(scope: number): Promise<number> {
    const r = await this.pool.query(
      `select count(*)::int as n from simple_invoices where user_id = $1 and status::text = 'draft' and deleted_at is null`, [scope]);
    return r.rows[0]?.n ?? 0;
  }

  private async postingErrors(scope: number): Promise<number> {
    const r = await this.pool.query(`select count(*)::int as n from ledger_outbox where user_id = $1 and status = 'failed'`, [scope]);
    return r.rows[0]?.n ?? 0;
  }

  /** The latest posted entries that moved a cash, bank or trust account, with the signed cash movement and its account. */
  private async recent(scope: number, limit: number, lang: "ar" | "en" = "ar") {
    const r = await this.pool.query(
      `select e.id::int as id, e.entry_no, to_char(e.entry_date,'YYYY-MM-DD') as d, e.memo, e.source_type, e.source_id::int as source_id,
              sum(l.debit - l.credit)::text as amount, sum(l.debit)::text as moved_in,
              -- The voucher behind an entry that carries no memo (accountant, 3 Dec 2026, note 10: payouts and collections
              -- showed «—»; a payout did not show its PV number).
              case e.source_type
                when 'landlord_payout' then (select v.number from finance_payout_vouchers v where v.user_id = e.user_id and v.payout_id = e.source_id limit 1)
                when 'payment_collection' then (select pc.receipt_number from payment_collections pc where pc.user_id = e.user_id and pc.id = e.source_id)
                when 'supplier_payment' then (select sp.number from supplier_payments sp where sp.user_id = e.user_id and sp.id = e.source_id)
              end as voucher_no,
              bool_or(l.account_id in (select gl_account_id from bank_accounts where user_id = $1 and is_trust)) as trust,
              -- The cash / bank account(s) the entry actually moved (accountant 30 Nov 2026, office note 4: a payment from
              -- the cash box was labelled «بنك المكتب»).
              (select json_agg(json_build_object('id', b.id, 'kind', b.kind, 'nameAr', b.name_ar, 'nameEn', b.name_en, 'isTrust', b.is_trust) order by b.is_trust desc, b.id)
                 from bank_accounts b where b.user_id = $1 and b.gl_account_id in (
                   select x.account_id from journal_lines x where x.entry_id = e.id and x.user_id = e.user_id)) as accounts,
              (select si.number from journal_lines x join simple_invoices si on si.id = x.document_id and si.user_id = x.user_id
                where x.entry_id = e.id and x.user_id = e.user_id and x.document_id is not null limit 1) as doc_no
         from journal_entries e
         join journal_lines l on l.entry_id = e.id and l.user_id = e.user_id
        where e.user_id = $1 and e.status = 'posted'
          and l.account_id in (select gl_account_id from bank_accounts where user_id = $1 and gl_account_id is not null)
        group by e.id order by e.entry_date desc, e.id desc limit ${Math.max(1, Math.min(limit, 20))}`, [scope]);
    const ar = lang !== "en";
    const fallback = (x: any): string | null => {
      const v = x.voucher_no ? String(x.voucher_no) : null;
      switch (x.source_type) {
        case "landlord_payout": return [v && (ar ? `سند صرف ${v}` : `Payment voucher ${v}`), ar ? "تحويل للمؤجر" : "Payout to landlord"].filter(Boolean).join(" · ");
        case "payment_collection": return [v && (ar ? `سند قبض ${v}` : `Receipt ${v}`), x.doc_no && (ar ? `فاتورة ${x.doc_no}` : `invoice ${x.doc_no}`), ar ? "تحصيل" : "Collection"].filter(Boolean).join(" · ");
        case "supplier_payment": return [v && (ar ? `سند صرف ${v}` : `Payment voucher ${v}`), ar ? "سداد مورد" : "Supplier payment"].filter(Boolean).join(" · ");
        default: return null;
      }
    };
    return r.rows.map((x: any) => {
      const net = h(x.amount);
      const accts = Array.isArray(x.accounts) ? x.accounts : [];
      // A transfer between two of the account's own banks nets to 0 across them: show the amount moved (note 8).
      const transfer = net === 0 && accts.length > 1;
      return {
      entryId: x.id, entryNo: x.entry_no, documentNumber: x.doc_no ?? x.voucher_no ?? null, date: x.d, memo: x.memo ?? fallback(x),
      sourceType: x.source_type, sourceId: x.source_id, amount: M(transfer ? h(x.moved_in) : net), transfer, account: x.trust ? "trust" : "office",
      accounts: (Array.isArray(x.accounts) ? x.accounts : []).map((b: any) => ({
        id: Number(b.id), kind: b.kind as "bank" | "cash", isTrust: b.isTrust === true, name: (lang === "en" ? b.nameEn || b.nameAr : b.nameAr) ?? null,
      })),
    };
    });
  }
}

