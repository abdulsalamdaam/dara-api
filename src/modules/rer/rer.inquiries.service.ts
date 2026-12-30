import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { deedsTable, ownersTable } from "@dara/database";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { accountPlan } from "../../common/account-plan";
import { resolvePackage } from "../../common/packages";
import { RerClientService } from "./rer.client.service";
import {
  FREE_MISSES_PER_DAY, flipDate, ID_IQAMA, ID_NATIONAL, idTypeValid, isNotFound, mapOwned, mapTitle, ownerIdType,
  RER_INQUIRIES_PER_MONTH, type InquiryKind, type OwnedTitle, type TitleDetails,
} from "./rer.verify";

const rowsOf = (r: any): any[] => r?.rows ?? r ?? [];
/** 20 titles a page; an owner with more than this is told the list is partial. */
const MAX_PAGES = 10;
const MONTH_START = sql`(date_trunc('month', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')`;
const DAY_START = sql`(date_trunc('day', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh')`;

export interface InquiryInput {
  kind: InquiryKind;
  number?: string | null;
  /** First registration date, YYYY-MM-DD: a deed lookup needs this or an owner's ID. */
  registrationDate?: string | null;
  /** A landlord saved in Dara; the ID is read here, not sent by the browser. */
  ownerId?: number | null;
  idNumber?: string | null;
  idType?: number | null;
  /** Hijri YYYY-MM-DD for a national ID, Gregorian for an iqama. */
  birthDate?: string | null;
  consent?: boolean;
}

interface Party { idNumber: string; idType: number; ownerId: number | null; name: string | null }
interface Answer { outcome: string; counted: boolean; result: unknown }

