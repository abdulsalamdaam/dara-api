import { Inject, Injectable, Optional } from "@nestjs/common";
import { FV2_POOL, type Fv2Pool } from "../db";
import { sqlOf } from "../hooks/sql";
import { LEGACY_ACCOUNTING, type LegacyAccounting } from "../reports/reconciliation.service";
import { ControlChecksService } from "../controls.service";
import { AssetsService } from "../assets/assets.service";
import { JournalQueryService } from "../journal-query.service";
import { assertScopeAllowsCommission } from "../commission";
import { reqId } from "../reports/common";
import { landlordsOverview } from "./landlords-overview";
import { landlordPage } from "./landlord-page";
import { monthClose, parseMonth } from "./month-close";
import { documentView } from "./document-view";
import { banksOverview } from "./banks-overview";

/**
 * Accountant phase 2/3 screens (report 30 Nov 2026, screens 02, 03, 06, 07): read-only aggregations over the
 * services that already own the numbers. No posting, no new close logic (see each module's header).
 */
@Injectable()
export class Fv2ScreensService {
  constructor(
    @Inject(FV2_POOL) private readonly pool: Fv2Pool,
    private readonly controls: ControlChecksService,
    private readonly journal: JournalQueryService,
    @Optional() private readonly assets?: AssetsService,
    @Optional() @Inject(LEGACY_ACCOUNTING) private readonly legacy?: LegacyAccounting,
  ) {}

  private q() { return sqlOf(this.pool as any); }
  private dues() {
    const l = this.legacy;
    return async (scope: number): Promise<any> => (l ? l(scope) : { landlordStatement: [], landlordDues: [] });
  }

  /** Screens 02/03 are for the Offices / Companies plans (landlords, trust, commission): عقاري gets 403 PLAN_UPGRADE_REQUIRED. */
  async landlords(scope: number) {
    await assertScopeAllowsCommission(this.q(), scope);
    return landlordsOverview(this.q(), this.pool, scope, this.dues());
  }

  async landlord(scope: number, ownerId: unknown) {
    await assertScopeAllowsCommission(this.q(), scope);
    return landlordPage(this.q(), this.pool, scope, reqId(ownerId, "ownerId"), this.dues());
  }

  async monthClose(scope: number, period: unknown) {
    const span = parseMonth(period);
    return monthClose(this.q(), scope, span.month, {
      evaluate: (s, asOf) => this.controls.evaluate(s, asOf),
      depreciationPreview: this.assets ? async (s, month) => {
        try {
          const p: any = await this.assets!.preview(s, { month });
          return { count: Number(p.count ?? 0), depreciationTotal: String(p.depreciationTotal ?? "0.00") };
        } catch { return null; }
      } : undefined,
    });
  }

  /** Screen 05: both plans. */
  async banks(scope: number) {
    return banksOverview(this.q(), this.pool, scope);
  }

  async document(scope: number, query: any) {
    return documentView(this.q(), scope, query ?? {}, (id) => this.journal.get(scope, id));
  }
}
