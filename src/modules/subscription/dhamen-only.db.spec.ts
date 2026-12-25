import "reflect-metadata";
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../db/src/schema";
import { fv2DbSkip, withDb, type TestDb } from "../finance-v2/__tests__/with-db";
import { dhamenEnabled, dhamenOnly, tokenizationEnabled } from "../../common/billing-flags";
import { SubscriptionInvoiceService } from "./subscription-invoice.service";
import { RecurringBillingService } from "./recurring-billing.service";
import { DhamenBillingService } from "./dhamen-billing.module";
import { SubscriptionController } from "./subscription.module";
import { AddonCatalogService } from "../limits/addon-catalog.service";
import { LimitsService } from "../limits/limits.service";
import { LimitsBillingService } from "../limits/limits-billing.service";
import { LimitsHousekeepingService } from "../limits/limits-housekeeping.service";
import { MeLimitsController } from "../limits/me-limits.controller";
import type { LimitsNotifier } from "../limits/limits-billing.port";

/**
 * BILLING_GATEWAY=dhamen — Dhamen is the only card gateway: plan checkout,
 * add-ons and renewals never reach Moyasar. Dhamen is faked at `fetch`; any
 * other outbound request (Moyasar included) fails the test. Synthetic data.
 */

const ACC = 9401;
const BASE = "https://dhamen.test";

interface FakeStatus { paymentReferenceId: string; customerIdentifier: string; amount: number; paymentStatus: number; paymentStatusDetail: number; recurring: boolean; expires: number }
const store = new Map<string, FakeStatus>();
const cancelled: string[] = [];
const outbound: string[] = [];
const realFetch = globalThis.fetch;

function json(body: any, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
function fakeFetch(input: any, init?: any): Promise<Response> {
  const url = String(input?.url ?? input);
  outbound.push(url);
  if (!url.startsWith(BASE)) return Promise.reject(new Error(`unexpected outbound request in a test: ${url}`));
  const body = init?.body ? JSON.parse(init.body) : {};
  const path = url.slice(BASE.length);
  if (path === "/api/payments/customer-payment") {
    const c = body.customerPayments[0];
    store.set(body.paymentReferenceId, { paymentReferenceId: body.paymentReferenceId, customerIdentifier: c.customerIdentifier, amount: c.amount, paymentStatus: 0, paymentStatusDetail: 1, recurring: !!body.enableRecurring, expires: body.paymentExpiredOnMinutes });
    return json({ customerPayments: [{ customerIdentifier: c.customerIdentifier, paymentUrl: `${BASE}/pay/${body.paymentReferenceId}`, invoiceId: `inv-${body.paymentReferenceId}` }] });
  }
  if (path === "/api/payments/customer-payment-status") {
    const s = store.get(body.paymentReferenceId);
    return s ? json([s]) : json({ messageCode: "InvPay010", messageDescription: "Invoice not found" }, 412);
  }
  if (path === "/api/payments/cancel") { cancelled.push(body.paymentReferenceId); const s = store.get(body.paymentReferenceId); if (s) s.paymentStatusDetail = 11; return json({ messageCode: 200 }); }
  return Promise.reject(new Error(`unexpected Dhamen path in a test: ${path}`));
}
const pays = (ref: string) => Object.assign(store.get(ref)!, { paymentStatus: 1, paymentStatusDetail: 3, paymentBrand: "MADA", cardLast4Digits: "0007" });
const drainAsync = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };

