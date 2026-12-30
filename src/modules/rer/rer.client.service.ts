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

  /**
   * GET a gateway path and return RER's answer whatever its status, so a caller can tell
   * "no such record" (a 400) from a failure. `label` is what errors and logs name — never the
   * query, which can hold a person's ID.
   */
  private async getJson(path: string, qs: URLSearchParams, label: string, opts: { timeoutMs: number; retries: number }): Promise<{ status: number; body: any }> {
    const c = this.config();
    if (!rerConfigured(c)) throw new RerError("RER is not configured (RER_CLIENT_ID / RER_CLIENT_SECRET)");
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const token = await this.accessToken(c);
        const res = await fetch(`${c.baseUrl}/gateway/external/${path}?${qs}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
        if (res.status === 401 && !refreshed) {
          refreshed = true;
          this.token = null;
          continue;
        }
        if ((res.status === 408 || res.status >= 500) && attempt < opts.retries) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        return { status: res.status, body: await res.json().catch(() => null) };
      } catch (err: any) {
        if (err instanceof RerError) throw err;
        if (attempt < opts.retries) {
          this.logger.warn(`RER ${label}: ${err?.message || err} — retrying`);
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        throw new RerError(`RER ${label}: ${err?.message || err}`);
      }
    }
  }

  /** One page of transfers for a region and date window (inclusive, YYYY-MM-DD). */
  async transactions(region: string, from: string, to: string, page: number): Promise<RerPage> {
    const { txPath } = this.config();
    const qs = new URLSearchParams({ FromDate: from, ToDate: to, Region: region, Page: String(page) });
    const { status, body } = await this.getJson(`transactions/v1.0/${txPath}`, qs, `${txPath} ${region} p${page}`, { timeoutMs: TIMEOUT_MS, retries: RETRIES });
    if (status < 200 || status >= 300) throw new RerError(`RER ${txPath}: HTTP ${status} ${body?.message ?? body?.error ?? ""}`.trim(), status);
    return {
      data: Array.isArray(body?.data) ? body.data : [],
      page: Number(body?.page) || page,
      pageSize: Number(body?.pageSize) || 0,
      totalPages: Number(body?.totalPages ?? body?.totalPage) || 0,
    };
  }

  /** A Verification service GET ("title/verify-title", "validate-title", "title/search/basic"). A person is waiting: one retry, short timeout. */
  verification(path: string, params: Record<string, string>): Promise<{ status: number; body: any }> {
    return this.getJson(`Verification/v1.0/${path}`, new URLSearchParams(params), path, { timeoutMs: 25_000, retries: 1 });
  }
}
