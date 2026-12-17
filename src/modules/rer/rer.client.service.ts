import { Injectable, Logger } from "@nestjs/common";
import { readRerConfig, rerConfigured, type RerConfig } from "./rer.config";
import type { RerTransaction } from "./rer.map";

export class RerError extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
  }
}

export interface RerPage {
  data: RerTransaction[];
  page: number;
  pageSize: number;
  totalPages: number;
}

const TIMEOUT_MS = 60_000;
const RETRIES = 2;

/**
 * The only code that talks to RER. OAuth2 client-credentials token (JSON body,
 * cached until a minute before it expires), then GETs on the transactions
 * service. 408/5xx/network errors are retried; a 401 refreshes the token once.
 */
@Injectable()
export class RerClientService {
  private readonly logger = new Logger("RerClient");
  private token: { value: string; until: number; key: string } | null = null;

  config(): RerConfig {
    return readRerConfig();
  }

  configured(): boolean {
    return rerConfigured(this.config());
  }

  private async accessToken(c: RerConfig, force = false): Promise<string> {
    const key = `${c.baseUrl}|${c.clientId}`;
    if (!force && this.token && this.token.key === key && Date.now() < this.token.until) return this.token.value;
    const res = await fetch(`${c.baseUrl}/gateway/internal/Auth/OAuth2/getAccessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: any = await res.json().catch(() => null);
    if (!res.ok || !body?.access_token) {
      throw new RerError(`RER token: HTTP ${res.status} ${body?.error ?? ""} ${body?.error_description ?? ""}`.trim(), res.status);
    }
    const ttl = Math.max(60, Number(body.expires_in) || 3600);
    this.token = { value: String(body.access_token), until: Date.now() + (ttl - 60) * 1000, key };
    return this.token.value;
  }

  /** One page of transfers for a region and date window (inclusive, YYYY-MM-DD). */
  async transactions(region: string, from: string, to: string, page: number): Promise<RerPage> {
    const c = this.config();
    if (!rerConfigured(c)) throw new RerError("RER is not configured (RER_CLIENT_ID / RER_CLIENT_SECRET)");
    const qs = new URLSearchParams({ FromDate: from, ToDate: to, Region: region, Page: String(page) });
    const url = `${c.baseUrl}/gateway/external/transactions/v1.0/${c.txPath}?${qs}`;
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const token = await this.accessToken(c);
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status === 401 && !refreshed) {
          refreshed = true;
          this.token = null;
          continue;
        }
        if ((res.status === 408 || res.status >= 500) && attempt < RETRIES) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        const body: any = await res.json().catch(() => null);
        if (!res.ok) throw new RerError(`RER ${c.txPath}: HTTP ${res.status} ${body?.message ?? body?.error ?? ""}`.trim(), res.status);
        return {
          data: Array.isArray(body?.data) ? body.data : [],
          page: Number(body?.page) || page,
          pageSize: Number(body?.pageSize) || 0,
          totalPages: Number(body?.totalPages ?? body?.totalPage) || 0,
        };
      } catch (err: any) {
        if (err instanceof RerError) throw err;
        if (attempt < RETRIES) {
          this.logger.warn(`RER ${region} p${page}: ${err?.message || err} — retrying`);
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        throw new RerError(`RER ${c.txPath}: ${err?.message || err}`);
      }
    }
  }
}
