import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { RerClientService } from "./rer.client.service";
import { toRerRow, type RerRow } from "./rer.map";

const TICK_MS = 2 * 60_000;
const BOOT_DELAY_MS = 45_000;
/** The recent window is pulled again this often (RER files some transfers days late). */
const RECENT_EVERY_MS = 12 * 3600_000;
const RECENT_DAYS = 10;
/** Months one backfill step pulls (a Riyadh month is a handful of pages on the test gateway, a few hundred on production). */
const BACKFILL_STEP_MONTHS = 2;
/** A region marked running longer than this is treated as crashed and may be claimed again. */
const STALE_RUN = "45 minutes";
const ERROR_BACKOFF_MS = 15 * 60_000;

export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};
export const addMonths = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return ymd(d);
};

/** Riyadh's calendar day (UTC+3, no DST). */
export const riyadhToday = (now = new Date()) => ymd(new Date(now.getTime() + 3 * 3600_000));

/**
 * What one tick should pull for a region, or null when it is up to date:
 *  1. the last RECENT_DAYS again every 12h (late filings, today's new ones);
 *  2. otherwise BACKFILL_STEP_MONTHS more of backfill, walking back from the
 *     oldest day already pulled until the start of the backfill window.
 * Pure, so the schedule is tested without a database or RER.
 */
export function nextWindow(
  s: { syncedFrom: string | null; syncedTo: string | null; recentAt: Date | null; lastRunAt: Date | null; lastStatus: string | null },
  today: string,
  backfillMonths: number,
  now = new Date(),
): { from: string; to: string; kind: "recent" | "backfill" } | null {
  // After a failure, wait before asking RER again (a dead token must not be retried every tick).
  if (s.lastStatus === "error" && s.lastRunAt && now.getTime() - s.lastRunAt.getTime() < ERROR_BACKOFF_MS) return null;
  const recentFrom = addDays(today, -RECENT_DAYS);
  const recentDue = !s.syncedTo || !s.syncedFrom || s.syncedTo < today || !s.recentAt || now.getTime() - s.recentAt.getTime() >= RECENT_EVERY_MS;
  if (recentDue) {
    // A long outage: start from the last day pulled, not just the last RECENT_DAYS.
    return { from: s.syncedTo && s.syncedTo < recentFrom ? addDays(s.syncedTo, -1) : recentFrom, to: today, kind: "recent" };
  }
  const target = addMonths(today.slice(0, 8) + "01", -backfillMonths);
  if (s.syncedFrom! > target) {
    const monthBack = addMonths(s.syncedFrom!, -BACKFILL_STEP_MONTHS);
    return { from: monthBack < target ? target : monthBack, to: addDays(s.syncedFrom!, -1), kind: "backfill" };
  }
  return null;
}

/**
 * Keeps rer_transactions filled from RER. In-process, a 2-minute tick (the
 * same plain-timer approach as the news and Ejar jobs); each tick does at most
 * one window per region, so the first backfill spreads over a few ticks.
 * Every instance ticks; a region is claimed with a conditional UPDATE, so two
 * instances never pull the same region at once.
 */
