-- Campaign (Dec 2026): versioned legal documents and consent records,
-- promotions (first year paid, second year free), refund requests, and the
-- points wallet for paid external inquiries.
--
-- Additive and idempotent; no existing table is altered. Applied at boot after
-- 0109 by src/database/bootstrap.ts. The first texts, the (inactive) promotion
-- and the (inactive) points catalog are inserted by CampaignSeedService.

CREATE TABLE IF NOT EXISTS legal_documents (
  key text PRIMARY KEY,
  title_ar text NOT NULL,
  title_en text NOT NULL,
  -- where consent is collected: signup | purchase | promo | points
  consent_at text[] NOT NULL DEFAULT '{}',
  sort integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS legal_document_versions (
  id serial PRIMARY KEY,
  document_key text NOT NULL REFERENCES legal_documents(key),
  version integer NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  title_ar text NOT NULL,
  title_en text NOT NULL,
  body_ar text NOT NULL,
  body_en text NOT NULL,
  change_note text,
  -- a material change asks everyone for consent again
  is_material boolean NOT NULL DEFAULT true,
  effective_at timestamptz,
  published_at timestamptz,
  published_by integer,
  created_by integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS legal_versions_one_draft ON legal_document_versions (document_key) WHERE status = 'draft';

-- A published version is evidence of what people agreed to: it can never change.
CREATE OR REPLACE FUNCTION legal_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN RAISE EXCEPTION 'a published legal version cannot be changed'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS legal_version_immutable ON legal_document_versions;
CREATE TRIGGER legal_version_immutable BEFORE UPDATE OR DELETE ON legal_document_versions
  FOR EACH ROW EXECUTE FUNCTION legal_version_immutable();

-- user_id has no FK on purpose: the record outlives the account.
CREATE TABLE IF NOT EXISTS legal_consents (
  id serial PRIMARY KEY,
  user_id integer NOT NULL,
  version_id integer NOT NULL REFERENCES legal_document_versions(id),
  document_key text NOT NULL,
  version integer NOT NULL,
  source text NOT NULL,
  payment_id integer,
  ip text,
  user_agent text,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, version_id)
);
CREATE INDEX IF NOT EXISTS legal_consents_doc_idx ON legal_consents (document_key, accepted_at DESC);

CREATE TABLE IF NOT EXISTS promotions (
  id serial PRIMARY KEY,
  key text NOT NULL UNIQUE,
  name_ar text NOT NULL,
  name_en text NOT NULL,
  summary_ar text NOT NULL DEFAULT '',
  summary_en text NOT NULL DEFAULT '',
  bonus_months integer NOT NULL CHECK (bonus_months BETWEEN 1 AND 24),
  -- empty = every payable plan
  plans text[] NOT NULL DEFAULT '{}',
  cycles text[] NOT NULL DEFAULT '{yearly}',
  new_customers_only boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT false,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One row per payment opened under an offer; granted when the payment settles.
CREATE TABLE IF NOT EXISTS promotion_redemptions (
  payment_id integer PRIMARY KEY REFERENCES subscription_payments(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  promotion_id integer NOT NULL REFERENCES promotions(id),
  bonus_months integer NOT NULL,
  new_customers_only boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'granted', 'not_granted', 'revoked')),
  granted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS promotion_redemptions_once ON promotion_redemptions (user_id, promotion_id) WHERE status IN ('granted', 'revoked');

CREATE TABLE IF NOT EXISTS refund_requests (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_id integer NOT NULL REFERENCES subscription_payments(id),
  kind text NOT NULL CHECK (kind IN ('subscription', 'points')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'refunded', 'rejected')),
  paid_amount numeric(12,2) NOT NULL,
  refund_amount numeric(12,2) NOT NULL,
  decided_by integer,
  decided_at timestamptz,
  decision_note text,
  refunded_at timestamptz,
  refund_reference text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS refund_requests_open_uniq ON refund_requests (payment_id) WHERE status <> 'rejected';

CREATE TABLE IF NOT EXISTS point_services (
  key text PRIMARY KEY,
  name_ar text NOT NULL,
  name_en text NOT NULL,
  description_ar text NOT NULL DEFAULT '',
  description_en text NOT NULL DEFAULT '',
  cost integer NOT NULL CHECK (cost > 0),
  is_active boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS point_packs (
  id serial PRIMARY KEY,
  name_ar text NOT NULL,
  name_en text NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  -- before VAT, like every other price
  price_sar numeric(12,2) NOT NULL CHECK (price_sar > 0),
  is_active boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS point_lots (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_id integer UNIQUE REFERENCES subscription_payments(id),
  points integer NOT NULL CHECK (points > 0),
  remaining integer NOT NULL CHECK (remaining >= 0 AND remaining <= points),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS point_lots_user_idx ON point_lots (user_id) WHERE remaining > 0;

CREATE TABLE IF NOT EXISTS point_ledger (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('purchase', 'grant', 'consume', 'release', 'expire', 'refund', 'adjust')),
  delta integer NOT NULL,
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  service_key text,
  payment_id integer,
  ref text,
  note text,
  actor_id integer,
  -- which lots a consumption took from: [{lotId, points}]
  lots jsonb,
  -- a consumption is a hold until the provider answered
  settled_at timestamptz,
  reverses_id integer UNIQUE REFERENCES point_ledger(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS point_ledger_user_idx ON point_ledger (user_id, id DESC);
