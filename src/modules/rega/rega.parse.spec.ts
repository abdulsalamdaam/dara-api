import { test } from "node:test";
import assert from "node:assert/strict";
import { addPeriod, fromChart, fromDetails, fromDistricts, fromOutlines, latestPeriod, quotaOf, regaDate, toBands } from "./rega.parse";

test("latestPeriod reads maxContractDate2", () => {
  assert.equal(latestPeriod({ data: { maxContractDate2: "2026-10-01T00:00:00", lastContractDate: "October 2026" } }), "2026-10-01");
  assert.equal(latestPeriod({ data: null }), null);
});

test("addPeriod crosses years both ways", () => {
  assert.equal(addPeriod("2026-10-01", -11), "2025-11-01");
  assert.equal(addPeriod("2025-12-01", 1), "2026-01-01");
  assert.equal(addPeriod("2026-01-01", -1), "2025-12-01");
  assert.equal(regaDate("2026-10-01"), "2026-10-01T00:00:00");
});

test("fromChart: one row per month and unit type", () => {
  const rows = fromChart({ data: [
    { sumRent: 1365794897, sumMaxCount: 46518, sumDeals: 66892, avg: 29361.2, unitName: "appartment", rentalUnitUsage: 0, s_year: 2026, s_month: 10, change_percent: 0 },
    { sumRent: 1495, sumMaxCount: 1, sumDeals: 1, avg: 1495, unitName: "shop", rentalUnitUsage: 1, s_year: 2026, s_month: 1 },
    { unitName: "villa", s_year: null, s_month: null },
  ] });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { unitType: "appartment", usage: 0, deals: 66892, units: 46518, totalRent: 1365794897, avgRent: 29361.2, changePercent: 0, period: "2026-10-01", bands: null });
  assert.equal(rows[1].period, "2026-01-01");
});

test("fromDetails keeps the price bands", () => {
  const [r] = fromDetails({ data: [{
    sumRent: 45000, sumMaxCount: 1, sumDeals: 1, avg: 45000, unitName: "villa", rentalUnitUsage: 0,
    unitsRanges: { range1: [{ sumDeals: 0.62, avg: 40000, avgMax: 45000, avgMin: 30000 }], range2: null, range3: [{ sumDeals: 0.1, avg: 90000, avgMax: 120000, avgMin: 80000 }] },
  }] }, "2026-10-01");
  assert.equal(r.period, "2026-10-01");
  assert.deepEqual(r.bands, [
    { band: 1, min: 30000, max: 45000, avg: 40000, share: 0.62 },
    { band: 3, min: 80000, max: 120000, avg: 90000, share: 0.1 },
  ]);
  assert.equal(toBands({ unitsRanges: null }), null);
});

test("fromDistricts", () => {
  const [d] = fromDistricts({ data: [{ lkDistrictId: 2201, districT_ID: "00100001040", lkDistrictAr: "الشفاء", lkDistrictEn: "Ash Shifa", lkCityId: 21282 }] }, 1, 21282);
  assert.deepEqual(d, { kind: "district", id: 2201, regionId: 1, cityId: 21282, code: "00100001040", nameAr: "الشفاء", nameEn: "Ash Shifa", lat: null, lng: null });
});

test("fromOutlines: centre of the largest ring", () => {
  const m = fromOutlines({ features: [{ attributes: { LKDistrictID: 7 }, geometry: { rings: [
    [[46, 24], [46.002, 24], [46.002, 24.002], [46, 24.002], [46, 24]],
    [[46.6, 24.6], [46.8, 24.6], [46.8, 24.8], [46.6, 24.8], [46.6, 24.6]],
  ] } }, { attributes: { LKDistrictID: 8 }, geometry: null }] });
  assert.equal(m.size, 1);
  const s = m.get(7)!;
  assert.equal(s.lng, 46.7);
  assert.equal(s.lat, 24.7);
  assert.equal(s.rings.length, 2);
});

test("quotaOf reads REGA's rate-limit headers (7 fraction digits)", () => {
  const h = new Headers({ "X-Rate-Limit-Remaining": "97", "X-Rate-Limit-Reset": "2026-12-20T23:25:47.5677078Z" });
  const q = quotaOf(h);
  assert.equal(q.remaining, 97);
  assert.equal(q.resetAt?.slice(0, 19), "2026-12-20T23:25:47");
});
