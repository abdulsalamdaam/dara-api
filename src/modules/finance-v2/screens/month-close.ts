import { BadRequestException } from "@nestjs/common";
import { fromHalalas, toHalalas } from "../money";
import type { Sql } from "../hooks/sql";
import { riyadhToday } from "../dates";
import { monthLabel, monthSpan, previewMonth, unsentCommission, type MonthPreview } from "../commission-run";
import { scopeAllowsCommission } from "../commission";
import type { ControlEvaluation } from "../controls.service";

/**
 * Screen 07 «الإقفال الشهري» (accountant report p. 13, note 10): the eight
 * ordered steps of a month's close and where each one stands, aggregated from
 * the services that already own them. Read-only — no close logic lives here:
 * every action stays on its own endpoint (commission run, depreciation run,
 * commission transfer, bank reconciliation, control-check run, period close).
 *
 *   1 dueInvoiced   every rent due by month end has its document      control check R19 (due-not-invoiced)
 *   2 postings      nothing pending / failed in the month's outbox,   ledger_outbox, manual_journals
 *                   no manual journal awaiting approval
 *   3 commission    the month's commission run (collected basis)      commission-run.ts previewMonth + runs
 *   4 depreciation  the month's depreciation                          assets.service preview + outbox
 *   5 commissionTransfer trust → office bank                          commission-run.ts unsentCommission
 *   6 bankRec       every active bank account reconciled to month end bank_statements
 *   7 controls      the 21 control checks pass as of month end        controls.service evaluate
 *   8 close         the fiscal period is closed                       fiscal_periods (period-close.service)
 *
 * Status: done | pending | locked | not_applicable. "locked" = not runnable
 * yet (the month has not ended, or an earlier step it depends on is open);
 * step 8 is locked until 1–7 are done or not applicable (the period close
 * itself keeps its written-reason override for a failing control check).
 */

export type StepStatus = "done" | "pending" | "locked" | "not_applicable";
export interface CloseStep {
  no: number;
  key: "dueInvoiced" | "postings" | "commission" | "depreciation" | "commissionTransfer" | "bankRec" | "controls" | "close";
  status: StepStatus;
  /** Why locked / not applicable (a code the web translates). */
  reason: string | null;
  count: number | null;
  amount: string | null;
  detail: Record<string, unknown>;
}
export interface MonthClose {
  month: string;
  label: { ar: string; en: string };
  start: string;
  end: string;
  /** The month's work (commission, depreciation) may run from its last day; the period closes the day after. */
  monthEnded: boolean;
  availableFrom: string;
  period: { id: number; status: string; periodNo: number; fiscalYear: number; endsOn: string } | null;
  steps: CloseStep[];
  done: number;
  total: number;
}

export interface MonthCloseDeps {
  /** controls.service evaluate (read-only). */
  evaluate: (scope: number, asOf: string) => Promise<ControlEvaluation>;
  /** assets.service preview for the month: missing events and the depreciation total; null when it cannot run. */
  depreciationPreview?: (scope: number, month: string) => Promise<{ count: number; depreciationTotal: string } | null>;
}

const S = (h: number) => fromHalalas(h);
const fine = (s: StepStatus) => s === "done" || s === "not_applicable";

export function parseMonth(v: unknown) {
  const span = monthSpan(v);
  if (!span || String(v).trim().length !== 7) throw new BadRequestException({ error: "BAD_MONTH", message: "period must be YYYY-MM" });
  return span;
}

