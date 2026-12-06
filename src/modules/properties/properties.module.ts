import {
  Body, Controller, Delete, Get, Inject, Module, NotFoundException, Param,
  Patch, Post, Query, BadRequestException, ConflictException, UseGuards,
} from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { and, eq, isNull, notInArray, inArray, sql, or, ilike, count, asc, desc } from "drizzle-orm";
import { deedsTable, propertiesTable, unitsTable, ownersTable, contractsTable, contractUnitsTable } from "@dara/database";
import {
  BOUNDS, LIMITS, applyBoolNonNull, applyForeignKey, applyFourDigitCode, applyInt,
  applyIntNonNull, applyOneOfNonNull, applyPercent, applyPostalCode, applyRequiredText,
  applyText, foreignKeyId, requiredForeignKeyId,
} from "../../common/validation";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { enumListSentEmpty, likeContains, listQuerySchema, parseEnumList, parseIdList, wantsPagination } from "../../common/pagination";
import { assertWithinQuota } from "../../common/quota";
import { resolveLookupId, attachLookupLabels } from "../../common/lookups-resolve";
import { sqlOf } from "../finance-v2/hooks/sql";
import { ownerIsAccountHolder } from "../../common/commission-start";
import { assertNoCommissionOnHolder, assertOwnerModeAllowsLandlord } from "../plan-transition/owner-mode-guard";

/** Maps property `*_lookup_id` FKs back to the text fields clients expect. */
const PROPERTY_LOOKUP_SPEC = [
  { idField: "typeLookupId", out: "type", mode: "key" as const },
  { idField: "usageLookupId", out: "usageType", mode: "key" as const },
  { idField: "regionLookupId", out: "region", mode: "labelAr" as const },
  { idField: "cityLookupId", out: "city", mode: "labelAr" as const },
];

/** Surface the free-text "Other" type when the row has no lookup FK. Mutates in place. */
function overlayTypeOther<T extends { type?: unknown; typeOther?: unknown }>(rows: T[]): T[] {
  for (const r of rows) {
    if ((r.type == null || r.type === "") && r.typeOther) (r as { type?: unknown }).type = r.typeOther;
  }
  return rows;
}

/**
 * The `type` filter, spelled the way the list shows it: a lookup key / Arabic
 * label, or — for a property saved under "Other" — the free text itself, which
 * the list surfaces as `type` (see `overlayTypeOther`). A value that resolves
 * to a lookup matches that FK; one that does not matches the free-text rows
 * (`type_lookup_id IS NULL AND type_other = value`). Without the second branch
 * every custom type offered in the filter returned zero rows. Null when no
 * filter was asked for.
 */
async function typeFilter(db: Drizzle, category: string, lookupCol: any, otherCol: any, raw: unknown) {
  if (raw == null || raw === "" || raw === "all") return null;
  const values = [...new Set(String(raw).split(",").map((v) => v.trim()).filter(Boolean))];
  if (values.length === 0) return null;
  const ors = await Promise.all(values.map(async (v) => {
    const id = await resolveLookupId(db, category, v);
    return id != null ? eq(lookupCol, id) : and(isNull(lookupCol), eq(otherCol, v));
  }));
  return or(...ors);
}

/** When the caller is an employee, list their owner's data. Top-level users see their own. */
function scopeId(user: AuthUser): number {
  return user.ownerUserId ?? user.id;
}

const PROPERTY_STATUSES = ["active", "inactive", "maintenance"] as const;

/** Contract statuses that mean the contract is over — see units.module.ts. */
const ENDED_CONTRACT_STATUSES = ["terminated", "cancelled"] as const;

/**
 * Shape, length and range checks for every property field a request may set.
 *
 * Shared by create and PATCH: the update path copied its allowlist straight
 * into `set()`, so `floors: "abc"` (a NaN insert) and a
 * `managementFeePercent` of `999999999999` (a numeric(5,2) overflow) both
 * surfaced as 500s, and a 1-digit postal code was stored happily even though
 * the create path's national-address check demands 5.
 */
