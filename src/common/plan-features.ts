/**
 * Package feature gates — what a plan unlocks beyond its quotas.
 *
 * The analysis features are exclusive to المكاتب العقارية (`professional`) and
 * الشركات (`enterprise`). A null/unknown plan — and the `broker` column
 * default — resolves to DEFAULT_PACKAGE (professional) as everywhere
 * else in packages.ts, so nobody is locked out by a missing value.
 *
 * Always resolve with the ACCOUNT OWNER's plan (`users.package_plan` of
 * `scopeId(user)`) — employees inherit it, exactly as the seat quota does.
 *
 *  - `accounting`        Finance v2 as a whole (effective flag = stored flag && this).
 *  - `advanced_reports`  the six analysis ops reports in LOCKED_OPS_REPORTS.
 *  - `rental_offers`     formal B2B rental offers (عروض التأجير, /rental-offers).
 *
 * The custom report builder (`custom_reports`) was withdrawn on every plan
 * (Oct 2026) — it is no longer a feature, so it is not a key here.
 */
import { ForbiddenException } from "@nestjs/common";
import { LEGACY_ALIASES, PACKAGES, resolvePackage, type PackagePlan } from "./packages";

export type PlanFeature = "accounting" | "advanced_reports" | "rental_offers";

export const PLAN_FEATURE_KEYS: PlanFeature[] = ["accounting", "advanced_reports", "rental_offers"];

/** The plan every locked feature points the user to. */
export const FEATURE_REQUIRED_PLAN: PackagePlan = "professional";

const ALL: readonly PlanFeature[] = PLAN_FEATURE_KEYS;

/** Plan → unlocked features. */
const FEATURES_BY_PLAN: Record<PackagePlan, readonly PlanFeature[]> = {
  tenant: [],
  basic: ["accounting"],
  professional: ALL,
  enterprise: ALL,
};

/**
 * Accounting on request: an admin grant for one account on a plan that does
 * not include it (account_limit_overrides, 1 = granted). عقاري used it until
 * accounting became part of the package (Dec 2026), so no plan is grantable
 * now; old grant rows stay and change nothing.
 */
export const ACCOUNTING_ENABLED_KEY = "accounting.enabled";

/** The plans an admin may grant accounting to. */
export const ACCOUNTING_GRANTABLE_PLANS: readonly PackagePlan[] = [];

/**
 * Plans of a landlord who manages their own property (عقاري): accounting starts
 * in Owner mode on a cash basis, and no commission is ever issued.
 */
const OWN_PROPERTY_PLANS: readonly PackagePlan[] = ["basic"];

export function planIsOwnProperty(plan: string | null | undefined): boolean {
  return OWN_PROPERTY_PLANS.includes(resolvePackage(plan).key);
}

export function planAccountingGrantable(plan: string | null | undefined): boolean {
  return ACCOUNTING_GRANTABLE_PLANS.includes(resolvePackage(plan).key);
}

/**
 * Whether a stored feature list is an office plan's (المكاتب / الشركات): it
 * manages other landlords' money, so moving onto it switches the ledger to
 * Manager mode and starts commission. Read off `advanced_reports`, which only
 * office plans ever had — `accounting` no longer tells them apart, عقاري has
 * it too (Dec 2026), and older account_plan_changes rows must keep reading right.
 */
export const OFFICE_FEATURE: PlanFeature = "advanced_reports";
export function featuresAreOffice(features: readonly string[]): boolean {
  return features.includes(OFFICE_FEATURE);
}

/** Ops report ids that need a feature (everything else stays open on every plan). */
export const LOCKED_OPS_REPORTS: Record<string, PlanFeature> = {
  defaulting_tenants: "advanced_reports",
  tenant_payment_behavior: "advanced_reports",
  landlord_portfolio: "advanced_reports",
  property_performance: "advanced_reports",
  occupancy_trend: "advanced_reports",
  contract_movement: "advanced_reports",
};

/**
 * The features a (stored, possibly null/legacy) plan key unlocks.
 * `accountingGranted`: the account's admin grant (ACCOUNTING_ENABLED_KEY) —
 * adds `accounting` on a grantable plan, ignored on any other.
 */
export function planFeatures(plan: string | null | undefined, accountingGranted = false): PlanFeature[] {
  const out = [...FEATURES_BY_PLAN[resolvePackage(plan).key]];
  if (accountingGranted && !out.includes("accounting") && planAccountingGrantable(plan)) out.unshift("accounting");
  return out;
}

export function planHasFeature(plan: string | null | undefined, f: PlanFeature, accountingGranted = false): boolean {
  return planFeatures(plan, accountingGranted).includes(f);
}

/**
 * Every stored plan key (current + legacy alias) that does NOT unlock `f`.
 * For SQL filters over many accounts (background jobs), which cannot call
 * resolvePackage per row: "entitled" = the key is not in this list — so a
 * null or unknown key stays entitled, matching resolvePackage's default.
 */
