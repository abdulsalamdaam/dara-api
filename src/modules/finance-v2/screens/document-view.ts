import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { Sql } from "../hooks/sql";
import { fromHalalas, toHalalas } from "../money";

/**
 * Screen 06 «السند» (accountant report p. 13): one document with its journal
 * entry visible, its related documents and its activity.
 *
 * Addressed by the JOURNAL ENTRY id (`?entryId=`), which every finance-v2 list
 * already carries (journal, statements, ledgers) and from which the source is
 * found; or by a v2 document id (`?documentId=` = simple_invoices.id, what
 * V2DocumentsScreen lists) or any source (`?sourceType=&sourceId=`), resolved to
 * that source's first posted entry. A draft with no entry yet still answers,
 * with `entry: null`.
 *
 * The entry itself (lines, dimension names, source link) is the journal's own
 * `GET /finance/v2/journal/:id` (JournalQueryService.get), passed in as `getEntry`.
 * The activity list is the posting timeline (every entry on the same source:
 * posted, reversed, re-posted, with who and when) plus the audit_logs rows
 * written for that source; there is no separate per-document audit trail.
 */

export interface DocumentViewQuery { entryId?: unknown; documentId?: unknown; sourceType?: unknown; sourceId?: unknown }

const SOURCE_TYPES = new Set([
  "simple_invoice", "payment", "payment_collection", "contract", "expense", "landlord_payout", "tenant_credit_action", "write_off",
  "supplier_bill", "supplier_payment", "fixed_asset", "commission_transfer", "manual_journal", "opening_balance", "account_transfer",
]);

const id = (v: unknown, f: string): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new BadRequestException({ error: "BAD_ID", message: `${f} must be an id` });
  return n;
};

