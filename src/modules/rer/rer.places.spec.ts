import { test } from "node:test";
import assert from "node:assert/strict";
import { boundsOf, inBounds, mainRing, matchDistricts, placeKey, type GeoDistrict } from "./rer.places";

const geo = (id: number, nameAr: string, cityAr: string, lat: number, lng: number): GeoDistrict => ({ id, cityId: 1, nameAr, cityAr, lat, lng });

test("placeKey: spelling differences between the two sources", () => {
  assert.equal(placeKey("المنصورة (خنشليلة)"), placeKey("المنصوره"));
  assert.equal(placeKey("الشفا"), placeKey("الشفاء"));
  assert.equal(placeKey("حي إشبيلية"), placeKey("اشبيليه"));
  assert.notEqual(placeKey("الربوة"), placeKey("الروضة"));
});

test("matches the namesake nearest to its own parcels, then to its city prefix", () => {
  const g = [geo(1, "العزيزية", "وادي الدواسر", 20.5, 44.8), geo(2, "العزيزية", "الرياض", 24.58, 46.77), geo(3, "المروج", "الرياض", 24.75, 46.65)];
  const m = matchDistricts([
    { code: "001022007", nameAr: "العزيزية", cityAr: "الرياض", lat: null, lng: null },
    { code: "001022087", nameAr: "المروج", cityAr: "الرياض", lat: 24.751, lng: 46.651 },
  ], g);
  assert.equal(m.get("001022007")?.id, 2);
  assert.equal(m.get("001022087")?.id, 3);
});

test("parcels far from every namesake fall back to the named city; no guess otherwise", () => {
  const g = [geo(1, "الشعلة", "الدمام", 26.35, 50.0), geo(2, "الورود", "الخبر", 26.3, 50.2)];
  const m = matchDistricts([
    { code: "005031020", nameAr: "الشعلة", cityAr: "الدمام", lat: 26.35, lng: 46.16 },
    { code: "005040001", nameAr: "الورود", cityAr: "الدمام", lat: 26.35, lng: 46.16 },
    { code: "005039003", nameAr: "الخبر", cityAr: "الخبر", lat: null, lng: null },
  ], g);
  assert.equal(m.get("005031020")?.id, 1);
  assert.equal(m.has("005040001"), false);
  assert.equal(m.has("005039003"), false);
});

test("mainRing: largest ring, lat first; bounds", () => {
  const ring = mainRing([[[46, 24], [46.001, 24], [46.001, 24.001]], [[46, 24], [46.1, 24], [46.1, 24.1], [46, 24.1]]])!;
  assert.deepEqual(ring[2], [24.1, 46.1]);
  assert.deepEqual(boundsOf(ring), [24, 46, 24.1, 46.1]);
  assert.equal(mainRing(null), null);
  assert.equal(boundsOf([]), null);
});

test("inBounds: coordinates filed under the wrong region are refused", () => {
  const makkah: [number, number, number, number] = [18.97, 39.03, 22.8, 42.85];
  assert.equal(inBounds([24.97, 46.63], makkah), false);
  assert.equal(inBounds([21.3, 39.7], makkah), true);
  assert.equal(inBounds([24.97, 46.63], null), true);
});
