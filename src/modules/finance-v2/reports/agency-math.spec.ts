import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { averageRate, collectionBucket, duesColumn, duesView, fifoCover } from "./agency-math";

describe("agency report math (R1–R4)", () => {
  it("classifies a 2121 line by rule; the opening journal and its reversal stay opening", () => {
    assert.equal(duesColumn("E03", "auto"), "collected");
    assert.equal(duesColumn("E11", "auto"), "collected");
    assert.equal(duesColumn("E38", "auto"), "expenses");
    assert.equal(duesColumn("E36", "auto"), "commissions");
    assert.equal(duesColumn("E19", "auto"), "paid");
    assert.equal(duesColumn("E28", "opening"), "opening");
    assert.equal(duesColumn("E28", "manual"), "other");
    assert.equal(duesColumn(null, "auto"), "other");
  });

  it("due is the signed sum; deductions show positive", () => {
    const v = duesView({ opening: 0, collected: 900000, expenses: -80000, commissions: 0, paid: -700000, other: 0 });
    assert.deepEqual([v.collected, v.expenses, v.paid, v.due], [900000, 80000, 700000, 120000]);
  });

  it("buckets an installment by days from the as-of date", () => {
    const at = "2026-11-25";
    assert.equal(collectionBucket(at, "2026-11-24"), "overdue");
    assert.equal(collectionBucket(at, "2026-11-25"), "d0_30");
    assert.equal(collectionBucket(at, "2026-12-25"), "d0_30");
    assert.equal(collectionBucket(at, "2026-12-26"), "d31_60");
    assert.equal(collectionBucket(at, "2027-02-23"), "d61_90");
    assert.equal(collectionBucket(at, "2027-02-24"), "later");
  });

  it("matches transfers to the oldest commission first, never above an item", () => {
    assert.deepEqual(fifoCover([300, 500, 200], 600), [300, 300, 0]);
    assert.deepEqual(fifoCover([300, -100, 200], 1000), [300, 0, 200]);
    assert.deepEqual(fifoCover([300], 0), [0]);
  });

  it("averages the rate over the base", () => {
    assert.equal(averageRate(45000, 900000), "5.00");
    assert.equal(averageRate(0, 0), null);
  });
});
