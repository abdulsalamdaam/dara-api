import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextWindow, riyadhToday } from "./rer.sync.service";
import { parseMarketFilter } from "./rer.market";
import { readRerConfig } from "./rer.config";

const now = new Date("2026-12-17T10:00:00Z");
const today = "2026-12-17";
const fresh = { lastStatus: "ok", lastRunAt: now, recentAt: new Date(now.getTime() - 3600_000) };

describe("RER sync schedule", () => {
  it("a new region first pulls the recent days", () => {
    assert.deepEqual(nextWindow({ syncedFrom: null, syncedTo: null, recentAt: null, lastRunAt: null, lastStatus: null }, today, 12, now),
      { from: "2026-12-07", to: today, kind: "recent" });
  });

  it("then walks back one month at a time to the backfill start", () => {
    assert.deepEqual(nextWindow({ ...fresh, syncedFrom: "2026-12-07", syncedTo: today }, today, 12, now),
      { from: "2026-11-07", to: "2026-12-06", kind: "backfill" });
    assert.deepEqual(nextWindow({ ...fresh, syncedFrom: "2026-01-15", syncedTo: today }, today, 12, now),
      { from: "2025-12-15", to: "2026-01-14", kind: "backfill" });
    assert.deepEqual(nextWindow({ ...fresh, syncedFrom: "2025-12-15", syncedTo: today }, today, 12, now),
      { from: "2025-12-01", to: "2025-12-14", kind: "backfill" });
    assert.equal(nextWindow({ ...fresh, syncedFrom: "2025-12-01", syncedTo: today }, today, 12, now), null);
  });

  it("re-pulls the recent days every 12 hours and after a day change", () => {
    const old = { ...fresh, recentAt: new Date(now.getTime() - 13 * 3600_000), syncedFrom: "2025-12-01", syncedTo: today };
    assert.equal(nextWindow(old, today, 12, now)!.kind, "recent");
    assert.equal(nextWindow({ ...fresh, syncedFrom: "2025-12-01", syncedTo: "2026-12-16" }, today, 12, now)!.kind, "recent");
  });

  it("after a long outage starts from the last day pulled", () => {
    assert.deepEqual(nextWindow({ ...fresh, syncedFrom: "2025-12-01", syncedTo: "2026-10-01" }, today, 12, now),
      { from: "2026-09-30", to: today, kind: "recent" });
  });

  it("backs off 15 minutes after an error", () => {
    const err = { syncedFrom: null, syncedTo: null, recentAt: null, lastStatus: "error" };
    assert.equal(nextWindow({ ...err, lastRunAt: new Date(now.getTime() - 5 * 60_000) }, today, 12, now), null);
    assert.ok(nextWindow({ ...err, lastRunAt: new Date(now.getTime() - 20 * 60_000) }, today, 12, now));
  });

  it("Riyadh's day turns at 21:00 UTC", () => {
    assert.equal(riyadhToday(new Date("2026-12-17T20:59:00Z")), "2026-12-17");
    assert.equal(riyadhToday(new Date("2026-12-17T21:01:00Z")), "2026-12-18");
  });
});

describe("RER map filters and config", () => {
  it("defaults to sales over the last 12 months in Riyadh", () => {
    const f = parseMarketFilter({}, today);
    assert.equal(f.region, "001");
    assert.equal(f.transferType, 2);
    assert.equal(f.from, "2025-12-17");
    assert.equal(f.to, today);
  });

  it("all transfer types, and bad input is a 400", () => {
    assert.equal(parseMarketFilter({ transferType: "all" }, today).transferType, null);
    assert.throws(() => parseMarketFilter({ region: "099" }, today));
    assert.throws(() => parseMarketFilter({ city: "x';drop" }, today));
    assert.throws(() => parseMarketFilter({ from: "2026-12-01", to: "2026-01-01" }, today));
  });

  it("config: test gateway by default, regions and months validated", () => {
    const c = readRerConfig({ RER_SYNC_REGIONS: "1, 005,999", RER_BACKFILL_MONTHS: "500" } as any);
    assert.equal(c.baseUrl, "https://tgw.rer.sa");
    assert.deepEqual(c.regions, ["001", "005"]);
    assert.equal(c.backfillMonths, 12);
    assert.equal(c.txPath, "transactions");
  });
});
