/// <reference types="multer" />
import {
  BadRequestException, Body, Controller, Get, Inject, Module, NotFoundException,
  Param, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiTags, ApiBearerAuth, ApiConsumes } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, ilike, count, sql } from "drizzle-orm";
import {
  paymentConfirmationsTable, paymentsTable, contractsTable, contractUnitsTable,
  tenantsTable, unitsTable, propertiesTable, notificationsTable, simpleInvoicesTable,
} from "@dara/database";
import { tenantContractsWhere } from "../../common/tenant-contracts";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { riyadhToday } from "../../common/payment-status";
import { notifyTenant } from "../../common/notify";
import { TenantAuthGuard, type TenantPayload } from "../../common/guards/tenant-auth.guard";
import { CurrentTenant } from "../../common/decorators/current-tenant.decorator";
import { UploadsService } from "../uploads/uploads.service";
import { feeLineTreatment } from "../contracts/installments";
import {
  idListSentEmpty, listQuerySchema, parseDateBound, parseEnumList, parseIdList, wantsPagination,
} from "../../common/pagination";

const METHODS = ["bank_transfer", "cash", "cheque", "other"] as const;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Next INV-###### number for an account — the billing module's rule, not an
 * approximation of it.
 *
 * It used to COUNT rows of `type = 'invoice'`, which is wrong twice over.
 * Receipt vouchers (`RV-…`) and commission invoices (`COM-…`) are stored as
 * `type = 'invoice'` too, so every one of them pushed the count past the real
 * INV sequence and the tenant's invoice was numbered into a gap; and a count
 * never notices a deleted row, so after one deletion it hands back a number
 * that already exists. Both end at the same place — a document whose number is
 * not its position, or a 23505 on insert.
 *
 * MAX(sequence)+1 over the `INV-` prefix, inside the transaction that inserts,
 * under the same `pg_advisory_xact_lock(userId, 1)` key the billing module
 * takes. The lock is what stops this handler and a landlord creating an invoice
 * in the same moment from reading the same maximum — they are different
 * modules, so only a shared key makes them exclusive.
 */
async function nextInvoiceNumber(tx: any, userId: number): Promise<string> {
  const res: any = await tx.execute(sql`
    select coalesce(max(cast(substring(${simpleInvoicesTable.number} from '[0-9]+$') as integer)), 0) as m
    from ${simpleInvoicesTable}
    where ${simpleInvoicesTable.userId} = ${userId} and ${simpleInvoicesTable.number} like 'INV-%'
  `);
  const rows = Array.isArray(res) ? res : (res?.rows ?? []);
  return `INV-${String(Number(rows?.[0]?.m ?? 0) + 1).padStart(6, "0")}`;
}

/* ─────────────── Tenant side — submit & track ─────────────── */

