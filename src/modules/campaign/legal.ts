import { BadRequestException } from "@nestjs/common";
import { and, eq, inArray, sql } from "drizzle-orm";
import { legalConsentsTable, legalVersionsTable, type LegalContext } from "@dara/database";
import type { Drizzle } from "../../database/database.module";
import { pointsPolicy } from "./points";

/**
 * Legal documents and consent.
 *
 * A document has numbered versions; a published one never changes (enforced by
 * a trigger). The CURRENT version is the newest published one whose effective
 * date has come. A user must agree again when a version marked `is_material`
 * takes effect after the one they accepted; a wording fix (not material) asks
 * nobody.
 */

export interface LegalRef {
  key: string;
  versionId: number;
  version: number;
  titleAr: string;
  titleEn: string;
  effectiveAt: string | null;
  consentAt: LegalContext[];
}

interface CurrentRow extends LegalRef { required_version: number }

/** An employee signs up through their employer: they accept the terms and privacy only. */
const EMPLOYEE_DOCS = new Set(["terms", "privacy"]);

/** While points are switched off nobody sees their policy either. The admin console reads the tables and still lists it. */
async function current(db: Drizzle, now: Date): Promise<CurrentRow[]> {
  const { enabled: pointsOn } = await pointsPolicy(db);
  const r: any = await db.execute(sql`
    select d.key, d.consent_at as "consentAt", v.id as "versionId", v.version, v.title_ar as "titleAr", v.title_en as "titleEn",
           v.effective_at as "effectiveAt",
           (select max(m.version) from legal_document_versions m
             where m.document_key = d.key and m.status = 'published' and m.is_material and m.effective_at <= ${now}) as required_version
      from legal_documents d
      join lateral (select * from legal_document_versions x
                     where x.document_key = d.key and x.status = 'published' and x.effective_at <= ${now}
                     order by x.version desc limit 1) v on true
     where d.is_active and (d.key <> 'points' or ${pointsOn}) order by d.sort, d.key`);
  return (r.rows ?? r).map((x: any) => ({ ...x, required_version: Number(x.required_version ?? x.version), effectiveAt: x.effectiveAt ? new Date(x.effectiveAt).toISOString() : null }));
}

const strip = ({ required_version, ...d }: CurrentRow): LegalRef => d;

export async function currentLegal(db: Drizzle, now = new Date()): Promise<LegalRef[]> {
  return (await current(db, now)).map(strip);
}

/** The documents this user still has to accept in the given contexts. `userId` null = a sign-up. */
export async function pendingLegal(
  db: Drizzle, userId: number | null, contexts: LegalContext[], opts: { employee?: boolean; now?: Date } = {},
): Promise<LegalRef[]> {
  const docs = (await current(db, opts.now ?? new Date()))
    .filter((d) => d.consentAt.some((c) => contexts.includes(c)) && (!opts.employee || EMPLOYEE_DOCS.has(d.key)));
  if (!docs.length || userId == null) return docs.map(strip);
  const accepted = await db.select({ key: legalConsentsTable.documentKey, v: sql<number>`max(${legalConsentsTable.version})` })
    .from(legalConsentsTable).where(eq(legalConsentsTable.userId, userId)).groupBy(legalConsentsTable.documentKey);
  const have = new Map(accepted.map((a) => [a.key, Number(a.v)]));
  return docs.filter((d) => (have.get(d.key) ?? 0) < d.required_version).map(strip);
}

/** Version ids from a JSON body (`[1,2]`) or a multipart field (`"1,2"`). */
export function parseVersionIds(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.replace(/[[\]\s]/g, "").split(",") : [];
  return [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

/** Refuse unless every pending document's CURRENT version is in `accepted`. Returns what has to be recorded. */
export async function assertLegalAccepted(
  db: Drizzle, userId: number | null, contexts: LegalContext[], accepted: unknown, opts: { employee?: boolean } = {},
): Promise<LegalRef[]> {
  const pending = await pendingLegal(db, userId, contexts, opts);
  const ids = new Set(parseVersionIds(accepted));
  const missing = pending.filter((d) => !ids.has(d.versionId));
  if (missing.length) {
    throw new BadRequestException({
      code: "LEGAL_CONSENT_REQUIRED",
      error: "LEGAL_CONSENT_REQUIRED",
      message: "يلزم الموافقة على الشروط والسياسات للمتابعة · Please accept the terms and policies to continue",
      documents: missing,
    });
  }
  return pending;
}

export async function recordConsents(
  db: Drizzle, userId: number, docs: Pick<LegalRef, "key" | "versionId" | "version">[],
  meta: { source: string; ip?: string | null; userAgent?: string | null },
): Promise<void> {
  if (!docs.length) return;
  await db.insert(legalConsentsTable).values(docs.map((d) => ({
    userId, versionId: d.versionId, documentKey: d.key, version: d.version,
    source: meta.source, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null,
  }))).onConflictDoNothing();
}

/** Check and record in one go — the paying user's step before a payment is opened. */
export async function requireLegal(
  db: Drizzle, userId: number, contexts: LegalContext[], accepted: unknown, source: string,
): Promise<void> {
  await recordConsents(db, userId, await assertLegalAccepted(db, userId, contexts, accepted), { source });
}

/** Published versions by id — for a consent record's document text. */
export async function versionsByIds(db: Drizzle, ids: number[]) {
  return ids.length ? db.select().from(legalVersionsTable).where(and(inArray(legalVersionsTable.id, ids), eq(legalVersionsTable.status, "published"))) : [];
}