export async function documentView(q: Sql, scope: number, query: DocumentViewQuery, getEntry: (entryId: number) => Promise<any>) {
  let entryId = id(query.entryId, "entryId");
  let sourceType: string | null = null;
  let sourceId: number | null = null;
  const docId = id(query.documentId, "documentId");
  if (!entryId && docId) { sourceType = "simple_invoice"; sourceId = docId; }
  if (!entryId && !docId && query.sourceType) {
    sourceType = String(query.sourceType);
    if (!SOURCE_TYPES.has(sourceType)) throw new BadRequestException({ error: "BAD_SOURCE", message: "unknown sourceType" });
    sourceId = id(query.sourceId, "sourceId");
    if (!sourceId) throw new BadRequestException({ error: "ID_REQUIRED", message: "sourceId is required" });
  }
  if (!entryId && !sourceType) throw new BadRequestException({ error: "ID_REQUIRED", message: "entryId, documentId or sourceType+sourceId is required" });

  if (!entryId) {
    const [e] = await q.rows(
      `select id from journal_entries where user_id = $1 and source_type = $2 and source_id = $3 and reversal_of is null
        order by (status = 'posted') desc, id limit 1`, [scope, sourceType, sourceId]);
    entryId = e ? Number(e.id) : null;
  }
  const entry = entryId ? await getEntry(entryId) : null;
  if (entry) { sourceType = entry.sourceType; sourceId = entry.sourceId; }
  if (!entry && sourceType === "simple_invoice") {
    const [d] = await q.rows(`select 1 from simple_invoices where id = $1 and user_id = $2`, [sourceId, scope]);
    if (!d) throw new NotFoundException({ error: "DOCUMENT_NOT_FOUND", message: "Document not found" });
  } else if (!entry) {
    throw new NotFoundException({ error: "ENTRY_NOT_FOUND", message: "No journal entry for this document" });
  }

  // The source document's header.
  const lines: any[] = entry?.lines ?? [];
  const firstDim = (k: string) => lines.find((l) => l[k] != null)?.[k] ?? null;
  let header: any = { type: sourceType, kind: null, number: entry?.source?.number ?? entry?.entryNo ?? null, status: entry?.status ?? null,
    date: entry?.entryDate ?? null, total: entry?.total ?? null, tenantName: firstDim("tenantName"), tenantId: firstDim("tenantId"),
    contractId: firstDim("contractId"), contractNumber: firstDim("contractNumber"), ownerId: firstDim("ownerId"), ownerName: firstDim("ownerName"),
    propertyName: firstDim("propertyName"), unitNumber: firstDim("unitNumber"), route: entry?.source?.route ?? null, attachments: 0 };
  let collection: any = null;

  if (sourceType === "simple_invoice") {
    const [d] = await q.rows(
      `select si.id, si.number, si.kind, si.type::text as type, si.status::text as status, to_char(si.issue_date,'YYYY-MM-DD') as issue_date, si.total::text as total,
              si.subtotal::text as subtotal, si.tenant_name, si.tenant_id, si.contract_id, c.contract_number, si.attachment_key, si.zatca_status, si.items
         from simple_invoices si left join contracts c on c.id = si.contract_id and c.user_id = si.user_id
        where si.id = $1 and si.user_id = $2`, [sourceId, scope]);
    if (d) header = { ...header, kind: d.kind ?? d.type, number: d.number, status: d.status, date: d.issue_date ?? header.date, total: d.total, subtotal: d.subtotal,
      tenantName: d.tenant_name ?? header.tenantName, tenantId: d.tenant_id ?? header.tenantId, contractId: d.contract_id ?? header.contractId,
      contractNumber: d.contract_number ?? header.contractNumber, attachments: d.attachment_key ? 1 : 0, zatcaStatus: d.zatca_status ?? null,
      items: Array.isArray(d.items) ? d.items : [] };
  }
  if (sourceType === "payment_collection") {
    const [c] = await q.rows(
      `select pc.id, pc.amount::text as amount, to_char(pc.collected_date,'YYYY-MM-DD') as date, pc.method, pc.receipt_number, pc.attachment_key, pc.notes,
              pc.payment_id, p.amount::text as installment, to_char(p.due_date,'YYYY-MM-DD') as due_date, p.contract_id,
              (select coalesce(sum(x.amount), 0)::text from payment_collections x where x.payment_id = pc.payment_id and x.user_id = pc.user_id) as collected_total,
              si.id as invoice_id, si.number as invoice_number
         from payment_collections pc left join payments p on p.id = pc.payment_id and p.user_id = pc.user_id
         left join simple_invoices si on si.id = pc.invoice_id and si.user_id = pc.user_id
        where pc.id = $1 and pc.user_id = $2`, [sourceId, scope]);
    if (c) {
      const bank = lines.find((l) => l.bankAccountId != null && Number(l.debit) > 0) ?? null;
      const [b] = bank ? await q.rows(`select is_trust from bank_accounts where id = $1 and user_id = $2`, [bank.bankAccountId, scope]) : [];
      header = { ...header, kind: "receipt", number: c.receipt_number ?? header.number, date: c.date, total: c.amount, attachments: c.attachment_key ? 1 : 0 };
      collection = {
        amount: c.amount, date: c.date, method: c.method ?? null, notes: c.notes ?? null,
        installment: c.payment_id ? { paymentId: Number(c.payment_id), amount: c.installment, dueDate: c.due_date, collected: c.collected_total,
          remaining: fromHalalas(Math.max(0, toHalalas(c.installment ?? "0") - toHalalas(c.collected_total ?? "0"))) } : null,
        receivedInto: bank ? { bankAccountId: Number(bank.bankAccountId), code: bank.code, nameAr: bank.bankAccountNameAr ?? bank.nameAr, nameEn: bank.bankAccountNameEn ?? bank.nameEn, isTrust: b?.is_trust === true } : null,
        invoice: c.invoice_id ? { id: Number(c.invoice_id), number: c.invoice_number } : null,
        landlord: header.ownerId ? { id: Number(header.ownerId), name: header.ownerName } : null,
      };
    }
  }
  if (sourceType === "landlord_payout") {
    const [p] = await q.rows(`select amount::text as amount, transfer_date, method, reference, notes from landlord_payouts where id = $1 and user_id = $2`, [sourceId, scope]);
    if (p) header = { ...header, kind: "payout", date: p.transfer_date ?? header.date, total: p.amount, method: p.method ?? null, reference: p.reference ?? null };
  }

  // Timeline: every entry on the same source, and audit rows for it.
  const tl = sourceType && sourceId ? await q.rows(
    `select e.id, e.entry_no, e.event, e.status, e.reversal_of, e.posted_at, e.created_by, u.name as actor, to_char(e.entry_date,'YYYY-MM-DD') as entry_date, e.total::text as total
       from journal_entries e left join users u on u.id = e.created_by
      where e.user_id = $1 and e.source_type = $2 and e.source_id = $3 order by e.posted_at nulls last, e.id`, [scope, sourceType, sourceId]) : [];
  const timeline: any[] = tl.map((e: any) => ({
    at: e.posted_at ? new Date(e.posted_at).toISOString() : null, kind: e.reversal_of ? "reversed" : "posted", entryId: Number(e.id), entryNo: e.entry_no,
    event: e.event, actor: e.actor ?? null, date: e.entry_date, total: e.total,
  }));
  if (sourceId) {
    const audit = await q.rows(
      `select a.created_at, a.action, a.method, a.path, u.name as actor from audit_logs a left join users u on u.id = a.actor_user_id
        where a.owner_user_id = $1 and a.entity_id = $2::text and a.path ~ $3 order by a.created_at limit 50`,
      [scope, String(sourceId), auditPath(sourceType)]).catch(() => []);
    for (const a of audit) timeline.push({ at: new Date(a.created_at).toISOString(), kind: "audit", action: a.action, method: a.method, path: a.path, actor: a.actor ?? null });
  }
  timeline.sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));

  const related: Array<{ kind: string; id: number | null; label: string | null; count?: number }> = [];
  if (header.contractId) related.push({ kind: "contract", id: Number(header.contractId), label: header.contractNumber ?? null });
  if (collection?.invoice) related.push({ kind: "claim", id: collection.invoice.id, label: collection.invoice.number });
  if (entry) related.push({ kind: "entry", id: Number(entry.id), label: entry.entryNo });
  if (header.ownerId) related.push({ kind: "landlord", id: Number(header.ownerId), label: header.ownerName ?? null });
  related.push({ kind: "attachments", id: null, label: null, count: header.attachments ?? 0 });

  return { entryId: entry ? Number(entry.id) : null, sourceType, sourceId, header, collection, entry, related, timeline };
}

function auditPath(t: string | null): string {
  switch (t) {
    case "simple_invoice": return "(simple-invoices|invoices|billing)";
    case "payment_collection": return "collections";
    case "landlord_payout": return "landlord-payouts";
    case "expense": return "expenses";
    case "supplier_bill": return "bills";
    case "supplier_payment": return "supplier-payments";
    case "manual_journal": case "opening_balance": return "manual-journals";
    default: return "^$";
  }
}
