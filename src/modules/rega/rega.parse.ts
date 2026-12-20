/**
 * Pure mappers from REGA's IndicatorEjar API (rentalrei.rega.gov.sa) to our rows.
 * No I/O here, so the shapes are tested without REGA or a database.
 */

export const UNIT_TYPES = [
  { key: "appartment", usage: 0, ar: "شقة", en: "Apartment" },
  { key: "studio", usage: 0, ar: "استوديو", en: "Studio" },
  { key: "floor", usage: 0, ar: "دور", en: "Floor" },
  { key: "duplex", usage: 0, ar: "دوبلكس", en: "Duplex" },
  { key: "villa", usage: 0, ar: "فيلا", en: "Villa" },
  { key: "shop", usage: 1, ar: "محل", en: "Shop" },
  { key: "office_space", usage: 1, ar: "مكتب", en: "Office" },
  { key: "trade_exhibition", usage: 1, ar: "معرض", en: "Showroom" },
] as const;
export const UNIT_KEYS: string[] = UNIT_TYPES.map((u) => u.key);

export interface Band { band: number; min: number | null; max: number | null; avg: number | null; share: number | null }

export interface IndicatorRow {
  period: string; // YYYY-MM-01
  unitType: string;
  usage: number | null;
  deals: number;
  units: number | null;
  totalRent: number | null;
  avgRent: number | null;
  bands: Band[] | null;
  changePercent: number | null;
}

