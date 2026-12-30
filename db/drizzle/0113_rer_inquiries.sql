-- 0113: deed inquiries to the Real Estate Registry — «الاستعلامات العقارية» (31 Dec 2026).
--
-- rer_inquiries   one row per question an account asked RER's Verification service:
--                   deed       a title's details, by its registry number
--                   ownership  is this ID an owner of this title (yes / no)
--                   portfolio  the titles an ID owns
--                 `result` is the normalised answer, so opening it again never asks RER.
--                 `counted` rows make up the month's quota (rer.inquiries.ts).
--
-- Personal data: the ID's type and last four digits only. The full ID and the birth date go to RER
-- and are never stored. RER data is "Restricted": shown only to the account that asked.
-- Idempotent: safe to run on every boot (bootstrap.ts).

CREATE TABLE IF NOT EXISTS rer_inquiries (
  id                 serial PRIMARY KEY,
  account_id         integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by         integer REFERENCES users(id) ON DELETE SET NULL,
  kind               text NOT NULL CHECK (kind IN ('deed', 'ownership', 'portfolio')),
  real_estate_number text,
  owner_id           integer REFERENCES owners(id) ON DELETE SET NULL,
  subject_name       text,
  id_type            smallint,
  id_last4           text CHECK (id_last4 IS NULL OR length(id_last4) <= 4),
  consent            boolean NOT NULL DEFAULT false,
  outcome            text NOT NULL DEFAULT 'pending',
  counted            boolean NOT NULL DEFAULT true,
  environment        text NOT NULL,
  result             jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rer_inquiries_account_idx ON rer_inquiries (account_id, created_at DESC);
