import { RER_REGION_CODES } from "./rer.map";

/**
 * RER (السجل العقاري) settings, read from the environment each time so a Coolify
 * env change + restart is all it takes.
 *
 *   RER_CLIENT_ID / RER_CLIENT_SECRET   OAuth2 client credentials from RER (never committed)
 *   RER_BASE_URL         default https://tgw.rer.sa (RER's TEST gateway — it only answers
 *                        from our whitelisted server IP); production is https://api.rer.sa
 *   RER_TX_PATH          which transactions service to pull: "transactions" (all information,
 *                        default — needs the Premium package) or "transactions/spatial" (Geo-Basic)
 *   RER_SYNC_REGIONS     comma list of region codes to keep in sync (default: all 13)
 *   RER_BACKFILL_MONTHS  how far back the first sync of a region goes (default 36)
 *   RER_SYNC_DISABLED=1  stop the background sync (the map keeps showing what is stored)
 */
export interface RerConfig {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  txPath: string;
  regions: string[];
  backfillMonths: number;
  syncDisabled: boolean;
}

export function readRerConfig(env: NodeJS.ProcessEnv = process.env): RerConfig {
  const regions = String(env.RER_SYNC_REGIONS ?? "")
    .split(",")
    .map((s) => s.trim().padStart(3, "0"))
    .filter((c) => RER_REGION_CODES.includes(c));
  const months = Number(env.RER_BACKFILL_MONTHS);
  const txPath = String(env.RER_TX_PATH ?? "").replace(/^\/+|\/+$/g, "");
  return {
    clientId: String(env.RER_CLIENT_ID ?? "").trim(),
    clientSecret: String(env.RER_CLIENT_SECRET ?? "").trim(),
    baseUrl: String(env.RER_BASE_URL ?? "https://tgw.rer.sa").trim().replace(/\/+$/, ""),
    txPath: ["transactions", "transactions/spatial"].includes(txPath) ? txPath : "transactions",
    regions: regions.length ? regions : [...RER_REGION_CODES],
    backfillMonths: Number.isFinite(months) && months >= 1 && months <= 60 ? Math.floor(months) : 36,
    syncDisabled: env.RER_SYNC_DISABLED === "1" || env.RER_SYNC_DISABLED === "true",
  };
}

export function rerConfigured(c: RerConfig = readRerConfig()): boolean {
  return !!(c.clientId && c.clientSecret);
}
