/**
 * Deed inquiries on a throwaway schema (FV2_TEST_DATABASE_URL, localhost only), with a stand-in for
 * RER: the quota, what is and is not deducted, account isolation, and that no full ID or birth date is
 * stored. Every value is synthetic (public repo).
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../db/src/schema";
import { fv2DbSkip, withDb, type TestDb } from "../finance-v2/__tests__/with-db";
import { RerInquiriesService } from "./rer.inquiries.service";

const N = "1000000000000001";
const ID = "1000000008";
const BIRTH = "1410-01-01";
const title = (n: string, status = "Active", code = 1) => ({
  status, statusCode: code,
  generalInformation: { realEstateNumber: n, firstRegistrationDateG: "30-12-2026", firstRegistrationDateH: "21-07-1448", areaSize: 600 }, address: {}, borderInfo: [], unitDetails: [],
});
const owned = (n: string, status = "Active") => ({ realEstateNumber: n, status, ownerSharePercentage: "100.000 %", registrationDateG: "30-12-2026", registrationDateH: "21-07-1448" });
const notFound = { status: 400, body: { title: "record.not.found" } };

describe("RER inquiries (database)", { skip: fv2DbSkip }, () => {
  let t: TestDb;
  let svc: RerInquiriesService;
  let calls: Array<{ path: string; params: Record<string, string> }>;
  let respond: (path: string, params: Record<string, string>) => Promise<{ status: number; body: any }> | { status: number; body: any };

  before(async () => {
    t = await withDb({ legacy: "full", migrate: false });
    await t.apply(join(__dirname, "../../../db/drizzle/0113_rer_inquiries.sql"));
    await t.apply(join(__dirname, "../../../db/drizzle/0113_rer_inquiries.sql")); // every boot runs it again
    const client = {
      config: () => ({ baseUrl: "https://tgw.rer.sa" }), configured: () => true,
      verification: async (path: string, params: Record<string, string>) => { calls.push({ path, params }); return respond(path, params); },
    };
    svc = new RerInquiriesService(drizzle(t.pool, { schema }) as any, client as any);
    await t.pool.query(`insert into users (id, email, password_hash, name, package_plan) values
      (1, 'a@example.test', 'x', 'Synthetic A', 'basic'), (2, 'b@example.test', 'x', 'Synthetic B', 'professional')`);
    await t.pool.query(`insert into owners (id, user_id, name, type, id_number) values (5, 1, 'Synthetic Landlord', 'individual', $1), (6, 2, 'Other', 'individual', $1)`, [ID]);
  });
  after(() => t.drop());
  beforeEach(async () => {
    calls = [];
    respond = (_p, q) => ({ status: 200, body: title(q.RealEstateNumber!) });
    await t.pool.query("delete from rer_inquiries; delete from deeds");
  });
  const rejects = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: any) => e.getStatus?.() === status);

  it("a deed lookup by date is saved, deducted once and free to reopen", async () => {
    const id = await svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" });
    assert.deepEqual(calls[0], { path: "title/verify-title", params: { RealEstateNumber: N, FirstRegistrationDate: "30-12-2026" } });
    const one = await svc.one(1, id);
    assert.equal(one.outcome, "active");
    assert.equal(one.result.registrationDateHijri, "1448-07-21");
    assert.deepEqual((await svc.meta(1)).quota, { limit: 10, used: 1, remaining: 9 });
    assert.equal(calls.length, 1);
    await rejects(svc.one(2, id), 404); // another account
  });

  it("no such record and a registry failure are not deducted", async () => {
    respond = () => notFound;
    const id = await svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" });
    assert.equal((await svc.one(1, id)).outcome, "not_found");
    respond = () => ({ status: 500, body: null });
    await rejects(svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" }), 502);
    respond = () => { throw new Error("timeout"); };
    await rejects(svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" }), 502);
    assert.equal((await svc.quota(1)).used, 0);
    assert.equal((await svc.list(1, { page: 1, pageSize: 10 })).total, 1);
  });

  it("an ID needs the owner's consent; neither it nor the birth date is stored", async () => {
    await rejects(svc.run(1, 1, { kind: "ownership", number: N, ownerId: 5 }), 400);
    assert.equal(calls.length, 0);
    respond = (p) => ({ status: 200, body: p === "validate-title" ? { status: "Valid" } : { data: [owned(N)], totalCount: 1, pageCount: 1 } });
    const own = await svc.run(1, 1, { kind: "ownership", number: N, ownerId: 5, consent: true });
    assert.equal((await svc.one(1, own)).outcome, "owner");
    assert.deepEqual(calls[0]!.params, { RealEstateNumber: N, IdNumber: ID, IdType: "1" });
    await svc.run(1, 1, { kind: "portfolio", idNumber: ID, idType: 1, birthDate: BIRTH, consent: true });
    assert.equal(calls[1]!.params.DateOfBirthH, BIRTH);
    const { rows } = await t.pool.query("select r::text as r from rer_inquiries r");
    for (const { r } of rows) { assert.ok(!r.includes(ID), r); assert.ok(!r.includes(BIRTH), r); assert.ok(r.includes("0008")); }
    await rejects(svc.run(1, 1, { kind: "ownership", number: N, ownerId: 6, consent: true }), 404); // another account's landlord
    await rejects(svc.run(1, 1, { kind: "portfolio", ownerId: 5, consent: true }), 400); // no birth date
    await rejects(svc.run(1, 1, { kind: "portfolio", ownerId: 5, birthDate: "1990-01-01", consent: true }), 400); // Gregorian
  });

  it("stops at the month's quota, also for simultaneous requests", async () => {
    await t.pool.query(`insert into rer_inquiries (account_id, kind, outcome, environment) select 1, 'deed', 'active', 'test' from generate_series(1, 9)`);
    await t.pool.query(`insert into rer_inquiries (account_id, kind, outcome, environment, created_at) values (1, 'deed', 'active', 'test', now() - interval '40 days')`);
    const ask = () => svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" });
    const done = await Promise.allSettled([ask(), ask(), ask()]);
    assert.equal(done.filter((d) => d.status === "fulfilled").length, 1);
    assert.equal(calls.length, 1);
    assert.equal((await svc.quota(1)).remaining, 0);
    assert.equal((await svc.quota(2)).remaining, 50);
  });

  it("caps lookups without a result per day", async () => {
    await t.pool.query(`insert into rer_inquiries (account_id, kind, outcome, counted, environment) select 1, 'deed', 'not_found', false, 'test' from generate_series(1, 20)`);
    await rejects(svc.run(1, 1, { kind: "deed", number: N, registrationDate: "2026-12-30" }), 429);
    assert.equal(calls.length, 0);
  });

  it("reads every page of an owner's titles and adds the chosen active ones once", async () => {
    respond = (_p, q) => ({ status: 200, body: q.PageNumber === "1"
      ? { data: [owned("11"), owned("12", "Suspended")], totalCount: 3, pageCount: 2 } : { data: [owned("13")], totalCount: 3, pageCount: 2 } });
    const id = await svc.run(1, 1, { kind: "portfolio", ownerId: 5, birthDate: BIRTH, consent: true });
    assert.equal((await svc.one(1, id)).result.titles.length, 3);
    const r = await svc.addDeeds(1, id, ["11", "12", "999"]);
    assert.equal(r.added, 1);
    assert.deepEqual(Object.keys(r.inquiry.deeds), ["11"]);
    assert.equal((await svc.addDeeds(1, id, ["11"])).added, 0);
    const { rows } = await t.pool.query("select deed_type, owner_id, deed_owners, issue_date_hijri, user_id from deeds");
    assert.deepEqual(rows, [{ deed_type: "real_estate_registry", owner_id: 5, deed_owners: [{ name: "Synthetic Landlord", idNumber: ID }], issue_date_hijri: "1448-07-21", user_id: 1 }]);
    // removed in Dara, then added again
    await t.pool.query("update deeds set deleted_at = now(), notes = 'old'");
    assert.equal((await svc.addDeeds(1, id, ["11"])).added, 1);
    const back = await t.pool.query("select deleted_at, notes from deeds");
    assert.deepEqual(back.rows, [{ deleted_at: null, notes: null }]);
    await rejects(svc.addDeeds(2, id, ["11"]), 404);
  });
});
