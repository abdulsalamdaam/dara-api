import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { riyadhToday } from "../../common/payment-status";
import { EmailService, type DuePaymentLine } from "../email/email.service";
import { REMINDER_DAYS } from "./due-reminder";

const TICK_MS = 15 * 60_000;
const FIRST_RUN_MS = 3 * 60_000;
/** Riyadh hour (UTC+3) from which the day's emails go out. */
const SEND_FROM_HOUR = 8;
const DEPOSIT_DESC = "تأمين (وديعة)";

/**
 * Gates, read on every tick:
 *  - DUE_EMAIL_ENABLED=1        the scheduler runs at all (unset everywhere by default).
 *  - DUE_EMAIL_USERS=1,2        optional allow-list of account ids (staging: test accounts only —
 *                               staging is a copy of production, its addresses are real people).
 *  - DUE_EMAIL_REDIRECT=a@b.c   optional: every email goes to this address instead (staging).
 */
export function dueEmailEnabled(): boolean {
  return process.env.DUE_EMAIL_ENABLED === "1";
}
function allowList(): Set<number> | null {
  const raw = (process.env.DUE_EMAIL_USERS || "").trim();
  if (!raw) return null;
  return new Set(raw.split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0));
}
function redirectTo(): string | null {
  const r = (process.env.DUE_EMAIL_REDIRECT || "").trim();
  return r.includes("@") ? r : null;
}

export interface DueAccount { userId: number; email: string; name: string; lines: DuePaymentLine[] }

/**
 * Once a Riyadh day (from 08:00), emails every account holder whose rent
 * installments fall due that day (ClickUp z8rctezzzj) or in the number of days
 * they chose to be reminded ahead (z8rctf9qmp). One email per account per day
 * holds all of them, so an installment appears once for each chosen day.
 *
 *  - Account holders only (no employees, no Dara staff), active. Settings →
 *    Notifications: users.due_email_enabled = the due day, and
 *    users.due_reminder_days = any of 7, 3, 1 days ahead. They are independent.
 *  - Installments: not deleted, not demo, not the deposit, on an active
 *    contract, status pending / partially paid, with something left after
 *    part payments.
 *  - due_email_log (user, day) is claimed BEFORE sending: never twice a day,
 *    across restarts and instances; a failed send is not retried.
 */
@Injectable()
export class DueEmailService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("DueEmail");
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Drizzle,
    @Optional() private readonly email?: EmailService,
  ) {}

  onModuleInit(): void {
    if (!dueEmailEnabled()) return;
    this.first = setTimeout(() => void this.tick(), FIRST_RUN_MS);
    this.first.unref?.();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.running || !dueEmailEnabled()) return;
    const riyadhHour = (new Date().getUTCHours() + 3) % 24;
    if (riyadhHour < SEND_FROM_HOUR) return;
    this.running = true;
    try {
      const r = await this.runFor(riyadhToday());
      if (r.sent || r.failed) this.log.log(`${r.date}: ${r.accounts} accounts, ${r.sent} sent, ${r.failed} failed`);
    } catch (err: any) {
      if (err?.code !== "42P01") this.log.warn(`due email run failed: ${err?.message ?? err}`);
    } finally {
      this.running = false;
    }
  }

  /** One day's run: claim each account's (user, day) row, then send. */
  async runFor(date: string) {
    const allow = allowList();
    const accounts = (await this.accountsDue(date)).filter((a) => !allow || allow.has(a.userId));
    let sent = 0;
    let failed = 0;
    for (const a of accounts) {
      const claim: any = await this.db.execute(sql`
        insert into due_email_log (user_id, day, payments) values (${a.userId}, ${date}::date, ${a.lines.length})
        on conflict (user_id, day) do nothing returning user_id`);
      if (!(claim.rows ?? claim).length) continue; // already handled today
      const ok = await this.send(a, date, redirectTo());
      if (ok) {
        sent++;
        await this.db.execute(sql`update due_email_log set sent = true where user_id = ${a.userId} and day = ${date}::date`);
      } else failed++;
    }
    return { date, accounts: accounts.length, sent, failed };
  }

  async send(a: DueAccount, date: string, to?: string | null): Promise<boolean> {
    if (!this.email) return false;
    return this.email.sendDuePaymentsDigest(to || a.email, a.name, { date, lines: a.lines });
  }

  /**
   * Every eligible account with installments to mention on `date` (YYYY-MM-DD): due that day, or due in one
   * of the account's reminder days. With `onlyUserId` (admin check) the due-day switch is ignored.
   */
  async accountsDue(date: string, onlyUserId?: number): Promise<DueAccount[]> {
    const only = onlyUserId ? sql`and u.id = ${onlyUserId}` : sql``;
    const dueDay = onlyUserId ? sql`true` : sql`u.due_email_enabled`;
    const res: any = await this.db.execute(sql`
      select u.id as user_id, u.email, u.name,
             p.amount::text as amount, p.due_date::text as due_date, (p.due_date - ${date}::date) as days_left,
             (select coalesce(sum(pc.amount), 0)::text from payment_collections pc
               where pc.user_id = p.user_id and pc.payment_id = p.id) as collected,
             c.contract_number, t.name as tenant_name,
             (select string_agg(distinct pr.name || ' · ' || un.unit_number, '، ')
                from contract_units cu join units un on un.id = cu.unit_id
                join properties pr on pr.id = un.property_id
               where cu.contract_id = c.id) as place
        from payments p
        join users u on u.id = p.user_id
        join contracts c on c.id = p.contract_id and c.user_id = p.user_id
        left join tenants t on t.id = c.tenant_id
       where p.due_date between ${date}::date and ${date}::date + ${REMINDER_DAYS[0]}::int
         and ((p.due_date = ${date}::date and ${dueDay}) or (p.due_date - ${date}::date) = any(u.due_reminder_days))
         and p.deleted_at is null and not p.is_demo
         and p.status::text in ('pending', 'partially_paid')
         and coalesce(p.description, '') <> ${DEPOSIT_DESC}
         and c.deleted_at is null and c.status::text = 'active'
         and u.owner_user_id is null and u.is_active and u.account_status = 'active'
         and not exists (select 1 from roles r where r.id = u.role_id and r.key in ('admin', 'super_admin', 'demo'))
         and u.email like '%@%'
         ${only}
       order by u.id, p.due_date, t.name nulls last, p.id`);
    const byUser = new Map<number, DueAccount>();
    for (const x of res.rows ?? res) {
      const remaining = Math.round((Number(x.amount) - Number(x.collected)) * 100) / 100;
      if (!(remaining > 0)) continue;
      const id = Number(x.user_id);
      let a = byUser.get(id);
      if (!a) byUser.set(id, (a = { userId: id, email: String(x.email), name: String(x.name ?? ""), lines: [] }));
      a.lines.push({ tenantName: x.tenant_name ?? null, contractNumber: x.contract_number ?? null, place: x.place ?? null, remaining, dueDate: String(x.due_date), daysLeft: Number(x.days_left) });
    }
    return [...byUser.values()];
  }
}