function sanitizePropertyFields(v: Record<string, unknown>, isDraft: boolean): void {
  applyRequiredText(v, "name", "اسم العقار", LIMITS.name);
  applyOneOfNonNull(v, "status", PROPERTY_STATUSES, "حالة العقار");
  applyText(v, "district", "الحي");
  applyText(v, "street", "الشارع");
  applyText(v, "deedNumber", "رقم الصك", LIMITS.code);
  applyIntNonNull(v, "totalUnits", "عدد الوحدات", BOUNDS.totalUnits);
  applyInt(v, "floors", "عدد الأدوار");
  applyInt(v, "elevators", "عدد المصاعد");
  applyInt(v, "parkings", "عدد المواقف");
  applyText(v, "buildingType", "نوع المبنى");
  applyInt(v, "yearBuilt", "سنة البناء", BOUNDS.year);
  applyPercent(v, "managementFeePercent", "نسبة رسوم الإدارة");
  // The national-address codes are exact formats, and a draft is explicitly
  // incomplete — the same exemption `assertNationalAddress` already makes, so
  // "save as draft" keeps working with half-typed values.
  if (!isDraft) {
    applyPostalCode(v, "postalCode");
    applyFourDigitCode(v, "buildingNumber", "رقم المبنى");
    applyFourDigitCode(v, "additionalNumber", "الرقم الإضافي");
  } else {
    applyText(v, "postalCode", "الرمز البريدي", LIMITS.identifier);
    applyText(v, "buildingNumber", "رقم المبنى", LIMITS.identifier);
    applyText(v, "additionalNumber", "الرقم الإضافي", LIMITS.identifier);
  }
  applyText(v, "mapUrl", "رابط الموقع", LIMITS.address);
  applyText(v, "amenitiesData", "تفاصيل المرافق", LIMITS.blob);
  applyText(v, "notes", "الملاحظات", LIMITS.notes);
  applyText(v, "branchName", "اسم الفرع", LIMITS.shortName);
  applyText(v, "imageKey", "صورة العقار", LIMITS.address);
  applyBoolNonNull(v, "isDraft", "مسودة");
  applyForeignKey(v, "typeLookupId", "نوع العقار");
  applyForeignKey(v, "usageLookupId", "استخدام العقار");
  applyForeignKey(v, "regionLookupId", "المنطقة");
  applyForeignKey(v, "cityLookupId", "المدينة");
}

/**
 * The property columns a request may set. Shared by the PATCH allowlist and by
 * the draft-finalise re-check, so the two can never disagree about which
 * fields make up a property.
 */
const PROPERTY_FIELDS = [
  "name", "status", "district", "street", "deedNumber", "totalUnits", "floors", "elevators",
  "parkings", "buildingType", "yearBuilt", "postalCode", "buildingNumber", "additionalNumber",
  "mapUrl", "amenitiesData", "notes", "branchName", "imageKey", "images", "isDraft",
  "typeLookupId", "usageLookupId", "regionLookupId", "cityLookupId",
] as const;

