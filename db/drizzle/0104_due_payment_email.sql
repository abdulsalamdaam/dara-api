-- 0104: a daily email to the account holder when rent installments fall due (30 Nov 2026).
--
-- users.due_email_enabled   the account holder's switch in Settings → Notifications (on by default)
-- due_email_log             one row per account per Riyadh day — claimed BEFORE the email is
--                           sent, so a restart or a second instance never sends twice.
--
-- Idempotent: safe to run on every boot (bootstrap.ts).

ALTER TABLE users ADD COLUMN IF NOT EXISTS due_email_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS due_email_log (
  user_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        date    NOT NULL,
  payments   integer NOT NULL DEFAULT 0,
  sent       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);
