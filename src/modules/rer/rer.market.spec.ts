import { test } from "node:test";
import assert from "node:assert/strict";
import { outlineOf, parseMarketFilter } from "./rer.market";

test("filter: several usages/types, price and area ranges", () => {
  const f = parseMarketFilter({ region: "1", usage: "1,2,2", reType: "5", priceBasis: "deal", priceMin: "1000", priceMax: "", areaMax: "600" }, "2026-12-21");
  assert.deepEqual(f.usage, [1, 2]);
  assert.deepEqual(f.reType, [5]);
  assert.equal(f.priceBasis, "deal");
  assert.equal(f.priceMin, 1000);
  assert.equal(f.priceMax, null);
  assert.equal(f.areaMax, 600);
  assert.equal(f.region, "001");
});

test("filter: defaults and bad input", () => {
  const f = parseMarketFilter({}, "2026-12-21");
  assert.deepEqual(f.usage, []);
  assert.equal(f.priceBasis, "psm");
  assert.equal(f.from, "2025-12-21");
  assert.throws(() => parseMarketFilter({ usage: "1;drop" }, "2026-12-21"));
  assert.throws(() => parseMarketFilter({ priceMin: "-5" }, "2026-12-21"));
});

test("outline: hull around points, padded; null when empty", () => {
  assert.equal(outlineOf([]), null);
  const one = outlineOf([[24.7, 46.6]])!;
  assert.equal(one.length, 4);
  const many = outlineOf([[24.7, 46.6], [24.71, 46.61], [24.705, 46.605], [24.7, 46.61]])!;
  assert.ok(many.length >= 4 && many.length <= 16);
  // Padded beyond the raw points on every side.
  const lats = many.map((p) => p[0]), lngs = many.map((p) => p[1]);
  assert.ok(Math.min(...lats) < 24.7 && Math.max(...lats) > 24.71 && Math.min(...lngs) < 46.6 && Math.max(...lngs) > 46.61);
});
