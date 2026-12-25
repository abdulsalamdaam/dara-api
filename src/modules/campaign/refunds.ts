import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  accountLimitAddonsTable, promotionRedemptionsTable, refundRequestsTable, subscriptionPaymentsTable, usersTable,
} from "@dara/database";
import type { Drizzle } from "../../database/database.module";
import { syncSharedSubscription } from "../../common/linked-accounts";
import { lotOfPayment, POINTS_ADDON_KEY, pointsPolicy, readSetting, unusedValue, withdrawLot } from "./points";

/**
 * The money-back guarantee.
 *
 * A new customer gets the full price of the FIRST subscription back within
 * `days` of paying, used or not. Points are separate: only the unused part of
 * a purchase comes back, within the points policy's days.
 *
 * Dara's staff decide and send the money back at the payment gateway; nothing
 * here moves money. `approve` ends what was bought at once, `refunded` records
 * the transfer reference. The payment row itself stays `paid`: its invoice was
 * issued, and a late gateway notification must never activate it again.
 */

export const REFUND_POLICY_KEY = "refund_policy";
const DAY = 86_400_000;

export interface RefundPolicy { days: number; processingDays: number }

export function coerceRefundPolicy(v: any): RefundPolicy {
  const n = (x: unknown, min: number, max: number, d: number) => { const k = Math.floor(Number(x)); return x != null && x !== "" && k >= min && k <= max ? k : d; };
  return { days: n(v?.days, 0, 365, 14), processingDays: n(v?.processingDays, 1, 60, 14) };
}
export const refundPolicy = async (db: Drizzle) => coerceRefundPolicy(await readSetting(db, REFUND_POLICY_KEY));

type Payment = typeof subscriptionPaymentsTable.$inferSelect;

export interface RefundableView {
  paymentId: number; kind: "subscription" | "points"; description: string | null; plan: string; billingCycle: string;
  paidAt: string; deadline: string; paidAmount: number; refundAmount: number;
}

async function firstSubscriptionId(db: Drizzle, userId: number): Promise<{ first: number | null; count: number }> {
  const rows = await db.select({ id: subscriptionPaymentsTable.id }).from(subscriptionPaymentsTable)
    .where(and(eq(subscriptionPaymentsTable.userId, userId), eq(subscriptionPaymentsTable.status, "paid"), eq(subscriptionPaymentsTable.kind, "subscription")))
    .orderBy(asc(subscriptionPaymentsTable.paidAt), asc(subscriptionPaymentsTable.id));
  return { first: rows[0]?.id ?? null, count: rows.length };
}

/** What this payment can be refunded for now, or null. */
async function refundable(db: Drizzle, p: Payment, now: Date): Promise<RefundableView | null> {
  if (p.status !== "paid" || !p.paidAt) return null;
  const paidAmount = Number(p.amount);
  const base = { paymentId: p.id, description: p.description, plan: p.plan, billingCycle: p.billingCycle, paidAt: p.paidAt.toISOString(), paidAmount };
  if (p.kind === "subscription") {
    const { days } = await refundPolicy(db);
    const deadline = new Date(p.paidAt.getTime() + days * DAY);
    if (now > deadline || (await firstSubscriptionId(db, p.userId)).first !== p.id) return null;
    return { ...base, kind: "subscription", deadline: deadline.toISOString(), refundAmount: paidAmount };
  }
  const [addon] = p.addonId == null ? [] : await db.select({ key: accountLimitAddonsTable.limitKey }).from(accountLimitAddonsTable).where(eq(accountLimitAddonsTable.id, p.addonId));
  if (addon?.key !== POINTS_ADDON_KEY) return null;
  const { refundDays } = await pointsPolicy(db);
  const deadline = new Date(p.paidAt.getTime() + refundDays * DAY);
  const value = unusedValue(paidAmount, await lotOfPayment(db, p.id));
  if (now > deadline || value <= 0) return null;
  return { ...base, kind: "points", deadline: deadline.toISOString(), refundAmount: value };
}

export async function myRefunds(db: Drizzle, userId: number, now = new Date()) {
  const [policy, requests, payments] = await Promise.all([
    refundPolicy(db),
    db.select().from(refundRequestsTable).where(eq(refundRequestsTable.userId, userId)).orderBy(desc(refundRequestsTable.id)),
    db.select().from(subscriptionPaymentsTable).where(and(eq(subscriptionPaymentsTable.userId, userId), eq(subscriptionPaymentsTable.status, "paid"))),
  ]);
  const taken = new Set(requests.filter((r) => r.status !== "rejected").map((r) => r.paymentId));
  const eligible: RefundableView[] = [];
  for (const p of payments) {
    if (taken.has(p.id)) continue;
    const v = await refundable(db, p, now);
    if (v) eligible.push(v);
  }
  return {
    policy, eligible,
    requests: requests.map((r) => ({
      id: r.id, paymentId: r.paymentId, kind: r.kind, status: r.status, reason: r.reason, refundAmount: Number(r.refundAmount),
      decisionNote: r.decisionNote, createdAt: r.createdAt, decidedAt: r.decidedAt, refundedAt: r.refundedAt, refundReference: r.refundReference,
    })),
  };
}

