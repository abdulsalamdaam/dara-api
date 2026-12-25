import {
  BadRequestException, Body, Controller, Get, Inject, Module, NotFoundException, Param, Post, Query, UseGuards,
} from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { and, eq, sql } from "drizzle-orm";
import { propertiesTable, unitsTable, ownersTable, deedsTable, tenantsTable } from "@dara/database";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard, type AuthUser } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PermissionsGuard, RequireAnyPermission, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { listQuerySchema, wantsPagination } from "../../common/pagination";
import { EjarClientService, EjarConfigError } from "./ejar.client.service";
import { EjarLogService, type EjarLogFilter } from "./ejar.log.service";
import { EjarPolicyService } from "./ejar.policy.service";
import { computeEjarLocks, isLockEntity, type EjarLockEntity } from "./ejar.locks";
import { DrizzleEjarLookupStore } from "./ejar.lookup.store";
import { EJAR_LOOKUP_STORE, EJAR_POINTS, EjarLookupService } from "./ejar.lookup.service";
import { EjarPoints } from "../campaign/ejar-points";
import { EJAR_IMPORT_RUNNER, EjarImportRunner, EjarImportService } from "./ejar.import.service";
import { AdminEjarUsageController } from "./ejar.admin-usage.controller";

/**
 * Ejar integration — the credential-holding backend. Everything is READ-ONLY
 * against Ejar (we pull, never push).
 *
 * Ejar Import v2: a contract is fetched with exactly two Balady calls
 * (Invoices, then Details) by `POST /ejar/lookup`, under the lookup budget,
 * and saved. `POST /ejar/import` builds the local record from that saved
 * lookup plus what the user completed, and never calls Ejar. The old six-call
 * routes (`/contracts`, `/preview`, `/call`, `/logs/:id/replay`) are gone: no
 * route can reach Ejar outside the budget.
 */