async function caught(p: Promise<unknown>): Promise<{ status: number; body: any } | null> {
  try { await p; return null; } catch (e: any) {
    if (typeof e?.getStatus === "function") return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
}

describe("BILLING_GATEWAY=dhamen (real Postgres)", { skip: fv2DbSkip }, () => {
  let t: TestDb;
  let recurring: RecurringBillingService;
  let dhamen: DhamenBillingService;
  let subs: SubscriptionController;
  let limits: LimitsService;
  let hk: LimitsHousekeepingService;
  let me: MeLimitsController;
  const q = async (s: string, p: unknown[] = []) => (await t.pool.query(s, p)).rows;
  const holder = { id: ACC, ownerUserId: null, role: "user", permissions: [] } as any;
  const admin = { userId: 1, kind: "admin" as const };
  const env: Record<string, string | undefined> = {};
  const ENV = {
    BILLING_GATEWAY: "dhamen",
    DHAMEN_BASE_URL: BASE, DHAMEN_APP_ID: "a", DHAMEN_APP_KEY: "k", DHAMEN_CLIENT_ID: "c", DHAMEN_ENV_TAG: "S",
    // Moyasar keys present on purpose: the switch must win over them.
    MOYASAR_SECRET_KEY: "sk_test_never_real", MOYASAR_PUBLISHABLE_KEY: "pk_test_never_real", BILLING_TOKENIZATION_ENABLED: "true",
    BILLING_DHAMEN_USERS: undefined, BILLING_DHAMEN_ENABLED: undefined, RESEND_API_KEY: undefined, DARA_SELLER_VAT: undefined,
  } as Record<string, string | undefined>;

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) { env[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    globalThis.fetch = fakeFetch as any;
    t = await withDb({ legacy: "full", migrate: false });
    for (const f of ["0096_linked_accounts", "0097_moyasar_tokenization", "0098_linked_member_prices", "0099_bank_transfer", "0104_due_payment_email", "0103_subscription_gateway", "0110_campaign_legal_points"]) {
      await t.apply(join(__dirname, `../../../db/drizzle/${f}.sql`));
    }
    const db = drizzle(t.pool, { schema }) as any;
    const email = { isConfigured: () => true, sendSubscriptionInvoice: async () => true, sendAdminPaymentReceived: async () => true, sendRenewalCardAction: async () => true } as any;
    const appLog = { record: () => {} } as any;
    const invoices = new SubscriptionInvoiceService({ htmlToPdf: async () => Buffer.from("%PDF-1.4 stub") } as any, email, appLog);
    recurring = new RecurringBillingService(db, invoices, email, appLog);
    dhamen = new DhamenBillingService(db, recurring, appLog);
    subs = new SubscriptionController(db, invoices, appLog);
    const catalog = new AddonCatalogService(db);
    const billing = new LimitsBillingService(db, catalog);
    const notifier: LimitsNotifier = { async limitsChanged() {}, async addonOffered() {} };
    limits = new LimitsService(db, catalog, billing, notifier);
    hk = new LimitsHousekeepingService(db, limits, billing, { addonExpired: async () => {} } as any, invoices);
    me = new MeLimitsController(db, limits, billing, invoices);
  });
  after(async () => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await t?.drop();
  });
  beforeEach(async () => {
    store.clear(); cancelled.length = 0; outbound.length = 0;
    await q(`delete from account_limit_events`); await q(`delete from account_limit_addons`);
    await q(`delete from subscription_payments`); await q(`delete from payment_methods`);
    await q(`delete from users where id = $1`, [ACC]);
    await q(`insert into users (id, email, password_hash, name, user_type, package_plan, billing_cycle, subscription_status, subscription_started_at, subscription_ends_at)
             values ($1, 'dhamen-only@example.test', 'x', 'Synthetic', 'company', 'basic', 'yearly', 'active', now() - interval '10 days', now() + interval '200 days')`, [ACC]);
  });

  const offer = () => limits.createAddon(ACC, {
    limitKey: "ejar_lookups", quantity: 50, mode: "offer", catalogKey: null, priceSar: 40, period: "one_off",
    endsAt: null, activation: "on_payment", note: "synthetic", notify: false,
  }, admin);
  const refOf = async (id: number) => (await q(`select gateway_ref from subscription_payments where id = $1`, [id]))[0].gateway_ref as string;

  it("flags: Dhamen for everyone, Moyasar in-app checkout off", () => {
    assert.equal(dhamenOnly(), true);
    assert.equal(dhamenEnabled(ACC), true);
    assert.equal(dhamenEnabled(123456), true);
    assert.equal(tokenizationEnabled(ACC), false);
  });

  it("the billing overview still shows the saved-method / auto-renew panel", async () => {
    assert.equal(((await recurring.overview(ACC)) as any).enabled, true);
    assert.equal(((await recurring.overview(ACC)) as any).publishableKey, null, "no Moyasar key handed out");
  });

  it("the Moyasar hosted-invoice pay route refuses with USE_DHAMEN and calls nobody", async () => {
    const e = await caught(subs.pay(holder, { plan: "basic", cycle: "yearly" }));
    assert.equal(e?.status, 400);
    assert.equal(e?.body.code, "USE_DHAMEN");
    assert.equal(outbound.length, 0);
  });

  it("an add-on is a one-off Dhamen payment; paying it activates the add-on (pay route self-heal)", async () => {
    const { addon, payment } = await offer();
    assert.ok(payment.payUrl?.startsWith(`${BASE}/pay/`), "hosted Dhamen page");
    const [row] = await q(`select gateway, gateway_ref, moyasar_invoice_id, kind, amount from subscription_payments where id = $1`, [payment.paymentId]);
    assert.equal(row.gateway, "dhamen");
    assert.equal(row.kind, "addon");
    assert.equal(row.moyasar_invoice_id, null);
    assert.equal(store.get(row.gateway_ref)!.recurring, false);
    assert.equal(store.get(row.gateway_ref)!.amount, Number(row.amount));

    // Unpaid: the same Dhamen link is handed back, no new payment.
    const again = await me.pay(holder, String(addon.id));
    assert.equal(again.url, payment.payUrl);
    assert.equal(store.size, 1);

    pays(row.gateway_ref);
    const paid = await me.pay(holder, String(addon.id));
    assert.equal(paid.alreadyPaid, true);
    await drainAsync();
    assert.equal((await q(`select status from account_limit_addons where id = $1`, [addon.id]))[0].status, "active");
    assert.equal((await q(`select status from subscription_payments where id = $1`, [payment.paymentId]))[0].status, "paid");
    assert.ok(outbound.every((u) => u.startsWith(BASE)), "Moyasar never called");
  });

  it("returning from Dhamen's page (?dhamen=<row>) completes an add-on payment", async () => {
    const { addon, payment } = await offer();
    pays(await refOf(payment.paymentId!));
    const r = await dhamen.complete(holder, payment.paymentId!);
    assert.equal(r.status, "paid");
    assert.equal((r as any).kind, "addon");
    await drainAsync();
    assert.equal((await q(`select status from account_limit_addons where id = $1`, [addon.id]))[0].status, "active");
    assert.equal((await q(`select count(*)::int c from payment_methods where user_id = $1`, [ACC]))[0].c, 0, "an add-on saves no renewal method");
  });

  it("a stale offer: unpaid → cancelled at Dhamen; paid meanwhile → activated", async () => {
    const a1 = await offer();
    await q(`update account_limit_addons set offer_expires_at = now() - interval '1 minute' where id = $1`, [a1.addon.id]);
    let r = await hk.runOnce();
    assert.deepEqual(r.cancelled, [a1.addon.id]);
    assert.deepEqual(cancelled, [await refOf(a1.payment.paymentId!)]);

    const a2 = await offer();
    pays(await refOf(a2.payment.paymentId!));
    await q(`update account_limit_addons set offer_expires_at = now() - interval '1 minute' where id = $1`, [a2.addon.id]);
    r = await hk.runOnce();
    assert.deepEqual(r.activated, [a2.addon.id]);
    assert.equal((await q(`select status from account_limit_addons where id = $1`, [a2.addon.id]))[0].status, "active");
  });

  it("a renewal due on a saved Moyasar card is skipped — no charge, no email", async () => {
    const [m] = await q(`insert into payment_methods (user_id, moyasar_token_id, type, status, is_default, live) values ($1, 'token_x', 'card', 'active', true, false) returning id`, [ACC]);
    await q(`update users set default_payment_method_id = $2, auto_renew = true, subscription_ends_at = now() - interval '1 hour', next_billing_at = now() - interval '1 hour' where id = $1`, [ACC, m.id]);
    const r = await recurring.renewOne(ACC);
    assert.deepEqual(r, { status: "skipped", reason: "moyasar_disabled" });
    assert.equal(outbound.length, 0);
    assert.equal((await q(`select count(*)::int c from subscription_payments where user_id = $1`, [ACC]))[0].c, 0);
  });
});
