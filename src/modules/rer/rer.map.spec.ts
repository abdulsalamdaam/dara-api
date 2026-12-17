import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseUtmZone, utmToLatLng } from "./rer.utm";
import { toRerRow } from "./rer.map";

describe("RER UTM → lat/lng", () => {
  it("reads RER's zone label", () => {
    assert.deepEqual(parseUtmZone("KSA-GRF17_UTM_zone_38N"), { zone: 38, north: true });
    assert.deepEqual(parseUtmZone("UTM zone 37N"), { zone: 37, north: true });
    assert.equal(parseUtmZone("nonsense"), null);
  });

  it("converts a Riyadh parcel corner (zone 38N) to within metres", () => {
    // Reference from an independent Krüger-series forward projection: 24.7136 N, 46.6753 E = E 669,459.62 / N 2,734,271.67 in UTM 38N.
    const p = utmToLatLng(669459.62, 2734271.67, 38, true);
    assert.ok(Math.abs(p.lat - 24.7136) < 0.00002, `lat ${p.lat}`);
    assert.ok(Math.abs(p.lng - 46.6753) < 0.00002, `lng ${p.lng}`);
  });
});

describe("RER transaction → row", () => {
  const base = {
    transactionDate: "2024-07-01",
    timestamp: "2024-07-01T15:23:52.2224993",
    transactionAmount: 100000,
    transferType: 2,
    realEstateNumber: "9284904544400000",
    realEstateAreaSize: 567.996,
    realEstateUsage: { code: 2, nameAr: "سكني", nameEn: "Residential" },
    city: { code: "001019", nameAr: "الرياض", nameEn: "الرياض" },
    district: { code: "001033024", nameAr: "التضامن", nameEn: "Al Tadamon" },
    spatialDto: {
      planNumber: "3427", parcelNumber: "1424", blockNumber: "98",
      geolocations: [
        { easting: 710430.06, northing: 2777960.2, utmZone: "KSA-GRF17_UTM_zone_38N", pointNumber: 4 },
        { easting: 710435.44, northing: 2777930.8, utmZone: "KSA-GRF17_UTM_zone_38N", pointNumber: 1 },
        { easting: 710417.25, northing: 2777927.2, utmZone: "KSA-GRF17_UTM_zone_38N", pointNumber: 2 },
        { easting: 710411.8, northing: 2777956.8, utmZone: "KSA-GRF17_UTM_zone_38N", pointNumber: 3 },
      ],
    },
  };

  it("keeps the fields and puts the parcel in Riyadh", () => {
    const r = toRerRow(base, "001")!;
    assert.equal(r.txDate, "2024-07-01");
    assert.equal(r.amount, 100000);
    assert.equal(r.transferType, 2);
    assert.equal(r.districtAr, "التضامن");
    assert.equal(r.planNumber, "3427");
    assert.equal(r.polygon!.length, 4);
    assert.ok(r.lat! > 24.5 && r.lat! < 25.5 && r.lng! > 46.5 && r.lng! < 47.5, `${r.lat},${r.lng}`);
  });

  it("same transfer → same key; a second sale of the property that day → another key", () => {
    assert.equal(toRerRow(base, "001")!.txKey, toRerRow({ ...base }, "001")!.txKey);
    assert.notEqual(toRerRow(base, "001")!.txKey, toRerRow({ ...base, timestamp: "2024-07-01T16:00:00" }, "001")!.txKey);
  });

  it("accepts the /spatial shape and the detailed transferType object; no geometry → no pin", () => {
    const { spatialDto, ...rest } = base;
    assert.ok(toRerRow({ ...rest, spatial: spatialDto }, "001")!.lat);
    assert.equal(toRerRow({ ...rest, transferType: { code: 3 } }, "001")!.transferType, 3);
    assert.equal(toRerRow(rest, "001")!.lat, null);
  });

  it("drops a transfer with no date", () => {
    assert.equal(toRerRow({ ...base, transactionDate: null, timestamp: null }, "001"), null);
  });
});
