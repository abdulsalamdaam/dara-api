/**
 * RER gives districts by name and code but no boundaries, and often no
 * coordinates at all. rega_places holds the official outlines (NHC GIS), so each
 * RER district is matched to one by name inside the same region:
 *   1. the namesake nearest to where the RER district is — its own located
 *      parcels, else the located districts sharing its city prefix (first 6 digits);
 *   2. else the namesake in the city RER names;
 *   3. else the only namesake in the region.
 */
export type LatLng = [number, number];
/** [south, west, north, east] */
export type Bounds = [number, number, number, number];
export type RerDistrictRef = { code: string; nameAr: string | null; cityAr: string | null; lat: number | null; lng: number | null };
export type GeoDistrict = { id: number; cityId: number | null; nameAr: string | null; cityAr: string | null; lat: number | null; lng: number | null };

/** Arabic place name reduced to what two sources agree on. */
export function placeKey(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/[\u064b-\u0652\u0640]/g, "")
    .replace(/\(.*?\)/g, "")
    .replace(/[إأآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي").replace(/ء/g, "")
    .replace(/^\s*حي\s+/, "")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/^ال/, "");
}

const km = (a: LatLng, b: LatLng) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * Math.cos((a[0] * Math.PI) / 180));
const OWN_KM = 30;
const PREFIX_KM = 80;

export function matchDistricts(rer: RerDistrictRef[], geo: GeoDistrict[]): Map<string, GeoDistrict> {
  const byName = new Map<string, GeoDistrict[]>();
  for (const g of geo) {
    const k = placeKey(g.nameAr);
    if (k) (byName.get(k) ?? byName.set(k, []).get(k)!).push(g);
  }
  const prefix = new Map<string, LatLng[]>();
  for (const r of rer) {
    if (r.lat == null || r.lng == null) continue;
    const k = r.code.slice(0, 6);
    (prefix.get(k) ?? prefix.set(k, []).get(k)!).push([r.lat, r.lng]);
  }
  const mid = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
  const out = new Map<string, GeoDistrict>();
  for (const r of rer) {
    const same = byName.get(placeKey(r.nameAr)) ?? [];
    if (!same.length) continue;
    const own: LatLng | null = r.lat != null && r.lng != null ? [r.lat, r.lng] : null;
    const near = prefix.get(r.code.slice(0, 6));
    const ref: LatLng | null = own ?? (near ? [mid(near.map((p) => p[0])), mid(near.map((p) => p[1]))] : null);
    if (ref) {
      const best = same
        .filter((g) => g.lat != null && g.lng != null)
        .map((g) => ({ g, d: km(ref, [g.lat!, g.lng!]) }))
        .sort((a, b) => a.d - b.d)[0];
      if (best && best.d <= (own ? OWN_KM : PREFIX_KM)) { out.set(r.code, best.g); continue; }
    }
    const inCity = same.filter((g) => placeKey(g.cityAr) === placeKey(r.cityAr));
    if (inCity.length === 1) out.set(r.code, inCity[0]);
    else if (!ref && same.length === 1) out.set(r.code, same[0]);
  }
  return out;
}

/** ArcGIS rings ([lng, lat]) → the largest ring as [lat, lng]. */
export function mainRing(rings: number[][][] | null | undefined): LatLng[] | null {
  let best: LatLng[] | null = null;
  let size = -1;
  for (const r of rings ?? []) {
    if (!Array.isArray(r) || r.length < 3) continue;
    const ring = r.map(([x, y]) => [y, x] as LatLng);
    const b = boundsOf(ring)!;
    const s = (b[2] - b[0]) * (b[3] - b[1]);
    if (s > size) { size = s; best = ring; }
  }
  return best;
}

export function boundsOf(points: LatLng[]): Bounds | null {
  if (!points.length) return null;
  const b: Bounds = [90, 180, -90, -180];
  for (const [la, ln] of points) {
    if (la < b[0]) b[0] = la;
    if (ln < b[1]) b[1] = ln;
    if (la > b[2]) b[2] = la;
    if (ln > b[3]) b[3] = ln;
  }
  return b;
}

/** Inside `b` with ~40 km to spare; true when the extent is unknown. */
export function inBounds([la, ln]: LatLng, b: Bounds | null): boolean {
  const m = 0.4;
  return !b || (la >= b[0] - m && la <= b[2] + m && ln >= b[1] - m && ln <= b[3] + m);
}
