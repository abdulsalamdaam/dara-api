import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemLedger, accKey } from "../__tests__/mem-ledger";
import { creditedBeyondOpen } from "./tenant-credit";
import { SYS } from "./system-keys";

/** Tenant credit on collected rent (accountant round 6, 14 Dec, office 8). Synthetic figures. */
const P = 11, Q = 12;
const dims = { contractId: 7, tenantId: 3, ownerId: 5, propertyId: 2 };
const base = { treatment: "agent" as const, dims, date: "2026-11-01" };

function book(treatment: "agent" | "principal" = "agent") {
  const m = new MemLedger();
  const f = { ...base, treatment };
  let n = 0;
  const key = (k: string) => `${k},${++n}`;
  return {
    m,
    collect: (amount: string, paymentId = P) => m.post(key("collection"), { rule: amount.startsWith("-") ? "E04" : "E03", facts: { ...f, collectionId: n, amount, cls: "rent", bank: {}, paymentId } }),
    credit: (net: string, extra: any = { offCollected: true }, coverage = [{ paymentId: P, amount: "1000.00" }]) => m.post(key("note"), { rule: "E06",
      facts: { ...f, documentId: 100 + n, groups: [{ category: "O", rate: 0, net, vat: "0.00", nature: "rent", usage: "commercial" }], coverage, deferRent: false, ...extra } }),
    refund: (amount: string) => m.post(key("refund"), { rule: "E20", facts: { ...f, amount, bank: {} } }),
    applyHere: (amount: string) => m.post(key("apply"), { rule: "E21", facts: { ...f, amount, targetDims: { ...dims, paymentId: Q }, sameContract: true, sameLandlord: true } }),
    /** 2121 (what the landlord is owed) in SAR. */
    landlord: () => [...m.entries.values()].flatMap((e) => e.lines).filter((l) => accKey(l) === SYS.lp).reduce((t, l) => t + l.credit - l.debit, 0) / 100,
    /** 1122 − (2122 credit), both without the charge: 0 plus the tenant's credit. */
    gap: () => [...m.entries.values()].flatMap((e) => e.lines).reduce((t, l) => t + (accKey(l) === SYS.arAgency ? l.debit - l.credit : accKey(l) === SYS.lpu ? l.debit - l.credit : 0), 0) / 100,
  };
}

describe("fv2 rules — tenant credit on collected rent", () => {
  it("the landlord's payable is the same whatever order the note and the collections came in", () => {
    const orders: Array<(b: ReturnType<typeof book>) => void> = [
      (b) => { b.collect("1000.00"); b.credit("400.00"); },
      (b) => { b.credit("400.00"); b.collect("1000.00"); },
      (b) => { b.collect("700.00"); b.credit("400.00"); b.collect("300.00"); },
      (b) => { b.credit("150.00"); b.collect("1000.00"); b.credit("250.00"); },
    ];
    for (const [i, run] of orders.entries()) {
      const b = book();
      run(b);
      assert.equal(b.landlord(), 600, `order ${i}`);
      assert.equal(b.gap(), -400, `order ${i}: 2122 exceeds 1122 by the tenant's credit`);
      for (const e of b.m.entries.values()) assert.equal(e.lines.reduce((t, l) => t + l.debit - l.credit, 0), 0, "balanced");
    }
  });

  it("only what is beyond the rent still open comes off the landlord", () => {
    const b = book();
    b.collect("700.00");
    b.credit("200.00");
    assert.equal(b.landlord(), 700, "300 was still open");
    b.credit("250.00");
    assert.equal(b.landlord(), 550, "450 credited, 300 open: 150 off");
  });

  it("a refund as a negative collection gives the landlord's share back once", () => {
    const b = book();
    b.collect("1000.00"); b.credit("400.00"); b.collect("-400.00");
    assert.equal(b.landlord(), 600);
    assert.equal(b.gap(), 0);
  });

  it("E20 does not charge the landlord again; what exceeds the note's credit is his to give back", () => {
    const b = book();
    b.collect("1000.00"); b.credit("400.00"); b.refund("400.00");
    assert.equal(b.landlord(), 600);
    b.refund("50.00");
    assert.equal(b.landlord(), 550, "an advance refunded: no note behind it");
  });

  it("E21 within the contract: the credit pays another installment, so it is the landlord's again; with no note it stays an allocation", () => {
    const b = book();
    b.collect("1000.00"); b.credit("400.00"); b.applyHere("100.00");
    assert.equal(b.landlord(), 700);
    assert.equal(b.gap(), -300);
    const plain = book();
    plain.collect("1000.00");
    assert.equal(plain.applyHere("100.00").skip, "allocation_only");
  });

  it("notes frozen before 14 Dec 2026 stay on 2122; the 14–25 Dec marker is still read; a principal contract has no 2121", () => {
    const old = book();
    old.collect("1000.00"); old.credit("400.00", {});
    assert.equal(old.landlord(), 1000);
    const dec = book();
    dec.credit("400.00", { openBefore: "1000.00" }); dec.collect("1000.00");
    assert.equal(dec.landlord(), 600);
    const own = book("principal");
    own.collect("1000.00"); own.credit("400.00");
    assert.equal(own.landlord(), 0);
  });

  it("notes that share an installment are measured together, others apart", () => {
    const cov = (...ids: number[]) => ids.map((paymentId) => ({ paymentId, amount: 1000 }));
    assert.equal(creditedBeyondOpen([{ coverage: cov(1), gross: 600 }, { coverage: cov(1, 2), gross: 600 }], { 1: 1000 }), 200, "1,200 credited, 1,000 open");
    assert.equal(creditedBeyondOpen([{ coverage: cov(1), gross: 600 }, { coverage: cov(2), gross: 600 }], { 1: 1000 }), 600, "2 is wholly open");
  });
});
