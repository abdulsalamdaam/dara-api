import { BadRequestException, HttpException, HttpStatus } from "@nestjs/common";
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { appSettingsTable, pointLedgerTable, pointLotsTable, pointServicesTable, type PointLedgerKind } from "@dara/database";
import type { Drizzle } from "../../database/database.module";
import { addMonths } from "./promotions";

/**
 * The points wallet.
 *
 * Points are bought in lots, each with its own expiry, and spent oldest expiry
 * first. A use is a HOLD: the points leave the balance before the provider is
 * called, then either stay spent (`settlePoints`) or come back in full
 * (`releasePoints`) when the inquiry failed technically. A hold nobody settled
 * — the server stopped mid-call — is returned by the next read after
 * STALE_HOLD_MS. The ledger only ever grows; the balance is the lots' sum.
 */

export const POINTS_POLICY_KEY = "points_policy";
/** `account_limit_addons.limit_key` of a points purchase (it is paid like any add-on). */
export const POINTS_ADDON_KEY = "points";
const STALE_HOLD_MS = 30 * 60 * 1000;

export interface PointsPolicy {
  /** Off = customers see no points at all. */
  enabled: boolean;
  /** Months a purchased lot stays valid; null = never expires. */
  validityMonths: number | null;
  /** Days after purchase in which the unused points of a lot can be refunded. */
  refundDays: number;
}

const int = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.floor(Number(v));
  return v != null && v !== "" && Number.isFinite(n) && n >= min && n <= max ? n : dflt;
};

export function coercePointsPolicy(v: any): PointsPolicy {
  return {
    enabled: v?.enabled === true,
    validityMonths: v && "validityMonths" in v && v.validityMonths == null ? null : int(v?.validityMonths, 1, 120, 12),
    refundDays: int(v?.refundDays, 0, 365, 14),
  };
}

export async function readSetting(db: Drizzle, key: string): Promise<any> {
  const [row] = await db.select({ value: appSettingsTable.value }).from(appSettingsTable).where(eq(appSettingsTable.key, key)).limit(1);
  return row?.value ?? null;
}
export async function writeSetting(db: Drizzle, key: string, value: unknown): Promise<void> {
  await db.insert(appSettingsTable).values({ key, value: value as never })
    .onConflictDoUpdate({ target: appSettingsTable.key, set: { value: value as never, updatedAt: sql`now()` } });
}
/**
 * PRODUCTION (main): the points service is not part of this release. It is off
 * whatever app_settings says, its endpoints and policy page do not exist here,
 * and nothing of it is seeded. It lives on master (staging) only.
 */
export const pointsPolicy = async (_db: Drizzle): Promise<PointsPolicy> => coercePointsPolicy(null);

/** Run `fn` holding the account row, after returning stale holds and expiring old lots. */
async function locked<T>(db: Drizzle, userId: number, fn: (tx: Drizzle) => Promise<T>, now = new Date()): Promise<T> {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Drizzle;
    await tx.execute(sql`select id from users where id = ${userId} for update`);
    const stale = await tx.select({ id: pointLedgerTable.id }).from(pointLedgerTable).where(and(
      eq(pointLedgerTable.userId, userId), eq(pointLedgerTable.kind, "consume"), isNull(pointLedgerTable.settledAt),
      lte(pointLedgerTable.createdAt, new Date(now.getTime() - STALE_HOLD_MS)),
      sql`not exists (select 1 from point_ledger r where r.reverses_id = ${pointLedgerTable.id})`,
    ));
    for (const s of stale) await reverse(tx, userId, s.id, "لم يكتمل الاستعلام");
    const dead = await tx.select().from(pointLotsTable).where(and(
      eq(pointLotsTable.userId, userId), gt(pointLotsTable.remaining, 0), lte(pointLotsTable.expiresAt, now)));
    for (const l of dead) {
      await tx.update(pointLotsTable).set({ remaining: 0 }).where(eq(pointLotsTable.id, l.id));
      await write(tx, userId, { kind: "expire", delta: -l.remaining, paymentId: l.paymentId });
    }
    return fn(tx);
  });
}

async function balanceOf(db: Drizzle, userId: number): Promise<number> {
  const [r] = await db.select({ n: sql<number>`coalesce(sum(${pointLotsTable.remaining}), 0)::int` }).from(pointLotsTable).where(eq(pointLotsTable.userId, userId));
  return Number(r?.n ?? 0);
}

/** Append a ledger line. Call AFTER the lots were changed: the balance is read back from them. */
async function write(tx: Drizzle, userId: number, v: {
  kind: PointLedgerKind; delta: number; serviceKey?: string | null; paymentId?: number | null; ref?: string | null;
  note?: string | null; actorId?: number | null; lots?: Array<{ lotId: number; points: number }>; reversesId?: number; settledAt?: Date;
}): Promise<number> {
  const [r] = await tx.insert(pointLedgerTable).values({ userId, ...v, balanceAfter: await balanceOf(tx, userId) }).returning({ id: pointLedgerTable.id });
  return r!.id;
}

async function take(tx: Drizzle, userId: number, points: number): Promise<Array<{ lotId: number; points: number }>> {
  const lots = await tx.select().from(pointLotsTable).where(and(eq(pointLotsTable.userId, userId), gt(pointLotsTable.remaining, 0)))
    .orderBy(sql`${pointLotsTable.expiresAt} asc nulls last`, asc(pointLotsTable.id));
  const used: Array<{ lotId: number; points: number }> = [];
  let left = points;
  for (const l of lots) {
    if (!left) break;
    const n = Math.min(left, l.remaining);
    await tx.update(pointLotsTable).set({ remaining: l.remaining - n }).where(eq(pointLotsTable.id, l.id));
    used.push({ lotId: l.id, points: n });
    left -= n;
  }
  if (left) throw new HttpException({ code: "INSUFFICIENT_POINTS", message: "رصيد النقاط لا يكفي · Not enough points", balance: points - left, cost: points }, HttpStatus.PAYMENT_REQUIRED);
  return used;
}