@Injectable()
export class RerInquiriesService {
  private readonly logger = new Logger("RerInquiries");
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle, private readonly client: RerClientService) {}

  /** RER's test gateway holds sample titles only — the screen says so. */
  environment(): "test" | "production" {
    return /(^|\/\/)tgw\./.test(this.client.config().baseUrl) ? "test" : "production";
  }

  async quota(accountId: number, db: Pick<Drizzle, "execute"> = this.db) {
    const limit = RER_INQUIRIES_PER_MONTH[resolvePackage(await accountPlan(this.db, accountId)).key];
    const [r] = rowsOf(await db.execute(sql`
      select count(*) filter (where counted and created_at >= ${MONTH_START})::int as used,
             count(*) filter (where not counted and created_at >= ${DAY_START})::int as misses
      from rer_inquiries where account_id = ${accountId}`));
    const used = r?.used ?? 0;
    return { limit, used, remaining: Math.max(0, limit - used), missesToday: r?.misses ?? 0 };
  }

  async meta(accountId: number) {
    const { limit, used, remaining } = await this.quota(accountId);
    return { available: this.client.configured() && limit > 0, environment: this.environment(), quota: { limit, used, remaining } };
  }

  /** Who the question is about: a landlord of this account, or an ID typed on the form. */
  private async party(accountId: number, i: InquiryInput): Promise<Party | null> {
    if (i.ownerId) {
      const [o] = await this.db.select({ id: ownersTable.id, name: ownersTable.name, type: ownersTable.type, idNumber: ownersTable.idNumber })
        .from(ownersTable).where(and(eq(ownersTable.id, i.ownerId), eq(ownersTable.userId, accountId), isNull(ownersTable.deletedAt)));
      if (!o) throw new NotFoundException("المؤجر غير موجود · Landlord not found");
      const idNumber = (o.idNumber ?? "").trim();
      const idType = ownerIdType(o.type, idNumber);
      if (!idType) throw new BadRequestException("رقم هوية هذا المؤجر غير مكتمل في دارا. حدّثه أو اكتب الهوية يدويا · This landlord's saved ID is not usable");
      return { idNumber, idType, ownerId: o.id, name: o.name };
    }
    if (!i.idNumber) return null;
    const idType = Number(i.idType);
    if (!idTypeValid(idType, i.idNumber)) throw new BadRequestException("رقم الهوية لا يطابق نوعها · The ID number does not fit its type");
    return { idNumber: i.idNumber, idType, ownerId: null, name: null };
  }

  /** Holds one inquiry of the quota before RER is asked, so two clicks cannot share the last one. */
  private async reserve(accountId: number, userId: number, i: InquiryInput, party: Party | null): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('rer_inquiries'), ${accountId})`);
      // A request that died mid-way (a restart) must not keep its hold.
      await tx.execute(sql`delete from rer_inquiries where account_id = ${accountId} and outcome = 'pending' and created_at < now() - interval '15 minutes'`);
      const q = await this.quota(accountId, tx as any);
      if (q.remaining <= 0) {
        throw new HttpException({ code: "rer_quota", message: "انتهى رصيد الاستعلامات لهذا الشهر · This month's inquiries are used up" }, HttpStatus.TOO_MANY_REQUESTS);
      }
      if (q.missesToday >= FREE_MISSES_PER_DAY) {
        throw new HttpException({ code: "rer_misses", message: "محاولات كثيرة بدون نتيجة اليوم. جرّب غدا · Too many lookups without a result today" }, HttpStatus.TOO_MANY_REQUESTS);
      }
      const [row] = rowsOf(await tx.execute(sql`
        insert into rer_inquiries (account_id, created_by, kind, real_estate_number, owner_id, subject_name, id_type, id_last4, consent, environment)
        values (${accountId}, ${userId}, ${i.kind}, ${i.number ?? null}, ${party?.ownerId ?? null}, ${party?.name ?? null},
                ${party?.idType ?? null}, ${party ? party.idNumber.slice(-4) : null}, ${!!party && i.consent === true}, ${this.environment()})
        returning id`));
      return row.id;
    });
  }

  async run(accountId: number, userId: number, i: InquiryInput): Promise<number> {
    if (!this.client.configured()) throw new HttpException("الاستعلامات العقارية غير متاحة حاليا · Not available", HttpStatus.SERVICE_UNAVAILABLE);
    const party = await this.party(accountId, i);
    if (i.kind !== "deed" && !party) throw new BadRequestException("اختر المؤجر أو اكتب رقم الهوية · Choose a landlord or type an ID");
    if (i.kind === "deed" && !party && !i.registrationDate) {
      throw new BadRequestException("أدخل تاريخ التسجيل أو هوية المالك · A registration date or the owner's ID is needed");
    }
    if (party && i.consent !== true) throw new BadRequestException("الإقرار بموافقة المالك مطلوب · The owner's consent must be confirmed");
    if (i.kind === "portfolio" && (party!.idType === ID_NATIONAL || party!.idType === ID_IQAMA) && !i.birthDate) {
      throw new BadRequestException("تاريخ الميلاد مطلوب · Birth date is required");
    }
    if (i.birthDate && party && (party.idType === ID_NATIONAL) !== /^1[34]/.test(i.birthDate)) {
      throw new BadRequestException("تاريخ الميلاد هجري للهوية الوطنية وميلادي للإقامة · Hijri for a national ID, Gregorian for an iqama");
    }

    const id = await this.reserve(accountId, userId, i, party);
    try {
      const a = await this.ask(i, party);
      await this.db.execute(sql`
        update rer_inquiries set outcome = ${a.outcome}, counted = ${a.counted}, result = ${JSON.stringify(a.result)}::jsonb where id = ${id}`);
      return id;
    } catch (err: any) {
      await this.db.execute(sql`delete from rer_inquiries where id = ${id}`);
      if (err instanceof HttpException) throw err;
      this.logger.error(`${i.kind} inquiry failed: ${err?.message || err}`);
      throw new HttpException({ code: "rer_unreachable", message: "تعذّر الوصول للسجل العقاري الآن. لم يُخصم شيء من رصيدك، جرّب بعد قليل · The registry could not be reached; nothing was deducted" }, HttpStatus.BAD_GATEWAY);
    }
  }

  private async ask(i: InquiryInput, party: Party | null): Promise<Answer> {
    const who = party ? { IdNumber: party.idNumber, IdType: String(party.idType) } : null;
    if (i.kind === "deed") {
      const r = await this.client.verification("title/verify-title", {
        RealEstateNumber: i.number!, ...(who ?? { FirstRegistrationDate: flipDate(i.registrationDate)! }),
      });
      if (isNotFound(r.status, r.body)) return { outcome: "not_found", counted: false, result: null };
      this.assertOk("verify-title", r);
      const title = mapTitle(r.body);
      return { outcome: title.status, counted: true, result: title };
    }
    if (i.kind === "ownership") {
      const r = await this.client.verification("validate-title", { RealEstateNumber: i.number!, ...who! });
      if (isNotFound(r.status, r.body)) return { outcome: "not_confirmed", counted: true, result: { valid: false } };
      this.assertOk("validate-title", r);
      const valid = r.body?.status === "Valid";
      if (!valid && r.body?.status !== "Invalid") throw new Error("validate-title: unexpected answer");
      return { outcome: valid ? "owner" : "not_confirmed", counted: true, result: { valid } };
    }
    const birth: Record<string, string> = party!.idType === ID_NATIONAL ? { DateOfBirthH: i.birthDate! }
      : party!.idType === ID_IQAMA ? { DateOfBirthG: flipDate(i.birthDate)! } : {};
    const titles: OwnedTitle[] = [];
    let total = 0;
    for (let page = 1, pages = 1; page <= Math.min(pages, MAX_PAGES); page++) {
      const r = await this.client.verification("title/search/basic", { ...who!, ...birth, PageNumber: String(page) });
      if (isNotFound(r.status, r.body)) break;
      this.assertOk("title/search/basic", r);
      titles.push(...(Array.isArray(r.body?.data) ? r.body.data : []).map(mapOwned));
      total = Number(r.body?.totalCount) || titles.length;
      pages = Number(r.body?.pageCount) || 1;
    }
    return titles.length
      ? { outcome: "found", counted: true, result: { titles, total } }
      : { outcome: "none", counted: false, result: { titles: [], total: 0 } };
  }

  private assertOk(label: string, r: { status: number; body: any }) {
    if (r.status >= 200 && r.status < 300) return;
    // RER refuses a value it cannot read (a birth date that does not exist): the user can fix that.
    if (r.status === 400 && /date/i.test(`${r.body?.title} ${JSON.stringify(r.body?.errors ?? {})}`)) {
      throw new BadRequestException("السجل العقاري لم يقبل التاريخ المدخل. تأكد منه · The registry did not accept the date");
    }
    throw new Error(`${label}: HTTP ${r.status} ${r.body?.title ?? ""}`.trim());
  }

  async list(accountId: number, q: { page: number; pageSize: number; kind?: InquiryKind }) {
    const where = sql`q.account_id = ${accountId} and q.outcome <> 'pending' ${q.kind ? sql`and q.kind = ${q.kind}` : sql``}`;
    const [tot] = rowsOf(await this.db.execute(sql`select count(*)::int as n from rer_inquiries q where ${where}`));
    const data = rowsOf(await this.db.execute(sql`
      select q.id, q.kind, q.real_estate_number as "number", q.subject_name as "subjectName", q.id_type as "idType", q.id_last4 as "idLast4",
             q.outcome, q.counted, q.environment, q.created_at as "createdAt", u.name as "createdBy",
             (q.result->>'total')::int as total
      from rer_inquiries q left join users u on u.id = q.created_by
      where ${where} order by q.created_at desc, q.id desc limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`));
    return { data, page: q.page, pageSize: q.pageSize, total: tot?.n ?? 0 };
  }

  /** One saved answer, with which of its titles the account already holds as deeds. */
  async one(accountId: number, id: number) {
    const [r] = rowsOf(await this.db.execute(sql`
      select q.id, q.kind, q.real_estate_number as "number", q.owner_id as "ownerId", q.subject_name as "subjectName",
             q.id_type as "idType", q.id_last4 as "idLast4", q.outcome, q.counted, q.environment, q.result,
             q.created_at as "createdAt", u.name as "createdBy"
      from rer_inquiries q left join users u on u.id = q.created_by
      where q.id = ${id} and q.account_id = ${accountId} and q.outcome <> 'pending'`));
    if (!r) throw new NotFoundException("الاستعلام غير موجود · Inquiry not found");
    const numbers = [...new Set([r.number, ...this.titlesOf(r).map((t) => t.number)].filter(Boolean))] as string[];
    const held = numbers.length
      ? await this.db.select({ id: deedsTable.id, number: deedsTable.deedNumber }).from(deedsTable)
        .where(and(eq(deedsTable.userId, accountId), inArray(deedsTable.deedNumber, numbers), isNull(deedsTable.deletedAt)))
      : [];
    return { ...r, deeds: Object.fromEntries(held.map((d) => [d.number, d.id])) };
  }

  private titlesOf(r: { kind: InquiryKind; result: any }): Array<Pick<TitleDetails, "number" | "status" | "registrationDate" | "registrationDateHijri">> {
    if (!r.result) return [];
    return r.kind === "deed" ? [r.result] : r.kind === "portfolio" ? r.result.titles ?? [] : [];
  }

  /** Saves active titles of an answer as deeds of the account. Values come from the stored answer, never from the browser. */
  async addDeeds(accountId: number, id: number, wanted: string[]) {
    const r = await this.one(accountId, id);
    const pick = this.titlesOf(r).filter((t) => wanted.includes(t.number) && t.status === "active" && !r.deeds[t.number]);
    let ownerId: number | null = null;
    // RER answered for this landlord's ID, so the deed page names them as an owner (co-owners are not in the answer).
    let deedOwners: Array<{ name: string; idNumber: string | null }> | null = null;
    if (r.ownerId) {
      const [o] = await this.db.select({ id: ownersTable.id, name: ownersTable.name, idNumber: ownersTable.idNumber }).from(ownersTable)
        .where(and(eq(ownersTable.id, r.ownerId), eq(ownersTable.userId, accountId), isNull(ownersTable.deletedAt)));
      if (o) { ownerId = o.id; deedOwners = [{ name: o.name, idNumber: o.idNumber }]; }
    }
    if (pick.length) {
      const values = pick.map((t) => ({
        userId: accountId, deedNumber: t.number, deedType: "real_estate_registry", ownerId, deedOwners,
        issueDate: t.registrationDate ? new Date(`${t.registrationDate}T00:00:00.000Z`) : null,
        issueDateHijri: t.registrationDateHijri, issuingAuthority: "السجل العقاري", isDemo: false,
      }));
      // The number stays unique even after a delete, so a deed removed earlier comes back with the registry's values.
      await this.db.insert(deedsTable).values(values).onConflictDoUpdate({
        target: [deedsTable.userId, deedsTable.deedNumber],
        set: {
          deletedAt: null, deedType: sql`excluded.deed_type`, ownerId: sql`excluded.owner_id`, issueDate: sql`excluded.issue_date`,
          issueDateHijri: sql`excluded.issue_date_hijri`, issuingAuthority: sql`excluded.issuing_authority`,
          documentUrl: null, documentName: null, ownerNationalId: null, deedOwners: sql`excluded.deed_owners`, copyDate: null, registryNumber: null, notes: null,
          ejarSource: null, ejarRaw: null,
        },
        setWhere: sql`${deedsTable.deletedAt} is not null`,
      });
    }
    return { added: pick.length, inquiry: await this.one(accountId, id) };
  }
}