export async function monthClose(q: Sql, scope: number, month: string, deps: MonthCloseDeps, today = riyadhToday()): Promise<MonthClose> {
  const span = parseMonth(month);
  const monthEnded = span.end <= today;
  const [s] = await q.rows(`select accounting_mode as mode from finance_settings where account_user_id = $1`, [scope]);
  const manager = s?.mode === "manager";
  const commissionPlan = manager && (await scopeAllowsCommission(q, scope));
  const steps: CloseStep[] = [];
  const step = (x: Omit<CloseStep, "count" | "amount" | "detail" | "reason"> & Partial<CloseStep>): CloseStep =>
    ({ count: null, amount: null, detail: {}, reason: null, ...x });

  // ── 1 + 7: the control checks as of the month end (or today, while the month runs) ──
  const asOf = span.end < today ? span.end : today;
  const ev = await deps.evaluate(scope, asOf);
  const r19 = ev.checks.find((c) => c.checkId === "R19");
  const r19Count = r19 ? (r19.rows?.length ?? 0) : 0;
  steps.push(step({
    no: 1, key: "dueInvoiced",
    status: !r19 || r19.result === "not_applicable" || r19.result === "unavailable" ? (r19?.result === "unavailable" ? "pending" : "not_applicable")
      : r19.result === "pass" ? "done" : "pending",
    reason: r19?.result === "unavailable" ? "unavailable" : null,
    count: r19Count, amount: r19?.difference ?? null, detail: { checkId: "R19", value1: r19?.value1 ?? null, value2: r19?.value2 ?? null },
  }));

  // ── 2: postings of the month ──
  const [pend] = await q.rows(
    `select count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'failed')::int as failed
       from ledger_outbox where user_id = $1 and status in ('pending','failed') and occurred_on between $2::date and $3::date`,
    [scope, span.start, span.end]);
  const [mj] = await q.rows(
    `select count(*) filter (where status = 'submitted')::int as submitted from manual_journals where user_id = $1 and entry_date between $2::date and $3::date`,
    [scope, span.start, span.end]);
  const open2 = Number(pend?.pending ?? 0) + Number(pend?.failed ?? 0) + Number(mj?.submitted ?? 0);
  steps.push(step({
    no: 2, key: "postings", status: open2 === 0 ? "done" : "pending", count: open2,
    detail: { pending: Number(pend?.pending ?? 0), failed: Number(pend?.failed ?? 0), manualSubmitted: Number(mj?.submitted ?? 0) },
  }));

  // ── 3: the month's commission run ──
  let pv: MonthPreview | null = null;
  let s3: CloseStep;
  if (!commissionPlan) {
    s3 = step({ no: 3, key: "commission", status: "not_applicable", reason: manager ? "plan" : "owner_mode" });
  } else {
    pv = await previewMonth(q, scope, span.month, today);
    const [issued] = await q.rows(
      `select coalesce(sum(net), 0)::text as net, coalesce(sum(collected), 0)::text as collected, count(*)::int as n
         from finance_commission_runs where user_id = $1 and month = $2::date and status = 'issued'`, [scope, span.start]);
    const waiting = pv.landlords.filter((l) => l.existingRunId == null && !l.skip && toHalalas(l.total) > 0);
    const pendingNet = waiting.reduce((t, l) => t + toHalalas(l.net), 0);
    const detail = {
      blocked: pv.blocked, issuedRuns: Number(issued?.n ?? 0), issuedNet: S(toHalalas(issued?.net ?? "0")),
      pendingNet: S(pendingNet), landlords: waiting.length, collected: pv.totals.collected,
    };
    const amount = S(toHalalas(issued?.net ?? "0") + pendingNet);
    if (pv.blocked === "MONTH_NOT_ENDED") s3 = step({ no: 3, key: "commission", status: "locked", reason: "month_not_ended", amount: S(toHalalas(pv.totals.net)), count: pv.landlords.length, detail });
    else if (pv.blocked === "BASIS_BILLED" || pv.blocked === "BEFORE_CUTOVER" || pv.blocked === "NOT_MANAGER_MODE") s3 = step({ no: 3, key: "commission", status: "not_applicable", reason: pv.blocked.toLowerCase(), detail });
    else if (pv.blocked) s3 = step({ no: 3, key: "commission", status: "locked", reason: pv.blocked.toLowerCase(), detail });
    else s3 = step({ no: 3, key: "commission", status: waiting.length === 0 ? "done" : "pending", amount, count: waiting.length, detail });
  }
  steps.push(s3);

  // ── 4: depreciation ──
  const [fa] = await q.rows(
    `select (to_regclass('fixed_assets') is not null) as ok`);
  const assets = fa?.ok ? Number((await q.rows(`select count(*)::int as n from fixed_assets where user_id = $1 and status <> 'void'`, [scope]))[0]?.n ?? 0) : 0;
  if (!assets) {
    steps.push(step({ no: 4, key: "depreciation", status: "not_applicable", reason: "no_assets" }));
  } else {
    const [posted] = await q.rows(
      `select coalesce(sum((payload->'facts'->>'amount')::numeric(14,2)), 0)::text as total, count(*)::int as n
         from ledger_outbox where user_id = $1 and event = $2 and status in ('pending','posted')`, [scope, `dep:${span.month}`]);
    const postedTotal = toHalalas(posted?.total ?? "0");
    if (!monthEnded) {
      steps.push(step({ no: 4, key: "depreciation", status: "locked", reason: "month_not_ended", amount: S(postedTotal), count: assets }));
    } else {
      const p = deps.depreciationPreview ? await deps.depreciationPreview(scope, span.month) : null;
      const missing = p?.count ?? 0;
      const total = postedTotal + toHalalas(p?.depreciationTotal ?? "0");
      // finance-v2: assets exist but none depreciates in this month (bought later, or fully depreciated): nothing to
      // run, so «لا ينطبق» like the commission step — not «مكتمل · 0.00» (accountant round 5, 13 Dec).
      if (missing === 0 && total === 0) {
        steps.push(step({ no: 4, key: "depreciation", status: "not_applicable", reason: "no_depreciation", count: 0, detail: { assets, posted: "0.00", pending: "0.00" } }));
      } else steps.push(step({
        no: 4, key: "depreciation", status: missing === 0 ? "done" : "pending", count: missing,
        amount: S(postedTotal + toHalalas(p?.depreciationTotal ?? "0")), detail: { assets, posted: S(postedTotal), pending: p?.depreciationTotal ?? "0.00" },
      }));
    }
  }

  // ── 5: commission transfer trust → office bank ──
  if (s3.status === "not_applicable" && !commissionPlan) {
    steps.push(step({ no: 5, key: "commissionTransfer", status: "not_applicable", reason: s3.reason }));
  } else {
    const u = await unsentCommission(q, scope);
    if (u.unsent <= 0) steps.push(step({ no: 5, key: "commissionTransfer", status: s3.status === "pending" || s3.status === "locked" ? "locked" : "done", reason: s3.status === "pending" || s3.status === "locked" ? "after_step_3" : null, amount: "0.00", detail: { booked: S(u.booked), transferred: S(u.transferred) } }));
    else steps.push(step({ no: 5, key: "commissionTransfer", status: s3.status === "pending" || s3.status === "locked" ? "locked" : "pending", reason: s3.status === "pending" || s3.status === "locked" ? "after_step_3" : null, amount: S(u.unsent), detail: { booked: S(u.booked), transferred: S(u.transferred) } }));
  }

  // ── 6: bank reconciliation of every active bank account with movement to month end ──
  const banks = await q.rows(
    `select b.id, b.name_ar, b.name_en, b.is_trust,
            (select max(to_char(s.period_to,'YYYY-MM-DD')) from bank_statements s where s.user_id = b.user_id and s.bank_account_id = b.id and s.status = 'reconciled') as reconciled_to,
            exists (select 1 from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id and l.entry_date <= $2::date) as moved
       from bank_accounts b where b.user_id = $1 and b.is_active and b.kind = 'bank' order by b.is_trust desc, b.id`, [scope, span.end]);
  const relevant = banks.filter((b: any) => b.moved === true);
  const behind = relevant.filter((b: any) => !b.reconciled_to || b.reconciled_to < span.end);
  steps.push(step({
    no: 6, key: "bankRec",
    status: !relevant.length ? "not_applicable" : !monthEnded ? "locked" : behind.length === 0 ? "done" : "pending",
    reason: !relevant.length ? "no_bank_movement" : !monthEnded ? "month_not_ended" : null,
    count: behind.length,
    detail: { accounts: relevant.map((b: any) => ({ id: Number(b.id), nameAr: b.name_ar, nameEn: b.name_en, isTrust: b.is_trust === true, reconciledTo: b.reconciled_to ?? null })) },
  }));

  // ── 7: the control checks ──
  const failing = [...ev.checks, ...ev.additional].filter((c) => c.result === "fail");
  steps.push(step({
    no: 7, key: "controls", status: failing.length === 0 ? "done" : "pending", count: failing.length,
    detail: {
      asOf, total: ev.summary.total, passed: ev.summary.passed, failed: ev.summary.failed, warnings: ev.summary.warnings, notApplicable: ev.summary.notApplicable,
      failing: failing.map((c) => ({ no: c.no, checkId: c.checkId, label: c.label, difference: c.difference })),
    },
  }));

  // ── 8: the period ──
  const [p] = await q.rows(
    `select id, status, period_no, fiscal_year, to_char(ends_on,'YYYY-MM-DD') as ends_on from fiscal_periods
      where user_id = $1 and starts_on <= $2::date and ends_on >= $2::date order by starts_on desc limit 1`, [scope, span.start]);
  const period = p ? { id: Number(p.id), status: String(p.status), periodNo: Number(p.period_no), fiscalYear: Number(p.fiscal_year), endsOn: p.ends_on } : null;
  const prior = steps.every((x) => fine(x.status));
  const closed = period && (period.status === "closed" || period.status === "locked");
  steps.push(step({
    no: 8, key: "close",
    status: !period ? "not_applicable" : closed ? "done" : period.endsOn >= today ? "locked" : prior ? "pending" : "locked",
    reason: !period ? "no_period" : closed ? null : period.endsOn >= today ? "period_not_ended" : prior ? (period.periodNo === 12 ? "use_close_year" : null) : "steps_open",
    detail: { periodId: period?.id ?? null, periodStatus: period?.status ?? null, periodNo: period?.periodNo ?? null, blockingControls: ev.blocking },
  }));

  return {
    month: span.month, label: monthLabel(span.month), start: span.start, end: span.end, monthEnded, availableFrom: span.end,
    period, steps, done: steps.filter((x) => fine(x.status)).length, total: steps.length,
  };
}
