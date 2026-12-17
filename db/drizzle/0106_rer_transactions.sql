-- 0106: RER (السجل العقاري) ownership-transfer transactions for the market map (17 Dec 2026).
--
-- rer_transactions   one row per transfer RER reports (sale, gift, inheritance), pulled by the
--                    background sync from /transactions — never typed by a user. tx_key is a hash of
--                    the transfer's identity, so a re-run or an overlapping window upserts, not duplicates.
--                    lat/lng: the parcel's centroid (WGS84) from RER's UTM corners; polygon: the corners.
-- rer_sync_state     per region: the window already pulled and the last run's outcome.
--
-- RER data is "Restricted": it stays in this database and is shown only inside signed-in accounts.
-- Idempotent: safe to run on every boot (bootstrap.ts).

CREATE TABLE IF NOT EXISTS rer_transactions (
  id                 bigserial PRIMARY KEY,
  tx_key             text NOT NULL UNIQUE,
  region_code        text NOT NULL,
  city_code          text,
  city_ar            text,
  city_en            text,
  district_code      text,
  district_ar        text,
  district_en        text,
  tx_date            date NOT NULL,
  tx_at              timestamp,
  amount             numeric(16,2) NOT NULL DEFAULT 0,
  transfer_type      smallint,
  real_estate_number text,
  area               numeric(14,3),
  re_type            smallint,
  re_type_ar         text,
  re_type_en         text,
  re_usage           smallint,
  re_usage_ar        text,
  re_usage_en        text,
  floors             integer,
  transactions_on_re integer,
  plan_number        text,
  parcel_number      text,
  block_number       text,
  lat                double precision,
  lng                double precision,
  polygon            jsonb,
  fetched_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rer_tx_region_date_idx   ON rer_transactions (region_code, tx_date DESC);
CREATE INDEX IF NOT EXISTS rer_tx_city_date_idx     ON rer_transactions (city_code, tx_date DESC);
CREATE INDEX IF NOT EXISTS rer_tx_district_date_idx ON rer_transactions (district_code, tx_date DESC);
CREATE INDEX IF NOT EXISTS rer_tx_latlng_idx        ON rer_transactions (lat, lng) WHERE lat IS NOT NULL;

CREATE TABLE IF NOT EXISTS rer_sync_state (
  region_code  text PRIMARY KEY,
  synced_from  date,
  synced_to    date,
  recent_at    timestamptz,
  last_run_at  timestamptz,
  last_status  text,
  last_error   text,
  last_rows    integer,
  last_calls   integer,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
