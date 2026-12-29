-- 0112: reminders before a rent installment falls due (owner, 29 Dec 2026).
--
-- users.due_reminder_days   how many days ahead the account holder is reminded: any of 7, 3, 1
--                           (Settings → Notifications). Empty = no early reminder. Default: 3 days.
--                           The due-day email keeps its own switch (users.due_email_enabled, 0104).
--
-- An account that had already turned the due-payments email off starts with no reminders.
-- Idempotent: the column and that choice are set once, never again on later boots.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = 'users'::regclass AND attname = 'due_reminder_days' AND NOT attisdropped
  ) THEN
    ALTER TABLE users ADD COLUMN due_reminder_days integer[] NOT NULL DEFAULT '{3}';
    UPDATE users SET due_reminder_days = '{}' WHERE NOT due_email_enabled;
  END IF;
END $$;
