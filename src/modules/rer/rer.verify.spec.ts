import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { flipDate, idTypeValid, isNotFound, mapOwned, mapTitle, ownerIdType, rerNumber, titleStatus } from "./rer.verify";

describe("RER verification answers", () => {
  it("reads dates both ways and refuses anything else", () => {
    assert.equal(flipDate("2026-12-30"), "30-12-2026");
    assert.equal(flipDate("21-07-1448"), "1448-07-21");
    assert.equal(flipDate("30/12/2026"), null);
    assert.equal(flipDate(null), null);
  });

  it("reads lengths written with the Arabic decimal mark, and percentages", () => {
    assert.equal(rerNumber("12٫5"), 12.5);
    assert.equal(rerNumber("25.000 %"), 25);
    assert.equal(rerNumber("١٢٫٥"), 12.5);
    assert.equal(rerNumber(null), null);
    assert.equal(rerNumber("x"), null);
  });

  it("picks the RER ID type of a saved landlord", () => {
    assert.equal(ownerIdType("individual", "1000000008"), 1);
    assert.equal(ownerIdType("individual", "2000000006"), 2);
    assert.equal(ownerIdType("company", "7000000001"), 1000);
    assert.equal(ownerIdType("company", "1010000000"), 1001); // a CR can start like a national ID
    assert.equal(ownerIdType("individual", "12"), null);
    assert.equal(idTypeValid(1, "2000000006"), false);
    assert.equal(idTypeValid(99, "1000000008"), false);
  });

  it("maps a title; status by code, units as a list or a single object", () => {
    const b = {
      status: "Suspended", statusCode: 3,
      generalInformation: { realEstateNumber: "1000000000000000", version: 2, versionDateG: "30-12-2026", firstRegistrationDateG: "29-12-2026", firstRegistrationDateH: "20-07-1448", areaSize: 600, propertyUse: "Residential", propertyUseCode: 2 },
      address: { cityNameAr: "الرياض", parcelNumber: "3365" },
      borderInfo: [{ directionCode: 1, typeCode: 1, length: "12٫5" }],
      unitDetails: { unitNumber: "4", unitAreaSize: "80" },
    };
    const t = mapTitle(b);
    assert.equal(t.status, "suspended");
    assert.equal(t.registrationDate, "2026-12-29");
    assert.equal(t.registrationDateHijri, "1448-07-20");
    assert.deepEqual(t.borders, [{ direction: 1, type: 1, length: 12.5 }]);
    assert.equal(t.units[0]!.number, "4");
    assert.deepEqual(mapTitle({ ...b, unitDetails: [] }).units, []);
    assert.equal(titleStatus("Active"), "active");
    assert.equal(titleStatus("Odd"), "unknown");
    assert.equal(mapOwned({ realEstateNumber: "1", status: "Active", ownerSharePercentage: "75.000 %" }).share, 75);
  });

  it("only record.not.found means no such record", () => {
    assert.equal(isNotFound(400, { title: "record.not.found" }), true);
    assert.equal(isNotFound(400, { title: "One or more validation errors occurred." }), false);
    assert.equal(isNotFound(500, { title: "record.not.found" }), false);
  });
});