export function planKeysWithout(f: PlanFeature): string[] {
  const keys = [...Object.keys(PACKAGES), ...Object.keys(LEGACY_ALIASES)];
  return keys.filter((k) => !planHasFeature(k, f)).sort();
}

/** Every stored plan key (current + legacy alias) on which an admin may grant accounting. For SQL filters. */
export function planKeysAccountingGrantable(): string[] {
  const keys = [...Object.keys(PACKAGES), ...Object.keys(LEGACY_ALIASES)];
  return keys.filter((k) => planAccountingGrantable(k)).sort();
}

const LOCK_MESSAGE_AR: Record<PlanFeature, string> = {
  accounting: "المحاسبة متاحة في باقات «عقاري» و«المكاتب العقارية» و«الشركات». قم بترقية باقتك لاستخدامها.",
  advanced_reports: "هذا التقرير التحليلي متاح في باقة «المكاتب العقارية» وباقة «الشركات». قم بترقية باقتك لعرضه.",
  rental_offers: "عروض التأجير متاحة في باقة «المكاتب العقارية» وباقة «الشركات». قم بترقية باقتك لإصدارها.",
};

export interface PlanUpgradeRequiredBody {
  statusCode: 403;
  code: "PLAN_UPGRADE_REQUIRED";
  feature: PlanFeature;
  requiredPlan: PackagePlan;
  message: string;
  teaser: unknown;
}

/** The 403 a locked feature answers with. `teaser` is feature-specific (null when none / it failed). */
export function planUpgradeRequiredBody(feature: PlanFeature, teaser: unknown = null): PlanUpgradeRequiredBody {
  return {
    statusCode: 403,
    code: "PLAN_UPGRADE_REQUIRED",
    feature,
    requiredPlan: FEATURE_REQUIRED_PLAN,
    message: LOCK_MESSAGE_AR[feature],
    teaser,
  };
}

export class PlanUpgradeRequiredException extends ForbiddenException {
  constructor(feature: PlanFeature, teaser: unknown = null) {
    super(planUpgradeRequiredBody(feature, teaser));
  }
}

/**
 * Commission (فاتورة عمولة, COM-…) — the office billing a landlord for managing
 * his property — is an Offices/Companies activity, exactly as Finance v2's own commission run does (`fv2PlanEntitledSql`), so
 * عقاري (`basic`) and `tenant` never issue one, by any path: the legacy paired
 * commission on rent-invoice approval, a manual commission document, approving
 * a commission draft left from before a downgrade, or the v2 month-end run.
 * A stale `management_fee_percent` on a property does not change that.
 *
 * Same resolution as every other plan gate: the ACCOUNT OWNER's stored
 * `users.package_plan` through resolvePackage — a trial is the plan it grants,
 * an admin-assigned plan is that plan, null/unknown/`broker` → professional.
 */
export function planAllowsCommission(plan: string | null | undefined): boolean {
  // عقاري has accounting but manages its own property, so it never bills commission.
  return planHasFeature(plan, "accounting") && !planIsOwnProperty(plan);
}

export const COMMISSION_LOCK_MESSAGE_AR =
  "فواتير العمولة متاحة في باقة «المكاتب العقارية» وباقة «الشركات» فقط، ولا تصدر في باقة «عقاري». قم بترقية باقتك لإصدارها.";

/** The 403 a commission document answers with on a plan without it (same shape as every plan gate). */
export class CommissionNotInPlanException extends ForbiddenException {
  constructor() {
    super({ ...planUpgradeRequiredBody("accounting"), message: COMMISSION_LOCK_MESSAGE_AR });
  }
}

/** Throws CommissionNotInPlanException unless `plan` includes commission. */
export function assertPlanAllowsCommission(plan: string | null | undefined): void {
  if (!planAllowsCommission(plan)) throw new CommissionNotInPlanException();
}

/**
 * Whose identity an Ejar inquiry is pinned to (`ejar.party-check.ts`).
 *
 *  - عقاري (`basic`) → `landlord`: the account manages its own property, so it
 *    may only pull a contract whose LESSOR is the account's own landlord record.
 *  - المستأجرين (`tenant`) → `tenant`: only a contract whose TENANT is the
 *    account itself.
 *  - المكاتب / الشركات → null: an office manages many landlords; contract
 *    number only.
 * The identifier is never typed: it is read from the account's own record and
 * checked locally against Ejar's answer (Balady does not filter by CR).
 */
export type EjarPartyRole = "landlord" | "tenant";

export function ejarPartyRole(plan: string | null | undefined): EjarPartyRole | null {
  const key = resolvePackage(plan).key;
  return key === "basic" ? "landlord" : key === "tenant" ? "tenant" : null;
}
