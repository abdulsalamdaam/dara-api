import { Inject, Injectable, Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { quotaOf, regaDate } from "./rega.parse";

/**
 * The only code that talks to REGA's public rental-indicator API (the one behind
 * rei.sakani.sa «المؤشر التفصيلي») and to NHC's GIS for district outlines.
 *
 * REGA allows 100 calls per hour per endpoint per IP and answers 429 past that.
 * Every call records the rate-limit headers in rega_quota, and canCall() refuses
 * an endpoint that is spent until its window resets — so the sync never hammers.
 * Staging and production run on the same server IP and would share the quota.
 *
 *   REGA_BASE_URL        default https://rentalrei.rega.gov.sa/RegaIndicatorsAPIs/api/IndicatorEjar
 *   REGA_GIS_URL         default https://gis.nhc.sa/server/rest/services/geocode/GeocoderMapData/FeatureServer
 *   REGA_HOURLY_BUDGET   calls per endpoint per hour we allow ourselves (default 90, max 100)
 *   REGA_SYNC_DISABLED=1 stop the background sync (stored data stays on the map)
 */
export class RegaError extends Error {
  constructor(message: string, readonly status: number | null = null, readonly retryAt: Date | null = null) {
    super(message);
  }
}

export type RegaEndpoint = "regions" | "cities" | "districts" | "chart" | "details" | "brokers" | "latest" | "token" | "outline";

const PATH: Record<Exclude<RegaEndpoint, "outline">, string> = {
  regions: "GetAllRegions",
  cities: "GetCitisByRegionId",
  districts: "GetDistrictsByCityId",
  chart: "GetChartClassicIndicatorEjar",
  details: "GetDetailsV2",
  brokers: "brokersCount",
  latest: "GetLastContractDate",
  token: "GetToken",
};

const TIMEOUT_MS = 60_000;
const HOUR = 3600_000;

export function regaConfig(env: NodeJS.ProcessEnv = process.env) {
  const budget = Number(env.REGA_HOURLY_BUDGET);
  return {
    baseUrl: String(env.REGA_BASE_URL || "https://rentalrei.rega.gov.sa/RegaIndicatorsAPIs/api/IndicatorEjar").replace(/\/+$/, ""),
    gisUrl: String(env.REGA_GIS_URL || "https://gis.nhc.sa/server/rest/services/geocode/GeocoderMapData/FeatureServer").replace(/\/+$/, ""),
    hourlyBudget: Number.isFinite(budget) && budget >= 1 ? Math.min(100, Math.floor(budget)) : 90,
    syncDisabled: env.REGA_SYNC_DISABLED === "1" || env.REGA_SYNC_DISABLED === "true",
  };
}

@Injectable()
export class RegaClient {
  private readonly logger = new Logger("RegaClient");
  /** Our own count per endpoint in the current hour (REGA's header is the authority when present). */
  private used = new Map<string, { n: number; since: number }>();
  private gisToken: { value: string; until: number } | null = null;

  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}

  config() {
    return regaConfig();
  }

  /** May this endpoint be called now? Checks the stored quota and our own hourly budget. */
  async canCall(ep: RegaEndpoint): Promise<boolean> {
    if (ep === "outline") return true;
    const u = this.used.get(ep);
    if (u && Date.now() - u.since < HOUR && u.n >= this.config().hourlyBudget) return false;
    const r: any = await this.db.execute(sql`select remaining, reset_at as "resetAt" from rega_quota where endpoint = ${ep}`);
    const q = (r.rows ?? r)[0];
    if (!q) return true;
    const resetAt = q.resetAt ? new Date(q.resetAt).getTime() : 0;
    if (resetAt && resetAt <= Date.now()) return true;
    // Leave REGA's last few calls of the hour alone (someone browsing the site from this IP, a retry).
    return q.remaining == null || Number(q.remaining) > 100 - this.config().hourlyBudget;
  }

  private count(ep: string) {
    const u = this.used.get(ep);
    if (!u || Date.now() - u.since >= HOUR) this.used.set(ep, { n: 1, since: Date.now() });
    else u.n++;
  }

  private async saveQuota(ep: string, res: Response) {
    const q = quotaOf(res.headers);
    if (q.remaining == null && !q.resetAt) return;
    await this.db.execute(sql`
      insert into rega_quota (endpoint, remaining, reset_at, updated_at) values (${ep}, ${q.remaining}, ${q.resetAt}::timestamptz, now())
      on conflict (endpoint) do update set remaining = excluded.remaining, reset_at = excluded.reset_at, updated_at = now()`);
  }

  private async call(ep: Exclude<RegaEndpoint, "outline">, init: { query?: string; body?: unknown }): Promise<any> {
    const c = this.config();
    const url = `${c.baseUrl}/${PATH[ep]}${init.query ? `?${init.query}` : ""}`;
    const isPost = init.body !== undefined || ep === "token";
    this.count(ep);
    let res: Response;
    try {
      res = await fetch(url, {
        method: isPost ? "POST" : "GET",
        headers: { Accept: "application/json", ...(isPost ? { "Content-Type": "application/json" } : {}) },
        body: isPost ? JSON.stringify(init.body ?? {}) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err: any) {
      throw new RegaError(`REGA ${PATH[ep]}: ${err?.message || err}`);
    }
    await this.saveQuota(ep, res).catch(() => undefined);
    if (res.status === 429) {
      const q = quotaOf(res.headers);
      const at = q.resetAt ? new Date(q.resetAt) : new Date(Date.now() + HOUR);
      await this.db.execute(sql`
        insert into rega_quota (endpoint, remaining, reset_at, updated_at) values (${ep}, 0, ${at.toISOString()}::timestamptz, now())
        on conflict (endpoint) do update set remaining = 0, reset_at = excluded.reset_at, updated_at = now()`).catch(() => undefined);
      throw new RegaError(`REGA ${PATH[ep]}: quota spent until ${at.toISOString()}`, 429, at);
    }
    const text = await res.text();
    if (!res.ok) throw new RegaError(`REGA ${PATH[ep]}: HTTP ${res.status} ${text.slice(0, 200)}`, res.status);
    if (ep === "token") return text.trim(); // a bare token, not JSON
    try {
      return JSON.parse(text);
    } catch {
      throw new RegaError(`REGA ${PATH[ep]}: not JSON (${text.slice(0, 120)})`, res.status);
    }
  }

  latest() { return this.call("latest", {}); }
  regions() { return this.call("regions", {}); }
  cities(regionId: number) { return this.call("cities", { query: `regionId=${regionId}` }); }
  districts(cityId: number) { return this.call("districts", { query: `cityId=${cityId}` }); }

  /** 12 months ending at `to` for a city (districtId 0) or one district — every unit type. */
  chart(cityId: number, districtId: number, from: string, to: string) {
    return this.call("chart", {
      body: { trigger_Points: String(districtId), strt_date: regaDate(from), end_date: regaDate(to), cityId, RentalUnitUsage: 0, PeriodType: 1, totalRooms: 0 },
    });
  }

  /** One month for a city (districtId 0) or one district, with the price bands. */
  details(cityId: number, districtId: number, period: string) {
    return this.call("details", {
      body: { trigger_Points: String(districtId), strt_date: regaDate(period), end_date: regaDate(period), cityId, totalRooms: 0 },
    });
  }

  brokers(cityId: number, districtId: number, period: string) {
    return this.call("brokers", {
      body: { trigger_Points: String(districtId), strt_date: regaDate(period), end_date: regaDate(period), cityId, totalRooms: 0 },
    });
  }

  /** NHC GIS district outlines of one city (WGS84, simplified to ~30 m). */
  async outlines(cityId: number): Promise<any> {
    const c = this.config();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.gisToken || Date.now() > this.gisToken.until || attempt > 0) {
        const t = await this.call("token", {});
        this.gisToken = { value: String(t).replace(/"/g, ""), until: Date.now() + 30 * 60_000 };
      }
      const q = new URLSearchParams({
        f: "json", where: `LKCityID=${cityId}`, outFields: "LKDistrictID,LKCityID", returnGeometry: "true",
        outSR: "4326", maxAllowableOffset: "0.0003", geometryPrecision: "5", token: this.gisToken.value,
      });
      const res = await fetch(`${c.gisUrl}/3/query?${q}`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
      const body: any = await res.json().catch(() => null);
      if (res.ok && body && !body.error) return body;
      // 498/499: the token expired — get a new one once.
      if (body?.error?.code === 498 || body?.error?.code === 499) continue;
      throw new RegaError(`GIS districts of city ${cityId}: HTTP ${res.status} ${JSON.stringify(body?.error ?? "").slice(0, 200)}`, res.status);
    }
    throw new RegaError(`GIS districts of city ${cityId}: token refused`);
  }
}
