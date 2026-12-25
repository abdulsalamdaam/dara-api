import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../db/src/schema";
import { fv2DbSkip, withDb, type TestDb } from "../finance-v2/__tests__/with-db";
import { LimitsBillingService } from "../limits/limits-billing.service";
import { MeLimitsController } from "../limits/me-limits.controller";
import { SubscriptionController, SubscriptionWebhookController } from "../subscription/subscription.module";
import { CampaignSeedService } from "./campaign-seed.service";
import { AdminCampaignController, MeCampaignController, PublicCampaignController } from "./campaign.controllers";
import { assertLegalAccepted, currentLegal, pendingLegal, recordConsents } from "./legal";
import { creditPoints, holdPoints, pointsBalance, releasePoints, settlePoints } from "./points";
import { decideRefund, myRefunds, requestRefund } from "./refunds";

/**
 * The launch campaign through the real controllers and a throwaway Postgres
 * schema. Moyasar is mocked at `fetch`; any other outbound request fails.
 */
const SECRET = "whsec_test_only";
const [A, B, ADMIN] = [9701, 9702, 9703];
const invoicesAt = new Map<string, any>();
const realFetch = globalThis.fetch;
function fakeFetch(input: any, init?: any): Promise<Response> {
  const url = String(input?.url ?? input), method = String(init?.method || "GET").toUpperCase();
  const json = (b: any, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } }));
  const m = url.match(/^https:\/\/api\.moyasar\.com\/v1\/invoices(?:\/([^/]+))?(\/cancel)?$/);
  if (!m) return Promise.reject(new Error(`unexpected outbound request in a test: ${method} ${url}`));
  if (method === "POST" && !m[1]) {
    const b = JSON.parse(init.body), id = randomUUID();
    const inv = { id, status: "initiated", amount: b.amount, currency: b.currency, url: `https://checkout.moyasar.test/${id}`, metadata: b.metadata ?? {}, payments: [] };
    invoicesAt.set(id, inv);
    return json(inv, 201);
  }
  const inv = invoicesAt.get(m[1]!);
  if (!inv) return json({}, 404);
  if (m[2]) inv.status = "canceled";
  return json(inv);
}
const rejects = async (p: Promise<unknown>, code: string) => {
  try { await p; } catch (e: any) {
    const b = e?.getResponse?.();
    assert.equal(b?.code ?? b?.message, code, String(e?.stack ?? e));
    return b;
  }
  assert.fail(`expected ${code}`);
};
const months = (a: Date, b: Date) => (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();

describe("campaign: legal, promotion, refund, points (real Postgres)", { skip: fv2DbSkip }, () => {
  let t: TestDb, db: any, pay: SubscriptionController, hook: SubscriptionWebhookController;
  let me: MeCampaignController, admin: AdminCampaignController, pub: PublicCampaignController;
  const env: Record<string, string | undefined> = {};
  const q = async (s: string, p: unknown[] = []) => (await t.pool.query(s, p)).rows;
  const u = (id: number) => ({ id, ownerUserId: null, role: "user" }) as any;
  const boss = { id: ADMIN, role: "super_admin", ownerUserId: null } as any;
  const ids = async (...c: any[]) => (await pendingLegal(db, null, c)).map((d) => d.versionId);
  const ends = async (id = A) => (await q(`select subscription_ends_at e, subscription_status s, auto_renew r from users where id=$1`, [id]))[0];

  const settle = (invoiceId: string) => {
    const inv = invoicesAt.get(invoiceId);
    inv.status = "paid";
    const p = { id: randomUUID(), status: "paid", amount: inv.amount, currency: inv.currency, captured: 0, refunded: 0, invoice_id: invoiceId, metadata: null, created_at: new Date().toISOString() };
    inv.payments.push(p);
    return hook.webhook({ secret_token: SECRET, type: "payment_paid", data: p }, {});
  };
  const offerOn = (on = true) => q(`update promotions set is_active=$1`, [on]);
  /** Pays `cycle` for account `id`; returns the payment row id. */
  const buy = async (id = A, cycle = "yearly", plan = "basic") => {
    const r: any = await pay.pay(u(id), { plan, cycle, acceptLegal: await ids("purchase", "promo") });
    await settle(r.invoiceId);
    return Number((await q(`select id from subscription_payments where moyasar_invoice_id=$1`, [r.invoiceId]))[0].id);
  };

  before(async () => {
    for (const k of ["MOYASAR_SECRET_KEY", "MOYASAR_WEBHOOK_SECRET", "RESEND_API_KEY", "BILLING_GATEWAY"]) env[k] = process.env[k];
    process.env.MOYASAR_SECRET_KEY = "sk_test_never_real";
    process.env.MOYASAR_WEBHOOK_SECRET = SECRET;
    delete process.env.RESEND_API_KEY; delete process.env.BILLING_GATEWAY;
    globalThis.fetch = fakeFetch as any;
    t = await withDb({ legacy: "full", migrate: false });
    for (const f of ["0088_account_limits", "0096_linked_accounts", "0097_moyasar_tokenization", "0098_linked_member_prices", "0099_bank_transfer", "0104_due_payment_email", "0103_subscription_gateway", "0110_campaign_legal_points"]) {
      await t.apply(join(__dirname, `../../../db/drizzle/${f}.sql`));
    }
    db = drizzle(t.pool, { schema });
    const appLog = { record() {} } as any;
    const invoices = { issueAndEmail: async () => {}, notifyAdminsPaid: async () => {} } as any;
    const email = { sendAdminRefundRequested: async () => true, sendRefundUpdate: async () => true } as any;
    pay = new SubscriptionController(db, invoices, appLog);
    hook = new SubscriptionWebhookController(db, invoices, appLog);
    me = new MeCampaignController(db, new LimitsBillingService(db, appLog), email, appLog);
    admin = new AdminCampaignController(db, email);
    pub = new PublicCampaignController(db);
    await new CampaignSeedService(db).seed();
    await new CampaignSeedService(db).seed();
  });
  after(async () => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await t?.drop();
  });
  beforeEach(async () => {
    invoicesAt.clear();
    await q(`truncate legal_consents, promotion_redemptions, refund_requests, point_ledger, point_lots, account_limit_addons, subscription_payments cascade`);
    await q(`delete from users where id = any($1)`, [[A, B, ADMIN]]);
    await q(`delete from companies`);
    for (const id of [A, B, ADMIN]) {
      await q(`insert into users (id, email, password_hash, name, user_type, package_plan, subscription_status, billing_cycle) values ($1,$2,'x','Synthetic','company','basic','trial','yearly')`, [id, `camp-${id}@example.test`]);
    }
    await offerOn(false);
    await q(`insert into app_settings (key, value) values ('points_policy', '{"enabled":true,"validityMonths":12,"refundDays":14}') on conflict (key) do update set value = excluded.value`);
    await q(`update point_services set is_active = true, cost = 10; `);
    await q(`update point_packs set is_active = true`);
  });

  it("seeds five published documents once, with offers and prices switched off", async () => {
    assert.deepEqual((await currentLegal(db)).map((d) => [d.key, d.version]), [["terms", 1], ["privacy", 1], ["refund", 1], ["points", 1], ["promo", 1]]);
    assert.equal((await q(`select count(*)::int n from promotions`))[0].n, 1);
    assert.deepEqual((await pub.promotions()).offers, []);
  });

  it("consent: refused without it, recorded with it, asked again only for a material change", async () => {
    const b: any = await rejects(assertLegalAccepted(db, null, ["signup"], []), "LEGAL_CONSENT_REQUIRED");
    assert.deepEqual(b.documents.map((d: any) => d.key), ["terms", "privacy", "refund"]);
    await recordConsents(db, A, await assertLegalAccepted(db, null, ["signup"], await ids("signup")), { source: "signup", ip: "1.2.3.4", userAgent: "ua" });
    assert.deepEqual(await pendingLegal(db, A, ["signup", "purchase"]), []);
    const [c] = await q(`select version, ip, user_agent, accepted_at from legal_consents where user_id=$1 and document_key='terms'`, [A]);
    assert.deepEqual([c.version, c.ip, c.user_agent, c.accepted_at instanceof Date], [1, "1.2.3.4", "ua", true]);

    const draft = { titleAr: "ع", titleEn: "T", bodyAr: "نص", bodyEn: "text" };
    await admin.saveDraft(boss, "terms", draft);
    assert.deepEqual(await pendingLegal(db, A, ["signup"]), [], "a draft asks nobody");
    await admin.publish(boss, "terms", { isMaterial: false });
    assert.deepEqual(await pendingLegal(db, A, ["signup"]), [], "a wording fix asks nobody");
    await admin.saveDraft(boss, "terms", draft);
    await admin.publish(boss, "terms", { effectiveAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.deepEqual(await pendingLegal(db, A, ["signup"]), [], "not in force yet");
    const later = await pendingLegal(db, A, ["signup"], { now: new Date(Date.now() + 2 * 86_400_000) });
    assert.deepEqual(later.map((d) => [d.key, d.version]), [["terms", 3]]);

    await assert.rejects(q(`update legal_document_versions set body_ar='x' where document_key='terms' and version=1`), /cannot be changed/);
    await assert.rejects(q(`delete from legal_document_versions where document_key='terms' and version=1`), /cannot be changed/);
    assert.equal((await pub.document("terms", "1")).isCurrent, false, "the old text stays readable");
  });

  it("an employee is asked for the terms and privacy only", async () => {
    assert.deepEqual((await pendingLegal(db, B, ["signup"], { employee: true })).map((d) => d.key), ["terms", "privacy"]);
  });

  it("paying needs the refund policy accepted, and the offer's terms when an offer applies", async () => {
    let b: any = await rejects(pay.pay(u(A), { plan: "basic", cycle: "yearly" }), "LEGAL_CONSENT_REQUIRED");
    assert.deepEqual(b.documents.map((d: any) => d.key), ["refund"]);
    await offerOn();
    b = await rejects(pay.pay(u(A), { plan: "basic", cycle: "yearly" }), "LEGAL_CONSENT_REQUIRED");
    assert.deepEqual(b.documents.map((d: any) => d.key), ["refund", "promo"]);
    assert.equal((await q(`select count(*)::int n from subscription_payments`))[0].n, 0);
  });

  it("pay a year, get two: once, for a new customer, on the yearly cycle only", async () => {
    await offerOn();
    await buy();
    assert.equal(months(new Date(), (await ends()).e), 24);
    await q(`update users set subscription_ends_at = now() + interval '1 day' where id=$1`, [A]);
    await buy();
    assert.ok(months(new Date(), (await ends()).e) <= 13, "the second payment is one plain year");
    await buy(B, "quarterly");
    assert.equal(months(new Date(), (await ends(B)).e), 3);
    assert.deepEqual((await q(`select status from promotion_redemptions`)).map((r: any) => r.status), ["granted"]);
  });

  it("no offer: a year is a year", async () => {
    await buy();
    assert.equal(months(new Date(), (await ends()).e), 12);
  });

  it("an offer that ends after checkout opened is still honoured; a repeated webhook adds nothing", async () => {
    await offerOn();
    const r: any = await pay.pay(u(A), { plan: "basic", cycle: "yearly", acceptLegal: await ids("purchase", "promo") });
    await offerOn(false);
    await settle(r.invoiceId);
    const first = (await ends()).e;
    await settle(r.invoiceId);
    assert.equal(months(new Date(), first), 24);
    assert.deepEqual((await ends()).e, first);
  });

  it("another account of the same commercial registration is not a new customer", async () => {
    await offerOn();
    for (const id of [A, B]) {
      const [c] = await q(`insert into companies (name, commercial_reg) values ('Synthetic', '1010101010') returning id`);
      await q(`update users set company_id=$1 where id=$2`, [c.id, id]);
    }
    await buy(A); await buy(B);
    assert.equal(months(new Date(), (await ends(B)).e), 12);
  });

  it("refund: full amount within 14 days of the first payment, ends the subscription and the free year", async () => {
    await offerOn();
    const p = await buy();
    const { eligible } = await myRefunds(db, A);
    assert.equal(eligible.length, 1);
    assert.equal(eligible[0]!.refundAmount, eligible[0]!.paidAmount);
    assert.equal((await myRefunds(db, A, new Date(Date.now() + 15 * 86_400_000))).eligible.length, 0, "day 15 is too late");
    const r = await requestRefund(db, A, p, "لم يناسبني");
    await rejects(requestRefund(db, A, p, "مرة ثانية"), "REFUND_EXISTS");
    await assert.rejects(requestRefund(db, B, p, "not mine"));
    await assert.rejects(decideRefund(db, r.id, ADMIN, { action: "refunded", reference: "x" }), /حالة الطلب/);
    await decideRefund(db, r.id, ADMIN, { action: "approve" });
    const a = await ends();
    assert.equal(a.s, "pending_payment"); assert.equal(a.r, false); assert.ok(a.e <= new Date());
    await decideRefund(db, r.id, ADMIN, { action: "refunded", reference: "RF-1" });
    const [row] = await q(`select status, refund_reference from refund_requests`);
    assert.deepEqual([row.status, row.refund_reference], ["refunded", "RF-1"]);
    // The same customer does not get the free year again.
    await buy();
    assert.equal(months(new Date(), (await ends()).e), 12);
    assert.equal((await myRefunds(db, A)).eligible.length, 0, "nor a second guarantee");
  });

  it("points: switched off, their policy is hidden with them", async () => {
    await q(`update app_settings set value = jsonb_set(value, '{enabled}', 'false') where key = 'points_policy'`);
    try {
      assert.ok(!(await currentLegal(db)).some((d) => d.key === "points"));
      assert.equal((await pendingLegal(db, null, ["points"])).length, 0);
    } finally { await q(`update app_settings set value = jsonb_set(value, '{enabled}', 'true') where key = 'points_policy'`); }
    assert.ok((await currentLegal(db)).some((d) => d.key === "points"));
  });

  it("points: hold, release on failure, settle on success, never below zero", async () => {
    await creditPoints(db, { userId: A, points: 15, kind: "grant" });
    const h = await holdPoints(db, { userId: A, serviceKey: "ejar_lookup", ref: "1" });
    assert.equal(await pointsBalance(db, A), 5);
    await rejects(holdPoints(db, { userId: A, serviceKey: "ejar_lookup" }), "INSUFFICIENT_POINTS");
    assert.equal(await releasePoints(db, h), true);
    assert.equal(await releasePoints(db, h), false, "released once");
    assert.equal(await pointsBalance(db, A), 15);
    const h2 = await holdPoints(db, { userId: A, serviceKey: "ejar_lookup" });
    await settlePoints(db, h2);
    assert.equal(await releasePoints(db, h2), false, "a served inquiry is not returned");
    assert.equal(await pointsBalance(db, A), 5);
    const [s] = await q(`select coalesce(sum(delta),0)::int d from point_ledger where user_id=$1`, [A]);
    assert.equal(s.d, 5, "the log adds up to the balance");
  });

  it("points: two inquiries at once cannot spend the same points", async () => {
    await creditPoints(db, { userId: A, points: 10, kind: "grant" });
    const r = await Promise.allSettled([1, 2, 3].map(() => holdPoints(db, { userId: A, serviceKey: "ejar_lookup" })));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(await pointsBalance(db, A), 0);
  });

  it("points: a hold left by a crashed request comes back, and old points lapse, soonest expiry spent first", async () => {
    await creditPoints(db, { userId: A, points: 10, kind: "grant", expiresAt: new Date(Date.now() + 40 * 86_400_000) });
    await creditPoints(db, { userId: A, points: 10, kind: "grant", expiresAt: new Date(Date.now() + 5 * 86_400_000) });
    await holdPoints(db, { userId: A, serviceKey: "ejar_lookup" });
    assert.deepEqual((await q(`select remaining from point_lots order by id`)).map((x: any) => x.remaining), [10, 0]);
    assert.equal(await pointsBalance(db, A, new Date(Date.now() + 31 * 60_000)), 20);
    assert.equal(await pointsBalance(db, A, new Date(Date.now() + 6 * 86_400_000)), 10);
  });

  it("points: bought through checkout, credited once, only the unused share refunded", async () => {
    const [pack] = await q(`select id, points, price_sar from point_packs order by points limit 1`);
    await rejects(me.purchase(u(A), { packId: pack.id }), "LEGAL_CONSENT_REQUIRED");
    const r: any = await me.purchase(u(A), { packId: pack.id, acceptLegal: await ids("points") });
    assert.ok(r.url);
    assert.equal(await pointsBalance(db, A), 0, "nothing before payment");
    const inv = [...invoicesAt.keys()][0]!;
    await settle(inv); await settle(inv);
    assert.equal(await pointsBalance(db, A), 100);
    assert.equal((await ends()).s, "trial", "points do not touch the subscription");
    await settlePoints(db, await holdPoints(db, { userId: A, serviceKey: "ejar_lookup" }));
    const [e] = (await myRefunds(db, A)).eligible;
    assert.equal(e!.kind, "points");
    assert.equal(e!.refundAmount, Math.floor(e!.paidAmount * 90) / 100);
    const rr = await requestRefund(db, A, e!.paymentId, "ما احتجتها");
    await settlePoints(db, await holdPoints(db, { userId: A, serviceKey: "ejar_lookup" }));
    const done = await decideRefund(db, rr.id, ADMIN, { action: "approve" });
    assert.equal(Number(done.refundAmount), Math.floor(e!.paidAmount * 80) / 100, "points used since the request are not paid back");
    assert.equal(await pointsBalance(db, A), 0);
    const view: any = await me.points(u(A));
    assert.deepEqual(view.ledger.map((l: any) => l.kind), ["refund", "consume", "consume", "purchase"]);
  });

  it("points: a pack opened for a bank receipt can still be paid by card", async () => {
    const [pack] = await q(`select id from point_packs order by points limit 1`);
    const r: any = await me.purchase(u(A), { packId: pack.id, method: "bank", acceptLegal: await ids("points") });
    assert.equal(r.url, null);
    const limits = new MeLimitsController(db, {} as any, (me as any).billing);
    assert.ok((await limits.pay(u(A), String(r.addonId))).url);
    await settle([...invoicesAt.keys()].at(-1)!);
    assert.equal(await pointsBalance(db, A), 100);
    await assert.rejects(limits.pay(u(B), String(r.addonId)), /not found/i, "another account cannot pay it");
  });

  it("a price change does not touch what was already bought", async () => {
    const id = await buy();
    const before = (await q(`select amount from subscription_payments where id=$1`, [id]))[0].amount;
    await q(`update point_services set cost = 999`);
    await offerOn();
    assert.equal((await q(`select amount from subscription_payments where id=$1`, [id]))[0].amount, before);
    assert.equal(months(new Date(), (await ends()).e), 12, "an offer started later changes nothing already paid");
  });
});
