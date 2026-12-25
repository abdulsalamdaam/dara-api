import type { AuthUser } from "../../common/guards/jwt-auth.guard";

/**
 * What a login may do in accounting, from its own permission keys
 * (`accounting.*`, Dec 2026 — migration 0109 gave custom roles the keys their
 * old derived access amounted to). Money and expenses stay on
 * `payments.write` / `expenses.write`.
 */
export type Capability = "view" | "draft" | "approve" | "settings" | "money" | "expenses";
export const ALL_CAPABILITIES: readonly Capability[] = ["view", "draft", "approve", "settings", "money", "expenses"];

/**
 * The account holder: a top-level login, not an employee and not an
 * owner-mobile token (those also carry ownerUserId null, jwt-auth.guard.ts).
 */
export function isAccountHolder(user: Pick<AuthUser, "ownerUserId" | "ownerScopeId" | "role">): boolean {
  return user.ownerUserId == null && user.ownerScopeId == null && user.role !== "owner";
}

export function capabilities(user: Pick<AuthUser, "ownerUserId" | "ownerScopeId" | "role" | "permissions">): Capability[] {
  if (user.ownerScopeId != null || user.role === "owner") return [];
  const p = new Set(user.permissions ?? []);
  const has = (...keys: string[]) => keys.every((k) => p.has(k));
  const out: Capability[] = [];
  if (has("accounting.view")) out.push("view");
  if (has("accounting.write")) out.push("draft");
  if (has("accounting.approve")) out.push("approve");
  if (isAccountHolder(user) || has("accounting.settings")) out.push("settings");
  if (has("payments.write")) out.push("money");
  if (has("expenses.write")) out.push("expenses");
  return out;
}