@ApiTags("ejar")
@ApiBearerAuth("user-jwt")
@Controller("ejar")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EjarController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly client: EjarClientService,
    private readonly logs: EjarLogService,
    private readonly policy: EjarPolicyService,
    private readonly lookups: EjarLookupService,
    private readonly importer: EjarImportService,
  ) {}

  /**
   * Whether the account can look a contract up now and how many attempts it
   * has available: `{ enabled, available, remaining, partyCheck }`. The allowance and
   * what was used are never sent to a customer — the admin console has them.
   */
  @Get("budget")
  @RequirePermissions(PERMISSIONS.CONTRACTS_VIEW)
  async budget(@CurrentUser() user: AuthUser) {
    const accountId = scopeId(user);
    const [budget, partyCheck] = await Promise.all([
      this.lookups.customerBudget(accountId, undefined, user.id),
      // عقاري / tenant plan: the stored ID the inquiry is pinned to — the web
      // shows it read-only (null idNumber: the record must be completed first).
      this.lookups.partyCheck(accountId),
    ]);
    // Allowance used up: what one more lookup costs in points, when that is on offer.
    const points = budget.enabled && !budget.available ? await this.lookups.pointsOffer(accountId) : null;
    return { ...budget, partyCheck, points };
  }

  /**
   * Look one contract up by its number: Invoices → Details, two calls, under
   * the budget. Served from the saved lookup (no call) for
   * EJAR_LOOKUP_CACHE_HOURS unless `refresh: true`.
   */
  @Post("lookup")
  @RequirePermissions(PERMISSIONS.CONTRACTS_WRITE) // rbac (outside finance-v2: spends the account's paid Ejar quota — the first step of an import)
  async lookup(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.lookups.lookup(user, body ?? {});
  }

  /**
   * Import a looked-up contract as a full local record (Landlord, Deed,
   * Property, Unit, Tenant, Contract + schedule) from the saved lookup plus
   * the user's completion. Never calls Ejar.
   */
  @Post("import")
  @RequirePermissions(PERMISSIONS.CONTRACTS_WRITE)
  async import(@CurrentUser() user: AuthUser, @Body() body: any) {
    return this.importer.import(user, body ?? {});
  }

  /**
   * The co-landlords (`ownerId`) or co-tenants (`tenantId`) Ejar named beside
   * this landlord / tenant on its imported contracts — FOR REFERENCE ONLY
   * (contracts.co_parties, 0092): they are not records of the account.
   * `[{ contractId, contractNumber, parties: CoParty[] }]`, newest first.
   * A landlord's contracts are those on its properties, or whose landlord
   * snapshot carries its ID number (as the contracts `ownerId` filter).
   */
  @Get("co-parties")
  @RequireAnyPermission(PERMISSIONS.OWNERS_VIEW, PERMISSIONS.TENANTS_VIEW, PERMISSIONS.CONTRACTS_VIEW)
  async coParties(@CurrentUser() user: AuthUser, @Query("ownerId") ownerId?: string, @Query("tenantId") tenantId?: string) {
    const scope = scopeId(user);
    const oid = Number(ownerId);
    const tid = Number(tenantId);
    const valid = (n: number) => Number.isInteger(n) && n > 0 && n <= 2_147_483_647;
    if (valid(oid) === valid(tid)) throw new BadRequestException("Send exactly one of ownerId or tenantId");
    const role = valid(oid) ? "co_landlord" : "co_tenant";
    const whose = valid(oid)
      ? sql`(exists (select 1 from contract_units cu join units u on u.id = cu.unit_id join properties p on p.id = u.property_id
               where cu.contract_id = c.id and p.owner_id = ${oid})
             or exists (select 1 from owners o where o.id = ${oid} and o.user_id = ${scope} and o.deleted_at is null
               and coalesce(o.id_number, '') <> '' and o.id_number = c.landlord_id_number))`
      : sql`c.tenant_id = ${tid}`;
    const res = await this.db.execute(sql`
      select c.id as "contractId", c.contract_number as "contractNumber",
             (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(c.co_parties) x where x ->> 'role' = ${role}) as parties
        from contracts c
       where c.user_id = ${scope} and c.deleted_at is null
         and jsonb_typeof(c.co_parties) = 'array'
         and exists (select 1 from jsonb_array_elements(c.co_parties) x where x ->> 'role' = ${role})
         and ${whose}
       order by c.id desc
       limit 100`);
    return ((res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[])) as Array<{ contractId: number; contractNumber: string; parties: unknown[] }>;
  }

  /**
   * Whether manual record creation (Deeds / Properties / Units / Landlords /
   * Tenants / Contracts) is currently allowed, and why. Everything should come
   * through Ejar, so the default is "disabled" — but a failing gateway
   * re-enables manual entry automatically so an outage doesn't stop the
   * business, and a super-admin can force it either way.
   *
   * Read-only and cached: no user request ever waits on the Ejar gateway.
   */
  @Get("manual-add-policy")
  async manualAddPolicy() {
    return this.policy.getPolicy();
  }

  /**
   * Which fields of an imported record must stay read-only. Answered here
   * rather than widened onto each entity's GET: the field→Ejar-attribute map
   * belongs in one place, and `ejar_raw` never has to be shipped to the browser
   * just so a form can decide what to disable.
   */
  @Get("locks")
  async locks(
    @CurrentUser() user: AuthUser,
    @Query("entity") entity?: string,
    @Query("id") id?: string,
  ) {
    const rowId = Number(id);
    if (!isLockEntity(entity) || !Number.isFinite(rowId)) {
      throw new BadRequestException("entity must be one of property|unit|deed|tenant|landlord, with a numeric id");
    }
    const scope = scopeId(user);
    const row = await this.loadLockRow(entity, rowId, scope);
    return computeEjarLocks(entity, row);
  }

  /** The provenance columns for one record, scoped to the caller's account. */
  private async loadLockRow(entity: EjarLockEntity, id: number, scope: number) {
    if (entity === "unit") {
      // Units are scoped through their property.
      const [row] = await this.db
        .select({ unit: unitsTable })
        .from(unitsTable)
        .innerJoin(propertiesTable, eq(propertiesTable.id, unitsTable.propertyId))
        .where(and(eq(unitsTable.id, id), eq(propertiesTable.userId, scope)))
        .limit(1);
      return row?.unit ?? null;
    }
    const table = entity === "property" ? propertiesTable
      : entity === "deed" ? deedsTable
      : entity === "tenant" ? tenantsTable
      : ownersTable;
    const [row] = await this.db
      .select()
      .from(table)
      .where(and(eq(table.id, id), eq(table.userId, scope)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Ejar call log.
   *
   * `endpoint` and `status` were already applied in SQL. What was wrong was the
   * answer: `count` reported how many rows came back from a query capped at
   * 300, not how many matched - so the number silently stopped growing at the
   * cap. `total` is the database's real count for the filter now, and
   * `page`/`pageSize` walk the whole log instead of only its head.
   *
   * The legacy `{ count, logs }` shape is preserved for any older caller;
   * sending `page`/`pageSize`/`paginated` returns the standard
   * `{ data, page, pageSize, total }` envelope like every other list.
   *
   * Scoped to the caller's account - every caller, staff included. It used to
   * return every account's calls, response bodies and all. Rows come back
   * without `responseBody`; `GET /ejar/logs/:id` returns one row with it.
   */
  @Get("logs")
  @RequirePermissions(PERMISSIONS.CONTRACTS_VIEW)
  async listLogs(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    const paged = wantsPagination(rawQuery);
    const q = listQuerySchema.parse(rawQuery ?? {});
    const status = typeof rawQuery?.status === "string" ? rawQuery.status : undefined;
    const filter: EjarLogFilter = {
      accountId: scopeId(user),
      endpoint: typeof rawQuery?.endpoint === "string" && rawQuery.endpoint ? rawQuery.endpoint : undefined,
    };
    if (status === "ok" || status === "error") filter.status = status;
    else if (status && !Number.isNaN(Number(status))) filter.status = Number(status);

    if (paged) {
      filter.limit = q.pageSize;
      filter.offset = (q.page - 1) * q.pageSize;
      const { rows, total } = await this.logs.list(filter);
      return { data: rows, page: q.page, pageSize: q.pageSize, total };
    }
    // Clamped to 1-1000; an unusable `limit` (`abc`, `-5`) falls back to the
    // default 300 rather than reaching LIMIT as NaN.
    const limit = Number.parseInt(String(rawQuery?.limit ?? ""), 10);
    filter.limit = Number.isFinite(limit) && limit >= 1 ? Math.min(limit, 1000) : 300;
    const { rows, total } = await this.logs.list(filter);
    return { count: rows.length, total, logs: rows };
  }

  /** One log row with its response body - the list leaves bodies out. */
  @Get("logs/:id")
  @RequirePermissions(PERMISSIONS.CONTRACTS_VIEW)
  async getLog(@CurrentUser() user: AuthUser, @Param("id") rawId: string) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new NotFoundException("Log not found");
    const row = await this.logs.get(id, scopeId(user));
    if (!row) throw new NotFoundException("Log not found");
    return row;
  }

  /**
   * Gateway check: a Balady OAuth token request only — no Ejar data call, so
   * it never touches the lookup budget.
   */
  @Get("health")
  @RequirePermissions(PERMISSIONS.CONTRACTS_VIEW)
  async health() {
    try {
      const r = await this.client.checkToken();
      return { ok: true, status: r.status, transactionId: null, detail: "token" };
    } catch (err) {
      if (err instanceof EjarConfigError) return { ok: false, status: null, transactionId: null, detail: "not-configured" };
      const e = err as { status?: number | null; message?: string };
      return { ok: false, status: e?.status ?? null, transactionId: null, detail: e?.message ?? "unreachable" };
    }
  }
}

@Module({
  controllers: [EjarController, AdminEjarUsageController],
  providers: [
    EjarClientService, EjarLogService, EjarPolicyService,
    { provide: EJAR_LOOKUP_STORE, useClass: DrizzleEjarLookupStore },
    { provide: EJAR_POINTS, useClass: EjarPoints },
    { provide: EJAR_IMPORT_RUNNER, useClass: EjarImportRunner },
    EjarLookupService, EjarImportService,
  ],
  exports: [EjarPolicyService],
})
export class EjarModule {}
