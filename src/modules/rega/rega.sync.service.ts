import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { RegaClient, RegaError, type RegaEndpoint } from "./rega.client";
import {
  addPeriod, fromChart, fromCities, fromDetails, fromDistricts, fromOutlines, fromRegions, latestPeriod,
  type IndicatorRow, type PlaceRow,
} from "./rega.parse";

const TICK_MS = 60_000;
const BOOT_DELAY_MS = 60_000;
/** How often the newest published month is asked for (one call each time). */
const LATEST_EVERY_MS = 12 * 3600_000;
/** A pass runs at least this often even if REGA published nothing new (late filings change old months). */
const RUN_EVERY_DAYS = 30;
/** Outlines barely change; fetch a city's again after this. */
const OUTLINE_MAX_AGE = "90 days";
/** A task claimed longer ago than this is treated as crashed and claimed again. */
const STALE_WORKING = "10 minutes";
const MAX_ATTEMPTS = 3;
/** Calls per endpoint per tick; the hourly budget in RegaClient.canCall is the real brake. */
const PER_TICK: Record<string, number> = { regions: 1, cities: 3, districts: 2, outline: 3, chart: 2, details: 2, brokers: 2 };
/** Order a tick walks the endpoints in (each has its own REGA quota, so they run side by side). */
const ENDPOINTS = ["regions", "cities", "districts", "outline", "chart", "details", "brokers"] as const;
/** chart covers this many months back from the run's period (REGA's own limit is 12). */
export const SERIES_MONTHS = 12;

const rowsOf = (r: any): any[] => r?.rows ?? r ?? [];

interface Task { id: number; runId: number; endpoint: string; placeKind: string; placeId: number; cityId: number | null; attempts: number; period: string }

/**
 * Keeps the REGA rental indicators (rei.sakani.sa «المؤشر التفصيلي») in rega_*.
 *
 * A run is a queue of API calls in rega_sync_tasks, worked through a few per
 * minute under REGA's 100-per-hour-per-endpoint limit, so it survives restarts
 * and deploys and takes about a day for the whole kingdom:
 *   regions → cities per region → districts per city (+ outlines from NHC GIS)
 *   → per city and district: chart (12 months, every unit type), details
 *     (the run's month, with price bands) and brokers (the run's month).
 * A district is only asked for when its city had deals, and details/brokers only
 * when the 12-month series shows deals in the run's month — most of the
 * kingdom's small districts cost one call, not three.
 *
 * A monthly run starts by itself when REGA publishes a new month, or 30 days after
 * the last run; a super admin can start one from /admin (RegaAdminController).
 */
