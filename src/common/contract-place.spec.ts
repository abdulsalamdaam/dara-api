import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { groupPlaces } from "./contract-place";

describe("contract place (property + units shown in the app)", () => {
  it("one property with several units", () => {
    const m = groupPlaces([
      { contractId: 1, propertyName: "برج النخيل", unitNumber: "12" },
      { contractId: 1, propertyName: "برج النخيل", unitNumber: "13" },
    ]);
    assert.deepEqual(m.get(1), { propertyName: "برج النخيل", unitNumbers: ["12", "13"] });
  });
  it("two properties are both named, and contracts don't mix", () => {
    const m = groupPlaces([
      { contractId: 1, propertyName: "أ", unitNumber: "1" },
      { contractId: 1, propertyName: "ب", unitNumber: "1" },
      { contractId: 2, propertyName: "ج", unitNumber: null },
    ]);
    assert.deepEqual(m.get(1), { propertyName: "أ، ب", unitNumbers: ["1"] });
    assert.deepEqual(m.get(2), { propertyName: "ج", unitNumbers: [] });
  });
  it("a missing or blank name is null, never the text null", () => {
    assert.deepEqual(groupPlaces([{ contractId: 3, propertyName: " ", unitNumber: null }]).get(3), { propertyName: null, unitNumbers: [] });
  });
});
