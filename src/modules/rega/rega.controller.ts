import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Post, Query, UseGuards } from "@nestjs/common";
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
import { RegaClient } from "./rega.client";
import { RegaSyncService } from "./rega.sync.service";
import { addPeriod, UNIT_KEYS, UNIT_TYPES } from "./rega.parse";

const rowsOf = (r: any): any[] => r?.rows ?? r ?? [];
const PERIOD = /^\d{4}-\d{2}(-01)?$/;
const toPeriod = (v: any): string | null => (v && PERIOD.test(String(v)) ? `${String(v).slice(0, 7)}-01` : null);
const int = (v: any): number | null => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

/**
 * REGA rental indicators (Ejar leases, published on rei.sakani.sa) for the map.
 * Reads only the rega_* tables RegaSyncService fills — a view never calls REGA.
 * Averages over several months are sum(total rent) / sum(units), as REGA computes them.
 */
@ApiTags("rega")
@ApiBearerAuth("user-jwt")
@Controller("rega/indicators")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RegaIndicatorsController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}

  private async assertAllowed(user: AuthUser) {
    if (resolvePackage(await accountPlan(this.db, scopeId(user))).key === "tenant") {
      throw new ForbiddenException("مؤشرات الإيجار غير متاحة في باقة المستأجر.");
    }
  }

  /** Months held, unit types, and the regions/cities that have data. */
  @Get("meta")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async meta(@CurrentUser() user: AuthUser) {
    await this.assertAllowed(user);
    const periods = rowsOf(await this.db.execute(sql`
      select distinct period::text as p from rega_indicators where place_kind = 'city' order by 1 desc`)).map((r: any) => r.p);
    const latest = periods[0] ?? null;
    const regions = rowsOf(await this.db.execute(sql`
      select id, name_ar as "nameAr", name_en as "nameEn", lat, lng from rega_places where kind = 'region' order by id`));
    const cities = latest ? rowsOf(await this.db.execute(sql`
      select p.id, p.region_id as "regionId", p.name_ar as "nameAr", p.name_en as "nameEn", p.lat, p.lng,
             sum(i.deals)::int as deals,
             (select count(*)::int from rega_places d where d.kind = 'district' and d.city_id = p.id and d.lat is not null) as "mappedDistricts"
      from rega_places p join rega_indicators i on i.place_kind = 'city' and i.place_id = p.id
      where p.kind = 'city' and i.period > ${addPeriod(latest, -12)}::date
      group by p.kind, p.id having sum(i.deals) > 0 order by sum(i.deals) desc`)) : [];
    const run = rowsOf(await this.db.execute(sql`
      select status, period::text as period, finished_at as "finishedAt" from rega_sync_runs where status = 'done' order by id desc limit 1`))[0] ?? null;
    return {
      source: "REGA — rei.sakani.sa",
      latestPeriod: latest,
      periods,
      unitTypes: UNIT_TYPES,
      regions,
      cities,
      lastSync: run,
    };
  }

  /**
   * Every district of a city with its indicator for a unit type over [from, to]
   * (one month, or a quarter/half/year: averages are re-weighted, not averaged).
   * ?outlines=1 adds each district's outline for a choropleth.
   */
  @Get("map")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async map(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const cityId = int(q.cityId);
    if (!cityId) throw new BadRequestException("cityId");
    const unit = UNIT_KEYS.includes(String(q.unit)) ? String(q.unit) : "appartment";
    const to = toPeriod(q.to ?? q.period) ?? toPeriod(rowsOf(await this.db.execute(sql`select max(period)::text as p from rega_indicators where city_id = ${cityId}`))[0]?.p);
    if (!to) return { cityId, unit, from: null, to: null, city: null, districts: [] };
    const from = toPeriod(q.from) ?? to;
    if (from > to) throw new BadRequestException("from > to");
    // The same span one year earlier, for the change badge.
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
    if (months > 23) throw new BadRequestException("at most 24 months");
    const pf = addPeriod(from, -12), pt = addPeriod(to, -12);
    const outlines = q.outlines === "1" || q.outlines === "true";
    const agg = (kind: string) => sql`
      select i.place_id as id,
             (sum(i.deals) filter (where i.period between ${from}::date and ${to}::date))::int as deals,
             (sum(i.units) filter (where i.period between ${from}::date and ${to}::date))::int as units,
             (sum(i.total_rent) filter (where i.period between ${from}::date and ${to}::date)
               / nullif(sum(i.units) filter (where i.period between ${from}::date and ${to}::date), 0))::float8 as "avgRent",
             (sum(i.total_rent) filter (where i.period between ${pf}::date and ${pt}::date)
               / nullif(sum(i.units) filter (where i.period between ${pf}::date and ${pt}::date), 0))::float8 as "prevAvgRent"
      from rega_indicators i
      where i.place_kind = ${kind} and i.city_id = ${cityId} and i.unit_type = ${unit}
        and (i.period between ${from}::date and ${to}::date or i.period between ${pf}::date and ${pt}::date)
      group by i.place_id`;
    const city = rowsOf(await this.db.execute(sql`
      select p.id, p.name_ar as "nameAr", p.name_en as "nameEn", p.lat, p.lng, a.deals, a.units, a."avgRent", a."prevAvgRent"
      from rega_places p left join (${agg("city")}) a on a.id = p.id where p.kind = 'city' and p.id = ${cityId}`))[0] ?? null;
    const districts = rowsOf(await this.db.execute(sql`
      select p.id, p.name_ar as "nameAr", p.name_en as "nameEn", p.lat, p.lng,
             ${outlines ? sql`p.outline` : sql`null::jsonb`} as outline,
             coalesce(a.deals, 0) as deals, a.units, a."avgRent", a."prevAvgRent",
             (select bands from rega_indicators b where b.place_kind = 'district' and b.place_id = p.id and b.unit_type = ${unit}
               and b.period = ${to}::date) as bands,
             (select total from rega_brokers k where k.place_kind = 'district' and k.place_id = p.id and k.period = ${to}::date) as brokers
      from rega_places p left join (${agg("district")}) a on a.id = p.id
      where p.kind = 'district' and p.city_id = ${cityId}
      order by coalesce(a.deals, 0) desc, p.name_ar`));
    return { cityId, unit, from, to, city, districts };
  }

  /** One city or district: every unit type for [from, to], with bands and brokers for `to`. */
  @Get("place")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async place(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const kind = q.kind === "district" ? "district" : "city";
    const id = int(q.id);
    if (!id) throw new BadRequestException("id");
    const to = toPeriod(q.to ?? q.period) ?? toPeriod(rowsOf(await this.db.execute(sql`
      select max(period)::text as p from rega_indicators where place_kind = ${kind} and place_id = ${id}`))[0]?.p);
    const from = toPeriod(q.from) ?? to;
    const place = rowsOf(await this.db.execute(sql`
      select kind, id, city_id as "cityId", region_id as "regionId", name_ar as "nameAr", name_en as "nameEn", lat, lng
      from rega_places where kind = ${kind} and id = ${id}`))[0];
    if (!place || !to || !from) return { place: place ?? null, from, to, units: [], brokers: null };
    const units = rowsOf(await this.db.execute(sql`
      select i.unit_type as "unitType", max(i.usage)::int as usage, sum(i.deals)::int as deals, sum(i.units)::int as units,
             (sum(i.total_rent) / nullif(sum(i.units), 0))::float8 as "avgRent",
             (array_agg(i.bands order by i.period desc) filter (where i.period = ${to}::date))[1] as bands
      from rega_indicators i where i.place_kind = ${kind} and i.place_id = ${id} and i.period between ${from}::date and ${to}::date
      group by i.unit_type order by sum(i.deals) desc`));
    const brokers = rowsOf(await this.db.execute(sql`
      select total from rega_brokers where place_kind = ${kind} and place_id = ${id} and period = ${to}::date`))[0]?.total ?? null;
    return { place, from, to, units, brokers };
  }

  /** Monthly series of a place for one unit type (or every type: unit=all), up to 36 months. */
  @Get("series")
  @RequirePermissions(PERMISSIONS.PROPERTIES_VIEW)
  async series(@CurrentUser() user: AuthUser, @Query() q: any) {
    await this.assertAllowed(user);
    const kind = q.kind === "district" ? "district" : "city";
    const id = int(q.id);
    if (!id) throw new BadRequestException("id");
    const unit = UNIT_KEYS.includes(String(q.unit)) ? String(q.unit) : null;
    const rows = rowsOf(await this.db.execute(sql`
      select period::text as period, ${unit ? sql`unit_type` : sql`'all'`} as "unitType",
             sum(deals)::int as deals, (sum(total_rent) / nullif(sum(units), 0))::float8 as "avgRent"
      from rega_indicators where place_kind = ${kind} and place_id = ${id} ${unit ? sql`and unit_type = ${unit}` : sql``}
      group by 1, 2 order by 1 desc limit 36`));
    return { kind, id, unit: unit ?? "all", points: rows.reverse() };
  }
}

