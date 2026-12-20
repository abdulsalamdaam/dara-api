-- 0108: REGA rental indicators («المؤشر التفصيلي» on rei.sakani.sa) — 21 Dec 2026.
--
-- Public statistics REGA publishes from documented Ejar leases: per city and per district,
-- per month and unit type (apartment, villa, shop …): number of deals, total rent and the
-- average annual rent, plus low/mid/high price bands for the latest month.
-- Pulled by RegaSyncService from REGA's public API (100 calls per hour per endpoint per IP),
-- so a full pass is a queue of tasks worked through over a day or two, never one big scrape.
--
-- rega_places      regions, cities and districts (REGA ids); districts/cities carry a simplified
--                  outline (WGS84 rings) and a centre from NHC's GIS, for the map.
-- rega_indicators  one row per (month, place, unit type). source: 'chart' (12-month series call)
--                  or 'details' (single-month call — has the price bands). Details wins.
-- rega_brokers     licensed brokers active per place and month (REGA's own count).
-- rega_sync_runs   one row per pass (monthly / manual / backfill), with its progress.
-- rega_sync_tasks  the queue: one row per API call a run still has to make.
-- rega_quota       what REGA's rate-limit headers last said, per endpoint.
--
-- Idempotent: safe to run on every boot (bootstrap.ts).

CREATE TABLE IF NOT EXISTS rega_places (
  kind        text NOT NULL,              -- region | city | district
  id          integer NOT NULL,           -- lkRegionId / lkCityId / lkDistrictId
  region_id   integer,
  city_id     integer,
  code        text,                       -- REGA's own code (regioN_ID / citycode / districT_ID)
  name_ar     text,
  name_en     text,
  lat         double precision,
  lng         double precision,
  outline     jsonb,                      -- [[[lng,lat],…],…] simplified rings
  outline_at  timestamptz,
  active      boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS rega_places_city_idx ON rega_places (city_id) WHERE kind = 'district';

CREATE TABLE IF NOT EXISTS rega_indicators (
  id              bigserial PRIMARY KEY,
  period          date NOT NULL,          -- first day of the month
  place_kind      text NOT NULL,          -- city | district
  place_id        integer NOT NULL,
  city_id         integer NOT NULL,
  unit_type       text NOT NULL,          -- appartment, studio, duplex, villa, floor, shop, office_space, trade_exhibition
  usage           smallint,               -- 0 residential, 1 commercial
  deals           integer NOT NULL DEFAULT 0,   -- REGA sumDeals
  units           integer,                -- REGA sumMaxCount (the divisor of avg)
  total_rent      numeric(18,2),
  avg_rent        numeric(14,2),          -- REGA avg: annual rent per unit (SAR); per m² for commercial
  bands           jsonb,                  -- [{band:1..3, min, max, avg, share}]
  change_percent  numeric(10,4),
  source          text NOT NULL DEFAULT 'chart',
  fetched_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period, place_kind, place_id, unit_type)
);
CREATE INDEX IF NOT EXISTS rega_indicators_city_idx ON rega_indicators (city_id, period, unit_type);
CREATE INDEX IF NOT EXISTS rega_indicators_place_idx ON rega_indicators (place_kind, place_id, unit_type, period);

CREATE TABLE IF NOT EXISTS rega_brokers (
  period      date NOT NULL,
  place_kind  text NOT NULL,
  place_id    integer NOT NULL,
  total       integer NOT NULL DEFAULT 0,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (period, place_kind, place_id)
);

CREATE TABLE IF NOT EXISTS rega_sync_runs (
  id            serial PRIMARY KEY,
  kind          text NOT NULL,            -- monthly | manual
  period        date NOT NULL,            -- the latest month this run pulls
  status        text NOT NULL DEFAULT 'running',  -- running | done | cancelled | failed
  total         integer NOT NULL DEFAULT 0,
  done          integer NOT NULL DEFAULT 0,
  failed        integer NOT NULL DEFAULT 0,
  rows_written  integer NOT NULL DEFAULT 0,
  triggered_by  integer,
  last_error    text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);

CREATE TABLE IF NOT EXISTS rega_sync_tasks (
  id          bigserial PRIMARY KEY,
  run_id      integer NOT NULL REFERENCES rega_sync_runs(id) ON DELETE CASCADE,
  endpoint    text NOT NULL,              -- cities | districts | outline | chart | details | brokers
  place_kind  text NOT NULL,
  place_id    integer NOT NULL,
  city_id     integer,
  status      text NOT NULL DEFAULT 'pending',  -- pending | done | error
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  done_at     timestamptz,
  UNIQUE (run_id, endpoint, place_kind, place_id)
);
CREATE INDEX IF NOT EXISTS rega_sync_tasks_pending_idx ON rega_sync_tasks (run_id, endpoint) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS rega_quota (
  endpoint    text PRIMARY KEY,
  remaining   integer,
  reset_at    timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
