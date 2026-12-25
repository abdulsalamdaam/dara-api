import { and, eq, sql } from "drizzle-orm";
import { promotionRedemptionsTable, promotionsTable } from "@dara/database";
import type { Drizzle } from "../../database/database.module";
import { isPayablePlan } from "../../common/packages";

/**
 * Promotions: a paid subscription that also grants free months (the launch
 * campaign: pay a year, the second is free).
 *
 * The offer is fixed on the payment row when the payment is OPENED, so what
 * the customer saw is what they get even if the offer ends or changes before
 * the bank confirms. It is granted once, when that payment settles.
 */

type Promotion = typeof promotionsTable.$inferSelect;

export interface OfferView {
  id: number; key: string; nameAr: string; nameEn: string; summaryAr: string; summaryEn: string;
  bonusMonths: number; plans: string[]; cycles: string[]; newCustomersOnly: boolean; endsAt: string | null;
}

export const offerView = (p: Promotion): OfferView => ({
  id: p.id, key: p.key, nameAr: p.nameAr, nameEn: p.nameEn, summaryAr: p.summaryAr, summaryEn: p.summaryEn,
  bonusMonths: p.bonusMonths, plans: p.plans, cycles: p.cycles, newCustomersOnly: p.newCustomersOnly,
  endsAt: p.endsAt ? p.endsAt.toISOString() : null,
});

export async function runningPromotions(db: Drizzle, now = new Date()): Promise<Promotion[]> {
  return db.select().from(promotionsTable).where(and(
    eq(promotionsTable.isActive, true),
    sql`(${promotionsTable.startsAt} is null or ${promotionsTable.startsAt} <= ${now})`,
    sql`(${promotionsTable.endsAt} is null or ${promotionsTable.endsAt} > ${now})`,
  )).orderBy(sql`${promotionsTable.bonusMonths} desc`, promotionsTable.id);
}

export const offerCovers = (p: Pick<Promotion, "plans" | "cycles">, plan: string | null | undefined, cycle: string) =>
  p.cycles.includes(cycle) && (p.plans.length ? p.plans.includes(String(plan)) : isPayablePlan(plan));

/**
 * New customer = no paid subscription yet on this account, on an account
 * linked to it, or on another account of the same commercial registration.
 * `exceptPaymentId`: the payment being settled right now does not count.
 */
export async function isNewCustomer(db: Drizzle, userId: number, exceptPaymentId = 0): Promise<boolean> {
  const r: any = await db.execute(sql`
    select 1 from subscription_payments p
     where p.status = 'paid' and p.kind = 'subscription' and p.id <> ${exceptPaymentId}
       and p.user_id in (
         select ${userId}::int
         union select u.id from users u join users me on me.id = ${userId}
           where u.account_group_id = me.account_group_id
         union select u.id from users u join companies c on c.id = u.company_id
           where nullif(trim(c.commercial_reg), '') = (
             select nullif(trim(mc.commercial_reg), '') from users me join companies mc on mc.id = me.company_id where me.id = ${userId}))
     limit 1`);
  return (r.rows ?? r).length === 0;
}

/** Every offer this account can use now (any plan/cycle) — the checkout picks the one covering the selection. */
export async function offersFor(db: Drizzle, userId: number, now = new Date()): Promise<Promotion[]> {
  const running = await runningPromotions(db, now);
  if (!running.length) return [];
  return (await isNewCustomer(db, userId)) ? running : running.filter((p) => !p.newCustomersOnly);
}

export async function offerFor(db: Drizzle, userId: number, plan: string | null | undefined, cycle: string): Promise<Promotion | null> {
  return (await offersFor(db, userId)).find((p) => offerCovers(p, plan, cycle)) ?? null;
}

/** Tie the offer to a payment row (or clear it when the row is reused without one). */
export async function attachOffer(db: Drizzle, paymentId: number, userId: number, offer: Promotion | null): Promise<void> {
  if (!offer) {
    await db.delete(promotionRedemptionsTable).where(and(eq(promotionRedemptionsTable.paymentId, paymentId), eq(promotionRedemptionsTable.status, "pending")));
    return;
  }
  const v = { promotionId: offer.id, bonusMonths: offer.bonusMonths, newCustomersOnly: offer.newCustomersOnly };
  await db.insert(promotionRedemptionsTable).values({ paymentId, userId, ...v })
    .onConflictDoUpdate({ target: promotionRedemptionsTable.paymentId, set: v, setWhere: eq(promotionRedemptionsTable.status, "pending") });
}

/** The payment settled: grant its offer. Returns the free months to add (0 = none). */
export async function grantOffer(db: Drizzle, paymentId: number, userId: number): Promise<number> {
  const [r] = await db.select().from(promotionRedemptionsTable).where(eq(promotionRedemptionsTable.paymentId, paymentId));
  if (!r || r.status !== "pending") return 0;
  // Two checkouts opened as a "new customer" and both paid: only the first gets it.
  const ok = !r.newCustomersOnly || await isNewCustomer(db, userId, paymentId);
  const [done] = await db.execute(sql`
    update promotion_redemptions r set status = ${ok ? "granted" : "not_granted"}, granted_at = ${ok ? new Date() : null}
     where r.payment_id = ${paymentId} and r.status = 'pending'
       and (${!ok} or not exists (select 1 from promotion_redemptions o where o.user_id = r.user_id and o.promotion_id = r.promotion_id and o.status in ('granted','revoked')))
     returning r.bonus_months`).then((x: any) => x.rows ?? x);
  return ok && done ? Number((done as any).bonus_months) : 0;
}

export function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  d.setMonth(d.getMonth() + months);
  return d;
}