/** Super admin: sync progress, and start/stop a run from /admin. */
@ApiTags("admin")
@ApiBearerAuth("user-jwt")
@Controller("admin/rega")
@UseGuards(JwtAuthGuard, SuperAdminGuard)
export class RegaAdminController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly client: RegaClient,
    private readonly sync: RegaSyncService,
  ) {}

  @Get("status")
  async status() {
    const c = this.client.config();
    const runs = rowsOf(await this.db.execute(sql`
      select id, kind, period::text as period, status, total, done, failed, rows_written as "rowsWritten",
             triggered_by as "triggeredBy", last_error as "lastError", started_at as "startedAt", finished_at as "finishedAt"
      from rega_sync_runs order by id desc limit 12`));
    const active = runs.find((r: any) => r.status === "running") ?? null;
    const byEndpoint = active ? rowsOf(await this.db.execute(sql`
      select endpoint, count(*)::int as total,
             count(*) filter (where status in ('done', 'skipped'))::int as done,
             count(*) filter (where status = 'skipped')::int as skipped,
             count(*) filter (where status = 'error')::int as failed,
             count(*) filter (where status in ('pending', 'working'))::int as open
      from rega_sync_tasks where run_id = ${active.id} group by endpoint order by endpoint`)) : [];
    const quota = rowsOf(await this.db.execute(sql`
      select endpoint, remaining, reset_at as "resetAt", updated_at as "updatedAt" from rega_quota order by endpoint`));
    const stored = rowsOf(await this.db.execute(sql`
      select (select count(*)::int from rega_places where kind = 'city') as cities,
             (select count(*)::int from rega_places where kind = 'district') as districts,
             (select count(*)::int from rega_places where kind = 'district' and outline is not null) as "districtsWithOutline",
             (select count(*)::int from rega_indicators) as indicators,
             (select count(distinct period)::int from rega_indicators) as months,
             (select min(period)::text from rega_indicators) as "fromPeriod",
             (select max(period)::text from rega_indicators) as "toPeriod"`))[0];
    return {
      source: c.baseUrl,
      hourlyBudget: c.hourlyBudget,
      syncDisabled: c.syncDisabled,
      latestPublished: await this.sync.latest().catch(() => null),
      active: active ? { ...active, byEndpoint } : null,
      runs,
      quota,
      stored,
    };
  }

  /** Start a run now (`{ period?: "YYYY-MM" }`, default the newest month REGA has). */
  @Post("sync")
  async run(@CurrentUser() user: AuthUser, @Body() body: any) {
    const period = body?.period ? toPeriod(body.period) : null;
    if (body?.period && !period) throw new BadRequestException("period must be YYYY-MM");
    const r = await this.sync.startRun("manual", Number(user?.id) || null, period);
    void this.sync.tick();
    return r;
  }

  @Post("cancel")
  async cancel(@Body() body: any) {
    return this.sync.cancel(int(body?.runId) ?? undefined);
  }
}
