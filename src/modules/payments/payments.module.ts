import { Body, Controller, Get, Inject, Module, NotFoundException, Param, Patch, Post, Query, BadRequestException, UseGuards } from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { and, eq, ne, gte, lte, isNull, isNotNull, or, ilike, count, asc, desc, sum, inArray, notExists, sql } from "drizzle-orm";
import { alias, unionAll } from "drizzle-orm/pg-core";
import { paymentsTable, paymentCollectionsTable, contractsTable, tenantsTable, simpleInvoicesTable } from "@dara/database";

const DEPOSIT_DESC = "تأمين (وديعة)";
const ADVANCE_NOTE = "إيجار مدفوع مقدماً";
import { listQuerySchema, likeContains, parseDateBound, parseIdList } from "../../common/pagination";
import { contractFilterSql, parseContractFilter } from "../../common/contract-filter";
import { nextReceiptVoucherNumber } from "../../common/receipt-number";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../common/guards/jwt-auth.guard";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { liveStatus, liveStatusSql, riyadhToday } from "../../common/payment-status";
import { settledOutsideDate } from "../../common/external-settlement";
import { FinanceV2Hooks } from "../finance-v2/hooks/hooks.service"; // finance-v2: posting hooks and v2 guards (DESIGN §5.1, §9 E7)

const PAYMENT_STATUSES = ["paid", "pending", "overdue", "cancelled", "partially_paid", "settled_external"];

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The invoice already raised for an installment, as the list rows carry it. */
export type PaymentInvoiceRef = { id: number; number: string; status: string };

/**
 * For each installment id, the invoice that already covers it — so a screen
 * can say "invoice created" instead of offering to create a second one.
 *
 * Asked of the database per page of installments, on purpose: the screens used
 * to build this map from a capped page of invoices (≤ 200 for the page's
 * contracts), and an installment whose invoice fell outside that page looked
 * un-invoiced and was offered "Create invoice" again — a duplicate.
 *
 * A covering document is a type 'invoice' that is not a receipt / deposit
 * voucher (evidence of money, not a bill) nor a commission (the landlord's,
 * never the tenant's installment), not deleted and not cancelled — a draft
 * counts, since raising another beside it is exactly the duplicate. It covers
 * the installments in its `payment_ids` (or its single `payment_id` when that
 * is empty). If two ever cover one installment, the newest is reported.
 */
export async function invoicesForPayments(db: Drizzle, uid: number, paymentIds: number[]): Promise<Map<number, PaymentInvoiceRef>> {
  const out = new Map<number, PaymentInvoiceRef>();
  if (!paymentIds.length) return out;
  const res: any = await db.execute(sql`
    select distinct on (x.pid) x.pid as payment_id, d.id, d.number, d.status::text as status
      from simple_invoices d
      cross join lateral (
        select distinct v::int as pid from jsonb_array_elements_text(case
          when jsonb_typeof(d.payment_ids) = 'array' and jsonb_array_length(d.payment_ids) > 0 then d.payment_ids
          when d.payment_id is not null then jsonb_build_array(d.payment_id)
          else '[]'::jsonb end) v
      ) x
     where d.user_id = ${uid} and d.deleted_at is null and d.type = 'invoice'
       and d.status::text <> 'cancelled' and coalesce(d.kind, '') not in ('receipt', 'deposit', 'commission')
       and x.pid in (${sql.join(paymentIds.map((i) => sql`${i}`), sql`, `)})
     order by x.pid, d.created_at desc, d.id desc`);
  for (const r of (Array.isArray(res) ? res : (res?.rows ?? [])) as any[]) {
    out.set(Number(r.payment_id), { id: Number(r.id), number: String(r.number), status: String(r.status) });
  }
  return out;
}

