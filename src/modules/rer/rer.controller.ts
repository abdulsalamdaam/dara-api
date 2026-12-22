import { Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { sql } from "drizzle-orm";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard, type AuthUser } from "../../common/guards/jwt-auth.guard";
import { SuperAdminGuard } from "../../common/guards/roles.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { accountPlan } from "../../common/account-plan";
import { resolvePackage } from "../../common/packages";
import { RER_REGIONS, RER_REGION_CODES } from "./rer.map";
import { marketWhere, outlineOf, parseMarketFilter, PSM } from "./rer.market";
import { boundsOf, inBounds, mainRing, matchDistricts, type Bounds, type GeoDistrict, type LatLng } from "./rer.places";
import { RerClientService } from "./rer.client.service";
import { RerSyncService, riyadhToday } from "./rer.sync.service";

const rowsOf = (r: any): any[] => r?.rows ?? r ?? [];
const MAX_POINTS = 4000;


/**
 * «السجل العقاري ← الخريطة والصفقات»: ownership transfers from RER on a map,
 * with market stats. Reads only rer_transactions (filled by RerSyncService) —
 * no request here ever calls RER, so the map costs nothing per view.
 * Any landlord-side account may see it; the tenant package may not.
 */
@ApiTags("rer")
@ApiBearerAuth("user-jwt")
@Controller("rer/market")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RerMarketController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle, private readonly client: RerClientService) {}

  private async assertAllowed(user: AuthUser) {
    if (resolvePackage(await accountPlan(this.db, scopeId(user))).key === "tenant") {
      throw new ForbiddenException("الخريطة العقارية غير متاحة في باقة المستأجر.");
    }
  }

  /** Each RER district of a region → its official outline's place (rega_places), matched by name and position. */
  private async geoDistricts(region: string): Promise<Map<string, GeoDistrict>> {
    const [rer, geo] = await Promise.all([
      this.db.execute(sql`
        select district_code as code, max(district_ar) as "nameAr", mode() within group (order by city_ar) as "cityAr",
               percentile_cont(0.5) within group (order by lat)::float8 as lat,
               percentile_cont(0.5) within group (order by lng)::float8 as lng
        from rer_transactions where region_code = ${region} and district_code is not null group by district_code`),
      this.db.execute(sql`
        select d.id, d.city_id as "cityId", d.name_ar as "nameAr", c.name_ar as "cityAr", d.lat::float8 as lat, d.lng::float8 as lng
        from rega_places d left join rega_places c on c.kind = 'city' and c.id = d.city_id
        where d.kind = 'district' and d.region_id = ${Number(region)} and d.outline is not null`),
    ]);
    return matchDistricts(rowsOf(rer), rowsOf(geo));
  }

  /** Extent of a region's cities — also the check that a transfer's coordinates really are in its region. */
  private async regionBounds(region: string): Promise<Bounds | null> {
    const towns = rowsOf(await this.db.execute(sql`
      select lat::float8 as lat, lng::float8 as lng from rega_places
      where kind = 'city' and region_id = ${Number(region)} and lat is not null and lng is not null`));
    return boundsOf(towns.map((t: any) => [t.lat, t.lng] as LatLng));
  }

  private async outlines(ids: number[]): Promise<Map<number, LatLng[]>> {
    const out = new Map<number, LatLng[]>();
    if (!ids.length) return out;
    const rows = rowsOf(await this.db.execute(sql`
      select id, outline from rega_places where kind = 'district' and id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`));
    for (const r of rows) {
      const ring = mainRing(r.outline);
      if (ring) out.set(Number(r.id), ring);
    }
    return out;
  }

  /** Regions with how many transfers each holds, and how fresh the data is. */
  @Get("meta")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async meta(@CurrentUser() user: AuthUser) {
    await this.assertAllowed(user);
    const counts = rowsOf(await this.db.execute(sql`
      select region_code as code, count(*)::int as n, min(tx_date)::text as "from", max(tx_date)::text as "to"
      from rer_transactions group by region_code`));
    const by = new Map(counts.map((c: any) => [c.code, c]));
    const sync = rowsOf(await this.db.execute(sql`select max(recent_at) as at from rer_sync_state`))[0];
    return {
      configured: this.client.configured(),
      // RER's test gateway serves sample transfers, not the live registry — the map says so.
      environment: /(^|\/\/)tgw\./.test(this.client.config().baseUrl) ? "test" : "production",
      lastSyncAt: sync?.at ?? null,
      regions: RER_REGIONS.map((r) => ({
        ...r,
        count: (by.get(r.code) as any)?.n ?? 0,
        from: (by.get(r.code) as any)?.from ?? null,
        to: (by.get(r.code) as any)?.to ?? null,
      })),
    };
  }

  /**
   * Cities and districts of a region that have transfers, for the filter lists. `bounds`
   * ([south, west, north, east]) is where the map goes when one is picked — each district's,
   * and the region's own (its cities).
   */
  @Get("places")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async places(@CurrentUser() user: AuthUser, @Query("region") region: string) {
    await this.assertAllowed(user);
    const code = String(region ?? "001").padStart(3, "0");
    if (!RER_REGION_CODES.includes(code)) return { cities: [], districts: [], bounds: null };
    const cities = rowsOf(await this.db.execute(sql`
      select city_code as code, max(city_ar) as "nameAr", max(city_en) as "nameEn", count(*)::int as count,
             avg(lat) as lat, avg(lng) as lng
      from rer_transactions where region_code = ${code} and city_code is not null
      group by city_code order by count(*) desc`));
    const districts = rowsOf(await this.db.execute(sql`
      select district_code as code, max(city_code) as "cityCode", max(district_ar) as "nameAr", max(district_en) as "nameEn",
             count(*)::int as count, avg(lat) as lat, avg(lng) as lng
      from rer_transactions where region_code = ${code} and district_code is not null
      group by district_code order by max(district_ar)`));
    const [geo, bounds] = await Promise.all([this.geoDistricts(code), this.regionBounds(code)]);
    const rings = await this.outlines([...new Set([...geo.values()].map((g) => Number(g.id)))]);
    for (const d of districts as any[]) {
      const g = geo.get(d.code);
      const ring = g ? rings.get(Number(g.id)) : undefined;
      d.bounds = ring ? boundsOf(ring) : d.lat != null && d.lng != null && inBounds([Number(d.lat), Number(d.lng)], bounds) ? boundsOf(outlineOf([[Number(d.lat), Number(d.lng)]])!) : null;
      d.regaId = g ? Number(g.id) : null;
      d.regaCityId = g?.cityId != null ? Number(g.cityId) : null;
    }
    return { cities, districts, bounds };
  }

  /** Filter choices for a region: usages and property types RER gave, with counts. */
  @Get("options")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async options(@CurrentUser() user: AuthUser, @Query("region") region: string) {
    await this.assertAllowed(user);
    const code = String(region ?? "001").padStart(3, "0");
    if (!RER_REGION_CODES.includes(code)) return { usages: [], types: [] };
    const usages = rowsOf(await this.db.execute(sql`
      select re_usage as code, max(re_usage_ar) as "nameAr", max(re_usage_en) as "nameEn", count(*)::int as count
      from rer_transactions where region_code = ${code} and re_usage is not null group by re_usage order by count(*) desc`));
    const types = rowsOf(await this.db.execute(sql`
      select re_type as code, max(re_type_ar) as "nameAr", max(re_type_en) as "nameEn", count(*)::int as count
      from rer_transactions where region_code = ${code} and re_type is not null group by re_type order by count(*) desc`));
    return { usages, types };
  }

  /** Map pins: [id, lat, lng, amount, area, transferType, date] — compact, newest first, capped. */
  @Get("points")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async points(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const f = parseMarketFilter(q, riyadhToday());
    const where = marketWhere(f);
    const [tot] = rowsOf(await this.db.execute(sql`
      select count(*)::int as total, count(t.lat)::int as mapped from rer_transactions t where ${where}`));
    const pts = rowsOf(await this.db.execute(sql`
      select t.id::text as id, t.lat, t.lng, t.amount::float8 as amount, t.area::float8 as area, t.transfer_type as tt, t.tx_date::text as d
      from rer_transactions t where ${where} and t.lat is not null
      order by t.tx_date desc, t.id desc limit ${MAX_POINTS}`));
    return {
      total: tot?.total ?? 0,
      mapped: tot?.mapped ?? 0,
      truncated: (tot?.mapped ?? 0) > pts.length,
      points: pts.map((p: any) => [p.id, p.lat, p.lng, p.amount, p.area, p.tt, p.d]),
    };
  }

  /**
   * The district layer: one bubble per district for the same filters — count, median price per m²,
   * with its official outline (rega_places). A district with no match falls back to the hull and
   * centre of every located parcel RER ever gave for it; with neither, it is counted as unplaced.
   * Ignores a district pick, so the chosen one is highlighted among its neighbours.
   */
  @Get("districts")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async districts(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const f = parseMarketFilter(q, riyadhToday());
    const rows = rowsOf(await this.db.execute(sql`
      with c as (
        select district_code,
               percentile_cont(0.5) within group (order by lat)::float8 as lat,
               percentile_cont(0.5) within group (order by lng)::float8 as lng
        from rer_transactions where region_code = ${f.region} and lat is not null and district_code is not null
        group by district_code)
      select t.district_code as code, max(t.district_ar) as "nameAr", max(t.district_en) as "nameEn",
             count(*)::int as count, coalesce(sum(t.amount), 0)::float8 as value,
             percentile_cont(0.5) within group (order by ${PSM})::float8 as "medianPsm",
             max(c.lat) as lat, max(c.lng) as lng
      from rer_transactions t left join c on c.district_code = t.district_code
      where ${marketWhere(f, { ignoreDistrict: true, ignoreBbox: true })}
      group by t.district_code`));
    const [geo, region] = await Promise.all([this.geoDistricts(f.region), this.regionBounds(f.region)]);
    const rings = await this.outlines([...new Set(rows.map((r: any) => Number(geo.get(r.code)?.id)).filter(Boolean))]);
    const wanted = new Set(rows.map((r: any) => r.code));
    const pts = rowsOf(await this.db.execute(sql`
      select distinct district_code as c, round(lat::numeric, 5)::float8 as lat, round(lng::numeric, 5)::float8 as lng
      from rer_transactions where region_code = ${f.region} and lat is not null and district_code is not null`));
    const by = new Map<string, Array<[number, number]>>();
    for (const p of pts) {
      if (!wanted.has(p.c)) continue;
      (by.get(p.c) ?? by.set(p.c, []).get(p.c)!).push([p.lat, p.lng]);
    }
    for (const r of rows as any[]) {
      const g = geo.get(r.code);
      const ring = g ? rings.get(Number(g.id)) : undefined;
      if (g && ring) Object.assign(r, { outline: ring, lat: g.lat ?? r.lat, lng: g.lng ?? r.lng });
      else if (r.lat != null && r.lng != null && inBounds([r.lat, r.lng], region)) r.outline = outlineOf(by.get(r.code) ?? []);
      else Object.assign(r, { lat: null, lng: null }); // no place, or coordinates outside the region it was filed under
    }
    const placed = rows.filter((r: any) => r.lat != null && r.lng != null);
    const unplaced = rows.reduce((n: number, r: any) => n + (r.lat == null || r.lng == null ? r.count : 0), 0);
    return { districts: placed, unplaced };
  }

  /** Market numbers for the same filters: totals, price per m², monthly trend, top districts. */
  @Get("summary")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async summary(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const f = parseMarketFilter(q, riyadhToday());
    const where = marketWhere(f);
    const [k] = rowsOf(await this.db.execute(sql`
      select count(*)::int as count,
             coalesce(sum(t.amount), 0)::float8 as value,
             avg(nullif(t.amount, 0))::float8 as "avgPrice",
             percentile_cont(0.5) within group (order by nullif(t.amount, 0))::float8 as "medianPrice",
             percentile_cont(0.5) within group (order by ${PSM})::float8 as "medianPsm",
             avg(${PSM})::float8 as "avgPsm",
             avg(nullif(t.area, 0))::float8 as "avgArea"
      from rer_transactions t where ${where}`));
    const byMonth = rowsOf(await this.db.execute(sql`
      select to_char(date_trunc('month', t.tx_date), 'YYYY-MM') as month, count(*)::int as count,
             coalesce(sum(t.amount), 0)::float8 as value,
             percentile_cont(0.5) within group (order by ${PSM})::float8 as "medianPsm"
      from rer_transactions t where ${where}
      group by 1 order by 1`));
    // Districts ranked inside the chosen city (or region), ignoring a district pick so the list still compares.
    const districts = rowsOf(await this.db.execute(sql`
      select t.district_code as code, max(t.district_ar) as "nameAr", max(t.district_en) as "nameEn", count(*)::int as count,
             percentile_cont(0.5) within group (order by ${PSM})::float8 as "medianPsm",
             avg(nullif(t.amount, 0))::float8 as "avgPrice"
      from rer_transactions t where ${marketWhere(f, { ignoreDistrict: true })} and t.district_code is not null
      group by t.district_code order by count(*) desc limit 300`));
    const usage = rowsOf(await this.db.execute(sql`
      select t.re_usage as code, max(t.re_usage_ar) as "nameAr", max(t.re_usage_en) as "nameEn", count(*)::int as count
      from rer_transactions t where ${where} and t.re_usage is not null
      group by t.re_usage order by count(*) desc`));
    return { filter: f, ...k, byMonth, districts, usage };
  }

  /** The transfers list (table under the map), newest first. */
  @Get("transactions")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async list(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const f = parseMarketFilter(q, riyadhToday());
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    // Up to 5,000 rows for the CSV export; the table asks for 10–50.
    const pageSize = Math.min(5000, Math.max(1, Math.floor(Number(q?.pageSize) || 20)));
    const where = marketWhere(f);
    const [tot] = rowsOf(await this.db.execute(sql`select count(*)::int as n from rer_transactions t where ${where}`));
    const items = rowsOf(await this.db.execute(sql`
      select t.id::text as id, t.tx_date::text as date, t.amount::float8 as amount, t.area::float8 as area,
             (${PSM})::float8 as psm, t.transfer_type as "transferType",
             t.city_ar as "cityAr", t.city_en as "cityEn", t.district_ar as "districtAr", t.district_en as "districtEn",
             t.re_type_ar as "typeAr", t.re_type_en as "typeEn", t.re_usage_ar as "usageAr", t.re_usage_en as "usageEn",
             t.plan_number as "planNumber", t.parcel_number as "parcelNumber", t.lat is not null as mapped
      from rer_transactions t where ${where}
      order by t.tx_date desc, t.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`));
    return { items, total: tot?.n ?? 0, page, pageSize };
  }

  /** One transfer with its parcel outline. */
  @Get("transactions/:id")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async one(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    await this.assertAllowed(user);
    if (!/^\d{1,18}$/.test(String(id))) throw new NotFoundException();
    const [r] = rowsOf(await this.db.execute(sql`
      select t.id::text as id, t.tx_date::text as date, t.amount::float8 as amount, t.area::float8 as area,
             (${PSM})::float8 as psm, t.transfer_type as "transferType", t.region_code as "regionCode",
             t.city_ar as "cityAr", t.city_en as "cityEn", t.district_ar as "districtAr", t.district_en as "districtEn",
             t.re_type_ar as "typeAr", t.re_type_en as "typeEn", t.re_usage_ar as "usageAr", t.re_usage_en as "usageEn",
             t.floors, t.transactions_on_re as "transactionsOnRe",
             t.plan_number as "planNumber", t.parcel_number as "parcelNumber", t.block_number as "blockNumber",
             t.lat, t.lng, t.polygon
      from rer_transactions t where t.id = ${id}::bigint`));
    if (!r) throw new NotFoundException();
    return r;
  }
}

