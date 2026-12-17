import { createHash } from "node:crypto";
import { inSaudiArabia, parseUtmZone, utmToLatLng } from "./rer.utm";

/** A transfer as RER's /transactions (all information) or /transactions/spatial returns it. Every field may be missing. */
export interface RerTransaction {
  transactionDate?: string | null;
  timestamp?: string | null;
  transactionAmount?: number | null;
  transferType?: number | { code?: number | null } | null;
  realEstateNumber?: string | null;
  realEstateIdentity?: string | null;
  realEstateAreaSize?: number | null;
  realEstateNumberOfFloors?: number | null;
  realEstateType?: { code?: number | null; nameAr?: string | null; nameEn?: string | null } | null;
  realEstateUsage?: { code?: number | null; nameAr?: string | null; nameEn?: string | null } | null;
  numberOfTransactionsOnRealEstate?: number | null;
  city?: { code?: string | null; nameAr?: string | null; nameEn?: string | null } | null;
  district?: { code?: string | null; nameAr?: string | null; nameEn?: string | null } | null;
  spatialDto?: RerSpatial | null;
  spatial?: RerSpatial | null;
}

export interface RerSpatial {
  planNumber?: string | null;
  parcelNumber?: string | null;
  blockNumber?: string | null;
  geolocations?: Array<{ easting?: number | null; northing?: number | null; utmZone?: string | null; pointNumber?: number | null }> | null;
}

/** The row the sync writes into rer_transactions. */
export interface RerRow {
  txKey: string;
  regionCode: string;
  cityCode: string | null; cityAr: string | null; cityEn: string | null;
  districtCode: string | null; districtAr: string | null; districtEn: string | null;
  txDate: string;
  txAt: string | null;
  amount: number;
  transferType: number | null;
  realEstateNumber: string | null;
  area: number | null;
  reType: number | null; reTypeAr: string | null; reTypeEn: string | null;
  reUsage: number | null; reUsageAr: string | null; reUsageEn: string | null;
  floors: number | null;
  transactionsOnRe: number | null;
  planNumber: string | null; parcelNumber: string | null; blockNumber: string | null;
  lat: number | null; lng: number | null;
  polygon: Array<[number, number]> | null;
}

const str = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).trim();
  return s ? s : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Parcel corners (in point order) as [lat, lng] and their centroid — null when RER gave no usable corner. */
export function parcelGeometry(s: RerSpatial | null | undefined): { lat: number; lng: number; polygon: Array<[number, number]> } | null {
  const pts = (s?.geolocations ?? [])
    .filter((g) => num(g?.easting) != null && num(g?.northing) != null)
    .sort((a, b) => (num(a.pointNumber) ?? 0) - (num(b.pointNumber) ?? 0))
    .map((g) => {
      const z = parseUtmZone(g.utmZone) ?? { zone: 38, north: true };
      return utmToLatLng(Number(g.easting), Number(g.northing), z.zone, z.north);
    })
    .filter(inSaudiArabia);
  if (!pts.length) return null;
  const lat = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const lng = pts.reduce((a, p) => a + p.lng, 0) / pts.length;
  const r = (n: number) => Math.round(n * 1e7) / 1e7;
  return { lat: r(lat), lng: r(lng), polygon: pts.map((p) => [r(p.lat), r(p.lng)] as [number, number]) };
}

/**
 * One RER transfer → the stored row, or null when it has no date (nothing to file it under).
 * The key hashes what identifies a transfer: the property, RER's timestamp, the type and the amount —
 * the same property sold twice on one day has two timestamps, so two rows.
 */
export function toRerRow(t: RerTransaction, regionCode: string): RerRow | null {
  const txDate = str(t.transactionDate)?.slice(0, 10) ?? str(t.timestamp)?.slice(0, 10) ?? null;
  if (!txDate || !/^\d{4}-\d{2}-\d{2}$/.test(txDate)) return null;
  const transferType = num(typeof t.transferType === "object" && t.transferType ? t.transferType.code : t.transferType);
  const amount = num(t.transactionAmount) ?? 0;
  const realEstateNumber = str(t.realEstateNumber);
  const txAt = str(t.timestamp);
  const spatial = t.spatialDto ?? t.spatial ?? null;
  const geo = parcelGeometry(spatial);
  const txKey = createHash("sha1")
    .update([regionCode, realEstateNumber ?? "", txAt ?? txDate, transferType ?? "", amount.toFixed(2)].join("|"))
    .digest("hex");
  return {
    txKey,
    regionCode,
    cityCode: str(t.city?.code), cityAr: str(t.city?.nameAr), cityEn: str(t.city?.nameEn),
    districtCode: str(t.district?.code), districtAr: str(t.district?.nameAr), districtEn: str(t.district?.nameEn),
    txDate,
    txAt,
    amount,
    transferType,
    realEstateNumber,
    area: num(t.realEstateAreaSize),
    reType: num(t.realEstateType?.code), reTypeAr: str(t.realEstateType?.nameAr), reTypeEn: str(t.realEstateType?.nameEn),
    reUsage: num(t.realEstateUsage?.code), reUsageAr: str(t.realEstateUsage?.nameAr), reUsageEn: str(t.realEstateUsage?.nameEn),
    floors: num(t.realEstateNumberOfFloors),
    transactionsOnRe: num(t.numberOfTransactionsOnRealEstate),
    planNumber: str(spatial?.planNumber), parcelNumber: str(spatial?.parcelNumber), blockNumber: str(spatial?.blockNumber),
    lat: geo?.lat ?? null, lng: geo?.lng ?? null, polygon: geo?.polygon ?? null,
  };
}

/** The 13 administrative regions, in RER's code order (verified on the test gateway: 001 Riyadh … 005 Eastern). */
export const RER_REGIONS: ReadonlyArray<{ code: string; nameAr: string; nameEn: string; center: [number, number] }> = [
  { code: "001", nameAr: "الرياض", nameEn: "Riyadh", center: [24.7136, 46.6753] },
  { code: "002", nameAr: "مكة المكرمة", nameEn: "Makkah", center: [21.5433, 39.1728] },
  { code: "003", nameAr: "المدينة المنورة", nameEn: "Madinah", center: [24.5247, 39.5692] },
  { code: "004", nameAr: "القصيم", nameEn: "Al-Qassim", center: [26.3592, 43.9818] },
  { code: "005", nameAr: "المنطقة الشرقية", nameEn: "Eastern Province", center: [26.4207, 50.0888] },
  { code: "006", nameAr: "عسير", nameEn: "Asir", center: [18.2164, 42.5053] },
  { code: "007", nameAr: "تبوك", nameEn: "Tabuk", center: [28.3835, 36.5662] },
  { code: "008", nameAr: "حائل", nameEn: "Hail", center: [27.5114, 41.7208] },
  { code: "009", nameAr: "الحدود الشمالية", nameEn: "Northern Borders", center: [30.9753, 41.0381] },
  { code: "010", nameAr: "جازان", nameEn: "Jazan", center: [16.8892, 42.5511] },
  { code: "011", nameAr: "نجران", nameEn: "Najran", center: [17.4924, 44.1277] },
  { code: "012", nameAr: "الباحة", nameEn: "Al-Baha", center: [20.0129, 41.4677] },
  { code: "013", nameAr: "الجوف", nameEn: "Al-Jouf", center: [29.9697, 40.2064] },
];
export const RER_REGION_CODES = RER_REGIONS.map((r) => r.code);