@Injectable()
export class RerSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("RerSync");
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly client: RerClientService,
  ) {}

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
    const c = this.client.config();
    if (c.syncDisabled || !this.client.configured() || this.busy) return;
    this.busy = true;
    try {
      for (const region of c.regions) {
        try {
          await this.syncRegionStep(region, c.backfillMonths);
        } catch (err: any) {
          this.logger.warn(`region ${region}: ${err?.message || err}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async state(region: string) {
    await this.db.execute(sql`insert into rer_sync_state (region_code) values (${region}) on conflict do nothing`);
    const r: any = await this.db.execute(sql`
      select synced_from::text as "syncedFrom", synced_to::text as "syncedTo", recent_at as "recentAt",
        last_run_at as "lastRunAt", last_status as "lastStatus"
      from rer_sync_state where region_code = ${region}`);
    const row = (r.rows ?? r)[0] ?? {};
    return {
      syncedFrom: row.syncedFrom ?? null, syncedTo: row.syncedTo ?? null, lastStatus: row.lastStatus ?? null,
      recentAt: row.recentAt ? new Date(row.recentAt) : null, lastRunAt: row.lastRunAt ? new Date(row.lastRunAt) : null,
    };
  }

  /** Pull the region's next window (if any). Returns what was done, for the admin trigger. */
  async syncRegionStep(region: string, backfillMonths: number, forced?: { from: string; to: string }) {
    const s = await this.state(region);
    const today = riyadhToday();
    const w = forced ? { ...forced, kind: "manual" as const } : nextWindow(s, today, backfillMonths);
    if (!w) return null;
    const claim: any = await this.db.execute(sql`
      update rer_sync_state set last_status = 'running', last_run_at = now(), updated_at = now()
      where region_code = ${region}
        and (last_status is distinct from 'running' or last_run_at < now() - ${STALE_RUN}::interval)
      returning region_code`);
    if (!(claim.rows ?? claim).length) return null;
    let rows = 0, calls = 0;
    try {
      const res = await this.pullWindow(region, w.from, w.to);
      rows = res.rows; calls = res.calls;
      // The pulled range only grows: recent moves synced_to, backfill moves synced_from.
      await this.db.execute(sql`
        update rer_sync_state set
          synced_from = least(coalesce(synced_from, ${w.from}::date), ${w.from}::date),
          synced_to   = greatest(coalesce(synced_to, ${w.to}::date), ${w.to}::date),
          last_status = 'ok', last_error = null, last_rows = ${rows}, last_calls = ${calls},
          recent_at = ${w.kind === "recent" ? sql`now()` : sql`recent_at`}, updated_at = now()
        where region_code = ${region}`);
      this.logger.log(`region ${region} ${w.kind} ${w.from}..${w.to}: ${rows} transfers, ${calls} calls`);
      return { region, ...w, rows, calls };
    } catch (err: any) {
      await this.db.execute(sql`
        update rer_sync_state set last_status = 'error', last_error = ${String(err?.message || err).slice(0, 500)},
          last_rows = ${rows}, last_calls = ${calls}, updated_at = now()
        where region_code = ${region}`);
      throw err;
    }
  }

  /** Every page of one window, written page by page. */
  async pullWindow(region: string, from: string, to: string): Promise<{ rows: number; calls: number }> {
    let page = 1, totalPages = 1, rows = 0, calls = 0;
    do {
      const res = await this.client.transactions(region, from, to, page);
      calls++;
      totalPages = res.totalPages;
      const mapped = res.data.map((t) => toRerRow(t, region)).filter((r): r is RerRow => !!r);
      rows += await this.upsert(mapped);
      page++;
    } while (page <= totalPages && page <= 5000);
    return { rows, calls };
  }

  async upsert(rows: RerRow[]): Promise<number> {
    if (!rows.length) return 0;
    // One transfer can appear twice in a page boundary shift — keep the last copy per key.
    const byKey = new Map(rows.map((r) => [r.txKey, r]));
    const values = [...byKey.values()].map((r) => sql`(
      ${r.txKey}, ${r.regionCode}, ${r.cityCode}, ${r.cityAr}, ${r.cityEn}, ${r.districtCode}, ${r.districtAr}, ${r.districtEn},
      ${r.txDate}::date, ${r.txAt}::timestamp, ${r.amount}, ${r.transferType}, ${r.realEstateNumber}, ${r.area},
      ${r.reType}, ${r.reTypeAr}, ${r.reTypeEn}, ${r.reUsage}, ${r.reUsageAr}, ${r.reUsageEn}, ${r.floors}, ${r.transactionsOnRe},
      ${r.planNumber}, ${r.parcelNumber}, ${r.blockNumber}, ${r.lat}, ${r.lng}, ${r.polygon ? JSON.stringify(r.polygon) : null}::jsonb)`);
    await this.db.execute(sql`
      insert into rer_transactions (
        tx_key, region_code, city_code, city_ar, city_en, district_code, district_ar, district_en,
        tx_date, tx_at, amount, transfer_type, real_estate_number, area,
        re_type, re_type_ar, re_type_en, re_usage, re_usage_ar, re_usage_en, floors, transactions_on_re,
        plan_number, parcel_number, block_number, lat, lng, polygon)
      values ${sql.join(values, sql`, `)}
      on conflict (tx_key) do update set
        city_code = excluded.city_code, city_ar = excluded.city_ar, city_en = excluded.city_en,
        district_code = excluded.district_code, district_ar = excluded.district_ar, district_en = excluded.district_en,
        area = excluded.area, re_type = coalesce(excluded.re_type, rer_transactions.re_type),
        re_type_ar = coalesce(excluded.re_type_ar, rer_transactions.re_type_ar), re_type_en = coalesce(excluded.re_type_en, rer_transactions.re_type_en),
        re_usage = coalesce(excluded.re_usage, rer_transactions.re_usage),
        re_usage_ar = coalesce(excluded.re_usage_ar, rer_transactions.re_usage_ar), re_usage_en = coalesce(excluded.re_usage_en, rer_transactions.re_usage_en),
        floors = coalesce(excluded.floors, rer_transactions.floors), transactions_on_re = coalesce(excluded.transactions_on_re, rer_transactions.transactions_on_re),
        plan_number = coalesce(excluded.plan_number, rer_transactions.plan_number),
        parcel_number = coalesce(excluded.parcel_number, rer_transactions.parcel_number),
        block_number = coalesce(excluded.block_number, rer_transactions.block_number),
        lat = coalesce(excluded.lat, rer_transactions.lat), lng = coalesce(excluded.lng, rer_transactions.lng),
        polygon = coalesce(excluded.polygon, rer_transactions.polygon), fetched_at = now()`);
    return byKey.size;
  }
}