@ApiTags("tenant-portal")
@ApiBearerAuth("tenant-jwt")
@Controller("tenant/me/payment-confirmations")
@UseGuards(TenantAuthGuard)
export class TenantPaymentConfirmationsController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly uploads: UploadsService,
  ) {}

  /**
   * Tenant lists their own payment-confirmation requests.
   *
   * `status` filters in SQL; pagination is opt-in via `page`/`pageSize`/
   * `paginated` so the mobile app, which reads a bare array, is unaffected.
   */
  @Get()
  async list(@CurrentTenant() tenant: TenantPayload, @Query() rawQuery: any) {
    const paged = wantsPagination(rawQuery);
    const q = listQuerySchema.parse(rawQuery ?? {});
    const statuses = parseEnumList(rawQuery?.status, ["pending", "approved", "rejected"] as const);
    const where = and(
      eq(paymentConfirmationsTable.tenantId, tenant.id),
      isNull(paymentConfirmationsTable.deletedAt),
      ...(statuses ? [inArray(paymentConfirmationsTable.status, statuses)] : []),
    );

    let rowsQ = this.db
      .select({
        id: paymentConfirmationsTable.id,
        paymentId: paymentConfirmationsTable.paymentId,
        contractId: paymentConfirmationsTable.contractId,
        amount: paymentConfirmationsTable.amount,
        method: paymentConfirmationsTable.method,
        reference: paymentConfirmationsTable.reference,
        note: paymentConfirmationsTable.note,
        proofName: paymentConfirmationsTable.proofName,
        status: paymentConfirmationsTable.status,
        reviewNote: paymentConfirmationsTable.reviewNote,
        reviewedAt: paymentConfirmationsTable.reviewedAt,
        createdAt: paymentConfirmationsTable.createdAt,
        dueDate: paymentsTable.dueDate,
        contractNumber: contractsTable.contractNumber,
      })
      .from(paymentConfirmationsTable)
      .leftJoin(paymentsTable, eq(paymentConfirmationsTable.paymentId, paymentsTable.id))
      .leftJoin(contractsTable, eq(paymentConfirmationsTable.contractId, contractsTable.id))
      .where(where)
      // `id` tiebreak on a non-unique `created_at`.
      .orderBy(
        (q.order === "asc" ? asc : desc)(paymentConfirmationsTable.createdAt),
        (q.order === "asc" ? asc : desc)(paymentConfirmationsTable.id),
      )
      .$dynamic();
    if (paged) rowsQ = rowsQ.limit(q.pageSize).offset((q.page - 1) * q.pageSize);

    const [rows, totalRow] = await Promise.all([
      rowsQ,
      paged ? this.db.select({ total: count() }).from(paymentConfirmationsTable).where(where)
            : Promise.resolve([{ total: 0 }]),
    ]);
    if (!paged) return rows;
    return { data: rows, page: q.page, pageSize: q.pageSize, total: Number(totalRow[0]?.total ?? 0) };
  }

  /** Tenant submits "I paid this installment" with an optional proof file. */
  @Post()
  @Throttle({ default: { limit: 20, ttl: 3600_000 } })
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("proof"))
  async create(
    @CurrentTenant() tenant: TenantPayload,
    @Body() body: any,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const paymentId = parseInt(body?.paymentId, 10);
    if (!paymentId) throw new BadRequestException("رقم الدفعة مطلوب");

    const [t] = await this.db.select().from(tenantsTable).where(eq(tenantsTable.id, tenant.id));
    if (!t || !t.phone) throw new BadRequestException("رقم الجوال غير مسجّل");

    // The payment must belong to a contract leased to this tenant.
    const [payment] = await this.db
      .select({
        id: paymentsTable.id,
        amount: paymentsTable.amount,
        status: paymentsTable.status,
        userId: paymentsTable.userId,
        contractId: paymentsTable.contractId,
      })
      .from(paymentsTable)
      .innerJoin(contractsTable, eq(paymentsTable.contractId, contractsTable.id))
      .where(and(
        eq(paymentsTable.id, paymentId),
        tenantContractsWhere(t),
        isNull(paymentsTable.deletedAt),
      ));
    if (!payment) throw new NotFoundException("الدفعة غير موجودة");
    if (payment.status === "paid") throw new BadRequestException("هذه الدفعة مسددة بالفعل");

    // Block a second request while one is still pending for the same payment.
    const [pending] = await this.db
      .select({ id: paymentConfirmationsTable.id })
      .from(paymentConfirmationsTable)
      .where(and(
        eq(paymentConfirmationsTable.paymentId, paymentId),
        eq(paymentConfirmationsTable.status, "pending"),
        isNull(paymentConfirmationsTable.deletedAt),
      ));
    if (pending) throw new BadRequestException("لديك طلب قيد المراجعة لهذه الدفعة");

    // Optional proof: PDF or image, max 25 MB (enforced by UploadsService).
    let proofKey: string | null = null;
    let proofName: string | null = null;
    if (file) {
      const okType = /^(application\/pdf|image\/(png|jpe?g|webp|heic))$/i.test(file.mimetype);
      if (!okType) throw new BadRequestException("المرفق يجب أن يكون PDF أو صورة");
      // Scoped to the LANDLORD's account (`payment.userId`), not the tenant:
      // the tenant has no account scope, and the landlord is who reads the
      // proof back. Without the prefix the key would be a legacy one from the
      // day it was written, and `/uploads/sign` would have to attribute it.
      const result = await this.uploads.upload(file, {
        folder: `payment-confirmations/${payment.contractId}`,
        scopeId: payment.userId,
      });
      proofKey = result.key;
      proofName = file.originalname;
    }

    const method = METHODS.includes(body?.method) ? body.method : null;

    const [row] = await this.db.insert(paymentConfirmationsTable).values({
      userId: payment.userId,
      tenantId: tenant.id,
      paymentId: payment.id,
      contractId: payment.contractId,
      amount: payment.amount,
      method,
      reference: body?.reference?.toString().trim() || null,
      note: body?.note?.toString().trim() || null,
      proofKey,
      proofName,
      status: "pending",
    }).returning();

    return row;
  }
}

