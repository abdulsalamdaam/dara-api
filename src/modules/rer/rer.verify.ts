/**
 * RER Verification answers → what Dara stores and shows. Pure: no network, no database.
 * Formats confirmed on RER's test gateway, 31 Dec 2026.
 */
import type { PackagePlan } from "../../common/packages";

export type InquiryKind = "deed" | "ownership" | "portfolio";

/** RER ID types this screen accepts (guide §5.1). */
export const ID_NATIONAL = 1;
export const ID_IQAMA = 2;
export const ID_UNIFIED = 1000;
export const ID_CR = 1001;
const ID_FORMAT: Record<number, RegExp> = {
  [ID_NATIONAL]: /^1\d{9}$/,
  [ID_IQAMA]: /^2\d{9}$/,
  [ID_UNIFIED]: /^7\d{9}$/,
  [ID_CR]: /^\d{10}$/,
};

/** Answered inquiries an account gets per calendar month (Riyadh). The tenant package has no access. */
export const RER_INQUIRIES_PER_MONTH: Record<PackagePlan, number> = { tenant: 0, basic: 10, professional: 50, enterprise: 150 };
/** Unanswered ones (no such record, nothing owned) are free, so they are capped per day: no guessing numbers. */
export const FREE_MISSES_PER_DAY = 20;

export function idTypeValid(type: number, value: string): boolean {
  return !!ID_FORMAT[type]?.test(value);
}

/** The RER ID type of a landlord saved in Dara, or null when the number fits none. */
export function ownerIdType(type: string | null | undefined, idNumber: string): number | null {
  const candidates = type === "company" ? [ID_UNIFIED, ID_CR] : [ID_NATIONAL, ID_IQAMA];
  return candidates.find((t) => idTypeValid(t, idNumber)) ?? null;
}

/** YYYY-MM-DD ⇄ DD-MM-YYYY (RER uses both). Anything else → null. */
export function flipDate(v: unknown): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(v ?? ""));
  return d ? `${d[3]}-${d[2]}-${d[1]}` : null;
}

/** RER writes some lengths with Arabic digits or the Arabic decimal mark ("12٫5"). */
export function rerNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace("٫", ".").replace(/[,٬%\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

const text = (v: unknown): string | null => (v == null || String(v).trim() === "" ? null : String(v).trim());

const STATUS: Record<string, string> = { active: "active", inactive: "inactive", suspended: "suspended", temporary: "temporary" };
const STATUS_CODE: Record<string, string> = { 1: "active", 2: "inactive", 3: "suspended", 4: "temporary" };
export function titleStatus(name: unknown, code?: unknown): string {
  return STATUS_CODE[String(code ?? "")] ?? STATUS[String(name ?? "").toLowerCase()] ?? "unknown";
}

export interface TitleDetails {
  number: string;
  status: string;
  version: number | null;
  versionDate: string | null;
  registrationDate: string | null;
  registrationDateHijri: string | null;
  parentNumber: string | null;
  area: number | null;
  use: string | null;
  useCode: number | null;
  typeAr: string | null;
  typeEn: string | null;
  propertyStatus: string | null;
  cityAr: string | null;
  cityEn: string | null;
  districtAr: string | null;
  districtEn: string | null;
  parcel: string | null;
  block: string | null;
  plan: string | null;
  borders: Array<{ direction: number | null; type: number | null; length: number | null }>;
  units: Array<{ number: string | null; type: string | null; area: number | null; landShare: string | null }>;
}

export function mapTitle(b: any): TitleDetails {
  const g = b?.generalInformation ?? {};
  const a = b?.address ?? {};
  // The guide says an object; the gateway sends a list.
  const units = Array.isArray(b?.unitDetails) ? b.unitDetails : b?.unitDetails ? [b.unitDetails] : [];
  return {
    number: String(g.realEstateNumber ?? ""),
    status: titleStatus(b?.status, b?.statusCode),
    version: rerNumber(g.version),
    versionDate: flipDate(g.versionDateG),
    registrationDate: flipDate(g.firstRegistrationDateG),
    registrationDateHijri: flipDate(g.firstRegistrationDateH),
    parentNumber: text(g.parentRealEstateNumber),
    area: rerNumber(g.areaSize),
    use: text(g.propertyUse),
    useCode: rerNumber(g.propertyUseCode),
    typeAr: text(g.propertyTypeNameAr),
    typeEn: text(g.propertyTypeNameEn),
    propertyStatus: text(g.propertyStatus),
    cityAr: text(a.cityNameAr),
    cityEn: text(a.cityNameEn),
    districtAr: text(a.districtNameAr),
    districtEn: text(a.districtNameEn),
    parcel: text(a.parcelNumber),
    block: text(a.blockNumber),
    plan: text(a.planNumber),
    borders: (Array.isArray(b?.borderInfo) ? b.borderInfo : []).map((x: any) => ({
      direction: rerNumber(x?.directionCode), type: rerNumber(x?.typeCode), length: rerNumber(x?.length),
    })),
    units: units.map((u: any) => ({
      number: text(u?.unitNumber), type: text(u?.unitType), area: rerNumber(u?.unitAreaSize), landShare: text(u?.undividedShareofLand),
    })),
  };
}

export interface OwnedTitle {
  number: string;
  status: string;
  share: number | null;
  registrationDate: string | null;
  registrationDateHijri: string | null;
  area: number | null;
  use: string | null;
  useCode: number | null;
  typeAr: string | null;
  typeEn: string | null;
  cityAr: string | null;
  cityEn: string | null;
  districtAr: string | null;
  districtEn: string | null;
}

export function mapOwned(r: any): OwnedTitle {
  return {
    number: String(r?.realEstateNumber ?? ""),
    status: titleStatus(r?.status),
    share: rerNumber(r?.ownerSharePercentage),
    registrationDate: flipDate(r?.registrationDateG),
    registrationDateHijri: flipDate(r?.registrationDateH),
    area: rerNumber(r?.areaSize),
    use: text(r?.propertyUse),
    useCode: rerNumber(r?.propertyUseCode),
    typeAr: text(r?.propertyTypeNameAr),
    typeEn: text(r?.propertyTypeNameEn),
    cityAr: text(r?.cityNameAr),
    cityEn: text(r?.cityNameEn),
    districtAr: text(r?.districtNameAr),
    districtEn: text(r?.districtNameEn),
  };
}

/** RER answers "no such record" as a 400 problem titled record.not.found. */
export function isNotFound(status: number, body: any): boolean {
  return status === 400 && body?.title === "record.not.found";
}