async function reverse(tx: Drizzle, userId: number, ledgerId: number, note: string): Promise<boolean> {
  const [c] = await tx.select().from(pointLedgerTable).where(and(eq(pointLedgerTable.id, ledgerId), eq(pointLedgerTable.userId, userId), eq(pointLedgerTable.kind, "consume")));
  if (!c || c.settledAt) return false;
  const [done] = await tx.select({ id: pointLedgerTable.id }).from(pointLedgerTable).where(eq(pointLedgerTable.reversesId, ledgerId));
  if (done) return false;
  for (const l of c.lots ?? []) await tx.update(pointLotsTable).set({ remaining: sql`${pointLotsTable.remaining} + ${l.points}` }).where(eq(pointLotsTable.id, l.lotId));
  await write(tx, userId, { kind: "release", delta: -c.delta, serviceKey: c.serviceKey, ref: c.ref, note, reversesId: ledgerId });
  return true;
}

export const pointsBalance = (db: Drizzle, userId: number, now?: Date) => locked(db, userId, (tx) => balanceOf(tx, userId), now);

export async function pointsService(db: Drizzle, key: string) {
  if (!(await pointsPolicy(db)).enabled) return null;
  const [s] = await db.select().from(pointServicesTable).where(and(eq(pointServicesTable.key, key), eq(pointServicesTable.isActive, true)));
  return s ?? null;
}

export interface PointsHold { id: number; userId: number; cost: number }

/** Take the service's price off the balance before calling the provider. */
export async function holdPoints(db: Drizzle, v: { userId: number; serviceKey: string; ref?: string; actorId?: number; now?: Date }): Promise<PointsHold> {
  const s = await pointsService(db, v.serviceKey);
  if (!s) throw new BadRequestException({ code: "POINTS_SERVICE_UNAVAILABLE", message: "الخدمة غير متاحة بالنقاط حالياً · This service is not available with points" });
  return locked(db, v.userId, async (tx) => {
    const lots = await take(tx, v.userId, s.cost);
    const id = await write(tx, v.userId, { kind: "consume", delta: -s.cost, serviceKey: s.key, ref: v.ref ?? null, actorId: v.actorId ?? null, lots });
    return { id, userId: v.userId, cost: s.cost };
  }, v.now);
}

export async function settlePoints(db: Drizzle, h: PointsHold): Promise<void> {
  await db.update(pointLedgerTable).set({ settledAt: new Date() }).where(and(eq(pointLedgerTable.id, h.id), isNull(pointLedgerTable.settledAt)));
}

export async function releasePoints(db: Drizzle, h: PointsHold, note = "لم يكتمل الاستعلام"): Promise<boolean> {
  return locked(db, h.userId, (tx) => reverse(tx, h.userId, h.id, note));
}

/** Add points as a new lot. A paid purchase is unique per payment, so a repeated webhook adds nothing. */
export async function creditPoints(db: Drizzle, v: {
  userId: number; points: number; kind: "purchase" | "grant"; paymentId?: number | null; note?: string | null; actorId?: number | null; expiresAt?: Date | null;
}): Promise<boolean> {
  const policy = await pointsPolicy(db);
  const expiresAt = v.expiresAt !== undefined ? v.expiresAt : policy.validityMonths ? addMonths(new Date(), policy.validityMonths) : null;
  return locked(db, v.userId, async (tx) => {
    const [lot] = await tx.insert(pointLotsTable).values({ userId: v.userId, paymentId: v.paymentId ?? null, points: v.points, remaining: v.points, expiresAt })
      .onConflictDoNothing().returning({ id: pointLotsTable.id });
    if (!lot) return false;
    await write(tx, v.userId, { kind: v.kind, delta: v.points, paymentId: v.paymentId ?? null, note: v.note ?? null, actorId: v.actorId ?? null });
    return true;
  });
}

/** An admin takes points off (correction). Never below zero. */
export async function deductPoints(db: Drizzle, v: { userId: number; points: number; note: string; actorId: number }): Promise<void> {
  await locked(db, v.userId, async (tx) => {
    const lots = await take(tx, v.userId, v.points);
    await write(tx, v.userId, { kind: "adjust", delta: -v.points, note: v.note, actorId: v.actorId, lots });
  });
}

/** What is left of one purchase, and the money that is worth. */
export async function lotOfPayment(db: Drizzle, paymentId: number) {
  const [l] = await db.select().from(pointLotsTable).where(and(eq(pointLotsTable.paymentId, paymentId), or(isNull(pointLotsTable.expiresAt), gt(pointLotsTable.expiresAt, new Date()))));
  return l ?? null;
}
export const unusedValue = (amount: number, lot: { points: number; remaining: number } | null) =>
  lot ? Math.floor((amount * 100 * lot.remaining) / lot.points) / 100 : 0;

/** Remove a purchase's unused points for a refund; returns the money they are worth now. */
export async function withdrawLot(db: Drizzle, userId: number, paymentId: number, amount: number, actorId: number): Promise<number> {
  return locked(db, userId, async (tx) => {
    const lot = await lotOfPayment(tx, paymentId);
    const value = unusedValue(amount, lot);
    if (!lot || !lot.remaining) return 0;
    await tx.update(pointLotsTable).set({ remaining: 0 }).where(eq(pointLotsTable.id, lot.id));
    await write(tx, userId, { kind: "refund", delta: -lot.remaining, paymentId, actorId });
    return value;
  });
}