@ApiTags("payments")
@ApiBearerAuth("user-jwt")
@Controller("payments")
@UseGuards(JwtAuthGuard, PermissionsGuard)
class PaymentsController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}
  @Inject(FinanceV2Hooks) private readonly fv2h?: FinanceV2Hooks; // finance-v2: property-injected, so the constructor is untouched

  @Get()
  @RequirePermissions(PERMISSIONS.PAYMENTS_VIEW)
  async list(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    if ((await this.fv2h?.resolve(scopeId(user))) === true) return this.fv2h!.paymentsList(scopeId(user), rawQuery); // finance-v2: E4 — one status definition (DESIGN §9)
    const status: string | undefined =
      typeof rawQuery?.status === "string" && PAYMENT_STATUSES.includes(rawQuery.status)
        ? rawQuery.status
        : undefined;
    // `statusIn` — a comma-separated set of statuses (e.g. "paid,partially_paid").
    // Lets a view ask for several statuses in one page (the Payments and
    // Invoices tabs only ever want collected installments).
    const statusIn: string[] | undefined =
      typeof rawQuery?.statusIn === "string"
        ? rawQuery.statusIn.split(",").map((s: string) => s.trim()).filter((s: string) => PAYMENT_STATUSES.includes(s))
        : undefined;
    // Which contracts: `contractIds`, or the property / unit / landlord /
    // tenant the finance tabs picked, resolved here in SQL (common/contract-filter).
    // A filter that was sent but names no usable id — `contractIds=0`, sent on
    // purpose when nothing matches, or an id past int4 that used to reach the
    // driver and 500 — matches no rows rather than being dropped.
    const cf = parseContractFilter(rawQuery);
    const uid = scopeId(user);
    const cfOn = (col: unknown) => (cf ? [contractFilterSql(cf, uid, col)] : []);
    // Only `contractIds` ever switched this endpoint to the envelope; the new
    // id filters must not flip an array caller (see `wantsPagination`).
    const usePaginated = rawQuery && (rawQuery.page != null || rawQuery.pageSize != null || rawQuery.search != null || status != null || statusIn != null || rawQuery.contractIds != null);
    const q = listQuerySchema.parse(rawQuery ?? {});
    const baseWhere = and(eq(paymentsTable.userId, scopeId(user)), isNull(paymentsTable.deletedAt));
    const conds = [baseWhere];
    if (q.search) {
      conds.push(or(
        ilike(paymentsTable.receiptNumber, `%${q.search}%`),
        ilike(contractsTable.tenantName, `%${q.search}%`),
        ilike(contractsTable.contractNumber, `%${q.search}%`),
      ));
    }
    // Filter on the DERIVED status, not the stored column. Nothing is ever
    // stored as 'overdue', so filtering on the column left the "متأخرة" tab
    // permanently empty and dumped its rows into "قادمة" — while the summary
    // card above, which already derived correctly, counted them as overdue.
    if (status) conds.push(eq(liveStatusSql, status));
    else if (statusIn && statusIn.length > 0) conds.push(inArray(liveStatusSql, statusIn));
    conds.push(...cfOn(paymentsTable.contractId));
    // `dueFrom` / `dueTo` — an inclusive YYYY-MM-DD window on the due date, for
    // the installments calendar, which only ever shows one month but used to
    // download every installment in the account. Deliberately NOT a
    // pagination trigger (see `wantsPagination`): a caller that sends only the
    // window keeps getting the bare array, just a shorter one. Like search and
    // the status tab it narrows the rows, not the summary cards.
    const dueFrom = parseDateBound(rawQuery?.dueFrom);
    const dueTo = parseDateBound(rawQuery?.dueTo);
    if (dueFrom) conds.push(gte(paymentsTable.dueDate, dueFrom));
    if (dueTo) conds.push(lte(paymentsTable.dueDate, dueTo));
    // `paidFrom` / `paidTo` — an inclusive window on when money was paid: the
    // installment's paid date (fully paid, or settled outside the platform on
    // that day) or any collection recorded against it in the window, so a part
    // payment shows in the window it was received. Rows only, like the due window.
    const paidFrom = parseDateBound(rawQuery?.paidFrom);
    const paidTo = parseDateBound(rawQuery?.paidTo);
    if (paidFrom || paidTo) {
      const inWin = (col: ReturnType<typeof sql>) => sql.join(
        [paidFrom ? sql`${col} >= ${paidFrom}::date` : null, paidTo ? sql`${col} <= ${paidTo}::date` : null].filter((x): x is NonNullable<typeof x> => x != null),
        sql` and `,
      );
      conds.push(sql`((${paymentsTable.paidDate} is not null and ${inWin(sql`${paymentsTable.paidDate}`)})
        or exists (select 1 from payment_collections pcw where pcw.payment_id = ${paymentsTable.id} and ${inWin(sql`pcw.collected_date`)}))`);
    }
    // Deposits are not installments — they live on the contract as a receipt
    // voucher, so never surface them in the financial schedule (covers legacy
    // deposit rows created before the deposit-as-voucher change).
    conds.push(or(isNull(paymentsTable.description), ne(paymentsTable.description, DEPOSIT_DESC)));
    const where = and(...conds);

    // The cards deliberately ignore search and the status tab, so they stay put
    // while the table pages — but they must NOT ignore the contract filter. The
    // by-contract finance view asks for one contract's figures with pageSize 1
    // and got the whole account's totals back, so every card there described
    // somebody else's money.
    const statsConds: any[] = [baseWhere, ...cfOn(paymentsTable.contractId)];
    statsConds.push(or(isNull(paymentsTable.description), ne(paymentsTable.description, DEPOSIT_DESC)));
    const statsWhere = and(...statsConds);

    let rowsQ = this.db
      .select({
        id: paymentsTable.id,
        contractId: paymentsTable.contractId,
        amount: paymentsTable.amount,
        dueDate: paymentsTable.dueDate,
        paidDate: paymentsTable.paidDate,
        status: paymentsTable.status,
        receiptNumber: paymentsTable.receiptNumber,
        attachmentKey: paymentsTable.attachmentKey,
        description: paymentsTable.description,
        notes: paymentsTable.notes,
        createdAt: paymentsTable.createdAt,
        contractNumber: contractsTable.contractNumber,
        tenantName: contractsTable.tenantName,
        tenantShortName: tenantsTable.shortName,
        vatEnabled: paymentsTable.vatEnabled,
        contractVatEnabled: contractsTable.vatEnabled,
      })
      .from(paymentsTable)
      .leftJoin(contractsTable, eq(paymentsTable.contractId, contractsTable.id))
      .leftJoin(tenantsTable, eq(contractsTable.tenantId, tenantsTable.id))
      .where(where)
      // Default: due date (soonest upcoming / oldest overdue first). The
      // Payments tab passes sort=createdAt to show the most recent first;
      // the dashboard's "recent payments" passes sort=paidDate (latest
      // collection first, rows with no paid date last).
      .orderBy(
        ...(rawQuery?.sort === "createdAt"
          ? [desc(paymentsTable.createdAt), desc(paymentsTable.id)]
          // The Paid tab: most recently collected first. A paid row with no
          // paid date sorts last rather than first (Postgres puts NULLs first
          // on a descending sort).
          : rawQuery?.sort === "paidDate"
            ? [sql`${paymentsTable.paidDate} ${q.order === "asc" ? sql`asc` : sql`desc`} nulls last`, (q.order === "asc" ? asc : desc)(paymentsTable.id)]
            : [(q.order === "asc" ? asc : desc)(paymentsTable.dueDate), (q.order === "asc" ? asc : desc)(paymentsTable.id)]),
      )
      .$dynamic();
    if (usePaginated) rowsQ = rowsQ.limit(q.pageSize).offset((q.page - 1) * q.pageSize);

    // Money collected on a free invoice — a fee collected against an invoice
    // with no installment behind it. It never produces a payment_collections
    // row, so the sum above cannot see it, and the Payments card used to leave
    // it out entirely: the row appeared in the table and the total did not move.
    // Same conditions the Collections tab uses for these, kept in SQL so the
    // figure covers every invoice rather than the first page of them.
    const freeCollectedWhere = and(
      eq(simpleInvoicesTable.userId, scopeId(user)),
      eq(simpleInvoicesTable.status, "confirmed"),
      eq(simpleInvoicesTable.type, "invoice"),
      isNull(simpleInvoicesTable.paymentId),
      isNull(simpleInvoicesTable.deletedAt),
      isNotNull(simpleInvoicesTable.paidDate),
      // Vouchers are evidence of money already counted elsewhere, not collections.
      or(isNull(simpleInvoicesTable.kind), and(ne(simpleInvoicesTable.kind, "deposit"), ne(simpleInvoicesTable.kind, "receipt"))),
      notExists(
        this.db.select({ id: paymentCollectionsTable.id }).from(paymentCollectionsTable)
          .where(eq(paymentCollectionsTable.invoiceId, simpleInvoicesTable.id)),
      ),
      ...cfOn(simpleInvoicesTable.contractId),
    );

    const [rows, totalRow, statsRows, collectedRow, freeCollectedRow] = await Promise.all([
      rowsQ,
      usePaginated ? this.db.select({ total: count() }).from(paymentsTable)
        .leftJoin(contractsTable, eq(paymentsTable.contractId, contractsTable.id))
        .where(where) : Promise.resolve([{ total: 0 }]),
      // Status totals across ALL the user's payments (ignores search/status
      // filter) so the summary cards stay consistent while the table pages.
      // Same derivation as the rows, done in SQL so the summary cards cannot
      // disagree with the table: an unsettled installment past its due date
      // counts as overdue regardless of the stored value.
      usePaginated ? this.db.select({
        status: liveStatusSql,
        cnt: count(),
        amount: sum(paymentsTable.amount),
        // What is still owed on the part-paid rows — `amount` is their face
        // value, which overstates the outstanding by what was already
        // collected. Only those rows pay for the sub-query.
        // "payments"."id" spelled out: this query has no join, so drizzle
        // would render the column bare, and inside the sub-query a bare "id"
        // is payment_collections.id.
        remaining: sql<string | null>`sum(case when ${paymentsTable.status} = 'partially_paid' then greatest(0, ${paymentsTable.amount}
          - coalesce((select sum(pc_r.amount) from payment_collections pc_r where pc_r.payment_id = "payments"."id"), 0)) end)`,
      }).from(paymentsTable).where(statsWhere).groupBy(sql`1`) : Promise.resolve([]),
      // Actual money collected across all collections (covers partial ones).
      usePaginated ? this.db.select({ amount: sum(paymentCollectionsTable.amount) })
        .from(paymentCollectionsTable)
        // An invoice-only collection carries no payment, so its contract comes
        // from the invoice — match either, or a filtered card loses that money.
        .leftJoin(paymentsTable, eq(paymentCollectionsTable.paymentId, paymentsTable.id))
        .leftJoin(simpleInvoicesTable, eq(paymentCollectionsTable.invoiceId, simpleInvoicesTable.id))
        .where(and(
          eq(paymentCollectionsTable.userId, scopeId(user)),
          // A collection whose installment was since deleted stops being
          // counted. Collections with no installment at all — a collected
          // commission invoice, say — are real money and stay.
          or(isNull(paymentCollectionsTable.paymentId), isNull(paymentsTable.deletedAt)),
          ...(cf ? [or(contractFilterSql(cf, uid, paymentsTable.contractId), contractFilterSql(cf, uid, simpleInvoicesTable.contractId))] : []),
        ))
        : Promise.resolve([{ amount: null }]),
      usePaginated ? this.db.select({ amount: sum(simpleInvoicesTable.total), cnt: count() })
        .from(simpleInvoicesTable).where(freeCollectedWhere)
        : Promise.resolve([{ amount: null, cnt: 0 }]),
    ]);

    // Per-payment collected amount for the rows on this page.
    const ids = (rows as Array<{ id: number }>).map((r) => r.id);
    const collAgg = ids.length
      ? await this.db.select({ paymentId: paymentCollectionsTable.paymentId, total: sum(paymentCollectionsTable.amount) })
          .from(paymentCollectionsTable).where(inArray(paymentCollectionsTable.paymentId, ids))
          .groupBy(paymentCollectionsTable.paymentId)
      : [];
    const collMap = new Map((collAgg as Array<{ paymentId: number; total: string | null }>).map((c) => [c.paymentId, Number(c.total ?? 0)]));
    const invMap = await invoicesForPayments(this.db, uid, ids);

    const data = rows.map((r) => {
      // VAT is per-installment (set at generation): rent rows follow the
      // contract flag, fee rows follow their own fee's vat flag.
      const rowVat = !!(r as any).vatEnabled;
      const contractVat = !!(r as any).contractVatEnabled;
      return {
        id: r.id,
        contractId: r.contractId,
        amount: r.amount,
        collectedAmount: round2(collMap.get(r.id) ?? 0),
        dueDate: r.dueDate,
        paidDate: r.paidDate,
        status: liveStatus(r.status as string, r.dueDate as unknown as string),
        receiptNumber: r.receiptNumber,
        attachmentKey: r.attachmentKey,
        description: r.description,
        notes: r.notes,
        createdAt: r.createdAt,
        vatEnabled: rowVat,
        contract: r.contractNumber ? { contractNumber: r.contractNumber, tenantName: r.tenantName, tenantShortName: r.tenantShortName, vatEnabled: contractVat } : null,
        invoice: invMap.get(r.id) ?? null,
      };
    });
    if (!usePaginated) return data;

    const freeCollected = round2(Number((freeCollectedRow as Array<{ amount: string | null }>)[0]?.amount ?? 0));
    const freeCollectedCount = Number((freeCollectedRow as Array<{ cnt: number }>)[0]?.cnt ?? 0);
    const stats = { paid: 0, pending: 0, overdue: 0, cancelled: 0, partiallyPaid: 0,
      // `collected` is all the money in, whichever way it came in.
      collected: round2(Number((collectedRow as Array<{ amount: string | null }>)[0]?.amount ?? 0) + freeCollected),
      freeCollected, freeCollectedCount,
      paidCount: 0, pendingCount: 0, overdueCount: 0, cancelledCount: 0, partiallyPaidCount: 0,
      /** Σ still owed on the part-paid rows (`partiallyPaid` is their face value). */
      partiallyPaidRemaining: 0 };
    for (const s of statsRows as Array<{ status: string; cnt: number; amount: string | null; remaining: string | null }>) {
      const amt = Number(s.amount ?? 0);
      if (s.status === "partially_paid") stats.partiallyPaidRemaining = round2(Number(s.remaining ?? 0));
      if (s.status === "paid")           { stats.paid = amt;          stats.paidCount = Number(s.cnt); }
      else if (s.status === "pending")   { stats.pending = amt;       stats.pendingCount = Number(s.cnt); }
      else if (s.status === "overdue")   { stats.overdue = amt;       stats.overdueCount = Number(s.cnt); }
      else if (s.status === "cancelled") { stats.cancelled = amt;     stats.cancelledCount = Number(s.cnt); }
      else if (s.status === "partially_paid") { stats.partiallyPaid = amt; stats.partiallyPaidCount = Number(s.cnt); }
    }
    return { data, page: q.page, pageSize: q.pageSize, total: Number(totalRow[0]?.total ?? 0), stats };
  }

  @Post()
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async create(@CurrentUser() user: AuthUser, @Body() body: any) {
    const fv2 = (await this.fv2h?.resolve(scopeId(user))) === true; // finance-v2: E7 — pending only, validated amount
    if (fv2) body = await this.fv2h!.paymentCreateBody(fv2, scopeId(user), body); // finance-v2:
    const { contractId, amount, dueDate } = body;
    if (!contractId || !amount || !dueDate) throw new BadRequestException("رقم العقد والمبلغ وتاريخ الاستحقاق مطلوبة");

    const [payment] = await this.db.insert(paymentsTable).values({
      userId: scopeId(user),
      contractId,
      amount: String(amount),
      dueDate,
      paidDate: body.paidDate ?? null,
      status: body.status ?? "pending",
      receiptNumber: body.receiptNumber ?? null,
      notes: body.notes ?? null,
      isDemo: false,
    }).returning();
    return payment;
  }

  @Patch(":paymentId")
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async update(@CurrentUser() user: AuthUser, @Param("paymentId") paymentId: string, @Body() body: any) {
    const id = parseInt(paymentId, 10);
    await this.fv2h?.guardPaymentPatch((await this.fv2h.resolve(scopeId(user))) === true, scopeId(user), id, body); // finance-v2: E7 money fields locked
    const fields = ["amount", "dueDate", "paidDate", "status", "receiptNumber", "attachmentKey", "notes"];
    const updateData: Record<string, unknown> = {};
    for (const f of fields) if (body?.[f] !== undefined) updateData[f] = body[f];
    // Nothing to write was a Drizzle "No values to set" — a 500.
    if (Object.keys(updateData).length === 0) throw new BadRequestException("لا توجد بيانات للتحديث · Nothing to update");
    const [payment] = await this.db.update(paymentsTable).set(updateData)
      .where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user)), isNull(paymentsTable.deletedAt)))
      .returning();
    if (!payment) throw new NotFoundException("Payment not found");
    return payment;
  }

  /**
   * Mark a single PENDING installment as settled outside the portal
   * (historical). No collection is recorded, so it stays out of all revenue /
   * overdue reporting. Refuses if money was already collected against it.
   * `paidDate` (optional, not in the future) is the day it was settled; blank → its due date.
   */
  @Post(":paymentId/settle-external")
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async settleExternal(@CurrentUser() user: AuthUser, @Param("paymentId") paymentId: string, @Body() body?: any) {
    const id = parseInt(paymentId, 10);
    const fv2 = (await this.fv2h?.resolve(scopeId(user))) === true; // finance-v2: E27
    await this.fv2h?.guardSettleExternal(fv2, scopeId(user), id); // finance-v2:
    const [p] = await this.db.select().from(paymentsTable)
      .where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user)), isNull(paymentsTable.deletedAt)));
    if (!p) throw new NotFoundException("Payment not found");
    // A part payment Ejar reported (no collection here) may be settled; a collected one may not.
    if (p.status === "paid") throw new BadRequestException("لا يمكن — تم تحصيل مبالغ على هذه الدفعة");
    if (p.status === "settled_external" || p.status === "cancelled") throw new BadRequestException("الدفعة مسواة أو ملغاة مسبقًا · Already settled or cancelled");
    const [collected] = await this.db.select({ id: paymentCollectionsTable.id }).from(paymentCollectionsTable)
      .where(eq(paymentCollectionsTable.paymentId, id)).limit(1);
    if (collected) throw new BadRequestException("لا يمكن — تم تحصيل مبالغ على هذه الدفعة");
    const paidDate = settledOutsideDate(body?.paidDate, String(p.dueDate));
    const [row] = await this.db.update(paymentsTable)
      .set({ status: "settled_external", paidDate } as any)
      .where(eq(paymentsTable.id, id)).returning();
    await this.fv2h?.settledExternal({ fv2, userId: scopeId(user) }, id); // finance-v2: E33 when charged
    return row;
  }

  /** Revert a settled_external installment back to a live pending due. */
  @Post(":paymentId/revert-external")
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async revertExternal(@CurrentUser() user: AuthUser, @Param("paymentId") paymentId: string) {
    const id = parseInt(paymentId, 10);
    const fv2 = (await this.fv2h?.resolve(scopeId(user))) === true; // finance-v2: E27
    const [row] = await this.db.update(paymentsTable)
      .set({ status: "pending", paidDate: null } as any)
      .where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user)),
        eq(paymentsTable.status, "settled_external"), isNull(paymentsTable.deletedAt)))
      .returning();
    if (!row) throw new NotFoundException("Settled-external installment not found");
    await this.fv2h?.revertedExternal({ fv2, userId: scopeId(user) }, id); // finance-v2: reverse E33
    return row;
  }

  /** Collection history for one installment. */
  @Get(":paymentId/collections")
  @RequirePermissions(PERMISSIONS.PAYMENTS_VIEW)
  async listCollections(@CurrentUser() user: AuthUser, @Param("paymentId") paymentId: string) {
    const id = parseInt(paymentId, 10);
    const [payment] = await this.db.select({ id: paymentsTable.id }).from(paymentsTable)
      .where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user)), isNull(paymentsTable.deletedAt)));
    if (!payment) throw new NotFoundException("Payment not found");
    return this.db.select().from(paymentCollectionsTable)
      .where(eq(paymentCollectionsTable.paymentId, id))
      .orderBy(asc(paymentCollectionsTable.collectedDate), asc(paymentCollectionsTable.id));
  }

  /**
   * All collections (money actually received) across the account — powers the
   * Collections (التحصيل) tab. Paged, searchable by receipt/tenant/contract.
   *
   * Two sources make up one list:
   *
   *   1. `payment_collections` — money received against an installment. This
   *      also covers invoices that were linked to an installment.
   *   2. Confirmed invoices with NO installment behind them ("free" invoices,
   *      e.g. a collected commission) — real money that produces no collection
   *      row, so section 1 cannot see it. Surfaced with a negative id so it
   *      cannot collide with a collection id.
   *
   * Both are unioned, grouped and paged BY THE DATABASE. They used to be two
   * unbounded SELECTs merged, grouped, sorted and sliced in JavaScript: the
   * filters were already in SQL, but the whole matching set had to be
   * materialised in the API process to produce one page of 25 and a total. On
   * a busy account that is every collection it has ever recorded, fetched to
   * answer a question about the newest twenty-five.
   *
   * The grouping is the reason this cannot be a plain paged query. An invoice
   * covering rent plus fees is collected as one `payment_collections` row per
   * installment, all sharing one invoice and one receipt voucher — but the
   * user issued ONE invoice and ONE voucher, so the tab shows ONE row with the
   * combined amount. That collapse is now `GROUP BY` on the same key the
   * JavaScript used, which is what makes `total` (the count of GROUPS, not of
   * rows) correct.
   */
  @Get("collections-all")
  @RequirePermissions(PERMISSIONS.PAYMENTS_VIEW)
  async listAllCollections(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    const q = listQuerySchema.parse(rawQuery ?? {});
    const uid = scopeId(user);
    const s = q.search ? likeContains(q.search) : null;
    // Optional contract / property / unit / landlord / tenant filter, resolved
    // in SQL. Sent-but-empty (`contractIds=0`) matches nothing.
    const cf = parseContractFilter(rawQuery);

    // ── Source 1: real collections ────────────────────────────────────────
    const invContract = alias(contractsTable, "inv_contract");
    // finance-v2: C-1 (accountant, 14 Oct 2026; flag off too) — the document a collection PAID. The
    // finance-v2: collection's own invoice_id is that document when it is a real one (INV-/COM-/RR-
    // finance-v2: collected on the document itself). When it is NULL (the installment's own collect)
    // finance-v2: or a receipt/deposit voucher (RV-000003 collecting RR-000002's installment, R4-3),
    // finance-v2: the document is the one covering the installment, by the same rules as
    // finance-v2: installmentCollectedFor in billing: type 'invoice', not a voucher (nor a commission,
    // finance-v2: which is the landlord's and never covers the tenant's installment), payment_ids or
    // finance-v2: payment_id holding the collection's payment. Only confirmed, non-deleted ones; a
    // finance-v2: payment is normally on ONE such document (issuing refuses a second), and if a
    // finance-v2: re-issue ever leaves two, the latest confirmed is the live one — id breaks ties.
    const paidDoc = alias(simpleInvoicesTable, "paid_doc"); // finance-v2: C-1
    const paidDocOn = sql`${paidDoc.id} = coalesce(
      case when ${simpleInvoicesTable.id} is not null and coalesce(${simpleInvoicesTable.kind}, '') not in ('receipt', 'deposit') then ${simpleInvoicesTable.id} end,
      (select d.id from simple_invoices d
        where ${paymentCollectionsTable.paymentId} is not null and d.user_id = ${paymentCollectionsTable.userId}
          and d.type = 'invoice' and coalesce(d.kind, '') not in ('receipt', 'deposit', 'commission')
          and d.status = 'confirmed' and d.deleted_at is null
          and (d.payment_id = ${paymentCollectionsTable.paymentId}
               or (jsonb_typeof(d.payment_ids) = 'array'
                   and exists (select 1 from jsonb_array_elements_text(d.payment_ids) x where x = ${paymentCollectionsTable.paymentId}::text)))
        order by d.confirmed_at desc nulls last, d.id desc limit 1))`; // finance-v2: C-1

    const collConds: any[] = [
      eq(paymentCollectionsTable.userId, uid),
      // A collection whose installment, or whose document, was since deleted
      // stops being listed — the same rule the Installments cards apply to the
      // money collected, so the two tabs report one figure. Collections with
      // no installment (a collected commission invoice, say) are real money
      // and stay.
      or(isNull(paymentCollectionsTable.paymentId), isNull(paymentsTable.deletedAt)),
      or(isNull(paymentCollectionsTable.invoiceId), isNull(simpleInvoicesTable.deletedAt)),
    ];
    // Match the payment's contract OR the invoice's contract, so invoice-only
    // collections (e.g. a collected commission invoice, paymentId = null) aren't
    // dropped when filtering Collections by landlord/property/unit.
    if (cf) collConds.push(or(contractFilterSql(cf, uid, paymentsTable.contractId), contractFilterSql(cf, uid, simpleInvoicesTable.contractId)));
    // Legacy deposit collections (on a deposit payment row) are not revenue —
    // exclude them; the deposit shows once, as its receipt voucher (section 2).
    collConds.push(or(isNull(paymentsTable.description), ne(paymentsTable.description, DEPOSIT_DESC)));
    // Advance/prepaid rent IS real money received — it keeps its own collection
    // row (it carries its own receipt-voucher number). When the rent invoice is
    // later collected, the remaining balance produces a second voucher, so an
    // advance-paid rent shows two receipt vouchers (advance + remainder).
    // For invoice-only collections the contract/tenant come from the invoice,
    // not the payment.
    //
    // The paid-document lookup is a correlated sub-query over every
    // document's payment_ids, per collection. Only the page of rows needs it
    // (the column it fills); the count and the sum skip the join unless the
    // search has to match that document's number.
    const collections = (withDoc: boolean) => {
      const conds = [...collConds];
      if (s) conds.push(or(ilike(paymentCollectionsTable.receiptNumber, s), ilike(contractsTable.tenantName, s), ilike(contractsTable.contractNumber, s), ilike(simpleInvoicesTable.number, s), ...(withDoc ? [sql`"paid_doc"."number" ilike ${s}`] : []))); // finance-v2: C-1 — also the paid document's number
      const base = this.db
        .select({
          id: paymentCollectionsTable.id,
          paymentId: paymentCollectionsTable.paymentId,
          amount: paymentCollectionsTable.amount,
          collectedDate: paymentCollectionsTable.collectedDate,
          method: paymentCollectionsTable.method,
          receiptNumber: paymentCollectionsTable.receiptNumber,
          attachmentKey: paymentCollectionsTable.attachmentKey,
          notes: paymentCollectionsTable.notes,
          createdAt: paymentCollectionsTable.createdAt,
          contractId: sql<number | null>`coalesce(${paymentsTable.contractId}, ${simpleInvoicesTable.contractId})`.as("contract_id"),
          contractNumber: sql<string | null>`coalesce(${contractsTable.contractNumber}, ${invContract.contractNumber})`.as("contract_number"),
          tenantName: sql<string | null>`coalesce(${contractsTable.tenantName}, ${simpleInvoicesTable.tenantName})`.as("tenant_name"),
          invoiceId: paymentCollectionsTable.invoiceId,
          invoiceNumber: simpleInvoicesTable.number,
          // The key the list is ordered by: creation time, falling back to the
          // collection date. Mirrors what the JavaScript sort used to do.
          sortAt: sql<Date | null>`coalesce(${paymentCollectionsTable.createdAt}, ${paymentCollectionsTable.collectedDate}::timestamptz)`.as("sort_at"),
          docId: (withDoc ? sql<number | null>`${paidDoc.id}` : sql<number | null>`null::integer`).as("doc_id"), // finance-v2: C-1 — the document this collection paid
          docNumber: (withDoc ? sql<string | null>`${paidDoc.number}` : sql<string | null>`null::text`).as("doc_number"), // finance-v2: C-1
        })
        .from(paymentCollectionsTable)
        .leftJoin(paymentsTable, eq(paymentCollectionsTable.paymentId, paymentsTable.id))
        .leftJoin(contractsTable, eq(paymentsTable.contractId, contractsTable.id))
        .leftJoin(simpleInvoicesTable, eq(paymentCollectionsTable.invoiceId, simpleInvoicesTable.id))
        .leftJoin(invContract, eq(simpleInvoicesTable.contractId, invContract.id))
        .$dynamic();
      return (withDoc ? base.leftJoin(paidDoc, paidDocOn) : base).where(and(...conds)); // finance-v2: C-1
    };

    // ── Source 2: confirmed invoices with no installment ──────────────────
    const invConds: any[] = [
      eq(simpleInvoicesTable.userId, uid),
      eq(simpleInvoicesTable.status, "confirmed"),
      eq(simpleInvoicesTable.type, "invoice"),
      isNull(simpleInvoicesTable.paymentId),
      isNull(simpleInvoicesTable.deletedAt),
      // Only invoices that were actually collected (paidDate set) belong in the
      // Collections list. A confirmed-but-uncollected invoice (e.g. an approved
      // commission invoice) has no paidDate and must NOT show here as collected
      // — it stays in the "awaiting collection" list until it's collected.
      isNotNull(simpleInvoicesTable.paidDate),
    ];
    if (s) invConds.push(or(ilike(simpleInvoicesTable.receiptNumber, s), ilike(simpleInvoicesTable.tenantName, s), ilike(simpleInvoicesTable.number, s), ilike(contractsTable.contractNumber, s)));
    if (cf) invConds.push(contractFilterSql(cf, uid, simpleInvoicesTable.contractId));
    // Vouchers (deposit / receipt) are evidence, not collections — keep them out
    // of the Collections tab; they live under Receipt Vouchers.
    invConds.push(or(isNull(simpleInvoicesTable.kind), and(ne(simpleInvoicesTable.kind, "deposit"), ne(simpleInvoicesTable.kind, "receipt"))));
    // Skip invoices that already have a recorded collection — they're shown by
    // section 1 (the collection row). Without this, a collected commission/free
    // invoice appears twice (once as its collection, once as a "free invoice").
    invConds.push(notExists(
      this.db.select({ id: paymentCollectionsTable.id }).from(paymentCollectionsTable)
        .where(eq(paymentCollectionsTable.invoiceId, simpleInvoicesTable.id)),
    ));
    const freeInvoicesQ = this.db
      .select({
        // Negative id-space avoids collision with collection ids.
        id: sql<number>`-${simpleInvoicesTable.id}`.as("id"),
        paymentId: sql<number | null>`null::integer`.as("payment_id"),
        amount: simpleInvoicesTable.total,
        collectedDate: simpleInvoicesTable.paidDate,
        method: simpleInvoicesTable.paymentMethod,
        receiptNumber: simpleInvoicesTable.receiptNumber,
        attachmentKey: simpleInvoicesTable.attachmentKey,
        notes: simpleInvoicesTable.number,
        createdAt: simpleInvoicesTable.confirmedAt,
        contractId: simpleInvoicesTable.contractId,
        contractNumber: contractsTable.contractNumber,
        tenantName: simpleInvoicesTable.tenantName,
        invoiceId: simpleInvoicesTable.id,
        invoiceNumber: simpleInvoicesTable.number,
        sortAt: sql<Date | null>`coalesce(${simpleInvoicesTable.confirmedAt}, ${simpleInvoicesTable.paidDate}::timestamptz)`.as("sort_at"),
        docId: sql<number | null>`${simpleInvoicesTable.id}`.as("doc_id"), // finance-v2: C-1 — a free invoice is its own document
        docNumber: sql<string | null>`${simpleInvoicesTable.number}`.as("doc_number"), // finance-v2: C-1
      })
      .from(simpleInvoicesTable)
      .leftJoin(contractsTable, eq(simpleInvoicesTable.contractId, contractsTable.id))
      .where(and(...invConds));

    // One row per invoice+voucher pair; anything without both stays on its own.
    // `nullif(..., '')` because an empty receipt number is falsy in JavaScript
    // but not NULL in SQL — without it, every row that has an invoice and a
    // blank voucher number would collapse into a single bogus group.
    const keyOf = (m: { invoiceId: unknown; receiptNumber: unknown; id: unknown }) => sql`case
      when ${m.invoiceId} is not null and nullif(${m.receiptNumber}, '') is not null
        then 'inv:' || ${m.invoiceId} || '|rv:' || ${m.receiptNumber}
      else 'row:' || ${m.id}
    end`;
    const merged = unionAll(collections(true), freeInvoicesQ).as("collections_union");
    // The count and the sum read the same union without the paid-document
    // join (it only fills `doc_*`, and filters nothing unless searched).
    const mergedLite = s ? merged : unionAll(collections(false), freeInvoicesQ).as("collections_union_lite");
    const groupKey = keyOf(merged);
    const dir = q.order === "asc" ? sql`asc` : sql`desc`;

    const [rows, totalRow, sumRow] = await Promise.all([
      this.db
        .select({
          id: sql<number>`min(${merged.id})`,
          paymentId: sql<number | null>`min(${merged.paymentId})`,
          amount: sql<string>`sum(${merged.amount})`,
          collectedDate: sql<string | null>`max(${merged.collectedDate})`,
          method: sql<string | null>`max(${merged.method})`,
          receiptNumber: sql<string | null>`max(${merged.receiptNumber})`,
          // The evidence attachment can sit on any one of the grouped rows;
          // `max` ignores NULLs, which is the "first non-null wins" the
          // JavaScript merge did.
          attachmentKey: sql<string | null>`max(${merged.attachmentKey})`,
          notes: sql<string | null>`max(${merged.notes})`,
          createdAt: sql<Date | null>`max(${merged.createdAt})`,
          contractId: sql<number | null>`max(${merged.contractId})`,
          contractNumber: sql<string | null>`max(${merged.contractNumber})`,
          tenantName: sql<string | null>`max(${merged.tenantName})`,
          // finance-v2: C-1 — the document the group paid (not the voucher it was booked on), id and
          // finance-v2: number taken from the SAME row so they always match; the group key is unchanged.
          invoiceId: sql<number | null>`(array_agg(${merged.docId} order by ${merged.docId} desc) filter (where ${merged.docId} is not null))[1]`,
          invoiceNumber: sql<string | null>`(array_agg(${merged.docNumber} order by ${merged.docId} desc) filter (where ${merged.docId} is not null))[1]`,
        })
        .from(merged)
        .groupBy(groupKey)
        // `min(id)` as the tiebreak — two collections recorded in the same
        // instant would otherwise order arbitrarily and shuffle between pages.
        .orderBy(sql`max(${merged.sortAt}) ${dir} nulls last, min(${merged.id}) ${dir}`)
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),

      // `total` counts GROUPS, not union rows — a three-installment invoice is
      // one line in this list, so counting rows would overstate it.
      this.db.select({ total: count() }).from(
        this.db.select({ k: sql`1`.as("k") }).from(mergedLite).groupBy(keyOf(mergedLite)).as("groups"),
      ),

      // Grouping only re-partitions the money, so the collected total is the
      // sum over the whole filtered union.
      this.db.select({ amount: sql<string | null>`sum(${mergedLite.amount})` }).from(mergedLite),
    ]);

    const total = Number(totalRow[0]?.total ?? 0);
    return {
      data: rows,
      page: q.page,
      pageSize: q.pageSize,
      total,
      stats: { totalCollected: round2(Number(sumRow[0]?.amount ?? 0)), count: total },
    };
  }

  /**
   * Record a collection against an installment. Supports partial amounts —
   * the installment becomes `partially_paid` until its collections cover the
   * full amount, then flips to `paid`.
   */
  @Post(":paymentId/collections")
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async addCollection(@CurrentUser() user: AuthUser, @Param("paymentId") paymentId: string, @Body() body: any) {
    const id = parseInt(paymentId, 10);
    if (!Number.isInteger(id)) throw new BadRequestException("رقم الدفعة غير صالح");
    const fv2 = (await this.fv2h?.resolve(scopeId(user))) === true; // finance-v2: resolved before the transaction (§1.2)
    await this.fv2h?.guardCollectionTrust(fv2, scopeId(user), id, body, user?.id); // finance-v2: accountant #6 — Manager-mode landlord rent goes to the trust account (409 unless confirmed)
    await this.fv2h?.guardTrust(fv2, scopeId(user), { paymentIds: [id] }, body); // finance-v2: plan transitions B7 — the same trust rule as every other money route (409 FINANCE_V2_TRUST_REQUIRED)
    // Read-then-insert with nothing holding the row: eight parallel requests
    // each read "nothing collected yet", each passed the cap, and the same
    // money landed five times. The lock is per installment, held to the end of
    // the transaction, so the reads below see every earlier insert.
    return this.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${scopeId(user)}, ${id})`);
    const [payment] = await tx.select().from(paymentsTable)
      .where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user)), isNull(paymentsTable.deletedAt)));
    if (!payment) throw new NotFoundException("Payment not found");
    if (payment.status === "paid") throw new BadRequestException("هذه الدفعة محصّلة بالكامل");
    if (payment.status === "cancelled") throw new BadRequestException("هذه الدفعة ملغاة");

    const amount = round2(Number(body?.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException("مبلغ التحصيل غير صالح");

    const prior = await tx.select({ total: sum(paymentCollectionsTable.amount) })
      .from(paymentCollectionsTable).where(eq(paymentCollectionsTable.paymentId, id));
    const collectedBefore = round2(Number(prior[0]?.total ?? 0));
    const total = round2(Number(payment.amount));
    const remaining = round2(total - collectedBefore);
    if (amount > remaining + 0.01) throw new BadRequestException(`مبلغ التحصيل يتجاوز المتبقي (${remaining.toFixed(2)})`);

    const collectedDate = body?.collectedDate || riyadhToday();
    // Every collection gets its receipt voucher number (accountant, 3 Dec 2026, note 4 — approved): the same RV
    // sequence as the advance / deposit vouchers and the invoice collections (nextReceiptVoucherNumber reads all of
    // them, so no number repeats), taken under one per-account lock so two collections at once never share one.
    // A number the user typed (his own paper voucher book) is kept as it is; left empty, the next RV is issued.
    const typed = typeof body?.receiptNumber === "string" ? body.receiptNumber.trim() : "";
    let receiptNumber: string;
    const notes: string | null = body?.notes ?? null;
    if (typed) receiptNumber = typed;
    else {
      await tx.execute(sql`select pg_advisory_xact_lock(${scopeId(user)}, -7301)`);
      receiptNumber = await nextReceiptVoucherNumber(tx, scopeId(user));
    }
    const [collection] = await tx.insert(paymentCollectionsTable).values({
      paymentId: id,
      userId: scopeId(user),
      amount: amount.toFixed(2),
      collectedDate,
      method: body?.method ?? null,
      receiptNumber,
      attachmentKey: body?.attachmentKey ?? null,
      notes,
    }).returning();

    const collectedAfter = round2(collectedBefore + amount);
    const fullyPaid = collectedAfter >= total - 0.01;
    const [updated] = await tx.update(paymentsTable).set({
      status: fullyPaid ? "paid" : "partially_paid",
      paidDate: fullyPaid ? collectedDate : payment.paidDate,
      // Surface the latest evidence/receipt on the installment itself so the
      // Installments/Invoices tables keep showing one when fully collected.
      receiptNumber,
      attachmentKey: body?.attachmentKey ?? payment.attachmentKey,
    }).where(and(eq(paymentsTable.id, id), eq(paymentsTable.userId, scopeId(user))))
      .returning();

    await this.fv2h?.collectionsAdded({ fv2, userId: scopeId(user), tx }, [collection.id], { bankAccountId: body?.bankAccountId }); // finance-v2: E03/E34 in the source transaction; tier 1 "received into"
    return { collection, payment: updated, collectedAmount: collectedAfter, remaining: round2(total - collectedAfter) };
    });
  }
}

@Module({ controllers: [PaymentsController] })
export class PaymentsModule {}
