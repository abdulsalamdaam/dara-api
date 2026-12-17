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
  usage: number | null;
  reType: number | null;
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
    usage: int(q?.usage, 99),
    reType: int(q?.reType, 99),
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
  if (f.usage) parts.push(sql`t.re_usage = ${f.usage}`);
  if (f.reType) parts.push(sql`t.re_type = ${f.reType}`);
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
