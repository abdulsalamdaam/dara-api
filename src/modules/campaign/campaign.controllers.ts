import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Put, Query, Req, UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import {
  accountLimitAddonsTable, legalConsentsTable, legalDocumentsTable, legalVersionsTable, pointLedgerTable, pointPacksTable, pointServicesTable,
  promotionRedemptionsTable, promotionsTable, usersTable, type LegalContext,
} from "@dara/database";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard, type AuthUser } from "../../common/guards/jwt-auth.guard";
import { SuperAdminGuard } from "../../common/guards/roles.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { clientIp, clientUserAgent } from "../../common/client-ip";
import { isBillingCycle, isPackagePlan, PURCHASABLE_CYCLES } from "../../common/packages";
import { amountInclVat } from "../../common/addon-catalog";
import { AppLogService } from "../../common/logging/app-log.service";
import { EmailService } from "../email/email.service";
import { LIMITS_BILLING_PORT, type LimitsBillingPort } from "../limits/limits-billing.port";
import { assertLegalAccepted, currentLegal, pendingLegal, recordConsents, requireLegal } from "./legal";
import { offerView, runningPromotions } from "./promotions";
import {
  coercePointsPolicy, creditPoints, deductPoints, pointsBalance, pointsPolicy, POINTS_ADDON_KEY, POINTS_POLICY_KEY, writeSetting,
} from "./points";
import { coerceRefundPolicy, decideRefund, listRefunds, myRefunds, refundPolicy, REFUND_POLICY_KEY, requestRefund } from "./refunds";