export async function requestRefund(db: Drizzle, userId: number, paymentId: number, reasonRaw: unknown, now = new Date()) {
  const reason = String(reasonRaw ?? "").trim().slice(0, 1000);
  if (reason.length < 3) throw new BadRequestException("اكتب سبب طلب الاسترداد · Write the reason for the refund");
  const [p] = await db.select().from(subscriptionPaymentsTable).where(and(eq(subscriptionPaymentsTable.id, paymentId), eq(subscriptionPaymentsTable.userId, userId)));
  if (!p) throw new NotFoundException("الدفعة غير موجودة · Payment not found");
  const v = await refundable(db, p, now);
  if (!v) throw new BadRequestException({ code: "NOT_REFUNDABLE", message: "هذه الدفعة خارج مدة ضمان الاسترداد أو غير مشمولة به · This payment is not covered by the refund guarantee" });
  const [row] = await db.insert(refundRequestsTable).values({
    userId, paymentId, kind: v.kind, reason, paidAmount: v.paidAmount.toFixed(2), refundAmount: v.refundAmount.toFixed(2),
  }).onConflictDoNothing().returning();
  if (!row) throw new ConflictException({ code: "REFUND_EXISTS", message: "يوجد طلب استرداد لهذه الدفعة · A refund request already exists for this payment" });
  return row;
}

type Decision = { action: "approve" | "reject" | "refunded"; note?: unknown; reference?: unknown };

/** requested → approved | rejected; approved → refunded. Each step is a conditional update, so it happens once. */
export async function decideRefund(db: Drizzle, id: number, adminId: number, d: Decision, now = new Date()) {
  const [r] = await db.select().from(refundRequestsTable).where(eq(refundRequestsTable.id, id));
  if (!r) throw new NotFoundException("Refund request not found");
  const note = String(d.note ?? "").trim().slice(0, 1000) || null;
  const step = async (tx: Drizzle, from: "requested" | "approved", set: Partial<typeof refundRequestsTable.$inferInsert>) => {
    const [row] = await tx.update(refundRequestsTable).set(set).where(and(eq(refundRequestsTable.id, id), eq(refundRequestsTable.status, from))).returning();
    if (!row) throw new ConflictException("حالة الطلب تغيّرت، حدّث الصفحة · The request changed; refresh");
    return row;
  };
  const decided = { decidedBy: adminId, decidedAt: now, decisionNote: note };
  if (d.action === "reject") {
    if (!note) throw new BadRequestException("اكتب سبب الرفض · Write the reason");
    return step(db, "requested", { status: "rejected", ...decided });
  }
  if (d.action === "refunded") {
    const reference = String(d.reference ?? "").trim().slice(0, 200);
    if (!reference) throw new BadRequestException("اكتب رقم عملية الاسترداد · Write the refund reference");
    return step(db, "approved", { status: "refunded", refundedAt: now, refundReference: reference });
  }
  if (d.action !== "approve") throw new BadRequestException("invalid action");

  const row = await db.transaction(async (raw) => {
    const tx = raw as unknown as Drizzle;
    const done = await step(tx, "requested", { status: "approved", ...decided });
    if (r.kind === "points") {
      // Points used since the request are not refunded.
      const value = await withdrawLot(tx, r.userId, r.paymentId, Number(r.paidAmount), adminId);
      if (value <= 0) throw new BadRequestException("استُخدمت كل نقاط هذه الدفعة · All points of this purchase were used");
      const [u] = await tx.update(refundRequestsTable).set({ refundAmount: value.toFixed(2) }).where(eq(refundRequestsTable.id, id)).returning();
      return u!;
    }
    // A later subscription payment stacked on this one: ending the account's window would take that away too.
    if ((await firstSubscriptionId(tx, r.userId)).count > 1) {
      throw new BadRequestException("للحساب دفعة اشتراك أحدث، عالج الاسترداد يدوياً من صفحة العميل · The account has a newer subscription payment; handle this one by hand");
    }
    await tx.update(usersTable).set({
      subscriptionStatus: "pending_payment", subscriptionEndsAt: now, autoRenew: false, nextBillingAt: null, billingState: "canceled",
    }).where(eq(usersTable.id, r.userId));
    await tx.update(promotionRedemptionsTable).set({ status: "revoked" })
      .where(and(eq(promotionRedemptionsTable.paymentId, r.paymentId), eq(promotionRedemptionsTable.status, "granted")));
    return done;
  });
  if (r.kind === "subscription") await syncSharedSubscription(db, r.userId);
  return row;
}

export async function listRefunds(db: Drizzle, status?: string) {
  const rows = await db.select({
    r: refundRequestsTable, name: usersTable.name, email: usersTable.email, phone: usersTable.phone,
    plan: subscriptionPaymentsTable.plan, billingCycle: subscriptionPaymentsTable.billingCycle, description: subscriptionPaymentsTable.description,
    paidAt: subscriptionPaymentsTable.paidAt, gateway: subscriptionPaymentsTable.gateway, gatewayRef: subscriptionPaymentsTable.gatewayRef,
    moyasarPaymentId: subscriptionPaymentsTable.moyasarPaymentId, chargeType: subscriptionPaymentsTable.chargeType, invoiceNumber: subscriptionPaymentsTable.invoiceNumber,
  }).from(refundRequestsTable)
    .innerJoin(usersTable, eq(usersTable.id, refundRequestsTable.userId))
    .innerJoin(subscriptionPaymentsTable, eq(subscriptionPaymentsTable.id, refundRequestsTable.paymentId))
    .where(status ? inArray(refundRequestsTable.status, status.split(",") as never) : sql`true`)
    .orderBy(desc(refundRequestsTable.id)).limit(500);
  return rows.map(({ r, ...x }) => ({ ...r, paidAmount: Number(r.paidAmount), refundAmount: Number(r.refundAmount), ...x }));
}