@Injectable()
export class RegaSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("RegaSync");
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private busy = false;
  private latestCheckedAt = 0;
  private latestKnown: string | null = null;

  constructor(@Inject(DRIZZLE) private readonly db: Drizzle, private readonly client: RegaClient) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.first = setTimeout(() => void this.tick(), BOOT_DELAY_MS);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onModuleDestroy() {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy || this.client.config().syncDisabled) return;
    this.busy = true;
    try {
      let run = await this.activeRun();
      if (!run) {
        await this.maybeStartMonthly().catch((e) => this.logger.warn(`schedule: ${e?.message || e}`));
        run = await this.activeRun();
      }
      if (run) await this.work(run.id, run.period);
    } catch (err: any) {
      this.logger.warn(`tick: ${err?.message || err}`);
    } finally {
      this.busy = false;
    }
  }

  async activeRun(): Promise<{ id: number; period: string } | null> {
    const r = rowsOf(await this.db.execute(sql`
      select id, period::text as period from rega_sync_runs where status = 'running' order by id limit 1`))[0];
    return r ? { id: Number(r.id), period: r.period } : null;
  }

  /** The newest month REGA has published (cached for 12h). */
  async latest(force = false): Promise<string | null> {
    if (!force && this.latestKnown && Date.now() - this.latestCheckedAt < LATEST_EVERY_MS) return this.latestKnown;
    if (!(await this.client.canCall("latest"))) return this.latestKnown;
    this.latestCheckedAt = Date.now();
    this.latestKnown = latestPeriod(await this.client.latest()) ?? this.latestKnown;
    return this.latestKnown;
  }

  private async maybeStartMonthly() {
    const last = rowsOf(await this.db.execute(sql`
      select period::text as period, started_at as "startedAt" from rega_sync_runs
      where status in ('done', 'running') order by id desc limit 1`))[0];
    const stale = !last || Date.now() - new Date(last.startedAt).getTime() > RUN_EVERY_DAYS * 86400_000;
    const newest = await this.latest();
    if (!newest) return;
    if (stale || newest > last.period) await this.startRun("monthly", null, newest);
  }

  /** Start a run (or return the one already running). Period: the newest month REGA has, unless given. */
  async startRun(kind: "monthly" | "manual", userId: number | null, period?: string | null) {
    const running = await this.activeRun();
    if (running) return { started: false, runId: running.id, period: running.period, reason: "already running" };
    const p = period ?? (await this.latest(true));
    if (!p) throw new RegaError("REGA did not say which month is the newest");
    const r = rowsOf(await this.db.execute(sql`
      insert into rega_sync_runs (kind, period, triggered_by) values (${kind}, ${p}::date, ${userId}) returning id`))[0];
    const runId = Number(r.id);
    await this.enqueue(runId, [{ endpoint: "regions", placeKind: "country", placeId: 0, cityId: null }]);
    this.logger.log(`run ${runId} (${kind}) started for ${p}`);
    return { started: true, runId, period: p };
  }

  async cancel(runId?: number) {
    const r = rowsOf(await this.db.execute(sql`
      update rega_sync_runs set status = 'cancelled', finished_at = now()
      where status = 'running' ${runId ? sql`and id = ${runId}` : sql``} returning id`));
    return { cancelled: r.map((x: any) => Number(x.id)) };
  }

  private async enqueue(runId: number, tasks: { endpoint: string; placeKind: string; placeId: number; cityId: number | null }[]) {
    if (!tasks.length) return;
    for (let i = 0; i < tasks.length; i += 500) {
      const values = tasks.slice(i, i + 500).map((t) => sql`(${runId}, ${t.endpoint}, ${t.placeKind}, ${t.placeId}, ${t.cityId})`);
      await this.db.execute(sql`
        insert into rega_sync_tasks (run_id, endpoint, place_kind, place_id, city_id) values ${sql.join(values, sql`, `)}
        on conflict do nothing`);
    }
  }

  /** One tick of a run: a few tasks per endpoint, each endpoint only while its quota allows. */
  async work(runId: number, period: string) {
    for (const ep of ENDPOINTS) {
      if (!(await this.client.canCall(ep === "outline" ? "token" : (ep as RegaEndpoint)))) continue;
      const tasks = await this.claim(runId, ep, PER_TICK[ep] ?? 1, period);
      for (let i = 0; i < tasks.length; i++) {
        if (await this.runTask(tasks[i])) {
          // Quota spent — hand the rest of this tick's claims back to the queue.
          const rest = tasks.slice(i + 1).map((t) => t.id);
          if (rest.length) await this.db.execute(sql`update rega_sync_tasks set status = 'pending' where id in (${sql.join(rest.map((id) => sql`${id}`), sql`, `)})`);
          break;
        }
      }
    }
    await this.refreshRun(runId);
  }

  /**
   * Claim up to n pending tasks of an endpoint. District tasks wait for their
   * city's series, and details/brokers wait for the place's own series, so the
   * skip rules in runTask have what they need.
   */
  private async claim(runId: number, endpoint: string, n: number, period: string): Promise<Task[]> {
    const dependsOnSeries = endpoint === "details" || endpoint === "brokers";
    const rows = rowsOf(await this.db.execute(sql`
      update rega_sync_tasks set status = 'working', done_at = now()
      where id in (
        select t.id from rega_sync_tasks t
        where t.run_id = ${runId} and t.endpoint = ${endpoint}
          and (t.status = 'pending' or (t.status = 'working' and t.done_at < now() - ${STALE_WORKING}::interval))
          ${endpoint === "chart" ? sql`and (t.place_kind <> 'district' or exists (
              select 1 from rega_sync_tasks c where c.run_id = t.run_id and c.endpoint = 'chart'
                and c.place_kind = 'city' and c.place_id = t.city_id and c.status in ('done', 'skipped', 'error')))` : sql``}
          ${dependsOnSeries ? sql`and exists (
              select 1 from rega_sync_tasks c where c.run_id = t.run_id and c.endpoint = 'chart'
                and c.place_kind = t.place_kind and c.place_id = t.place_id and c.status in ('done', 'skipped', 'error'))` : sql``}
        order by t.id limit ${n}
        for update skip locked)
      returning id, run_id as "runId", endpoint, place_kind as "placeKind", place_id as "placeId", city_id as "cityId", attempts`));
    return rows.map((r: any) => ({ ...r, id: Number(r.id), runId: Number(r.runId), placeId: Number(r.placeId), cityId: r.cityId == null ? null : Number(r.cityId), period }));
  }

  /** Do one task. Returns true when the endpoint's quota ran out (stop this endpoint for the tick). */
  private async runTask(t: Task): Promise<boolean> {
    try {
      const result = await this.handle(t);
      await this.db.execute(sql`
        update rega_sync_tasks set status = ${result.skipped ? "skipped" : "done"}, done_at = now(), last_error = null
        where id = ${t.id}`);
      if (result.rows) await this.db.execute(sql`update rega_sync_runs set rows_written = rows_written + ${result.rows} where id = ${t.runId}`);
      return false;
    } catch (err: any) {
      const msg = String(err?.message || err).slice(0, 500);
      if (err instanceof RegaError && err.status === 429) {
        // Not the task's fault: back to the queue, untouched.
        await this.db.execute(sql`update rega_sync_tasks set status = 'pending', last_error = ${msg} where id = ${t.id}`);
        return true;
      }
      const failed = t.attempts + 1 >= MAX_ATTEMPTS;
      await this.db.execute(sql`
        update rega_sync_tasks set status = ${failed ? "error" : "pending"}, attempts = attempts + 1, last_error = ${msg}
        where id = ${t.id}`);
      await this.db.execute(sql`update rega_sync_runs set last_error = ${`${t.endpoint} ${t.placeKind} ${t.placeId}: ${msg}`} where id = ${t.runId}`);
      this.logger.warn(`run ${t.runId} ${t.endpoint} ${t.placeKind} ${t.placeId}: ${msg}`);
      return false;
    }
  }

  private async handle(t: Task): Promise<{ rows?: number; skipped?: boolean }> {
    const cityId = t.placeKind === "city" ? t.placeId : t.cityId!;
    const districtId = t.placeKind === "district" ? t.placeId : 0;
    switch (t.endpoint) {
      case "regions": {
        const regions = fromRegions(await this.client.regions());
        await this.upsertPlaces(regions);
        await this.enqueue(t.runId, regions.map((r) => ({ endpoint: "cities", placeKind: "region", placeId: r.id, cityId: null })));
        return { rows: regions.length };
      }
      case "cities": {
        const cities = fromCities(await this.client.cities(t.placeId), t.placeId);
        await this.upsertPlaces(cities);
        await this.enqueue(t.runId, cities.flatMap((c) =>
          ["districts", "chart", "details", "brokers"].map((endpoint) => ({ endpoint, placeKind: "city", placeId: c.id, cityId: c.id }))));
        return { rows: cities.length };
      }
      case "districts": {
        const regionId = rowsOf(await this.db.execute(sql`select region_id as r from rega_places where kind = 'city' and id = ${t.placeId}`))[0]?.r ?? null;
        const districts = fromDistricts(await this.client.districts(t.placeId), regionId == null ? null : Number(regionId), t.placeId);
        await this.upsertPlaces(districts);
        await this.enqueue(t.runId, [
          ...(districts.length ? [{ endpoint: "outline", placeKind: "city", placeId: t.placeId, cityId: t.placeId }] : []),
          ...districts.flatMap((d) => ["chart", "details", "brokers"].map((endpoint) => ({ endpoint, placeKind: "district", placeId: d.id, cityId: t.placeId }))),
        ]);
        return { rows: districts.length };
      }
      case "outline": {
        const fresh = rowsOf(await this.db.execute(sql`
          select count(*) filter (where outline_at is null or outline_at < now() - ${OUTLINE_MAX_AGE}::interval)::int as stale
          from rega_places where kind = 'district' and city_id = ${t.placeId}`))[0];
        if (!Number(fresh?.stale)) return { skipped: true };
        const shapes = fromOutlines(await this.client.outlines(t.placeId));
        let n = 0;
        for (const [id, s] of shapes) {
          const r = rowsOf(await this.db.execute(sql`
            update rega_places set outline = ${JSON.stringify(s.rings)}::jsonb, lat = ${s.lat}, lng = ${s.lng}, outline_at = now(), updated_at = now()
            where kind = 'district' and id = ${id} returning id`));
          n += r.length;
        }
        return { rows: n };
      }
      case "chart": {
        if (t.placeKind === "district" && !(await this.hadDeals("city", cityId, addPeriod(t.period, -(SERIES_MONTHS - 1)), t.period))) return { skipped: true };
        const rows = fromChart(await this.client.chart(cityId, districtId, addPeriod(t.period, -(SERIES_MONTHS - 1)), t.period));
        return { rows: await this.upsertIndicators(t.placeKind, t.placeId, cityId, rows, "chart") };
      }
      case "details": {
        if (!(await this.hadDeals(t.placeKind, t.placeId, t.period, t.period))) return { skipped: true };
        const rows = fromDetails(await this.client.details(cityId, districtId, t.period), t.period);
        return { rows: await this.upsertIndicators(t.placeKind, t.placeId, cityId, rows, "details") };
      }
      case "brokers": {
        if (!(await this.hadDeals(t.placeKind, t.placeId, t.period, t.period))) return { skipped: true };
        const body = await this.client.brokers(cityId, districtId, t.period);
        const total = Math.max(0, Math.round(Number(body?.total) || 0));
        await this.db.execute(sql`
          insert into rega_brokers (period, place_kind, place_id, total) values (${t.period}::date, ${t.placeKind}, ${t.placeId}, ${total})
          on conflict (period, place_kind, place_id) do update set total = excluded.total, fetched_at = now()`);
        return { rows: 1 };
      }
    }
    throw new Error(`unknown endpoint ${t.endpoint}`);
  }

  private async hadDeals(kind: string, id: number, from: string, to: string): Promise<boolean> {
    const r = rowsOf(await this.db.execute(sql`
      select 1 from rega_indicators where place_kind = ${kind} and place_id = ${id}
        and period between ${from}::date and ${to}::date and deals > 0 limit 1`));
    return r.length > 0;
  }

  async upsertPlaces(rows: PlaceRow[]) {
    for (let i = 0; i < rows.length; i += 300) {
      const values = rows.slice(i, i + 300).map((p) => sql`(${p.kind}, ${p.id}, ${p.regionId}, ${p.cityId}, ${p.code}, ${p.nameAr}, ${p.nameEn}, ${p.lat}, ${p.lng})`);
      await this.db.execute(sql`
        insert into rega_places (kind, id, region_id, city_id, code, name_ar, name_en, lat, lng) values ${sql.join(values, sql`, `)}
        on conflict (kind, id) do update set region_id = coalesce(excluded.region_id, rega_places.region_id),
          city_id = coalesce(excluded.city_id, rega_places.city_id), code = excluded.code,
          name_ar = excluded.name_ar, name_en = excluded.name_en,
          lat = coalesce(excluded.lat, rega_places.lat), lng = coalesce(excluded.lng, rega_places.lng),
          active = true, updated_at = now()`);
    }
  }

  async upsertIndicators(kind: string, placeId: number, cityId: number, rows: IndicatorRow[], source: "chart" | "details"): Promise<number> {
    if (!rows.length) return 0;
    const byKey = new Map(rows.map((r) => [`${r.period}|${r.unitType}`, r]));
    const values = [...byKey.values()].map((r) => sql`(
      ${r.period}::date, ${kind}, ${placeId}, ${cityId}, ${r.unitType}, ${r.usage}, ${r.deals}, ${r.units}, ${r.totalRent}, ${r.avgRent},
      ${r.bands ? JSON.stringify(r.bands) : null}::jsonb, ${r.changePercent}, ${source})`);
    await this.db.execute(sql`
      insert into rega_indicators (period, place_kind, place_id, city_id, unit_type, usage, deals, units, total_rent, avg_rent, bands, change_percent, source)
      values ${sql.join(values, sql`, `)}
      on conflict (period, place_kind, place_id, unit_type) do update set
        city_id = excluded.city_id, usage = coalesce(excluded.usage, rega_indicators.usage),
        deals = excluded.deals, units = excluded.units, total_rent = excluded.total_rent, avg_rent = excluded.avg_rent,
        bands = coalesce(excluded.bands, rega_indicators.bands),
        change_percent = coalesce(excluded.change_percent, rega_indicators.change_percent),
        source = case when excluded.source = 'details' or rega_indicators.source = 'details' then 'details' else 'chart' end,
        fetched_at = now()`);
    return byKey.size;
  }

  private async refreshRun(runId: number) {
    await this.db.execute(sql`
      update rega_sync_runs r set
        total = s.total, done = s.done, failed = s.failed,
        status = case when r.status = 'running' and s.open = 0 then 'done' else r.status end,
        finished_at = case when r.status = 'running' and s.open = 0 then now() else r.finished_at end
      from (select count(*)::int as total,
                   count(*) filter (where status in ('done', 'skipped'))::int as done,
                   count(*) filter (where status = 'error')::int as failed,
                   count(*) filter (where status in ('pending', 'working'))::int as open
            from rega_sync_tasks where run_id = ${runId}) s
      where r.id = ${runId}`);
  }
}
