import { fromHalalas, toHalalas } from "../money";
import type { Sql } from "../hooks/sql";
import type { Fv2Pool } from "../db";
import { clientMoneyPosition } from "../client-money";
import { riyadhToday } from "../dates";

/**
 * Screen 05 «البنوك والصندوق» (accountant report p. 12): one card per active
 * bank / cash account with what the ledger says (balance, in / out this month,
 * read from its GL account's journal lines — the same lines the bank accounts
 * list sums), its last reconciled statement and open statement lines; the
 * trust account adds the client-money breakdown (client-money.ts, R16).
 * Both plans. Read-only.
 */
export interface BankCard {
  id: number; kind: "bank" | "cash"; nameAr: string; nameEn: string | null; glCode: string | null; isTrust: boolean; isDefault: boolean;
  balance: string; inMonth: string; outMonth: string; lastMove: string | null;
  lastReconciledTo: string | null; openStatementId: number | null; unmatchedLines: number;
}

/**
 * A line of an entry that was reversed inside the same window, or of the reversal itself (accountant 30 Nov 2026,
 * عقاري note 3): an edited expense posts −115 / +115 / −115, so in / out read the movement that stuck (in 17,500,
 * out 115, as on the bank statement) and the balance is unchanged. A reversal of an earlier month still counts.
 */
const PAIRED = `exists (select 1 from journal_entries e join journal_entries o on o.user_id = e.user_id
                   and (o.id = e.reversal_of or o.id = e.reversed_by)
                  where e.id = l.entry_id and e.user_id = l.user_id and o.entry_date between $2::date and $3::date)`;

export async function banksOverview(q: Sql, pool: Fv2Pool, scope: number, today = riyadhToday()) {
  const start = `${today.slice(0, 7)}-01`;
  const rows = await q.rows(
    `select b.id, b.kind, b.name_ar, b.name_en, b.is_trust, b.is_default, a.code as gl_code,
            coalesce((select sum(l.debit - l.credit) from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id), 0)::text as balance,
            coalesce((select sum(l.debit) from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id and l.entry_date between $2::date and $3::date
                        and not ${PAIRED}), 0)::text as din,
            coalesce((select sum(l.credit) from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id and l.entry_date between $2::date and $3::date
                        and not ${PAIRED}), 0)::text as dout,
            (select to_char(max(l.entry_date),'YYYY-MM-DD') from journal_lines l where l.user_id = b.user_id and l.account_id = b.gl_account_id) as last_move,
            (select to_char(max(s.period_to),'YYYY-MM-DD') from bank_statements s where s.user_id = b.user_id and s.bank_account_id = b.id and s.status = 'reconciled') as rec_to,
            (select max(s.id) from bank_statements s where s.user_id = b.user_id and s.bank_account_id = b.id and s.status = 'open') as open_id,
            (select count(*)::int from bank_statement_lines sl join bank_statements s on s.id = sl.statement_id and s.user_id = sl.user_id
              where sl.user_id = b.user_id and s.bank_account_id = b.id and s.status = 'open' and sl.match_status = 'unmatched') as unmatched
       from bank_accounts b left join accounts a on a.id = b.gl_account_id and a.user_id = b.user_id
      where b.user_id = $1 and b.is_active
      order by b.is_trust desc, (b.kind = 'bank') desc, b.is_default desc, b.id`, [scope, start, today]);
  const cards: BankCard[] = rows.map((r: any) => ({
    id: Number(r.id), kind: r.kind, nameAr: r.name_ar, nameEn: r.name_en ?? null, glCode: r.gl_code ?? null, isTrust: r.is_trust === true, isDefault: r.is_default === true,
    balance: fromHalalas(toHalalas(r.balance)), inMonth: fromHalalas(toHalalas(r.din)), outMonth: fromHalalas(toHalalas(r.dout)), lastMove: r.last_move ?? null,
    lastReconciledTo: r.rec_to ?? null, openStatementId: r.open_id == null ? null : Number(r.open_id), unmatchedLines: Number(r.unmatched ?? 0),
  }));
  const cm = await clientMoneyPosition(pool, scope, today);
  const trust = cm.applicable
    ? { applicable: true, trustBalance: fromHalalas(cm.trustBal), landlordsDue: fromHalalas(cm.lp), deposits: fromHalalas(cm.dep), transit: fromHalalas(cm.transit),
        // Every part of what the trust account should hold, so the card's lines add up to the balance (note 1: the
        // landlord bills still unpaid were missing — 14,425 + 2,000 + 575 = 17,000).
        unpaidBills: fromHalalas(cm.unpaidBills), tenantCredits: fromHalalas(cm.tenantCredits), opening: fromHalalas(cm.opening), expected: fromHalalas(cm.expected),
        officeInTrust: fromHalalas(cm.officeInTrust), difference: fromHalalas(cm.trustBal - cm.expected), covered: cm.trustBal === cm.expected }
    : { applicable: false, notApplicable: cm.notApplicable };
  return { generatedAt: new Date().toISOString(), month: today.slice(0, 7), cards, trust };
}
