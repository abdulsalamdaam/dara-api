/**
 * Tenant credit on collected rent (agent landlords), DESIGN §4.2.
 *
 * Accountant round 6 (14 Dec, office 8): a credit note on an invoice already collected comes off the landlord's payable
 * (Dr 2121 / Cr 2122): that part of the money is owed back to the tenant, so it may not be transferred to the landlord.
 *
 * That amount depends on what has been collected so far, so it is not the credit note's alone: a collection entered
 * after the note, a refund and a credit application all change it. This is its one definition. Per contract:
 *
 *   for each set of notes covering the same installments: max(0, credited − (charged − collected))
 *   target = Σ of those − what refunds (E20) and applications (E21) already gave back, never below 0
 *
 * Every event that changes it (E06, E03, E04, E12B) posts `target − booked` as Dr 2121 / Cr 2122, and E20 / E21 post the
 * release of what they give back, so the balance is the same whatever order the events were entered in.
 *
 * The lines are recognised by TENANT_CREDIT_SQL: 2121 lines of those rules with doc_class 'credit'. 1122 therefore
 * equals 2122 less this balance (R11), and the money stays in trust as the tenant's (R16).
 */
import { toHalalas } from "../money";
import type { DocumentFacts } from "./facts";
import { cr, dr, sys } from "./lines";
import { SYS } from "./system-keys";
import type { Dims, PostState, RuleLine, TenantCreditState } from "./types";

/** The installments a note covers with their gross amounts, and what it credited (halalas). */
export interface CreditedRent {
  coverage: Array<{ paymentId: number; amount: number }>;
  gross: number;
}

/** Collections: they carry the credit's change on lines of their own beside the ordinary Dr 2122 / Cr 2121. */
const COLLECTION_RULES = ["E03", "E04", "E12B"] as const;
/** Every rule that books or releases a tenant credit. */
export const TENANT_CREDIT_RULES = ["E06", ...COLLECTION_RULES, "E20", "E21"] as const;

const quoted = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(",");
/** Whether a 2121 line is a tenant credit's. `rule` is SQL for the entry's own rule, or its original's for a reversal. */
export const tenantCreditSql = (line: string, rule: string) => `(${line}.doc_class = 'credit' and ${rule} in (${quoted(TENANT_CREDIT_RULES)}))`;
/** A 2121 line of tenant money that `payment_collections` does not show: the credits above and the refunds (E20) themselves. */
export const tenantCreditOrRefundSql = (line: string, rule: string) => `(${tenantCreditSql(line, rule)} or ${rule} = 'E20')`;

const EMPTY: TenantCreditState = { notes: [], collected: {}, booked: 0, released: 0 };

/** Whether a credit note's facts ask for the policy (`openBefore`: facts frozen between 14 and 25 Dec 2026). */
export const comesOffCollected = (f: Pick<DocumentFacts, "treatment" | "offCollected" | "openBefore">): boolean =>
  f.treatment === "agent" && (f.offCollected === true || f.openBefore != null);

/** A credit note's part of the state, from its frozen facts. */
export function creditedRent(f: DocumentFacts): CreditedRent {
  return {
    coverage: f.coverage.map((c) => ({ paymentId: c.paymentId, amount: toHalalas(c.amount) })),
    gross: f.groups.reduce((t, g) => t + toHalalas(g.net) + toHalalas(g.vat), 0),
  };
}

/** What the notes took off money already collected: notes that share an installment are measured together. */
export function creditedBeyondOpen(notes: CreditedRent[], collected: Record<number, number>): number {
  const sets: Array<{ amounts: Map<number, number>; credited: number }> = [];
  for (const n of notes) {
    const merged = { amounts: new Map(n.coverage.map((c) => [c.paymentId, c.amount])), credited: n.gross };
    for (let i = sets.length - 1; i >= 0; i--) {
      const g = sets[i]!;
      if (![...g.amounts.keys()].some((p) => merged.amounts.has(p))) continue;
      for (const [p, a] of g.amounts) if (!merged.amounts.has(p)) merged.amounts.set(p, a);
      merged.credited += g.credited;
      sets.splice(i, 1);
    }
    sets.push(merged);
  }
  return sets.reduce((t, g) => {
    let open = 0;
    for (const [p, amount] of g.amounts) open += amount - (collected[p] ?? 0);
    return t + Math.max(0, g.credited - Math.max(0, open));
  }, 0);
}

const move = (amount: number, dims: Dims): RuleLine[] => [
  ...dr(sys(SYS.lp), amount, dims, { docClass: "credit" }),
  ...cr(sys(SYS.lpu), amount, dims, { docClass: "credit" }),
];

/** The change a credit note or a collection makes to the contract's tenant credit. */
export function tenantCreditChange(s: PostState, change: { note?: CreditedRent; collected?: { paymentId: number; amount: number } }, dims: Dims): RuleLine[] {
  const st = s.tenantCredit ?? EMPTY;
  const notes = change.note ? [...st.notes, change.note] : st.notes;
  if (!notes.length) return [];
  const collected = { ...st.collected };
  if (change.collected) collected[change.collected.paymentId] = (collected[change.collected.paymentId] ?? 0) + change.collected.amount;
  return move(Math.max(0, creditedBeyondOpen(notes, collected) - st.released) - st.booked, dims);
}

/** Money given back to the tenant, or carried to another of his debts, out of the credit already taken off 2121. */
export function tenantCreditRelease(s: PostState, amount: number, dims: Dims): RuleLine[] {
  return move(-Math.min(amount, Math.max(0, s.tenantCredit?.booked ?? 0)), dims);
}
