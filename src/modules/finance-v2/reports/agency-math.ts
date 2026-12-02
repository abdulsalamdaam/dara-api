/**
 * Pure helpers of the agency reports (accountant phase 2/3, R1–R4): how a
 * landlord-payable (2121) line is classified into the dues columns, which
 * aging bucket an installment falls in, and how commission transfers out of
 * trust are matched to the commission issued (oldest first). No DB, no Nest:
 * `node --test` runs them (agency-math.spec.ts).
 */

/** The columns of «مستحقات المؤجرين» (R1). Every 2121 line lands in exactly one, so Σ columns = the 2121 balance. */
export type DuesColumn = "opening" | "collected" | "expenses" | "commissions" | "paid" | "other";

/** Tenant money credited to (or refunded from) the landlord: collections, refunds, deposits converted / forfeited / applied. */
const COLLECTED = new Set(["E03", "E04", "E20", "E11", "E12", "E12B"]);
/** Expenses and supplier bills charged to the landlord. */
const EXPENSES = new Set(["E18", "E38"]);
/** Commission invoices, their credit notes and commission the landlord paid in cash. */
const COMMISSIONS = new Set(["E15", "E36", "E16"]);
/** Payouts to the landlord. */
const PAID = new Set(["E19"]);

/**
 * A 2121 line's column, from its posting rule and the origin of its entry (a
 * reversal carries its original's rule and origin, so it nets in the same
 * column). The opening journal is «رصيد أول المدة»; manual journals and any
 * other rule are «تسويات».
 */
export function duesColumn(rule: string | null | undefined, rootOrigin: string | null | undefined): DuesColumn {
  if (rootOrigin === "opening") return "opening";
  const r = rule ?? "";
  if (COLLECTED.has(r)) return "collected";
  if (EXPENSES.has(r)) return "expenses";
  if (COMMISSIONS.has(r)) return "commissions";
  if (PAID.has(r)) return "paid";
  return "other";
}

/** Signed halalas per column (credit − debit), as the journal moved 2121. */
export type DuesFigures = Record<DuesColumn, number>;
export const emptyDues = (): DuesFigures => ({ opening: 0, collected: 0, expenses: 0, commissions: 0, paid: 0, other: 0 });

/**
 * The displayed figures: opening, collected and other keep their sign;
 * expenses, commissions and paid show as positive deductions. `due` is the
 * 2121 balance = Σ of the signed columns.
 */
export function duesView(f: DuesFigures) {
  const due = f.opening + f.collected + f.expenses + f.commissions + f.paid + f.other;
  return { opening: f.opening, collected: f.collected, expenses: -f.expenses, commissions: -f.commissions, paid: -f.paid, other: f.other, due };
}

export function addDues(a: DuesFigures, b: DuesFigures): DuesFigures {
  return {
    opening: a.opening + b.opening, collected: a.collected + b.collected, expenses: a.expenses + b.expenses,
    commissions: a.commissions + b.commissions, paid: a.paid + b.paid, other: a.other + b.other,
  };
}

// ─── R4 buckets ─────────────────────────────────────────────────────────────

export type CollectionBucket = "overdue" | "d0_30" | "d31_60" | "d61_90" | "later";
export const COLLECTION_BUCKETS: CollectionBucket[] = ["overdue", "d0_30", "d31_60", "d61_90"];

const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));

/** Whole days from `asOf` to `due` (negative = past due). */
export function daysUntil(asOf: string, due: string): number {
  return Math.round((utc(due) - utc(asOf)) / 86_400_000);
}

/** Overdue (due before asOf); then 0–30, 31–60, 61–90 days ahead; beyond that `later`. */
export function collectionBucket(asOf: string, due: string): CollectionBucket {
  const d = daysUntil(asOf, due);
  if (d < 0) return "overdue";
  if (d <= 30) return "d0_30";
  if (d <= 60) return "d31_60";
  if (d <= 90) return "d61_90";
  return "later";
}

// ─── R3 transfers ───────────────────────────────────────────────────────────

/**
 * Commission moved from trust to the office (E15T transfers carry no landlord)
 * matched to the commission issued, oldest first: each item gets what the
 * transfers cover of its `amount`, never more. Returns the covered amount per
 * item, in the order given (sort the items oldest first before calling).
 */
export function fifoCover(amounts: number[], transferred: number): number[] {
  let left = Math.max(0, transferred);
  return amounts.map((a) => {
    if (a <= 0 || left <= 0) return 0;
    const take = Math.min(a, left);
    left -= take;
    return take;
  });
}

/** Weighted average rate in percent (2 dp) of Σ commission over Σ base, or null with no base. */
export function averageRate(commission: number, base: number): string | null {
  if (base <= 0) return null;
  return (Math.round((commission * 10000) / base) / 100).toFixed(2);
}
