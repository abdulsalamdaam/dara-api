/**
 * UTM → WGS84 latitude/longitude for RER parcel corners.
 *
 * RER gives each parcel's corners as easting/northing in "KSA-GRF17_UTM_zone_38N"
 * (zones 36N–40N cover the Kingdom). KSA-GRF17 is ITRF-aligned on GRS80, which
 * is within centimetres of WGS84 — far below what a map pin shows — so the
 * standard inverse transverse-Mercator series on WGS84 is used as is.
 */
const A = 6378137; // WGS84 semi-major axis
const F = 1 / 298.257223563;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);

/** Zone number and hemisphere from RER's zone label ("KSA-GRF17_UTM_zone_38N"), or null. */
export function parseUtmZone(label: string | null | undefined): { zone: number; north: boolean } | null {
  const m = /zone[_\s-]*(\d{1,2})\s*([NS])?/i.exec(String(label ?? ""));
  if (!m) return null;
  const zone = Number(m[1]);
  if (!(zone >= 1 && zone <= 60)) return null;
  return { zone, north: (m[2] ?? "N").toUpperCase() === "N" };
}

export function utmToLatLng(easting: number, northing: number, zone: number, north = true): { lat: number; lng: number } {
  const x = easting - 500000;
  const y = north ? northing : northing - 10000000;
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const m = y / K0;
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1), cos1 = Math.cos(phi1), tan1 = Math.tan(phi1);
  const n1 = A / Math.sqrt(1 - E2 * sin1 * sin1);
  const t1 = tan1 * tan1;
  const c1 = EP2 * cos1 * cos1;
  const r1 = (A * (1 - E2)) / Math.pow(1 - E2 * sin1 * sin1, 1.5);
  const d = x / (n1 * K0);
  const lat =
    phi1 -
    ((n1 * tan1) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6) / 720);
  const lng0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const lng =
    lng0 +
    (d - ((1 + 2 * t1 + c1) * d ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5) / 120) / cos1;
  return { lat: (lat * 180) / Math.PI, lng: (lng * 180) / Math.PI };
}

/** Saudi Arabia's bounding box, with a margin: a point outside it is a bad coordinate, not a parcel. */
export function inSaudiArabia(p: { lat: number; lng: number }): boolean {
  return p.lat > 15.5 && p.lat < 33 && p.lng > 34 && p.lng < 56.5;
}
