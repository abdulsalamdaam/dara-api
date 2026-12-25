/**
 * A credit note on rent that was written off (accountant, 26 Dec 2026).
 *
 * The note corrects the revenue, the write-off says the revenue was right but uncollectable: the two may not fall on
 * the same amount. A note may use what the write-off left of the rent; the part of it that falls on written-off rent
 * is refused (409 FINANCE_V2_CREDIT_ON_WRITTEN_OFF) unless the user asks, in the same approval, to reverse that much
 * of the write-off. Example: rent 1,000 written off, note 400 → write-off 600, note 400.
 *
 * The reversal is a `finance_write_offs` row with a negative amount (`reverses_id`), posted by E24 the other way
 * round, so each sum over write-offs (remaining, aging, R23, statements) needs no change of its own.
 * Dara posts no VAT relief on bad debts (E24 has no VAT line), so there is no tax adjustment to reverse with it.
 */
import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { LedgerEvent } from "../ledger-emitter.service";
import type { Sql } from "../hooks/sql";
import { loadSettings } from "../hooks/facts-loader";
import { writeOffEvents } from "../tier1/credit-events";
import { fromHalalas, toHalalas } from "../money";

export interface CreditOnWrittenOff {
  /** Written off on the rent the note's invoice covers, net of earlier reversals (halalas). */
  writtenOff: number;
  /** The part of this note that falls on it: what has to be reversed (halalas). */
  reverse: number;
}

/** How much of a note falls on written-off rent. `open` = rent − collected − written off − earlier notes. */
export function creditOnWrittenOff(note: number, writtenOff: number, open: number): CreditOnWrittenOff {
  return { writtenOff, reverse: Math.min(Math.max(0, writtenOff), Math.max(0, note - Math.max(0, open))) };
}

/**
 * Before a credit note is confirmed, inside the transaction that confirms it. Nothing to do → no events. Written-off
 * rent under the note: refused, or reversed by that much when `ask` (approve capability needed, as for the write-off).
 */
export async function reverseWriteOffForNote(
  q: Sql, scope: number, note: { id: number; number: string; total: string; billingReference: string | null; issueDate: string | null },
  opts: { ask: boolean; canApprove: boolean; actorId: number; today: string },
): Promise<{ reversals: number[]; events: LedgerEvent[] }> {
  const none = { reversals: [], events: [] };
  if (!note.billingReference) return none;
  const [inv] = await q.rows(
    `select payment_id, coalesce(payment_ids, '[]'::jsonb) as payment_ids from simple_invoices
      where user_id = $1 and number = $2 and type = 'invoice' and status = 'confirmed' and deleted_at is null
        and coalesce(kind, 'invoice') in ('invoice','manual','rent_receipt') order by id limit 1`,
    [scope, note.billingReference],
  );
  if (!inv) return none;
  const ids: number[] = Array.isArray(inv.payment_ids) && inv.payment_ids.length ? inv.payment_ids.map(Number) : inv.payment_id ? [Number(inv.payment_id)] : [];
  if (!ids.length) return none;
  // The installments are locked so a write-off or another note on the same rent waits for this one.
  await q.rows(`select id from payments where user_id = $1 and id = any($2::int[]) order by id for update`, [scope, ids]);
  const offs = await q.rows(
    `select w.id, w.tenant_id, w.contract_id, w.owner_id, w.payment_ids, to_char(w.written_off_on,'YYYY-MM-DD') as on,
            (w.amount + coalesce((select sum(r.amount) from finance_write_offs r where r.reverses_id = w.id and r.user_id = w.user_id), 0))::text as left
       from finance_write_offs w where w.user_id = $1 and w.reverses_id is null and w.payment_ids && $2::int[] order by w.id desc`,
    [scope, ids],
  );
  const writtenOff = offs.reduce((t: number, w: any) => t + toHalalas(w.left), 0);
  if (writtenOff <= 0) return none;
  const [m] = await q.rows(
    `select (select coalesce(sum(amount), 0) from payments where user_id = $1 and id = any($2::int[]))::text as amount,
            (select coalesce(sum(amount), 0) from payment_collections where user_id = $1 and payment_id = any($2::int[]))::text as collected,
            (select coalesce(sum(greatest(0, reported_amount)), 0) from finance_ejar_settlements
              where user_id = $1 and payment_id = any($2::int[]) and reported_status = 'partially_paid')::text as ejar,
            (select coalesce(sum(total), 0) from simple_invoices where user_id = $1 and type = 'credit' and status = 'confirmed'
              and deleted_at is null and billing_reference = $3 and id <> $4)::text as credited`,
    [scope, ids, note.billingReference, note.id],
  );
  const open = toHalalas(m.amount) - toHalalas(m.collected) - toHalalas(m.ejar) - toHalalas(m.credited) - writtenOff;
  const x = creditOnWrittenOff(toHalalas(note.total), writtenOff, open);
  if (x.reverse <= 0) return none;
  if (!opts.ask) {
    const [total, off, rev, max] = [toHalalas(note.total), x.writtenOff, x.reverse, toHalalas(note.total) - x.reverse].map(fromHalalas);
    const lower = toHalalas(max) > 0;
    throw new ConflictException({
      error: "FINANCE_V2_CREDIT_ON_WRITTEN_OFF",
      message: `الإشعار ${total} ر.س يقع منه ${rev} ر.س على إيجار مشطوب. اعكس ${rev} من الشطب أولاً${lower ? `، أو خفّض الإشعار إلى ${max} كحد أقصى` : ""} · `
        + `${rev} SAR of this ${total} SAR credit note falls on rent already written off. Reverse ${rev} of the write-off first${lower ? `, or lower the note to ${max} at most` : ""}`,
      writtenOff: off, reverse: rev, writtenOffAfter: fromHalalas(x.writtenOff - x.reverse), creditTotal: total, maxWithoutReversal: max, canReverse: opts.canApprove,
    });
  }
  if (!opts.canApprove) {
    throw new ForbiddenException({ error: "FINANCE_V2_CAPABILITY", message: "عكس الشطب يتطلب صلاحية الاعتماد في المحاسبة · Reversing a write-off needs the accounting approve permission" });
  }
  const s = await loadSettings(q, scope);
  const out = { reversals: [] as number[], events: [] as LedgerEvent[] };
  let left = x.reverse;
  for (const w of offs) {
    const take = Math.min(left, toHalalas(w.left));
    if (take <= 0) continue;
    left -= take;
    // Dated with the note (never before the write-off), so a month closed between the two shows both or neither.
    const noteOn = note.issueDate ?? opts.today;
    const [r] = await q.rows(
      `insert into finance_write_offs (user_id, tenant_id, contract_id, owner_id, payment_ids, amount, written_off_on, reason, created_by, approved_by, reverses_id, credit_note_id)
       values ($1, $2, $3, $4, $5::int[], $6, $7, $8, $9, $9, $10, $11) returning id`,
      [scope, w.tenant_id, w.contract_id, w.owner_id, w.payment_ids, fromHalalas(-take), noteOn < w.on ? w.on : noteOn,
        `عكس جزئي للشطب بسبب الإشعار الدائن ${note.number} · Write-off reversed for credit note ${note.number}`, opts.actorId, Number(w.id), note.id],
    );
    out.reversals.push(Number(r.id));
    if (s) out.events.push(...((await writeOffEvents(q, scope, s, Number(r.id)))?.events ?? []));
  }
  return out;
}
