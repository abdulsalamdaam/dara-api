import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { planQuotaWindow } from "./ejar.budget";
import { TRIAL_EJAR_LOOKUPS } from "../../common/trial";

// ClickUp z8rctf2m7k (7 Dec 2026): a free trial gets 5 Ejar lookups instead of the plan's quota.
describe("trial Ejar quota", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  const base = {
    packagePlan: "professional", billingCycle: "yearly",
    subscriptionStartedAt: new Date("2026-12-01T00:00:00Z"), subscriptionEndsAt: new Date("2026-12-31T00:00:00Z"),
  };
  it("a trial is capped at TRIAL_EJAR_LOOKUPS over its trial window", () => {
    assert.equal(TRIAL_EJAR_LOOKUPS, 5);
    const w = planQuotaWindow({ ...base, subscriptionIsTrial: true }, now)!;
    assert.equal(w.limit, 5);
    assert.equal(w.since.toISOString(), "2026-12-01T00:00:00.000Z");
  });
  it("a paid account keeps its plan quota", () => {
    assert.equal(planQuotaWindow({ ...base, subscriptionIsTrial: false }, now)!.limit, 150);
  });
  it("an admin override still replaces the trial quota", () => {
    assert.equal(planQuotaWindow({ ...base, subscriptionIsTrial: true }, now, 20)!.limit, 20);
  });
});