/* ─────────────── Landlord side — review ─────────────── */

@ApiTags("payment-confirmations")
@ApiBearerAuth("user-jwt")
@Controller("payment-confirmations")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PaymentConfirmationsController {
  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    private readonly uploads: UploadsService,
  ) {}

  /**
   * Landlord lists incoming confirmation requests - paginated + searchable.
   *
   * Page size now comes from the shared list schema (default 25, cap 200)
   * rather than a local default of 10 with a cap of 100, so this list behaves
   * like every other one. Filters resolved in SQL: `search` (tenant name /
   * contract number / reference / receipt), `status`, `contractId`,
   * `paymentId`, `method`, and a `from`/`to` window on when the request was
   * submitted.
   */
  @Get()
  @RequirePermissions(PERMISSIONS.PAYMENTS_VIEW)
  async list(@CurrentUser() user: AuthUser, @Query() rawQuery: any) {
    const q = listQuerySchema.parse(rawQuery ?? {});
    const status: string | undefined =
      typeof rawQuery?.status === "string" && ["pending", "approved", "rejected"].includes(rawQuery.status)
        ? rawQuery.status : undefined;
    const search = q.search ?? "";
    const page = q.page;
    const pageSize = q.pageSize;
    // `status` stays a pagination trigger here: it always has been, and the
    // status tabs are this tab's primary navigation.
    const usePaginated = wantsPagination(rawQuery, ["search", "status"]);

    const baseWhere = and(
      eq(paymentConfirmationsTable.userId, scopeId(user)),
      isNull(paymentConfirmationsTable.deletedAt),
    );
    const conds = [baseWhere];
    if (status) conds.push(eq(paymentConfirmationsTable.status, status as any));
    if (search) {
      conds.push(or(
        ilike(tenantsTable.name, `%${search}%`),
        ilike(contractsTable.contractNumber, `%${search}%`),
        ilike(paymentConfirmationsTable.reference, `%${search}%`),
      ));
    }
    const filterContractIds = parseIdList(rawQuery?.contractId) ?? parseIdList(rawQuery?.contractIds);
    if (filterContractIds) conds.push(inArray(paymentConfirmationsTable.contractId, filterContractIds));
    // Sent but no usable id (`contractIds=0` — "nothing matches") is no rows, not no filter.
    else if (idListSentEmpty(rawQuery?.contractId) || idListSentEmpty(rawQuery?.contractIds)) conds.push(sql`false`);
    const paymentIds = parseIdList(rawQuery?.paymentId) ?? parseIdList(rawQuery?.paymentIds);
    if (paymentIds) conds.push(inArray(paymentConfirmationsTable.paymentId, paymentIds));
    const methods = parseEnumList(rawQuery?.method, METHODS);
    if (methods) conds.push(inArray(paymentConfirmationsTable.method, methods));
    const from = parseDateBound(rawQuery?.from);
    const to = parseDateBound(rawQuery?.to);
    if (from) conds.push(gte(paymentConfirmationsTable.createdAt, new Date(`${from}T00:00:00.000Z`)));
    if (to) conds.push(lte(paymentConfirmationsTable.createdAt, new Date(`${to}T23:59:59.999Z`)));
    const where = and(...conds);

    let rowsQ = this.db
      .select({
        id: paymentConfirmationsTable.id,
        paymentId: paymentConfirmationsTable.paymentId,
        contractId: paymentConfirmationsTable.contractId,
        amount: paymentConfirmationsTable.amount,
        method: paymentConfirmationsTable.method,
        reference: paymentConfirmationsTable.reference,
        note: paymentConfirmationsTable.note,
        proofKey: paymentConfirmationsTable.proofKey,
        proofName: paymentConfirmationsTable.proofName,
        status: paymentConfirmationsTable.status,
        reviewNote: paymentConfirmationsTable.reviewNote,
        reviewedAt: paymentConfirmationsTable.reviewedAt,
        createdAt: paymentConfirmationsTable.createdAt,
        dueDate: paymentsTable.dueDate,
        contractNumber: contractsTable.contractNumber,
        tenantName: tenantsTable.name,
        tenantPhone: tenantsTable.phone,
      })
      .from(paymentConfirmationsTable)
      .leftJoin(paymentsTable, eq(paymentConfirmationsTable.paymentId, paymentsTable.id))
      .leftJoin(contractsTable, eq(paymentConfirmationsTable.contractId, contractsTable.id))
      .leftJoin(tenantsTable, eq(paymentConfirmationsTable.tenantId, tenantsTable.id))
      .where(where)
      // `id` tiebreak - several confirmations can be submitted in the same
      // instant, and paging on `created_at` alone would shuffle them.
      .orderBy(desc(paymentConfirmationsTable.createdAt), desc(paymentConfirmationsTable.id))
      .$dynamic();
    if (usePaginated) rowsQ = rowsQ.limit(pageSize).offset((page - 1) * pageSize);

    const [rows, totalRow, statsRows] = await Promise.all([
      rowsQ,
      usePaginated ? this.db.select({ total: count() })
        .from(paymentConfirmationsTable)
        .leftJoin(contractsTable, eq(paymentConfirmationsTable.contractId, contractsTable.id))
        .leftJoin(tenantsTable, eq(paymentConfirmationsTable.tenantId, tenantsTable.id))
        .where(where) : Promise.resolve([{ total: 0 }]),
      // Per-status counts across all the landlord's requests (for the cards).
      usePaginated ? this.db.select({ status: paymentConfirmationsTable.status, cnt: count() })
        .from(paymentConfirmationsTable)
        .where(baseWhere)
        .groupBy(paymentConfirmationsTable.status) : Promise.resolve([]),
    ]);

    // A contract can span many units — attach them via contract_units
    // without multiplying the confirmation rows, plus a primary
    // unit/property surface for single-unit display.
    const contractIds = Array.from(new Set(rows.map((r) => r.contractId).filter((v): v is number => v != null)));
    const unitsByContract = new Map<number, any[]>();
    if (contractIds.length > 0) {
      const unitRows = await this.db
        .select({
          contractId: contractUnitsTable.contractId,
          unitId: unitsTable.id,
          unitNumber: unitsTable.unitNumber,
          propertyName: propertiesTable.name,
        })
        .from(contractUnitsTable)
        .innerJoin(unitsTable, eq(unitsTable.id, contractUnitsTable.unitId))
        .leftJoin(propertiesTable, eq(propertiesTable.id, unitsTable.propertyId))
        .where(inArray(contractUnitsTable.contractId, contractIds))
        .orderBy(contractUnitsTable.id);
      for (const u of unitRows) {
        const list = unitsByContract.get(u.contractId) ?? [];
        list.push(u);
        unitsByContract.set(u.contractId, list);
      }
    }
    const enriched = rows.map((row) => {
      const units = row.contractId != null ? (unitsByContract.get(row.contractId) ?? []) : [];
      const first: any = units[0] ?? null;
      return {
        ...row,
        units,
        unitId: first?.unitId ?? null,
        unitNumber: first?.unitNumber ?? null,
        propertyName: first?.propertyName ?? null,
      };
    });

    if (!usePaginated) return enriched;

    const stats = { pending: 0, approved: 0, rejected: 0 };
    for (const s of statsRows as Array<{ status: string; cnt: number }>) {
      if (s.status in stats) stats[s.status as keyof typeof stats] = Number(s.cnt);
    }
    return { data: enriched, page, pageSize, total: Number(totalRow[0]?.total ?? 0), stats };
  }

  /** Signed URL to view/download the proof attachment. */
  @Get(":id/proof")
  @RequirePermissions(PERMISSIONS.PAYMENTS_VIEW)
  async proof(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const [row] = await this.db
      .select()
      .from(paymentConfirmationsTable)
      .where(and(
        eq(paymentConfirmationsTable.id, parseInt(id, 10)),
        eq(paymentConfirmationsTable.userId, scopeId(user)),
        isNull(paymentConfirmationsTable.deletedAt),
      ));
    if (!row) throw new NotFoundException("الطلب غير موجود");
    if (!row.proofKey) throw new NotFoundException("لا يوجد مرفق");
    const url = await this.uploads.presignGet(row.proofKey);
    return { url, name: row.proofName };
  }

  /** Approve (marks the payment paid) or reject a confirmation request. */
  @Patch(":id")
  @RequirePermissions(PERMISSIONS.PAYMENTS_WRITE)
  async review(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: any) {
    if (body?.status !== "approved" && body?.status !== "rejected") {
      throw new BadRequestException("الحالة غير صحيحة");
    }
    const [row] = await this.db
      .select()
      .from(paymentConfirmationsTable)
      .where(and(
        eq(paymentConfirmationsTable.id, parseInt(id, 10)),
        eq(paymentConfirmationsTable.userId, scopeId(user)),
        isNull(paymentConfirmationsTable.deletedAt),
      ));
    if (!row) throw new NotFoundException("الطلب غير موجود");
    if (row.status !== "pending") throw new BadRequestException("تمت مراجعة هذا الطلب مسبقاً");

    const [updated] = await this.db.update(paymentConfirmationsTable)
      .set({
        status: body.status,
        reviewNote: body.reviewNote?.toString().trim() || null,
        reviewedAt: new Date(),
      })
      .where(eq(paymentConfirmationsTable.id, row.id))
      .returning();

    // Approving the request starts the billing cycle: it creates a DRAFT invoice
    // for the installment (carrying the tenant's proof) instead of marking the
    // installment paid directly. The landlord then continues the normal flow —
    // approve the invoice → collect → receipt voucher — which settles it.
    if (body.status === "approved") {
      const uid = scopeId(user);
      const [payment] = await this.db.select().from(paymentsTable)
        .where(and(eq(paymentsTable.id, row.paymentId), eq(paymentsTable.userId, uid), isNull(paymentsTable.deletedAt)));
      // Don't double-invoice: skip if this installment already has a live invoice.
      const [existingInv] = await this.db.select({ id: simpleInvoicesTable.id }).from(simpleInvoicesTable)
        .where(and(
          eq(simpleInvoicesTable.userId, uid),
          eq(simpleInvoicesTable.paymentId, row.paymentId),
          ne(simpleInvoicesTable.status, "cancelled"),
          isNull(simpleInvoicesTable.deletedAt),
        ));
      if (payment && !existingInv) {
        const [contract] = await this.db
          .select({ tenantName: contractsTable.tenantName, tenantId: contractsTable.tenantId, additionalFees: contractsTable.additionalFees })
          .from(contractsTable).where(eq(contractsTable.id, row.contractId));
        // READ the installment's VAT flag; do not assume it.
        //
        // The line was hard-coded `vat: false`. `zatcaLinesFromDoc` maps that to
        // ZATCA category `E` (exempt), and `runZatcaSubmission` skips a document
        // whose lines are all exempt as `not_required` — so a taxable
        // commercial installment, invoiced from a tenant's payment proof, was
        // coded exempt and never reached ZATCA at all. The same invoice raised
        // by the landlord through `POST /simple-invoices` carried 15% and was
        // cleared. Same installment, two different tax positions, decided by
        // which of the two people pressed a button.
        //
        // `payments.amount` is stored VAT-INCLUSIVE when the flag is on (see
        // `contracts/installments.ts`, which multiplies by 1.15 as it builds the
        // schedule), so the gross figure is the document TOTAL and the line
        // carries the net. Writing the gross into both, as this did, would have
        // asked `assertTotalMatchesItems` for another 15% on top at approval and
        // been refused there — the tenant's route to an invoice would simply
        // have stopped working the moment it started charging VAT.
        const gross = round2(Number(payment.amount));
        const vat = !!payment.vatEnabled;
        const net = vat ? round2(gross / 1.15) : gross;
        // A VAT-free fee states the treatment the landlord chose for it in the
        // contract (0% / exempt / out of scope, with ZATCA's reason).
        // Rent (no description) with VAT off is the residential lease — Article
        // 30, exactly as the web states it when the landlord raises the invoice.
        const treatment = vat ? { vatCategory: "S" as const }
          : !payment.description ? { vatCategory: "E" as const, exemptionReason: "VATEX-SA-30" }
          : feeLineTreatment(contract?.additionalFees, payment.description);
        const items = [{ description: payment.description || "إيجار", quantity: 1, unitPrice: net, amount: net, vat, ...treatment }];
        await this.db.transaction(async (tx) => {
          // Same lock key and key space as the billing module's `create`, so the
          // two cannot read the same MAX(number) at the same moment.
          await tx.execute(sql`select pg_advisory_xact_lock(${uid}, 1)`);
          await tx.insert(simpleInvoicesTable).values({
            userId: uid,
            number: await nextInvoiceNumber(tx, uid),
            type: "invoice",
            status: "draft",
            contractId: row.contractId,
            paymentId: row.paymentId,
            paymentIds: [row.paymentId],
            tenantId: contract?.tenantId ?? row.tenantId,
            tenantName: contract?.tenantName ?? null,
            items,
            subtotal: net.toFixed(2),
            total: gross.toFixed(2),
            issueDate: riyadhToday(),
            // The installment's own due date, which is what this invoice is
            // for. Left null, every invoice raised this way read as having no
            // due date and so never became overdue.
            dueDate: payment.dueDate ?? null,
            // Carry the tenant's payment proof onto the invoice so the landlord
            // sees it through to collection.
            attachmentKey: row.proofKey ?? null,
            notes: `من تأكيد دفع${row.reference ? ` · ${row.reference}` : ""}`,
          } as any);
        });
      }
    }

    // Notify the tenant of the landlord's decision — in-app row + push to the
    // device so it surfaces in the mobile app immediately.
    if (row.tenantId) {
      const amount = Number(row.amount || 0).toLocaleString("en-US");
      const approved = body.status === "approved";
      const note = body.reviewNote?.toString().trim();
      await notifyTenant(this.db, {
        userId: row.userId,
        tenantId: row.tenantId,
        type: approved ? "payment_approved" : "payment_rejected",
        title: approved ? "تم اعتماد دفعتك" : "للأسف، لم تُعتمد دفعتك",
        body: approved
          ? `اعتمد المؤجر دفعتك بمبلغ ${amount} ريال سعودي، وستُصدر الفاتورة قريبًا.`
          : `لم يعتمد المؤجر دفعتك بمبلغ ${amount} ريال سعودي.${note ? ` السبب: ${note}` : ""}`,
        data: { paymentId: row.paymentId, confirmationId: row.id },
      });
    }

    return updated;
  }
}

@Module({
  controllers: [TenantPaymentConfirmationsController, PaymentConfirmationsController],
})
export class PaymentConfirmationsModule {}