const num = (v: any): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const round = (v: number | null, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/** "YYYY-MM-01" for a year and 1-based month. */
export const periodOf = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}-01`;

/** The first day of the month n months from a "YYYY-MM-01" period. */
export function addPeriod(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number);
  const i = y * 12 + (m - 1) + n;
  return periodOf(Math.floor(i / 12), (i % 12) + 1);
}

/** REGA's date fields: the month we mean, at local midnight, no zone (what their API reads as that month). */
export const regaDate = (period: string) => `${period}T00:00:00`;

/** GetLastContractDate → the newest month REGA has published ("2026-10-01T00:00:00" → "2026-10-01"). */
export function latestPeriod(body: any): string | null {
  const raw = String(body?.data?.maxContractDate2 ?? "");
  const m = /^(\d{4})-(\d{2})/.exec(raw);
  return m ? `${m[1]}-${m[2]}-01` : null;
}

/** unitsRanges { range1: [{sumDeals (share 0..1), avg, avgMin, avgMax}], … } → bands. */
export function toBands(r: any): Band[] | null {
  const src = r?.unitsRanges ?? r?.unitRanges;
  if (!src || typeof src !== "object") return null;
  const out: Band[] = [];
  for (const [k, v] of Object.entries(src)) {
    const n = Number(/range(\d)/.exec(k)?.[1]);
    const b = Array.isArray(v) ? v[0] : null;
    if (!n || !b) continue;
    out.push({ band: n, min: round(num(b.avgMin)), max: round(num(b.avgMax)), avg: round(num(b.avg)), share: round(num(b.sumDeals), 4) });
  }
  return out.length ? out.sort((a, b) => a.band - b.band) : null;
}

function base(r: any) {
  const unitType = String(r?.unitName ?? "").trim();
  if (!unitType) return null;
  const deals = Math.max(0, Math.round(num(r.sumDeals) ?? 0));
  return {
    unitType,
    usage: num(r.rentalUnitUsage),
    deals,
    units: num(r.sumMaxCount) == null ? null : Math.round(num(r.sumMaxCount)!),
    totalRent: round(num(r.sumRent)),
    avgRent: round(num(r.avg)),
    changePercent: round(num(r.change_percent), 4),
  };
}

/** GetChartClassicIndicatorEjar (PeriodType 1): one row per month and unit type. */
export function fromChart(body: any): IndicatorRow[] {
  const rows: IndicatorRow[] = [];
  for (const r of Array.isArray(body?.data) ? body.data : []) {
    const b = base(r);
    const y = num(r?.s_year), m = num(r?.s_month);
    if (!b || !y || !m || m < 1 || m > 12) continue;
    rows.push({ ...b, period: periodOf(y, m), bands: null });
  }
  return rows;
}

/** GetDetailsV2 for a single month: one row per unit type, with the price bands. */
export function fromDetails(body: any, period: string): IndicatorRow[] {
  const rows: IndicatorRow[] = [];
  for (const r of Array.isArray(body?.data) ? body.data : []) {
    const b = base(r);
    if (!b) continue;
    rows.push({ ...b, period, bands: toBands(r) });
  }
  return rows;
}

export interface PlaceRow { kind: "region" | "city" | "district"; id: number; regionId: number | null; cityId: number | null; code: string | null; nameAr: string | null; nameEn: string | null; lat: number | null; lng: number | null }

const str = (v: any) => (v == null || String(v).trim() === "" ? null : String(v).trim());

export const fromRegions = (body: any): PlaceRow[] =>
  (Array.isArray(body?.data) ? body.data : []).filter((r: any) => num(r?.lkRegionId)).map((r: any) => ({
    kind: "region" as const, id: num(r.lkRegionId)!, regionId: num(r.lkRegionId), cityId: null,
    code: str(r.regioN_ID), nameAr: str(r.lkRegionAr), nameEn: str(r.lkRegionEn), lat: num(r.latitude), lng: num(r.longitude),
  }));

export const fromCities = (body: any, regionId: number): PlaceRow[] =>
  (Array.isArray(body?.data) ? body.data : []).filter((r: any) => num(r?.lkCityId) && r?.isDeleted !== true).map((r: any) => ({
    kind: "city" as const, id: num(r.lkCityId)!, regionId: num(r.lkRegionId) ?? regionId, cityId: num(r.lkCityId),
    code: str(r.citycode), nameAr: str(r.lkCityAr), nameEn: str(r.lkCityEn), lat: num(r.latitude), lng: num(r.longitude),
  }));

export const fromDistricts = (body: any, regionId: number | null, cityId: number): PlaceRow[] =>
  (Array.isArray(body?.data) ? body.data : []).filter((r: any) => num(r?.lkDistrictId)).map((r: any) => ({
    kind: "district" as const, id: num(r.lkDistrictId)!, regionId, cityId: num(r.lkCityId) ?? cityId,
    code: str(r.districT_ID), nameAr: str(r.lkDistrictAr), nameEn: str(r.lkDistrictEn), lat: null, lng: null,
  }));

/**
 * NHC GIS district features (outSR 4326) → per district id: the rings and a centre.
 * The centre is the area-weighted centroid of the largest ring (good enough for a bubble).
 */
export function fromOutlines(body: any): Map<number, { rings: number[][][]; lat: number; lng: number }> {
  const out = new Map<number, { rings: number[][][]; lat: number; lng: number }>();
  for (const f of Array.isArray(body?.features) ? body.features : []) {
    const id = num(f?.attributes?.LKDistrictID);
    const rings: number[][][] = Array.isArray(f?.geometry?.rings) ? f.geometry.rings : [];
    if (!id || !rings.length) continue;
    let best = rings[0], bestA = 0;
    for (const r of rings) {
      const a = Math.abs(ringArea(r));
      if (a > bestA) { best = r; bestA = a; }
    }
    const c = ringCentroid(best);
    if (!c) continue;
    out.set(id, { rings: rings.map((r) => r.map(([x, y]) => [round(x, 5)!, round(y, 5)!])), lng: c[0], lat: c[1] });
  }
  return out;
}

function ringArea(r: number[][]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}

function ringCentroid(r: number[][]): [number, number] | null {
  const a = ringArea(r);
  if (!r.length) return null;
  if (Math.abs(a) < 1e-12) {
    const x = r.reduce((s, p) => s + p[0], 0) / r.length, y = r.reduce((s, p) => s + p[1], 0) / r.length;
    return [round(x, 6)!, round(y, 6)!];
  }
  let cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    cx += (r[j][0] + r[i][0]) * f;
    cy += (r[j][1] + r[i][1]) * f;
  }
  return [round(cx / (6 * a), 6)!, round(cy / (6 * a), 6)!];
}

/** REGA's rate-limit headers → what is left and when the window resets. */
export function quotaOf(h: { get(name: string): string | null }): { remaining: number | null; resetAt: string | null } {
  const rem = num(h.get("x-rate-limit-remaining"));
  const reset = h.get("x-rate-limit-reset");
  const at = reset && !Number.isNaN(Date.parse(reset)) ? new Date(reset).toISOString() : null;
  return { remaining: rem, resetAt: at };
}
