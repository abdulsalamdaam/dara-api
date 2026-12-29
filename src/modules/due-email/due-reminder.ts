/** How many days before an installment the account holder can be reminded (users.due_reminder_days). */
export const REMINDER_DAYS = [7, 3, 1] as const;

/** A list of allowed days, without repeats, furthest first. Null when it is anything else. */
export function parseReminderDays(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  if (v.some((d) => !(REMINDER_DAYS as readonly unknown[]).includes(d))) return null;
  return REMINDER_DAYS.filter((d) => v.includes(d));
}
