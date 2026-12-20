import { BadRequestException } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { RER_REGION_CODES } from "./rer.map";

/** The map's filters, validated. Dates are inclusive YYYY-MM-DD. */
export interface MarketFilter {
  region: string;
  city: string | null;
  district: string | null;
  from: string;
  to: string;
  /** 2 = sale (default: prices only mean something for sales), 1 gift, 3 inheritance, null = all. */
  transferType: number | null;
  /** RER usage / property-type codes (several allowed). */
  usage: number[];
  reType: number[];
  /** Price range, on the price per m² (psm) or the deal value (deal). */
  priceBasis: "psm" | "deal";
  priceMin: number | null;
  priceMax: number | null;
  areaMin: number | null;
  areaMax: number | null;
  bbox: [number, number, number, number] | null; // south, west, north, east
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[0-9A-Za-z_-]{1,20}$/;

export function parseMarketFilter(q: any, today: string): MarketFilter {
  const region = String(q?.region ?? "001").padStart(3, "0");
  if (!RER_REGION_CODES.includes(region)) throw new BadRequestException("unknown region");
  const code = (v: unknown) => {
    const s = String(v ?? "").trim();
    if (!s) return null;
    if (!CODE.test(s)) throw new BadRequestException("invalid code");
    return s;
  };
  const int = (v: unknown, max: number) => {
    if (v == null || v === "" || v === "all") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new BadRequestException("invalid filter");
    return n;
  };
  const to = DATE.test(String(q?.to ?? "")) ? String(q.to) : today;
  let from = DATE.test(String(q?.from ?? "")) ? String(q.from) : "";
  if (!from) {
    const d = new Date(`${to}T00:00:00Z`);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    from = d.toISOString().slice(0, 10);
  }
  if (from > to) throw new BadRequestException("from is after to");
  const ints = (v: unknown) => {
    if (v == null || v === "" || v === "all") return [];
    const out = String(v).split(",").map((x) => Number(x.trim()));
    if (out.length > 40 || out.some((n) => !Number.isInteger(n) || n < 1 || n > 999)) throw new BadRequestException("invalid filter");
    return [...new Set(out)];
  };
  const num = (v: unknown) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new BadRequestException("invalid range");
    return n;
  };
  let bbox: MarketFilter["bbox"] = null;
  if (q?.bbox) {
    const p = String(q.bbox).split(",").map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) throw new BadRequestException("invalid bbox");
    bbox = [p[0], p[1], p[2], p[3]];
  }
  return {
    region,
    city: code(q?.city),
    district: code(q?.district),
    from,
    to,
    transferType: q?.transferType === undefined || q?.transferType === "" ? 2 : int(q.transferType, 3),
    usage: ints(q?.usage),
    reType: ints(q?.reType),
    priceBasis: q?.priceBasis === "deal" ? "deal" : "psm",
    priceMin: num(q?.priceMin),
    priceMax: num(q?.priceMax),
    areaMin: num(q?.areaMin),
    areaMax: num(q?.areaMax),
    bbox,
  };
}

export function marketWhere(f: MarketFilter, opts: { ignoreDistrict?: boolean; ignoreBbox?: boolean } = {}): SQL {
  const parts: SQL[] = [
    sql`t.region_code = ${f.region}`,
    sql`t.tx_date between ${f.from}::date and ${f.to}::date`,
  ];
  if (f.city) parts.push(sql`t.city_code = ${f.city}`);
  if (f.district && !opts.ignoreDistrict) parts.push(sql`t.district_code = ${f.district}`);
  if (f.transferType) parts.push(sql`t.transfer_type = ${f.transferType}`);
  if (f.usage.length) parts.push(sql`t.re_usage in (${sql.join(f.usage.map((n) => sql`${n}`), sql`, `)})`);
  if (f.reType.length) parts.push(sql`t.re_type in (${sql.join(f.reType.map((n) => sql`${n}`), sql`, `)})`);
  const price = f.priceBasis === "deal" ? sql`nullif(t.amount, 0)` : PSM;
  if (f.priceMin != null) parts.push(sql`(${price}) >= ${f.priceMin}`);
  if (f.priceMax != null) parts.push(sql`(${price}) <= ${f.priceMax}`);
  if (f.areaMin != null) parts.push(sql`t.area >= ${f.areaMin}`);
  if (f.areaMax != null) parts.push(sql`t.area <= ${f.areaMax}`);
  if (f.bbox && !opts.ignoreBbox) {
    const [s, w, n, e] = f.bbox;
    parts.push(sql`t.lat between ${s} and ${n} and t.lng between ${w} and ${e}`);
  }
  return sql.join(parts, sql` and `);
}

/**
 * Price per m², only where it means something: a priced transfer with an area,
 * and not an obvious data-entry outlier (under 1 or over 200,000 SAR/m²).
 */
export const PSM = sql`case when t.amount > 0 and t.area > 0 and t.amount / t.area between 1 and 200000 then t.amount / t.area end`;

/**
 * Convex hull (monotone chain) of [lat, lng] points, padded ~120 m outward so a district with one
 * or two parcels still reads as an area. Null when there is nothing to draw.
 */
export function outlineOf(points: Array<[number, number]>): Array<[number, number]> | null {
  if (!points.length) return null;
  const pad = 0.0011;
  // Every point becomes a small square, so a hull always has an area.
  const pts: Array<[number, number]> = [];
  for (const [la, ln] of points) pts.push([la - pad, ln - pad], [la - pad, ln + pad], [la + pad, ln - pad], [la + pad, ln + pad]);
  pts.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const cross = (o: number[], a: number[], b: number[]) => (a[1] - o[1]) * (b[0] - o[0]) - (a[0] - o[0]) * (b[1] - o[1]);
  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  return hull.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
}