@ApiTags("properties")
@ApiBearerAuth("user-jwt")
@Controller("properties")
@UseGuards(JwtAuthGuard, PermissionsGuard)
class PropertiesController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}

  /**
   * The landlord a property is filed under must belong to the caller.
   *
   * Nothing checked it: `ownerId` was taken off the body and written straight
   * to the column, so a property could be created (or moved) pointing at
   * another account's landlord. Reads are scoped by `user_id`, so it is not a
   * disclosure — it is worse in a quieter way: the property belongs to an
   * `owner_id` this account cannot resolve, so it vanishes from every
   * landlord-facing view while still counting against the quota. Same shape as
   * the deed check below.
   */
  private async assertOwnerInScope(ownerId: number, userId: number): Promise<void> {
    const [owner] = await this.db.select({ id: ownersTable.id })
      .from(ownersTable)
      .where(and(eq(ownersTable.id, ownerId), eq(ownersTable.userId, userId), isNull(ownersTable.deletedAt)));
    if (!owner) throw new BadRequestException("المؤجر المختار غير موجود · Selected landlord not found");
  }

  /** How many live landlords the account has, capped at 2 — "more than one" is all the callers ask. */
  private async landlordCount(userId: number): Promise<number> {
    const rows = await this.db.select({ id: ownersTable.id }).from(ownersTable)
      .where(and(eq(ownersTable.userId, userId), isNull(ownersTable.deletedAt))).limit(2);
    return rows.length;
  }

  /**
   * Accountant note (27 Nov 2026): a property saved without a landlord used to
   * be filed under the account's default landlord — for an office, the office
   * itself — with no warning, so the landlord's rent was booked as office
   * revenue. With more than one landlord to choose from, a finished property
   * must name one. A draft may still be saved without one (it is then left
   * empty, never defaulted) and is checked again when it is finalised.
   * Scoped to the portal's POST / PATCH /properties — the Ejar import and the
   * Excel import write properties through their own paths.
   */
  private landlordRequired(): never {
    throw new BadRequestException({
      error: "LANDLORD_REQUIRED", field: "ownerId",
      message: "اختر المؤجر (المالك) الذي يتبعه العقار · Choose the landlord this property belongs to",
    });
  }

  /**
   * Properties, paginated and filtered by the database.
   *
   * Query parameters, all applied in SQL: `search` (name / district / deed
   * number, including the linked deed's own number), `status`,
   * `typeLookupId`, `regionLookupId`, `cityLookupId`, `ownerId`, `deedId`,
   * `hasDeed` and `isDraft`. The type / region / city pickers on the
   * Properties tab are lookup-backed, so they filter by the lookup id rather
   * than by the resolved Arabic label - matching on the label would break the
   * moment a label is edited.
   *
   * Backwards compat: legacy callers send no query params and expect a bare
   * Property[]. When `page`, `pageSize`, `paginated` or `search` is present we
   * switch to `{ data, page, pageSize, total }`. Filters apply either way, so
   * an unpaginated caller gets a filtered list rather than a filtered slice.
   */
  /**
   * Resolve a comma-separated list of lookup keys or Arabic labels to ids, for
   * filters that arrive spelled the way the UI holds them. Returns null when
   * nothing was asked for, so a caller can `??` it against the id form; an
   * unmatched value yields an empty list, which correctly matches no rows
   * rather than silently ignoring the filter.
   */
  private async lookupIds(category: string, raw: unknown): Promise<number[] | null> {
    if (raw == null || raw === "" || raw === "all") return null;
    const values = String(raw).split(",").map((v) => v.trim()).filter(Boolean);
    if (values.length === 0) return null;
    const ids = await Promise.all(values.map((v) => resolveLookupId(this.db, category, v)));
    return ids.filter((id): id is number => id != null);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async list(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    const usePaginated = wantsPagination(rawQuery, ["search"]);
    const q = listQuerySchema.parse(rawQuery ?? {});
    const owner = scopeId(user);

    const conds: any[] = [eq(propertiesTable.userId, owner), isNull(propertiesTable.deletedAt)];
    if (q.search) {
      conds.push(or(
        ilike(propertiesTable.name, likeContains(q.search)),
        ilike(propertiesTable.district, likeContains(q.search)),
        ilike(propertiesTable.street, likeContains(q.search)),
        ilike(propertiesTable.deedNumber, likeContains(q.search)),
        ilike(deedsTable.deedNumber, likeContains(q.search)),
      ));
    }
    const statuses = parseEnumList(rawQuery?.status, PROPERTY_STATUSES);
    if (statuses) conds.push(inArray(propertiesTable.status, statuses));
    else if (enumListSentEmpty(rawQuery?.status, PROPERTY_STATUSES)) conds.push(sql`false`);
    // Two spellings on purpose. The portal's filter chips carry the lookup KEY
    // ("residential"), because that is what the chip list is built from and a
    // key is stable where a label is editable; integrations tend to hold the
    // id. `resolveLookupId` already accepts a key or an Arabic label, so both
    // land on the same column and neither caller has to translate first.
    const typeIds = parseIdList(rawQuery?.typeLookupId);
    if (typeIds) conds.push(inArray(propertiesTable.typeLookupId, typeIds));
    else {
      const typeCond = await typeFilter(this.db, "property_type", propertiesTable.typeLookupId, propertiesTable.typeOther, rawQuery?.type);
      if (typeCond) conds.push(typeCond);
    }
    const regionIds = parseIdList(rawQuery?.regionLookupId)
      ?? await this.lookupIds("region", rawQuery?.region);
    if (regionIds) conds.push(inArray(propertiesTable.regionLookupId, regionIds));
    const cityIds = parseIdList(rawQuery?.cityLookupId)
      ?? await this.lookupIds("city", rawQuery?.city);
    if (cityIds) conds.push(inArray(propertiesTable.cityLookupId, cityIds));
    const ownerIds = parseIdList(rawQuery?.ownerId) ?? parseIdList(rawQuery?.ownerIds);
    if (ownerIds) conds.push(inArray(propertiesTable.ownerId, ownerIds));
    const deedIds = parseIdList(rawQuery?.deedId);
    if (deedIds) conds.push(inArray(propertiesTable.deedId, deedIds));
    if (rawQuery?.hasDeed === "1" || rawQuery?.hasDeed === "true") conds.push(sql`${propertiesTable.deedId} IS NOT NULL`);
    else if (rawQuery?.hasDeed === "0" || rawQuery?.hasDeed === "false") conds.push(isNull(propertiesTable.deedId));
    if (rawQuery?.isDraft === "1" || rawQuery?.isDraft === "true") conds.push(eq(propertiesTable.isDraft, true));
    else if (rawQuery?.isDraft === "0" || rawQuery?.isDraft === "false") conds.push(eq(propertiesTable.isDraft, false));
    const where = and(...conds);

    // Total respects the same WHERE so pagination headers are correct.
    const totalP = usePaginated
      ? this.db
          .select({ total: count() })
          .from(propertiesTable)
          .leftJoin(deedsTable, and(eq(propertiesTable.deedId, deedsTable.id), isNull(deedsTable.deletedAt)))
          .where(where)
      : Promise.resolve([{ total: 0 }]);

    const sortFn = q.order === "asc" ? asc : desc;
    let rowsQuery = this.db
      .select({
        property: propertiesTable,
        deedNumber: deedsTable.deedNumber,
        deedType: deedsTable.deedType,
      })
      .from(propertiesTable)
      .leftJoin(deedsTable, and(eq(propertiesTable.deedId, deedsTable.id), isNull(deedsTable.deletedAt)))
      .where(where)
      // `id` tiebreak - `created_at` is not unique (a bulk import writes a
      // whole portfolio in one instant) and a non-deterministic order across
      // pages repeats one property while dropping another.
      .orderBy(sortFn(propertiesTable.createdAt), sortFn(propertiesTable.id))
      .$dynamic();
    if (usePaginated) {
      rowsQuery = rowsQuery.limit(q.pageSize).offset((q.page - 1) * q.pageSize);
    }

    const [rows, totalRow] = await Promise.all([rowsQuery, totalP]);

    // Fetch every page property's units in ONE query (was an N+1 — one
    // units query per property), then group by propertyId in memory.
    const propIds = rows.map((r) => r.property.id);
    const allUnits = propIds.length
      ? await this.db
          .select({ propertyId: unitsTable.propertyId, status: unitsTable.status })
          .from(unitsTable)
          .where(and(inArray(unitsTable.propertyId, propIds), isNull(unitsTable.deletedAt)))
      : [];
    const unitsByProperty = new Map<number, { status: string }[]>();
    for (const u of allUnits) {
      const arr = unitsByProperty.get(u.propertyId) ?? [];
      arr.push({ status: u.status });
      unitsByProperty.set(u.propertyId, arr);
    }

    const data = rows.map(({ property: prop, deedNumber, deedType }) => {
      const units = unitsByProperty.get(prop.id) ?? [];
      // QA (5), 6 Dec 2026: the card said 50 units for a tower with 4 registered
      // ones — `totalUnits` is the figure typed when the property was added (or
      // read from Ejar), not the units in the system. The card now shows the
      // registered count and occupancy is rented / registered; the typed figure
      // stays in `totalUnits` and is shown beside it when it differs.
      const registeredUnits = units.length;
      const base = registeredUnits || prop.totalUnits || 0;
      const rentedUnits = units.filter((u) => u.status === "rented").length;
      const occupancyRate = base > 0 ? Math.round((rentedUnits / base) * 100) : 0;
      const effectiveDeedNumber = deedNumber ?? prop.deedNumber ?? null;
      return { ...prop, registeredUnits, occupancyRate, rentedUnits, linkedDeedNumber: deedNumber, linkedDeedType: deedType, effectiveDeedNumber };
    });

    await attachLookupLabels(this.db, data, PROPERTY_LOOKUP_SPEC);
    overlayTypeOther(data);
    if (!usePaginated) return data; // legacy shape
    return { data, page: q.page, pageSize: q.pageSize, total: Number(totalRow[0]?.total ?? 0) };
  }

  /**
   * The distinct values the Properties tab's filter panel offers — type,
   * region and city (each city with its region, so the city chips can follow
   * the region pick). Spelled exactly as the list rows spell them, so a chip's
   * value round-trips through the list's `type` / `region` / `city` filters.
   *
   * The panel used to download every property to build these, the moment it
   * was opened.
   */
  @Get("facets")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async facets(@CurrentUser() user: AuthUser) {
    const scoped = and(eq(propertiesTable.userId, scopeId(user)), isNull(propertiesTable.deletedAt));
    const [typeRows, placeRows] = await Promise.all([
      this.db.selectDistinct({ typeLookupId: propertiesTable.typeLookupId, typeOther: propertiesTable.typeOther })
        .from(propertiesTable).where(scoped),
      this.db.selectDistinct({ regionLookupId: propertiesTable.regionLookupId, cityLookupId: propertiesTable.cityLookupId })
        .from(propertiesTable).where(scoped),
    ]);
    await Promise.all([
      attachLookupLabels(this.db, typeRows as any[], [{ idField: "typeLookupId", out: "type", mode: "key" }]),
      attachLookupLabels(this.db, placeRows as any[], [
        { idField: "regionLookupId", out: "region", mode: "labelAr" },
        { idField: "cityLookupId", out: "city", mode: "labelAr" },
      ]),
    ]);
    overlayTypeOther(typeRows as any[]);
    const uniq = (xs: unknown[]) => [...new Set(xs.filter((x): x is string => typeof x === "string" && x !== ""))];
    const cities = new Map<string, { city: string; region: string | null }>();
    for (const r of placeRows as any[]) {
      if (!r.city) continue;
      const key = `${r.region ?? ""}\u0000${r.city}`;
      if (!cities.has(key)) cities.set(key, { city: r.city, region: r.region ?? null });
    }
    return {
      types: uniq((typeRows as any[]).map((r) => r.type)),
      regions: uniq((placeRows as any[]).map((r) => r.region)),
      cities: [...cities.values()],
    };
  }

  /**
   * Every property, but only the fields the map reads — id, name, district,
   * city, status, type, totalUnits and the `mapUrl` the coordinates are parsed
   * from. The map needs the whole portfolio (it states coverage: "13 of 27
   * have a location"), not the full rows with their occupancy and deed joins.
   */
  @Get("map")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async map(@CurrentUser() user: AuthUser) {
    const rows = await this.db.select({
      id: propertiesTable.id,
      name: propertiesTable.name,
      district: propertiesTable.district,
      status: propertiesTable.status,
      totalUnits: propertiesTable.totalUnits,
      mapUrl: propertiesTable.mapUrl,
      typeLookupId: propertiesTable.typeLookupId,
      typeOther: propertiesTable.typeOther,
      cityLookupId: propertiesTable.cityLookupId,
    })
      .from(propertiesTable)
      .where(and(eq(propertiesTable.userId, scopeId(user)), isNull(propertiesTable.deletedAt)))
      .orderBy(desc(propertiesTable.createdAt), desc(propertiesTable.id));
    await attachLookupLabels(this.db, rows as any[], [
      { idField: "typeLookupId", out: "type", mode: "key" },
      { idField: "cityLookupId", out: "city", mode: "labelAr" },
    ]);
    overlayTypeOther(rows as any[]);
    return (rows as any[]).map(({ typeLookupId, typeOther, cityLookupId, ...r }) => r);
  }

  /**
   * Deeds the user can still attach to a NEW property (i.e. not already
   * linked to one). Powers the dropdown on the property add wizard.
   * If `currentDeedId` is provided, include it in the result so the edit
   * wizard can show the property's existing deed even though it's linked.
   */
  @Get("available-deeds")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async availableDeeds(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    const paged = wantsPagination(rawQuery);
    const q = listQuerySchema.parse(rawQuery ?? {});
    const owner = scopeId(user);
    // Sub-query of deed_ids already in use by a non-deleted property.
    const linkedDeedIds = this.db
      .select({ id: propertiesTable.deedId })
      .from(propertiesTable)
      .where(and(
        eq(propertiesTable.userId, owner),
        isNull(propertiesTable.deletedAt),
        sql`${propertiesTable.deedId} IS NOT NULL`,
      ));

    const where = and(
      eq(deedsTable.userId, owner),
      isNull(deedsTable.deletedAt),
      // Either not linked anywhere yet …
      sql`${deedsTable.id} NOT IN ${linkedDeedIds}`,
      // … and matching what the user has typed into the picker. Searching in
      // SQL is what lets this dropdown be paged at all: an account with a few
      // thousand unlinked deeds should send 25 rows and a search term, not the
      // whole set for the browser to filter.
      ...(q.search ? [or(
        ilike(deedsTable.deedNumber, likeContains(q.search)),
        ilike(deedsTable.issuingAuthority, likeContains(q.search)),
      )] : []),
    );

    let rowsQ = this.db.select({
      id: deedsTable.id,
      deedNumber: deedsTable.deedNumber,
      deedType: deedsTable.deedType,
    })
    .from(deedsTable)
    .where(where)
    // `id` tiebreak on a non-unique `created_at`, so this can be paged safely.
    .orderBy(asc(deedsTable.createdAt), asc(deedsTable.id))
    .$dynamic();
    if (paged) rowsQ = rowsQ.limit(q.pageSize).offset((q.page - 1) * q.pageSize);

    const [rows, totalRow] = await Promise.all([
      rowsQ,
      paged ? this.db.select({ total: count() }).from(deedsTable).where(where)
            : Promise.resolve([{ total: 0 }]),
    ]);
    if (!paged) return rows;
    return { data: rows, page: q.page, pageSize: q.pageSize, total: Number(totalRow[0]?.total ?? 0) };
  }

  @Post()
  @RequirePermissions(PERMISSIONS.PROPERTIES_WRITE)
  async create(@CurrentUser() user: AuthUser, @Body() body: any) {
    const isDraft = Boolean(body.isDraft ?? false);
    const name = body.name;
    // Draft properties only need a name. City is optional on every property:
    // the location step is now the map pin, not typed address fields.
    const type = body.type || "residential";
    const city = body.city || "";
    if (!name || (!isDraft && !body.type)) {
      throw new BadRequestException("الاسم والنوع مطلوبان · Name and type are required");
    }

    const owner = scopeId(user);
    // Enforce the subscription package's property quota.
    await assertWithinQuota(this.db, owner, "properties");
    const deedId = foreignKeyId(body.deedId, "الصك");

    // Validate the deed belongs to this scope and isn't already linked to
    // another property (1:1 enforcement at the API layer for nice errors;
    // the DB unique index is the ultimate safety net).
    if (deedId != null) {
      const [deed] = await this.db.select({ id: deedsTable.id })
        .from(deedsTable)
        .where(and(eq(deedsTable.id, deedId), eq(deedsTable.userId, owner), isNull(deedsTable.deletedAt)));
      if (!deed) throw new BadRequestException("الصك المختار غير موجود · Selected deed not found");

      const [clash] = await this.db.select({ id: propertiesTable.id })
        .from(propertiesTable)
        .where(and(eq(propertiesTable.deedId, deedId), isNull(propertiesTable.deletedAt)));
      if (clash) throw new ConflictException("الصك مرتبط بعقار آخر · This deed is already linked to another property");
    }

    // Resolve the landlord when the form sends none: use the account's
    // flagged default landlord, if any.
    let ownerId: number | null = foreignKeyId(body.ownerId, "المؤجر");
    if (ownerId != null) await this.assertOwnerInScope(ownerId, owner);
    if (ownerId == null && (await this.landlordCount(owner)) > 1) {
      if (!isDraft) this.landlordRequired();
      // A draft with several landlords to choose from stays without one — never the default.
    } else if (ownerId == null) {
      const [def] = await this.db.select({ id: ownersTable.id })
        .from(ownersTable)
        .where(and(eq(ownersTable.userId, owner), eq(ownersTable.isDefault, true), isNull(ownersTable.deletedAt)))
        .orderBy(asc(ownersTable.id))
        .limit(1);
      ownerId = def?.id ?? null;
    }

    // Resolve the property type to a lookup FK; if it matches no option, keep
    // the raw text on the row (typeOther) instead of polluting the shared
    // lookups table.
    const typeLookupId = body.typeLookupId ?? await resolveLookupId(this.db, "property_type", type);
    const typeOther = typeLookupId == null && type ? String(type).trim() || null : null;

    // Built as a plain object so the SAME sanitiser the PATCH path uses can
    // check it — `parseInt("abc")` used to reach the insert as NaN.
    const values: Record<string, unknown> = {
      userId: owner,
      ownerId,
      name,
      district: body.district ?? null,
      street: body.street ?? null,
      deedNumber: body.deedNumber ?? null,
      deedId,
      totalUnits: body.totalUnits ?? 0,
      floors: body.floors ?? null,
      elevators: body.elevators ?? null,
      parkings: body.parkings ?? null,
      buildingType: body.buildingType ?? null,
      yearBuilt: body.yearBuilt ?? null,
      managementFeePercent: body.managementFeePercent ?? null,
      typeLookupId,
      typeOther,
      usageLookupId: body.usageLookupId ?? await resolveLookupId(this.db, "property_usage", body.usageType),
      regionLookupId: body.regionLookupId ?? await resolveLookupId(this.db, "region", body.region),
      cityLookupId: body.cityLookupId ?? await resolveLookupId(this.db, "city", city),
      postalCode: body.postalCode ?? null,
      buildingNumber: body.buildingNumber ?? null,
      additionalNumber: body.additionalNumber ?? null,
      mapUrl: body.mapUrl ?? null,
      amenitiesData: body.amenitiesData ?? null,
      notes: body.notes ?? null,
      branchName: body.branchName ?? null,
      imageKey: body.imageKey ?? null,
      images: Array.isArray(body.images) ? body.images : null,
      isDraft: Boolean(body.isDraft ?? false),
      isDemo: false,
    };
    sanitizePropertyFields(values, isDraft);
    // No management fee on a property of the account holder's own landlord record (plan transitions B5).
    assertNoCommissionOnHolder(await ownerIsAccountHolder(sqlOf(this.db as any), owner, ownerId), values.managementFeePercent, null);
    if (values.totalUnits == null) values.totalUnits = 0; // NOT NULL, default 0
    const [prop] = await this.db.insert(propertiesTable).values(values as any).returning();

    const [withLabels] = overlayTypeOther(await attachLookupLabels(this.db, [{ ...prop }], PROPERTY_LOOKUP_SPEC));
    return { ...withLabels, occupancyRate: 0, rentedUnits: 0 };
  }

  @Get(":propertyId")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async getOne(@CurrentUser() user: AuthUser, @Param("propertyId") propertyId: string) {
    const id = requiredForeignKeyId(propertyId, "رقم العقار");
    const [prop] = await this.db.select().from(propertiesTable)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.userId, scopeId(user)), isNull(propertiesTable.deletedAt)));
    if (!prop) throw new NotFoundException("Property not found");

    // Surface the linked deed inline so the detail page can render the
    // clickable Deed chip without a separate round-trip.
    let deed: { id: number; deedNumber: string; deedType: string } | null = null;
    if (prop.deedId) {
      const [d] = await this.db.select({
        id: deedsTable.id,
        deedNumber: deedsTable.deedNumber,
        deedType: deedsTable.deedType,
      }).from(deedsTable)
        .where(and(eq(deedsTable.id, prop.deedId), isNull(deedsTable.deletedAt)));
      deed = d ?? null;
    }
    const [withLabels] = overlayTypeOther(await attachLookupLabels(this.db, [{ ...prop }], PROPERTY_LOOKUP_SPEC));
    return { ...withLabels, deed };
  }

  @Patch(":propertyId")
  @RequirePermissions(PERMISSIONS.PROPERTIES_WRITE)
  async update(@CurrentUser() user: AuthUser, @Param("propertyId") propertyId: string, @Body() body: any) {
    const id = requiredForeignKeyId(propertyId, "رقم العقار");
    const owner = scopeId(user);
    // Needed to know whether this record is still a draft — drafts are exempt
    // from the exact national-address formats, exactly as on create.
    // The WHOLE prior row, not just the draft flag: finalising re-checks the
    // stored values as well as the incoming ones (below).
    const [priorProp] = await this.db.select()
      .from(propertiesTable)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.userId, owner), isNull(propertiesTable.deletedAt)));
    if (!priorProp) throw new NotFoundException("Property not found");
    const isDraft = body.isDraft !== undefined ? Boolean(body.isDraft) : Boolean(priorProp.isDraft);
    const updateData: Record<string, unknown> = {};
    for (const field of PROPERTY_FIELDS) if (body[field] !== undefined) updateData[field] = body[field];
    if (body.managementFeePercent !== undefined) updateData.managementFeePercent = body.managementFeePercent;
    // The edit path enforces exactly what the create path does — it used to
    // copy the body straight into `set()`.
    sanitizePropertyFields(updateData, isDraft);

    // Finalising a draft re-checks the row AS IT WILL BE — the stored values
    // merged with this request. A draft is exempt from the exact
    // national-address formats while it is a draft; nothing re-applied them
    // when it stopped being one, so a half-typed postal code went live simply
    // by not being re-sent. Normalised values are carried back so the fix
    // reaches the column, not just the response.
    if (priorProp.isDraft && !isDraft) {
      const merged: Record<string, unknown> = {};
      for (const f of PROPERTY_FIELDS) {
        merged[f] = f in updateData ? updateData[f] : (priorProp as Record<string, any>)[f];
      }
      if ("managementFeePercent" in updateData) merged.managementFeePercent = updateData.managementFeePercent;
      else merged.managementFeePercent = (priorProp as Record<string, any>).managementFeePercent;
      sanitizePropertyFields(merged, false);
      for (const f of [...PROPERTY_FIELDS, "managementFeePercent"] as const) {
        if (f in updateData) continue;
        if (!(f in merged)) continue;
        if (merged[f] !== (priorProp as Record<string, any>)[f]) updateData[f] = merged[f];
      }
    }
    // Keep the lookup FKs in sync when the matching text field changes.
    if (body.type !== undefined) {
      const typeLookupId = body.typeLookupId ?? await resolveLookupId(this.db, "property_type", body.type);
      updateData.typeLookupId = typeLookupId;
      // Free-text "Other" type lives on the row, not in the shared lookups.
      updateData.typeOther = typeLookupId == null && body.type ? String(body.type).trim() || null : null;
    }
    if (body.usageType !== undefined) updateData.usageLookupId = body.usageLookupId ?? await resolveLookupId(this.db, "property_usage", body.usageType);
    if (body.region !== undefined) updateData.regionLookupId = body.regionLookupId ?? await resolveLookupId(this.db, "region", body.region);
    if (body.city !== undefined) updateData.cityLookupId = body.cityLookupId ?? await resolveLookupId(this.db, "city", body.city);
    if (body.ownerId !== undefined) {
      const nextOwnerId = foreignKeyId(body.ownerId, "المؤجر");
      if (nextOwnerId != null) await this.assertOwnerInScope(nextOwnerId, owner);
      updateData["ownerId"] = nextOwnerId;
    }
    // Handle deedId change: re-validate ownership + 1:1 freshness.
    if (body.deedId !== undefined) {
      const nextDeedId = foreignKeyId(body.deedId, "الصك");
      if (nextDeedId != null) {
        const [deed] = await this.db.select({ id: deedsTable.id })
          .from(deedsTable)
          .where(and(eq(deedsTable.id, nextDeedId), eq(deedsTable.userId, owner), isNull(deedsTable.deletedAt)));
        if (!deed) throw new BadRequestException("الصك المختار غير موجود · Selected deed not found");
        // Allow re-linking the deed already pointing to THIS property; block
        // re-linking a deed already attached to ANOTHER property.
        const [clash] = await this.db.select({ id: propertiesTable.id })
          .from(propertiesTable)
          .where(and(eq(propertiesTable.deedId, nextDeedId), isNull(propertiesTable.deletedAt)));
        if (clash && clash.id !== id) {
          throw new ConflictException("الصك مرتبط بعقار آخر · This deed is already linked to another property");
        }
      }
      updateData["deedId"] = nextDeedId;
    }
    if (Object.keys(updateData).length === 0) throw new BadRequestException("لا توجد حقول للتحديث · No updatable fields in request");
    // A property finished (or kept finished) without a landlord while the account has several: name one (accountant note 27 Nov 2026).
    {
      const nextOwner = "ownerId" in updateData ? (updateData.ownerId as number | null) : priorProp.ownerId;
      const losing = "ownerId" in updateData && nextOwner == null && priorProp.ownerId != null;
      if (!isDraft && nextOwner == null && ((priorProp.isDraft && !isDraft) || losing) && (await this.landlordCount(owner)) > 1) this.landlordRequired();
    }
    // Plan transitions. B5: no management fee SET on a property of the account holder's own landlord record
    // (re-sending the stored value passes). B2: in Owner mode, a property with an active contract cannot move to a
    // third-party landlord — the automatic Owner→Manager migration is tried first (409 OWNER_MODE_THIRD_PARTY).
    {
      const q = sqlOf(this.db as any);
      const nextOwner = "ownerId" in updateData ? (updateData.ownerId as number | null) : priorProp.ownerId;
      if ("managementFeePercent" in updateData) {
        assertNoCommissionOnHolder(await ownerIsAccountHolder(q, owner, nextOwner), updateData.managementFeePercent, priorProp.managementFeePercent ?? null);
      }
      if ("ownerId" in updateData && nextOwner != null && nextOwner !== priorProp.ownerId) {
        await assertOwnerModeAllowsLandlord(q, owner, nextOwner, id);
      }
    }
    const [prop] = await this.db.update(propertiesTable)
      .set(updateData as any)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.userId, owner), isNull(propertiesTable.deletedAt)))
      .returning();
    if (!prop) throw new NotFoundException("Property not found");
    const out = overlayTypeOther(await attachLookupLabels(this.db, [{ ...prop }], PROPERTY_LOOKUP_SPEC))[0];
    // Rent VAT depends on the usage AND the landlord (common/landlord-vat.ts).
    // Changing either never rewrites the live contracts on this property — their
    // VAT and installments stay as issued; the edit wizard / generate-installments
    // re-derive it. `vatImpact` tells the web how many live contracts the change
    // touches so it can warn. Additive: absent when neither changed.
    const usageChanged = "usageLookupId" in updateData && (updateData.usageLookupId ?? null) !== (priorProp.usageLookupId ?? null);
    const ownerChanged = "ownerId" in updateData && (updateData.ownerId ?? null) !== (priorProp.ownerId ?? null);
    if (usageChanged || ownerChanged) {
      const [row] = await this.db
        .select({ n: sql<number>`count(distinct ${contractsTable.id})::int` })
        .from(contractUnitsTable)
        .innerJoin(unitsTable, eq(unitsTable.id, contractUnitsTable.unitId))
        .innerJoin(contractsTable, eq(contractsTable.id, contractUnitsTable.contractId))
        .where(and(
          eq(unitsTable.propertyId, id),
          eq(contractsTable.userId, owner),
          isNull(contractsTable.deletedAt),
          eq(contractsTable.isDraft, false),
          notInArray(contractsTable.status, [...ENDED_CONTRACT_STATUSES, "expired"] as any),
        ));
      return { ...out, vatImpact: { activeContracts: Number(row?.n ?? 0), usageChanged, ownerChanged } };
    }
    return out;
  }

  @Delete(":propertyId")
  @RequirePermissions(PERMISSIONS.PROPERTIES_DELETE)
  async remove(@CurrentUser() user: AuthUser, @Param("propertyId") propertyId: string) {
    const id = requiredForeignKeyId(propertyId, "رقم العقار");
    // Deleting a property cascades to its units — and used to leave every
    // contract on those units `active`, still billing pending installments
    // against a unit and a property that no longer exist. Refuse while any
    // live contract is attached, the way `deeds.module.ts` refuses to delete a
    // deed that still backs a property. Draft contracts don't count: a draft
    // occupies nothing and generates no installments.
    const live = await this.db
      .select({ contractNumber: contractsTable.contractNumber })
      .from(contractUnitsTable)
      .innerJoin(unitsTable, eq(unitsTable.id, contractUnitsTable.unitId))
      .innerJoin(contractsTable, eq(contractsTable.id, contractUnitsTable.contractId))
      .where(and(
        eq(unitsTable.propertyId, id),
        isNull(unitsTable.deletedAt),
        isNull(contractsTable.deletedAt),
        eq(contractsTable.isDraft, false),
        notInArray(contractsTable.status, ENDED_CONTRACT_STATUSES as any),
      ))
      .limit(5);
    if (live.length > 0) {
      const numbers = live.map((c) => c.contractNumber).join("، ");
      throw new ConflictException(
        `لا يمكن حذف العقار لوجود عقود سارية على وحداته (${numbers}). أنهِ العقود أولاً ثم احذف العقار · Cannot delete: the property has units under an active contract`,
      );
    }
    // Soft delete: mark deleted_at instead of removing the row.
    const now = new Date();
    const [prop] = await this.db.update(propertiesTable)
      .set({ deletedAt: now } as any)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.userId, scopeId(user)), isNull(propertiesTable.deletedAt)))
      .returning();
    if (!prop) throw new NotFoundException("Property not found");
    // Cascade: also soft-delete units belonging to this property.
    await this.db.update(unitsTable)
      .set({ deletedAt: now } as any)
      .where(and(eq(unitsTable.propertyId, id), isNull(unitsTable.deletedAt)));
    return { success: true, message: "تم الحذف بنجاح" };
  }
}

@Module({ controllers: [PropertiesController] })
export class PropertiesModule {}