const CONTEXTS: LegalContext[] = ["signup", "purchase", "promo", "points"];
const STAFF = new Set(["super_admin", "admin", "admin_viewer"]);
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const need = (v: unknown, max: number, what: string) => { const s = text(v, max); if (!s) throw new BadRequestException(`${what}: مطلوب · required`); return s; };
const whole = (v: unknown, min: number, max: number, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`${what}: ${min} – ${max}`);
  return n;
};
const dateOrNull = (v: unknown, what: string) => {
  if (v == null || v === "") return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${what}: تاريخ غير صالح · invalid date`);
  return d;
};
const rowId = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new BadRequestException("invalid id"); return n; };

/* ── Public: the landing page, sign-up and checkout read these ─────────── */

@ApiTags("campaign")
@Controller("public")
export class PublicCampaignController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}

  /** The current documents, without their text. */
  @Get("legal")
  documents() { return currentLegal(this.db); }

  /** One document: its current text, or `?version=` an earlier published one. */
  @Get("legal/:key")
  async document(@Param("key") key: string, @Query("version") version?: string) {
    const cur = (await currentLegal(this.db)).find((d) => d.key === key);
    if (!cur) throw new NotFoundException("Document not found");
    const versions = await this.db.select().from(legalVersionsTable)
      .where(and(eq(legalVersionsTable.documentKey, key), eq(legalVersionsTable.status, "published"), sql`${legalVersionsTable.effectiveAt} <= now()`))
      .orderBy(desc(legalVersionsTable.version));
    const v = versions.find((x) => x.version === (version ? Number(version) : cur.version));
    if (!v) throw new NotFoundException("Version not found");
    return {
      key, version: v.version, versionId: v.id, isCurrent: v.version === cur.version,
      titleAr: v.titleAr, titleEn: v.titleEn, bodyAr: v.bodyAr, bodyEn: v.bodyEn, effectiveAt: v.effectiveAt,
      versions: versions.map((x) => ({ version: x.version, effectiveAt: x.effectiveAt, changeNote: x.changeNote })),
    };
  }

  /** Offers running now. */
  @Get("promotions")
  async promotions() {
    const [offers, refund] = await Promise.all([runningPromotions(this.db), refundPolicy(this.db)]);
    return { offers: offers.map(offerView), refundDays: refund.days };
  }
}

/* ── Customer ──────────────────────────────────────────────────────────── */

@ApiTags("campaign")
@ApiBearerAuth("user-jwt")
@Controller("me")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MeCampaignController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    @Inject(LIMITS_BILLING_PORT) private readonly billing: LimitsBillingPort,
    private readonly email: EmailService,
    private readonly appLog: AppLogService,
  ) {}

  /** What this user has to accept before going on. `for` = signup (default) | purchase | promo | points. */
  @Get("legal/pending")
  async pending(@CurrentUser() user: AuthUser, @Query("for") raw?: string) {
    if (STAFF.has(user.role)) return { documents: [] };
    const ctx = String(raw || "signup").split(",").filter((c): c is LegalContext => CONTEXTS.includes(c as LegalContext));
    return { documents: await pendingLegal(this.db, user.id, ctx.length ? ctx : ["signup"], { employee: user.ownerUserId != null }) };
  }

  @Post("legal/accept")
  @HttpCode(200)
  async accept(@CurrentUser() user: AuthUser, @Body() body: any, @Req() req: Request) {
    const employee = user.ownerUserId != null;
    // `for`: the step it is accepted at (signup = the re-consent screen, purchase / promo = before paying).
    const raw = Array.isArray(body?.for) ? body.for : ["signup"];
    const contexts = CONTEXTS.filter((c) => raw.includes(c));
    const docs = await assertLegalAccepted(this.db, user.id, contexts.length ? contexts : ["signup"], body?.versionIds, { employee });
    await recordConsents(this.db, user.id, docs, { source: raw.includes("signup") || !contexts.length ? "reaccept" : contexts[0]!, ip: clientIp(req), userAgent: clientUserAgent(req) });
    return { ok: true };
  }

  /** The caller's own consent record. */
  @Get("legal/consents")
  consents(@CurrentUser() user: AuthUser) {
    return this.db.select({
      documentKey: legalConsentsTable.documentKey, version: legalConsentsTable.version, acceptedAt: legalConsentsTable.acceptedAt,
      titleAr: legalVersionsTable.titleAr, titleEn: legalVersionsTable.titleEn,
    }).from(legalConsentsTable).innerJoin(legalVersionsTable, eq(legalVersionsTable.id, legalConsentsTable.versionId))
      .where(eq(legalConsentsTable.userId, user.id)).orderBy(desc(legalConsentsTable.acceptedAt));
  }

  /* Points */

  @Get("points")
  @RequirePermissions(PERMISSIONS.SUBSCRIPTION_MANAGE)
  async points(@CurrentUser() user: AuthUser) {
    const accountId = scopeId(user);
    const policy = await pointsPolicy(this.db);
    if (!policy.enabled) return { enabled: false as const };
    const [balance, services, packs, ledger, expiring] = await Promise.all([
      pointsBalance(this.db, accountId),
      this.db.select().from(pointServicesTable).where(eq(pointServicesTable.isActive, true)).orderBy(asc(pointServicesTable.sort)),
      this.db.select().from(pointPacksTable).where(eq(pointPacksTable.isActive, true)).orderBy(asc(pointPacksTable.sort), asc(pointPacksTable.points)),
      this.ledger(accountId, 200),
      this.db.execute(sql`select expires_at as "expiresAt", sum(remaining)::int as points from point_lots
                           where user_id = ${accountId} and remaining > 0 and expires_at is not null group by 1 order by 1 limit 1`),
    ]);
    return {
      enabled: true as const, balance, policy, ledger,
      nextExpiry: ((expiring as any).rows ?? expiring)[0] ?? null,
      services, packs: packs.map((p) => ({ ...p, priceSar: Number(p.priceSar), total: amountInclVat(Number(p.priceSar)) })),
    };
  }

  /**
   * Buy a pack. It is paid like any add-on: the returned `url` is the hosted
   * checkout, or with `method: "bank"` the add-on id the receipt is uploaded
   * for. The points arrive when the payment is confirmed.
   */
  @Post("points/purchase")
  @RequirePermissions(PERMISSIONS.SUBSCRIPTION_MANAGE)
  async purchase(@CurrentUser() user: AuthUser, @Body() body: any) {
    if (user.ownerUserId) throw new ForbiddenException("صلاحية الدفع لصاحب الحساب فقط · Only the account holder can pay");
    if (!(await pointsPolicy(this.db)).enabled) throw new BadRequestException("النقاط غير متاحة حالياً · Points are not available");
    const [pack] = await this.db.select().from(pointPacksTable).where(and(eq(pointPacksTable.id, whole(body?.packId, 1, 2147483647, "packId")), eq(pointPacksTable.isActive, true)));
    if (!pack) throw new NotFoundException("Pack not found");
    await requireLegal(this.db, user.id, ["points"], body?.acceptLegal, "points");
    const [addon] = await this.db.insert(accountLimitAddonsTable).values({
      accountId: user.id, limitKey: POINTS_ADDON_KEY, quantity: pack.points, catalogKey: null, period: "one_off",
      status: "pending_payment", activation: "on_payment", source: "self_serve", priceSar: pack.priceSar, acknowledgedAt: new Date(),
    }).returning();
    if (body?.method === "bank") return { addonId: addon!.id, url: null };
    try {
      const pay = await this.billing.createAddonPayment(addon!);
      if (!pay.payUrl) throw new Error("no payment url");
      await this.db.update(accountLimitAddonsTable).set({ paymentId: pay.paymentId }).where(eq(accountLimitAddonsTable.id, addon!.id));
      return { addonId: addon!.id, url: pay.payUrl };
    } catch (err) {
      await this.db.update(accountLimitAddonsTable).set({ status: "cancelled" }).where(eq(accountLimitAddonsTable.id, addon!.id));
      this.appLog.record({ level: "error", event: "points_checkout_failed", context: "Points", userId: user.id, message: "opening a points payment failed", error: err });
      throw new BadRequestException("تعذّر فتح صفحة الدفع، حاول لاحقاً · Could not open the payment page, try again later");
    }
  }

  private ledger(accountId: number, limit: number) {
    return this.db.select({
      id: pointLedgerTable.id, kind: pointLedgerTable.kind, delta: pointLedgerTable.delta, balanceAfter: pointLedgerTable.balanceAfter,
      serviceKey: pointLedgerTable.serviceKey, serviceAr: pointServicesTable.nameAr, serviceEn: pointServicesTable.nameEn,
      ref: pointLedgerTable.ref, note: pointLedgerTable.note, createdAt: pointLedgerTable.createdAt,
    }).from(pointLedgerTable).leftJoin(pointServicesTable, eq(pointServicesTable.key, pointLedgerTable.serviceKey))
      .where(eq(pointLedgerTable.userId, accountId)).orderBy(desc(pointLedgerTable.id)).limit(limit);
  }

  /* Refunds */

  @Get("refunds")
  @RequirePermissions(PERMISSIONS.SUBSCRIPTION_MANAGE)
  refunds(@CurrentUser() user: AuthUser) { return myRefunds(this.db, scopeId(user)); }

  @Post("refunds")
  @RequirePermissions(PERMISSIONS.SUBSCRIPTION_MANAGE)
  async askRefund(@CurrentUser() user: AuthUser, @Body() body: any) {
    if (user.ownerUserId) throw new ForbiddenException("طلب الاسترداد لصاحب الحساب فقط · Only the account holder can ask for a refund");
    const r = await requestRefund(this.db, user.id, whole(body?.paymentId, 1, 2147483647, "paymentId"), body?.reason);
    const [u] = await this.db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, user.id));
    void this.email.sendAdminRefundRequested({ id: r.id, accountId: user.id, name: u?.name ?? "", kind: r.kind, amount: Number(r.refundAmount), reason: r.reason });
    return { id: r.id, status: r.status };
  }
}

/* ── Admin console ─────────────────────────────────────────────────────── */

@ApiTags("admin")
@ApiBearerAuth("user-jwt")
@Controller("admin")
@UseGuards(JwtAuthGuard, SuperAdminGuard)
export class AdminCampaignController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle, private readonly email: EmailService) {}

  /* Legal documents */

  @Get("legal")
  async legal() {
    const [docs, versions, counts] = await Promise.all([
      this.db.select().from(legalDocumentsTable).orderBy(asc(legalDocumentsTable.sort), asc(legalDocumentsTable.key)),
      this.db.select().from(legalVersionsTable).orderBy(desc(legalVersionsTable.version)),
      this.db.select({ id: legalConsentsTable.versionId, n: sql<number>`count(*)::int` }).from(legalConsentsTable).groupBy(legalConsentsTable.versionId),
    ]);
    const n = new Map(counts.map((c) => [c.id, c.n]));
    const now = new Date();
    return docs.map((d) => {
      const own = versions.filter((v) => v.documentKey === d.key).map((v) => ({ ...v, consents: n.get(v.id) ?? 0 }));
      return { ...d, versions: own, currentVersion: own.find((v) => v.status === "published" && v.effectiveAt! <= now)?.version ?? null };
    });
  }

  @Post("legal")
  async addDocument(@Body() b: any) {
    const key = text(b?.key, 40).toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(key)) throw new BadRequestException("المعرّف: حروف إنجليزية صغيرة وأرقام وشرطة · key: lowercase letters, digits and dashes");
    const [row] = await this.db.insert(legalDocumentsTable).values({ key, sort: 100, ...this.docFields(b, true) } as never).onConflictDoNothing().returning();
    if (!row) throw new BadRequestException("المعرّف مستخدم · key already exists");
    return row;
  }

  @Patch("legal/:key")
  async editDocument(@Param("key") key: string, @Body() b: any) {
    const [row] = await this.db.update(legalDocumentsTable).set(this.docFields(b, false)).where(eq(legalDocumentsTable.key, key)).returning();
    if (!row) throw new NotFoundException("Document not found");
    return row;
  }

  private docFields(b: any, all: boolean) {
    return {
      ...(all || b?.titleAr !== undefined ? { titleAr: need(b?.titleAr, 200, "العنوان بالعربي") } : {}),
      ...(all || b?.titleEn !== undefined ? { titleEn: need(b?.titleEn, 200, "العنوان بالإنجليزي") } : {}),
      ...(Array.isArray(b?.consentAt) ? { consentAt: CONTEXTS.filter((c) => b.consentAt.includes(c)) } : {}),
      ...(typeof b?.isActive === "boolean" ? { isActive: b.isActive } : {}),
      ...(b?.sort !== undefined ? { sort: whole(b.sort, 0, 1000, "sort") } : {}),
      updatedAt: new Date(),
    };
  }

  /** Create or edit the document's one draft. */
  @Put("legal/:key/draft")
  async saveDraft(@CurrentUser() admin: AuthUser, @Param("key") key: string, @Body() b: any) {
    const [doc] = await this.db.select().from(legalDocumentsTable).where(eq(legalDocumentsTable.key, key));
    if (!doc) throw new NotFoundException("Document not found");
    const v = {
      titleAr: need(b?.titleAr, 200, "العنوان بالعربي"), titleEn: need(b?.titleEn, 200, "العنوان بالإنجليزي"),
      bodyAr: need(b?.bodyAr, 200_000, "النص العربي"), bodyEn: need(b?.bodyEn, 200_000, "النص الإنجليزي"),
      changeNote: text(b?.changeNote, 1000) || null, isMaterial: b?.isMaterial !== false,
    };
    const [saved] = await this.db.update(legalVersionsTable).set(v)
      .where(and(eq(legalVersionsTable.documentKey, key), eq(legalVersionsTable.status, "draft"))).returning();
    if (saved) return saved;
    const [row] = await this.db.insert(legalVersionsTable).values({
      ...v, documentKey: key, createdBy: admin.id,
      version: sql`(select coalesce(max(version), 0) + 1 from legal_document_versions where document_key = ${key})` as never,
    }).returning();
    return row;
  }

  @Delete("legal/:key/draft")
  async dropDraft(@Param("key") key: string) {
    await this.db.delete(legalVersionsTable).where(and(eq(legalVersionsTable.documentKey, key), eq(legalVersionsTable.status, "draft")));
    return { ok: true };
  }

  /** Publish the draft, now or from a later date. A published version can never be edited. */
  @Post("legal/:key/publish")
  @HttpCode(200)
  async publish(@CurrentUser() admin: AuthUser, @Param("key") key: string, @Body() b: any) {
    const now = new Date();
    const effectiveAt = dateOrNull(b?.effectiveAt, "تاريخ السريان") ?? now;
    if (effectiveAt.getTime() < now.getTime() - 60_000) throw new BadRequestException("تاريخ السريان لا يكون في الماضي · The effective date cannot be in the past");
    const [row] = await this.db.update(legalVersionsTable).set({
      status: "published", publishedAt: now, publishedBy: admin.id, effectiveAt,
      ...(typeof b?.isMaterial === "boolean" ? { isMaterial: b.isMaterial } : {}),
    }).where(and(eq(legalVersionsTable.documentKey, key), eq(legalVersionsTable.status, "draft"))).returning();
    if (!row) throw new BadRequestException("لا توجد مسودة للنشر · There is no draft to publish");
    return row;
  }

  @Get("legal/consents")
  async allConsents(@Query() q: any) {
    const page = Math.max(1, Math.floor(Number(q?.page)) || 1);
    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(q?.pageSize)) || 50));
    const term = text(q?.q, 100).replace(/[%_\\]/g, "\\$&");
    const where = and(
      q?.document ? eq(legalConsentsTable.documentKey, String(q.document)) : undefined,
      q?.version ? eq(legalConsentsTable.version, whole(q.version, 1, 1_000_000, "version")) : undefined,
      term ? or(ilike(usersTable.name, `%${term}%`), ilike(usersTable.email, `%${term}%`)) : undefined,
    );
    const [data, total] = await Promise.all([
      this.db.select({
        id: legalConsentsTable.id, userId: legalConsentsTable.userId, name: usersTable.name, email: usersTable.email,
        documentKey: legalConsentsTable.documentKey, version: legalConsentsTable.version, source: legalConsentsTable.source,
        ip: legalConsentsTable.ip, userAgent: legalConsentsTable.userAgent, acceptedAt: legalConsentsTable.acceptedAt,
      }).from(legalConsentsTable).leftJoin(usersTable, eq(usersTable.id, legalConsentsTable.userId)).where(where)
        .orderBy(desc(legalConsentsTable.acceptedAt), desc(legalConsentsTable.id)).limit(pageSize).offset((page - 1) * pageSize),
      this.db.select({ n: sql<number>`count(*)::int` }).from(legalConsentsTable).leftJoin(usersTable, eq(usersTable.id, legalConsentsTable.userId)).where(where),
    ]);
    return { data, page, pageSize, total: total[0]?.n ?? 0 };
  }

  /* Promotions */

  @Get("promotions")
  async promotions() {
    const [rows, uses] = await Promise.all([
      this.db.select().from(promotionsTable).orderBy(desc(promotionsTable.id)),
      this.db.select({ id: promotionRedemptionsTable.promotionId, status: promotionRedemptionsTable.status, n: sql<number>`count(*)::int` })
        .from(promotionRedemptionsTable).groupBy(promotionRedemptionsTable.promotionId, promotionRedemptionsTable.status),
    ]);
    const count = (id: number, s: string) => uses.find((u) => u.id === id && u.status === s)?.n ?? 0;
    return rows.map((p) => ({ ...p, granted: count(p.id, "granted"), revoked: count(p.id, "revoked") }));
  }

  @Post("promotions")
  async addPromotion(@Body() b: any) {
    const [row] = await this.db.insert(promotionsTable).values({ key: `promo-${Date.now().toString(36)}`, ...this.promoFields(b) }).returning();
    return row;
  }

  @Put("promotions/:id")
  async editPromotion(@Param("id") id: string, @Body() b: any) {
    const [row] = await this.db.update(promotionsTable).set(this.promoFields(b)).where(eq(promotionsTable.id, rowId(id))).returning();
    if (!row) throw new NotFoundException("Promotion not found");
    return row;
  }

  private promoFields(b: any) {
    const startsAt = dateOrNull(b?.startsAt, "تاريخ البداية");
    const endsAt = dateOrNull(b?.endsAt, "تاريخ النهاية");
    if (startsAt && endsAt && endsAt <= startsAt) throw new BadRequestException("تاريخ النهاية بعد البداية · The end must be after the start");
    const cycles = (Array.isArray(b?.cycles) ? b.cycles : ["yearly"]).filter((c: unknown) => isBillingCycle(c) && PURCHASABLE_CYCLES.includes(c));
    if (!cycles.length) throw new BadRequestException("اختر مدة اشتراك واحدة على الأقل · Choose at least one billing cycle");
    return {
      nameAr: need(b?.nameAr, 120, "الاسم بالعربي"), nameEn: need(b?.nameEn, 120, "الاسم بالإنجليزي"),
      summaryAr: text(b?.summaryAr, 600), summaryEn: text(b?.summaryEn, 600),
      bonusMonths: whole(b?.bonusMonths, 1, 24, "الأشهر المجانية"),
      plans: (Array.isArray(b?.plans) ? b.plans : []).filter((p: unknown) => isPackagePlan(p as string)), cycles,
      newCustomersOnly: b?.newCustomersOnly !== false, isActive: b?.isActive === true, startsAt, endsAt,
    };
  }

  /* Points */

  @Get("points")
  async points() {
    const [policy, services, packs, totals] = await Promise.all([
      pointsPolicy(this.db),
      this.db.select().from(pointServicesTable).orderBy(asc(pointServicesTable.sort), asc(pointServicesTable.key)),
      this.db.select().from(pointPacksTable).orderBy(asc(pointPacksTable.sort), asc(pointPacksTable.points)),
      this.db.execute(sql`select kind, coalesce(sum(delta), 0)::int as points, count(*)::int as n from point_ledger group by kind`),
    ]);
    return { policy, services, packs: packs.map((p) => ({ ...p, priceSar: Number(p.priceSar), total: amountInclVat(Number(p.priceSar)) })), totals: (totals as any).rows ?? totals };
  }

  @Put("points/policy")
  async setPointsPolicy(@Body() b: any) {
    const v = coercePointsPolicy(b);
    await writeSetting(this.db, POINTS_POLICY_KEY, v);
    return v;
  }

  @Put("points/services/:key")
  async saveService(@Param("key") key: string, @Body() b: any) {
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) throw new BadRequestException("المعرّف: حروف إنجليزية صغيرة وأرقام و _ · key: lowercase letters, digits and _");
    const v = {
      nameAr: need(b?.nameAr, 120, "الاسم بالعربي"), nameEn: need(b?.nameEn, 120, "الاسم بالإنجليزي"),
      descriptionAr: text(b?.descriptionAr, 400), descriptionEn: text(b?.descriptionEn, 400),
      cost: whole(b?.cost, 1, 1_000_000, "التكلفة بالنقاط"), isActive: b?.isActive === true, sort: b?.sort == null ? 0 : whole(b.sort, 0, 1000, "sort"),
    };
    const [row] = await this.db.insert(pointServicesTable).values({ key, ...v }).onConflictDoUpdate({ target: pointServicesTable.key, set: { ...v, updatedAt: new Date() } }).returning();
    return row;
  }

  @Post("points/packs")
  async addPack(@Body() b: any) {
    const [row] = await this.db.insert(pointPacksTable).values(this.packFields(b)).returning();
    return row;
  }

  @Put("points/packs/:id")
  async editPack(@Param("id") id: string, @Body() b: any) {
    const [row] = await this.db.update(pointPacksTable).set(this.packFields(b)).where(eq(pointPacksTable.id, rowId(id))).returning();
    if (!row) throw new NotFoundException("Pack not found");
    return row;
  }

  private packFields(b: any) {
    const price = Math.round(Number(b?.priceSar) * 100) / 100;
    if (!(price > 0 && price <= 1_000_000)) throw new BadRequestException("السعر غير صالح · invalid price");
    return {
      nameAr: need(b?.nameAr, 120, "الاسم بالعربي"), nameEn: need(b?.nameEn, 120, "الاسم بالإنجليزي"),
      points: whole(b?.points, 1, 10_000_000, "عدد النقاط"), priceSar: price.toFixed(2), isActive: b?.isActive === true,
      sort: b?.sort == null ? 0 : whole(b.sort, 0, 1000, "sort"),
    };
  }

  /** An account's wallet as support sees it. */
  @Get("points/accounts/:id")
  async account(@Param("id") id: string) {
    const accountId = await this.customer(rowId(id));
    const [balance, ledger] = await Promise.all([
      pointsBalance(this.db, accountId),
      this.db.select().from(pointLedgerTable).where(eq(pointLedgerTable.userId, accountId)).orderBy(desc(pointLedgerTable.id)).limit(200),
    ]);
    return { accountId, balance, ledger };
  }

  /** Give (+) or take off (−) points, with a reason. */
  @Post("points/accounts/:id/adjust")
  @HttpCode(200)
  async adjust(@CurrentUser() admin: AuthUser, @Param("id") id: string, @Body() b: any) {
    const accountId = await this.customer(rowId(id));
    const points = whole(b?.points, -1_000_000, 1_000_000, "النقاط");
    const note = need(b?.note, 500, "السبب");
    if (!points) throw new BadRequestException("النقاط: لا تكون صفراً · points cannot be 0");
    if (points > 0) await creditPoints(this.db, { userId: accountId, points, kind: "grant", note, actorId: admin.id });
    else await deductPoints(this.db, { userId: accountId, points: -points, note, actorId: admin.id });
    return { balance: await pointsBalance(this.db, accountId) };
  }

  private async customer(id: number): Promise<number> {
    const [u] = await this.db.select({ id: usersTable.id, owner: usersTable.ownerUserId }).from(usersTable).where(eq(usersTable.id, id));
    if (!u || u.owner != null) throw new NotFoundException("Account not found");
    return u.id;
  }

  /* Refunds */

  @Get("refunds")
  async refunds(@Query("status") status?: string) {
    const [policy, data] = await Promise.all([refundPolicy(this.db), listRefunds(this.db, status)]);
    return { policy, data };
  }

  @Put("refunds/policy")
  async setRefundPolicy(@Body() b: any) {
    const v = coerceRefundPolicy(b);
    await writeSetting(this.db, REFUND_POLICY_KEY, v);
    return v;
  }

  @Patch("refunds/:id")
  async decide(@CurrentUser() admin: AuthUser, @Param("id") id: string, @Body() b: any) {
    const r = await decideRefund(this.db, rowId(id), admin.id, b ?? {});
    const [u] = await this.db.select({ email: usersTable.email, name: usersTable.name }).from(usersTable).where(eq(usersTable.id, r.userId));
    if (u?.email) void this.email.sendRefundUpdate(u.email, u.name, { status: r.status, amount: Number(r.refundAmount), note: r.decisionNote, reference: r.refundReference });
    return { ...r, paidAmount: Number(r.paidAmount), refundAmount: Number(r.refundAmount) };
  }
}