/** Super-admin: sync status per region, and a manual pull. */
@ApiTags("admin")
@ApiBearerAuth("user-jwt")
@Controller("admin/rer")
@UseGuards(JwtAuthGuard, SuperAdminGuard)
export class RerAdminController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly client: RerClientService,
    private readonly sync: RerSyncService,
  ) {}

  @Get("status")
  async status() {
    const c = this.client.config();
    const regions = rowsOf(await this.db.execute(sql`
      select s.region_code as code, s.synced_from::text as "syncedFrom", s.synced_to::text as "syncedTo",
             s.recent_at as "recentAt", s.last_run_at as "lastRunAt", s.last_status as "lastStatus", s.last_error as "lastError",
             s.last_rows as "lastRows", s.last_calls as "lastCalls",
             (select count(*)::int from rer_transactions t where t.region_code = s.region_code) as stored
      from rer_sync_state s order by s.region_code`));
    return {
      configured: this.client.configured(),
      baseUrl: c.baseUrl,
      txPath: c.txPath,
      syncRegions: c.regions,
      backfillMonths: c.backfillMonths,
      syncDisabled: c.syncDisabled,
      regions,
    };
  }

  /** Pull one window now (`{ region, from?, to? }`; without dates: the region's next scheduled window). Runs in the background. */
  @Post("sync")
  async run(@Body() body: any) {
    const region = String(body?.region ?? "").padStart(3, "0");
    if (!RER_REGION_CODES.includes(region)) return { started: false, error: "unknown region" };
    const forced = body?.from && body?.to ? { from: String(body.from).slice(0, 10), to: String(body.to).slice(0, 10) } : undefined;
    void this.sync.syncRegionStep(region, this.client.config().backfillMonths, forced).catch(() => undefined);
    return { started: true, region, ...(forced ?? {}) };
  }
}
