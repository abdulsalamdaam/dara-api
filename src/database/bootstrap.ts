import { Logger } from "@nestjs/common";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pool } from "@dara/database";

const log = new Logger("DBBootstrap");

/**
 * Run-on-boot schema + data initializer. Two-phase, both idempotent:
 *
 *   1. ensureSchema() — if the `users` table is missing, run db/init.sql
 *      to create all tables, enums, FKs, indexes.
 *   2. ensureData()   — if users-table is empty AND db/data.sql exists,
 *      load it (one-shot data seed for fresh deploys).
 *
 * Both run inside a transaction; failures rollback.
 *
 * Designed for fresh-cluster deploys (Coolify/Docker). For schema changes
 * after initial creation, regenerate `db/init.sql` and apply manually —
 * this does NOT run a real schema diff/migration.
 */
function findSqlFile(name: string): string | null {
  const candidates = [
    // Compiled image: dist/src/database/bootstrap.js → ../../../db/<name>
    join(__dirname, "..", "..", "..", "db", name),
    // Dev runtime: src/database/bootstrap.ts → ../../db/<name>
    join(__dirname, "..", "..", "db", name),
    // Subdirectory variant for ad-hoc migrations under db/sql/<name>.
    join(__dirname, "..", "..", "..", "db", "sql", name),
    join(__dirname, "..", "..", "db", "sql", name),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * Idempotent migrations that should run on every boot. New additive changes
 * (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, INSERT ... ON CONFLICT
 * DO NOTHING) go here. Destructive migrations (DROP COLUMN, etc.) should be
 * handled out of band.
 */
const PASSIVE_MIGRATIONS = [
  "2026_05_companies_roles_email_otp.sql",
  "2026_05_drop_legacy_user_columns.sql",
  "2026_06_unit_amenities_data.sql",
  "2026_06_fee_type_utilities.sql",
  "2026_07_ejar_integration.sql",
];

async function runSqlFile(client: any, label: string, file: string) {
  const sql = readFileSync(file, "utf8");
  log.log(`Running ${label}: ${file} (${sql.length} chars)`);
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query("COMMIT");
    log.log(`${label} applied ✓`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

export async function ensureSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    // Phase 1: schema
    const schemaCheck = await client.query<{ exists: boolean }>(
      `select exists (
         select 1 from information_schema.tables
         where table_schema = 'public' and table_name = 'users'
       ) as exists`,
    );
    if (schemaCheck.rows[0]?.exists) {
      log.log("Schema already initialized — skipping init.sql");
    } else {
      const initFile = findSqlFile("init.sql");
      if (!initFile) {
        log.warn("init.sql not found — schema NOT created. API will fail on first query.");
        return;
      }
      await runSqlFile(client, "init.sql", initFile);
    }

    // Phase 1.5: passive migrations — additive, idempotent, run every boot.
    for (const file of PASSIVE_MIGRATIONS) {
      const path = findSqlFile(file);
      if (!path) {
        log.warn(`migration ${file} not found — skipped`);
        continue;
      }
      try {
        await runSqlFile(client, `migration ${file}`, path);
      } catch (err: any) {
        log.error(`migration ${file} failed: ${err?.message || err}`);
        throw err;
      }
    }

    // Additive columns that must run regardless of whether the db/sql migration
    // files were copied into the image — idempotent, applied on every boot.
    try {
      await client.query(`alter table simple_invoices add column if not exists pdf_key text`);
    } catch (err: any) {
      log.warn(`ensure simple_invoices.pdf_key failed: ${err?.message || err}`);
    }
    try {
      await client.query(`alter table simple_invoices add column if not exists zatca_status text`);
      await client.query(`alter table simple_invoices add column if not exists zatca_error text`);
      // The signed Phase-2 QR for this document. Additive and nullable: every
      // existing row keeps printing the Phase-1 fallback untouched.
      await client.query(`alter table simple_invoices add column if not exists zatca_qr text`);
      await client.query(`alter table simple_invoices add column if not exists zatca_invoice_id integer`);
    } catch (err: any) {
      log.warn(`ensure simple_invoices.zatca_status/zatca_error/zatca_qr failed: ${err?.message || err}`);
    }

    // Login history (0083): who a phone login belongs to when it is not a
    // `users` row. Nullable and additive; old rows read as "unknown subject".
    try {
      await client.query(`alter table login_logs add column if not exists tenant_id integer`);
      await client.query(`alter table login_logs add column if not exists owner_id integer`);
    } catch (err: any) {
      log.warn(`ensure login_logs.tenant_id/owner_id failed: ${err?.message || err}`);
    }

    // Externally-settled installments, counted or skipped per contract (0084).
    // Inline rather than read from the file: every contract query selects this
    // column, so it must exist even when db/drizzle was not copied into the
    // image. NOT NULL DEFAULT 'count' — every existing contract keeps today's
    // behaviour.
    try {
      await client.query(`alter table contracts add column if not exists external_settlement_mode text not null default 'count'`);
      await client.query(`do $$ begin
        alter table contracts add constraint contracts_external_settlement_mode_check check (external_settlement_mode in ('count', 'skip'));
      exception when duplicate_object then null; end $$`);
    } catch (err: any) {
      log.warn(`ensure contracts.external_settlement_mode failed: ${err?.message || err}`);
    }

    // Login-email change codes share email_otp_tokens (0085). Inline: the
    // login OTP queries select and filter on `purpose`, so it must exist
    // before the first login after this deploy.
    try {
      await client.query(`alter table email_otp_tokens add column if not exists purpose text not null default 'login'`);
      await client.query(`alter table email_otp_tokens add column if not exists user_id integer`);
      await client.query(`create index if not exists email_otp_tokens_user_purpose_idx on email_otp_tokens (user_id, purpose, created_at)`);
    } catch (err: any) {
      log.warn(`ensure email_otp_tokens.purpose/user_id failed: ${err?.message || err}`);
    }

    // ZATCA link health. The taxpayer can remove our EGS device in the Fatoora
    // portal, and nothing tells us — the row keeps its certificate, so every
    // local check passes while every submission is refused. These two columns
    // are the only record of that state; both nullable, so existing rows read
    // as "link fine", which is the correct default.
    try {
      await client.query(`alter table zatca_credentials add column if not exists link_invalid_at timestamptz`);
      await client.query(`alter table zatca_credentials add column if not exists link_invalid_reason text`);
    } catch (err: any) {
      log.warn(`ensure zatca_credentials.link_invalid_at/link_invalid_reason failed: ${err?.message || err}`);
    }

    // The two unique indexes that govern the ZATCA chain, brought into line with
    // what the chain actually means. Neither carried a predicate, and between
    // them they made a refused invoice unretryable by anyone without database
    // access:
    //
    //   · the NUMBER index held `INV-000002` for ever once a row existed under
    //     it, so `InvoiceService.issue` answered 409 to every retry, before it
    //     signed anything — the response never even mentioned ZATCA. It is now
    //     scoped to live rows, so the retry path can supersede a failed attempt
    //     by soft-deleting it and re-use the number for the fresh, re-signed
    //     document. (This is also what `resetChain` always meant by soft-
    //     deleting the rows whose counter it zeroes.)
    //   · the ICV index held the ICV slot of a document ZATCA had REFUSED. Now
    //     that the chain head no longer advances for a refusal, the retry
    //     computes that same ICV again — and would have collided with the
    //     corpse of the first attempt, after signing and sending it. It is now
    //     scoped to rows ZATCA accepted, which is exactly the set that occupies
    //     a position in the chain. The status list is the SQL twin of
    //     `ZATCA_ACCEPTED_STATUSES` in `src/common/zatca-acceptance.ts`.
    //
    // This is also the only place the ICV index gets built: `db/init.sql`
    // predates `invoices.owner_id` and does not declare the column, so it still
    // ships the account-wide `invoices_user_env_icv_uniq` and the owner-scoped
    // index has only ever existed via `drizzle-kit push`. The `do` block below
    // is wrapped in the same try/catch as everything else here, so on a cluster
    // where that column really is missing it warns and leaves the old index
    // standing rather than taking the boot down with it.
    //
    // Rewritten in place rather than created alongside, because an index cannot
    // change definition under the same name and the name is what the code and
    // these notes refer to. Safe on existing data in both directions: a partial
    // unique index covers a SUBSET of the rows the total one covered, so if the
    // total index holds today the partial one holds too — production's one
    // refused invoice included. A `do` block is a single statement and so a
    // single transaction, which means uniqueness is never unenforced in a
    // window between the drop and the create.
    try {
      await client.query(`
        do $$
        declare def text;
        begin
          select indexdef into def from pg_indexes
            where schemaname = 'public' and indexname = 'invoices_user_invoice_number_uniq';
          if def is null then
            create unique index "invoices_user_invoice_number_uniq"
              on invoices (user_id, invoice_number) where deleted_at is null;
          elsif def not like '%deleted_at%' then
            drop index "invoices_user_invoice_number_uniq";
            create unique index "invoices_user_invoice_number_uniq"
              on invoices (user_id, invoice_number) where deleted_at is null;
          end if;

          select indexdef into def from pg_indexes
            where schemaname = 'public' and indexname = 'invoices_user_owner_env_icv_uniq';
          if def is null then
            create unique index "invoices_user_owner_env_icv_uniq"
              on invoices (user_id, coalesce(owner_id, 0), environment, icv)
              where deleted_at is null and status in ('cleared', 'reported', 'submitted');
          elsif def not like '%status%' then
            drop index "invoices_user_owner_env_icv_uniq";
            create unique index "invoices_user_owner_env_icv_uniq"
              on invoices (user_id, coalesce(owner_id, 0), environment, icv)
              where deleted_at is null and status in ('cleared', 'reported', 'submitted');
          end if;

          -- The account-wide predecessor of the index above, still in
          -- db/init.sql and so present on any cluster created from it. It
          -- shares one ICV sequence across every landlord on the account, which
          -- is not what a per-landlord chain is; the owner-scoped index has
          -- superseded it everywhere else.
          drop index if exists "invoices_user_env_icv_uniq";
        end $$;
      `);
    } catch (err: any) {
      log.warn(`ensure invoices unique indexes failed: ${err?.message || err}`);
    }

    // The subscription tax invoice we issue when a customer pays. All four are
    // nullable and stamped at activation, so every historical row simply has no
    // invoice — which is correct: none was ever issued for it.
    try {
      await client.query(`alter table subscription_payments add column if not exists invoice_number text`);
      await client.query(`alter table subscription_payments add column if not exists invoice_issued_at timestamptz`);
      await client.query(`alter table subscription_payments add column if not exists period_start timestamptz`);
      await client.query(`alter table subscription_payments add column if not exists period_end timestamptz`);
    } catch (err: any) {
      log.warn(`ensure subscription_payments invoice columns failed: ${err?.message || err}`);
    }

    // Delivery is a separate fact from numbering. The number and the issue date
    // are stamped BEFORE the document is rendered and mailed, so the download
    // endpoint has a stable number; without this column a render or a send that
    // failed after that stamp left a row indistinguishable from a delivered
    // one. NULL beside a non-null invoice_number means "issued but never
    // confirmed sent" — the only way to find such a row afterwards, and what
    // the admin re-issue endpoint acts on. Its own try/catch so it is attempted
    // even if one of the columns above cannot be added.
    try {
      await client.query(`alter table subscription_payments add column if not exists invoice_emailed_at timestamptz`);
    } catch (err: any) {
      log.warn(`ensure subscription_payments.invoice_emailed_at failed: ${err?.message || err}`);
    }

    // "This account has already had its free trial." `subscription_is_trial`
    // is cleared by the first payment, so without this column nothing on the
    // row remembers a trial was ever granted and an account could be given a
    // fresh one on every approval or package change. Nullable, so every
    // existing row reads as "no trial consumed" — correct for accounts that
    // predate the automatic grant.
    try {
      await client.query(`alter table users add column if not exists trial_consumed_at timestamptz`);
    } catch (err: any) {
      log.warn(`ensure users.trial_consumed_at failed: ${err?.message || err}`);
    }

    // Unit-level usage override. NULL keeps the historical behaviour of
    // inheriting the property's usage; only mixed-use properties set it.
    try {
      await client.query(`alter table units add column if not exists usage_lookup_id integer references lookups(id) on delete set null`);
    } catch (err: any) {
      log.warn(`ensure units.usage_lookup_id failed: ${err?.message || err}`);
    }

    // Owner (landlord) push token columns — mirrors the tenants.fcm_* columns.
    try {
      await client.query(`alter table owners add column if not exists fcm_token text`);
      await client.query(`alter table owners add column if not exists fcm_platform text`);
    } catch (err: any) {
      log.warn(`ensure owners.fcm_token/fcm_platform failed: ${err?.message || err}`);
    }

    // Owner notifications inbox — mirrors the notifications table but targets an owner.
    try {
      await client.query(`
        create table if not exists owner_notifications (
          id serial primary key,
          user_id integer not null,
          owner_id integer not null,
          title text not null,
          body text not null,
          type text not null default 'custom',
          read_at timestamptz,
          deleted_at timestamptz,
          created_at timestamptz not null default now()
        )
      `);
    } catch (err: any) {
      log.warn(`ensure owner_notifications table failed: ${err?.message || err}`);
    }

    // Ejar (NHC) integration — mark imported contracts + the API request log.
    // Declared inline (not only in db/sql/) because the runtime image copies
    // db/init.sql + db/data.sql but NOT db/sql/*, so the passive-migration
    // file never reaches production. Idempotent, applied on every boot.
    try {
      await client.query(`alter table contracts add column if not exists ejar_source text`);
      // Reuse imported properties/units across contracts (dedupe by Ejar UUID).
      await client.query(`alter table properties add column if not exists ejar_id text`);
      await client.query(`alter table properties add column if not exists ejar_source text`);
      await client.query(`alter table units add column if not exists ejar_id text`);
      await client.query(`alter table units add column if not exists ejar_source text`);
      await client.query(`create index if not exists properties_ejar_id_idx on properties (user_id, ejar_id)`);
      await client.query(`create index if not exists units_ejar_id_idx on units (ejar_id)`);
      // Verbatim Ejar payload per imported entity. Ejar returns many fields we
      // have no typed column for; snapshotting them keeps the import lossless
      // and lets any of them be promoted to a real column later without
      // re-fetching from NHC.
      await client.query(`alter table contracts add column if not exists ejar_raw jsonb`);
      await client.query(`alter table properties add column if not exists ejar_raw jsonb`);
      await client.query(`alter table units add column if not exists ejar_raw jsonb`);
      for (const tbl of ["tenants", "owners", "deeds"]) {
        await client.query(`alter table ${tbl} add column if not exists ejar_source text`);
        await client.query(`alter table ${tbl} add column if not exists ejar_raw jsonb`);
      }
      // Platform settings — the manual-add override and the cached Ejar
      // connectivity verdict that together decide whether the "Add" buttons
      // are live. Global by design (one Ejar connection per deployment).
      await client.query(`
        create table if not exists app_settings (
          id serial primary key,
          key text not null,
          value jsonb,
          updated_at timestamptz not null default now()
        )
      `);
      await client.query(`create unique index if not exists app_settings_key_uniq on app_settings (key)`);
      // Property/unit taxonomy. Rows are matched by KEY and relabelled rather
      // than replaced: properties and units point here through *_lookup_id, so
      // swapping in a fresh set would blank the type on every existing record.
      // unit_type sort_order is "most common first" (شقة, معرض, محل, مكتب,
      // فيلا, دور, then the other homes, then the rarer commercial types) — the
      // business owner asked for it; rows stay listed in Ejar-key order.
      await client.query(`
        with target(category, key, label_ar, label_en, sort_order) as (values
          ('property_type', 'land', 'أرض', 'Land', 1),
          ('property_type', 'apartment_building', 'عمارة', 'Building', 2),
          ('property_type', 'tower', 'برج', 'Tower', 3),
          ('property_type', 'villa', 'فيلا', 'Villa', 4),
          ('property_type', 'plaza', 'مجمع تجاري مفتوح (بلازا)', 'Open Commercial Complex (Plaza)', 5),
          ('property_type', 'mall', 'مجمع تجاري مغلق (مول)', 'Closed Commercial Complex (Mall)', 6),
          ('property_type', 'factory', 'مصنع', 'Factory', 7),
          ('property_type', 'chalet', 'استراحة', 'Rest House', 8),
          ('property_type', 'farm', 'مزرعة', 'Farm', 9),
          ('property_usage', 'families', 'سكن عائلات', 'Family Residential', 1),
          ('property_usage', 'individuals', 'سكن أفراد', 'Individual Residential', 2),
          ('property_usage', 'commercial', 'تجاري', 'Commercial', 3),
          ('property_usage', 'mixed', 'سكني - تجاري', 'Residential - Commercial', 4),
          ('property_usage', 'group_housing', 'السكن الجماعي', 'Group Housing', 5),
          ('property_usage', 'residential_investment', 'سكن استثماري', 'Residential Investment', 6),
          ('property_usage', 'industrial', 'صناعي', 'Industrial', 7),
          ('property_usage', 'agricultural', 'زراعي', 'Agricultural', 8),
          ('unit_type', 'kiosk', 'كشك', 'Kiosk', 19),
          ('unit_type', 'shop', 'محل', 'Shop', 3),
          ('unit_type', 'workshop', 'ورشة', 'Workshop', 18),
          ('unit_type', 'land', 'أرض', 'Land', 20),
          ('unit_type', 'leasedLand', 'أرض مسورة', 'Fenced Land', 21),
          ('unit_type', 'station', 'محطة', 'Station', 28),
          ('unit_type', 'office', 'مكتب', 'Office', 4),
          ('unit_type', 'warehouse', 'مستودع', 'Warehouse', 17),
          ('unit_type', 'showroom', 'معرض', 'Showroom', 2),
          ('unit_type', 'atm', 'صراف', 'Exchange Office', 27),
          ('unit_type', 'cinema', 'سينما', 'Cinema', 34),
          ('unit_type', 'powerStation', 'محطة كهرباء', 'Power Station', 35),
          ('unit_type', 'telecomTower', 'برج اتصالات', 'Telecommunications Tower', 36),
          ('unit_type', 'hotel', 'فندق', 'Hotel', 26),
          ('unit_type', 'parkingLot', 'مواقف سيارات', 'Car Parking', 30),
          ('unit_type', 'plaza', 'مجمع تجاري مفتوح (بلازا)', 'Open Commercial Complex (Plaza)', 31),
          ('unit_type', 'mall', 'مجمع تجاري مغلق (مول)', 'Closed Commercial Complex (Mall)', 32),
          ('unit_type', 'floor', 'دور', 'Floor', 6),
          ('unit_type', 'apartment', 'شقة', 'Apartment', 1),
          ('unit_type', 'villa', 'فيلا', 'Villa', 5),
          ('unit_type', 'building', 'عمارة', 'Building', 15),
          ('unit_type', 'tower', 'برج', 'Tower', 16),
          ('unit_type', 'duplex', 'شقة ثنائية الدور (دوبلكس)', 'Duplex Apartment', 8),
          ('unit_type', 'studio', 'شقة صغيرة (استوديو)', 'Studio Apartment', 7),
          ('unit_type', 'annex', 'شقة ملحق', 'Annex Apartment', 10),
          ('unit_type', 'apartmentWithAnnex', 'شقة وملحق علوي', 'Apartment with Upper Annex', 11),
          ('unit_type', 'floorWithAnnex', 'دور وملحق علوي', 'Floor with Upper Annex', 12),
          ('unit_type', 'rooftopVilla', 'فيلا سطح', 'Rooftop Villa', 13),
          ('unit_type', 'driverRoom', 'غرفة سائق', 'Driver''s Room', 24),
          ('unit_type', 'chalet', 'استراحة', 'Rest House', 22),
          ('unit_type', 'sharedRoom', 'غرفة بمساحة مشتركة', 'Shared Room', 23),
          ('unit_type', 'hotelRoom', 'غرفة فندقية', 'Hotel Room', 25),
          ('unit_type', 'traditionalHouse', 'بيت شعبي', 'Traditional House', 14),
          ('unit_type', 'twoFloorApartment', 'شقة دورين', 'Two-Floor Apartment', 9),
          ('unit_type', 'educational_complex', 'مجمع تعليمي', 'Educational Complex', 33),
          ('unit_type', 'car_wash', 'مغسلة سيارات', 'Car Wash', 29)
        )
        insert into lookups (category, key, label_ar, label_en, sort_order, is_active, company_id)
        select t.category, t.key, t.label_ar, t.label_en, t.sort_order, true, null
        from target t
        where not exists (
          select 1 from lookups l
          where l.category = t.category and l.key = t.key and l.company_id is null
        )
      `);
      await client.query(`
        with target(category, key, label_ar, label_en, sort_order) as (values
          ('property_type', 'land', 'أرض', 'Land', 1),
          ('property_type', 'apartment_building', 'عمارة', 'Building', 2),
          ('property_type', 'tower', 'برج', 'Tower', 3),
          ('property_type', 'villa', 'فيلا', 'Villa', 4),
          ('property_type', 'plaza', 'مجمع تجاري مفتوح (بلازا)', 'Open Commercial Complex (Plaza)', 5),
          ('property_type', 'mall', 'مجمع تجاري مغلق (مول)', 'Closed Commercial Complex (Mall)', 6),
          ('property_type', 'factory', 'مصنع', 'Factory', 7),
          ('property_type', 'chalet', 'استراحة', 'Rest House', 8),
          ('property_type', 'farm', 'مزرعة', 'Farm', 9),
          ('property_usage', 'families', 'سكن عائلات', 'Family Residential', 1),
          ('property_usage', 'individuals', 'سكن أفراد', 'Individual Residential', 2),
          ('property_usage', 'commercial', 'تجاري', 'Commercial', 3),
          ('property_usage', 'mixed', 'سكني - تجاري', 'Residential - Commercial', 4),
          ('property_usage', 'group_housing', 'السكن الجماعي', 'Group Housing', 5),
          ('property_usage', 'residential_investment', 'سكن استثماري', 'Residential Investment', 6),
          ('property_usage', 'industrial', 'صناعي', 'Industrial', 7),
          ('property_usage', 'agricultural', 'زراعي', 'Agricultural', 8),
          ('unit_type', 'kiosk', 'كشك', 'Kiosk', 19),
          ('unit_type', 'shop', 'محل', 'Shop', 3),
          ('unit_type', 'workshop', 'ورشة', 'Workshop', 18),
          ('unit_type', 'land', 'أرض', 'Land', 20),
          ('unit_type', 'leasedLand', 'أرض مسورة', 'Fenced Land', 21),
          ('unit_type', 'station', 'محطة', 'Station', 28),
          ('unit_type', 'office', 'مكتب', 'Office', 4),
          ('unit_type', 'warehouse', 'مستودع', 'Warehouse', 17),
          ('unit_type', 'showroom', 'معرض', 'Showroom', 2),
          ('unit_type', 'atm', 'صراف', 'Exchange Office', 27),
          ('unit_type', 'cinema', 'سينما', 'Cinema', 34),
          ('unit_type', 'powerStation', 'محطة كهرباء', 'Power Station', 35),
          ('unit_type', 'telecomTower', 'برج اتصالات', 'Telecommunications Tower', 36),
          ('unit_type', 'hotel', 'فندق', 'Hotel', 26),
          ('unit_type', 'parkingLot', 'مواقف سيارات', 'Car Parking', 30),
          ('unit_type', 'plaza', 'مجمع تجاري مفتوح (بلازا)', 'Open Commercial Complex (Plaza)', 31),
          ('unit_type', 'mall', 'مجمع تجاري مغلق (مول)', 'Closed Commercial Complex (Mall)', 32),
          ('unit_type', 'floor', 'دور', 'Floor', 6),
          ('unit_type', 'apartment', 'شقة', 'Apartment', 1),
          ('unit_type', 'villa', 'فيلا', 'Villa', 5),
          ('unit_type', 'building', 'عمارة', 'Building', 15),
          ('unit_type', 'tower', 'برج', 'Tower', 16),
          ('unit_type', 'duplex', 'شقة ثنائية الدور (دوبلكس)', 'Duplex Apartment', 8),
          ('unit_type', 'studio', 'شقة صغيرة (استوديو)', 'Studio Apartment', 7),
          ('unit_type', 'annex', 'شقة ملحق', 'Annex Apartment', 10),
          ('unit_type', 'apartmentWithAnnex', 'شقة وملحق علوي', 'Apartment with Upper Annex', 11),
          ('unit_type', 'floorWithAnnex', 'دور وملحق علوي', 'Floor with Upper Annex', 12),
          ('unit_type', 'rooftopVilla', 'فيلا سطح', 'Rooftop Villa', 13),
          ('unit_type', 'driverRoom', 'غرفة سائق', 'Driver''s Room', 24),
          ('unit_type', 'chalet', 'استراحة', 'Rest House', 22),
          ('unit_type', 'sharedRoom', 'غرفة بمساحة مشتركة', 'Shared Room', 23),
          ('unit_type', 'hotelRoom', 'غرفة فندقية', 'Hotel Room', 25),
          ('unit_type', 'traditionalHouse', 'بيت شعبي', 'Traditional House', 14),
          ('unit_type', 'twoFloorApartment', 'شقة دورين', 'Two-Floor Apartment', 9),
          ('unit_type', 'educational_complex', 'مجمع تعليمي', 'Educational Complex', 33),
          ('unit_type', 'car_wash', 'مغسلة سيارات', 'Car Wash', 29)
        )
        update lookups l
           set label_ar = t.label_ar, label_en = t.label_en,
               sort_order = t.sort_order, is_active = true
          from target t
         where l.category = t.category and l.key = t.key and l.company_id is null
           and (l.label_ar is distinct from t.label_ar
             or l.label_en is distinct from t.label_en
             or l.sort_order is distinct from t.sort_order
             or l.is_active is not true)
      `);
      // Owners named on the deed document itself (co-owners), distinct from
      // deeds.owner_id which is the landlord the deed is filed under.
      await client.query(`alter table deeds add column if not exists deed_owners jsonb`);
      // Optional Google Maps link; Ejar imports fill it from the coordinates.
      await client.query(`alter table properties add column if not exists map_url text`);
      // Landlord's representative — mirrors the tenant's rep_name/rep_id_number.
      await client.query(`alter table contracts add column if not exists landlord_rep_name text`);
      await client.query(`alter table contracts add column if not exists landlord_rep_id_number text`);
      // Backfill properties imported before map_url existed — their coordinates
      // are already in the ejar_raw snapshot, which is exactly what that column
      // was for. Idempotent: only fills rows that have none.
      await client.query(`
        update properties
           set map_url = 'https://www.google.com/maps?q=' || (ejar_raw->>'latitude') || ',' || (ejar_raw->>'longitude')
         where map_url is null
           and ejar_raw ? 'latitude' and ejar_raw ? 'longitude'
           and (ejar_raw->>'latitude') ~ '^-?[0-9.]+$'
           and (ejar_raw->>'longitude') ~ '^-?[0-9.]+$'
           and (ejar_raw->>'latitude')::numeric <> 0
      `);
      // Deed types move from a hard-coded pair to the central lookups table.
      // The `electronic` / `paper` keys are kept verbatim so existing deeds
      // stay valid and need no backfill; the other two are new options.
      // NOT EXISTS rather than ON CONFLICT: the unique index includes the
      // nullable company_id, and Postgres treats NULLs as distinct, so the
      // conflict target never matches a system row.
      await client.query(`
        insert into lookups (category, key, label_ar, label_en, sort_order, company_id)
        select v.category, v.key, v.label_ar, v.label_en, v.sort_order, null
        from (values
          ('deed_type', 'electronic',           'صك ملكية إلكتروني', 'Electronic Title Deed',           1),
          ('deed_type', 'paper',                'صك ملكية ورقي',     'Paper Title Deed',                2),
          ('deed_type', 'hojjat_esthkam',       'حجة استحكام',       'Hojjat Esthkam',                  3),
          ('deed_type', 'real_estate_registry', 'صك السجل العقاري',  'Real Estate Registry Title Deed', 4)
        ) as v(category, key, label_ar, label_en, sort_order)
        where not exists (
          select 1 from lookups l
          where l.category = v.category and l.key = v.key and l.company_id is null
        )
      `);
      await client.query(`
        create table if not exists ejar_api_logs (
          id serial primary key,
          user_id integer,
          env text not null default 'uat',
          endpoint text not null,
          method text not null,
          url text not null,
          params jsonb,
          request_headers jsonb,
          status integer,
          ejar_status integer,
          transaction_id text,
          duration_ms integer not null default 0,
          attempts integer not null default 1,
          response_body jsonb,
          body_truncated boolean not null default false,
          error text,
          created_at timestamptz not null default now()
        )
      `);
      await client.query(`create index if not exists ejar_api_logs_created_idx on ejar_api_logs (created_at)`);
      await client.query(`create index if not exists ejar_api_logs_endpoint_idx on ejar_api_logs (endpoint)`);
      await client.query(`create index if not exists ejar_api_logs_user_idx on ejar_api_logs (user_id)`);
    } catch (err: any) {
      log.warn(`ensure ejar_source/ejar_api_logs failed: ${err?.message || err}`);
    }

    // Phase 1.5c: app_logs — the request/error log that outlives the container.
    //
    // Additive and idempotent like everything else here; there is no migration
    // file for it. Its writer (`common/logging/app-log.service.ts`) is
    // fire-and-forget and mutes itself after repeated failures, so a container
    // that boots before this ALTER succeeds degrades to stdout-only logging
    // rather than 500ing anything.
    //
    // No foreign keys on user_id / owner_user_id on purpose: a log row must be
    // insertable after the user it describes has been deleted.
    try {
      await client.query(`
        create table if not exists app_logs (
          id serial primary key,
          created_at timestamptz not null default now(),
          level text not null,
          event text,
          request_id text,
          method text,
          path text,
          status integer,
          duration_ms integer,
          user_id integer,
          owner_user_id integer,
          ip text,
          user_agent text,
          message text,
          context text,
          error text,
          stack text,
          meta jsonb
        )
      `);
      // `created_at desc` because every read of this table is "the most recent
      // N", and the retention sweep deletes from the old end of the same
      // index. The rest are the four columns the admin view filters on.
      await client.query(`create index if not exists app_logs_created_idx on app_logs (created_at desc)`);
      await client.query(`create index if not exists app_logs_level_idx on app_logs (level)`);
      await client.query(`create index if not exists app_logs_request_idx on app_logs (request_id)`);
      await client.query(`create index if not exists app_logs_user_idx on app_logs (user_id)`);
      await client.query(`create index if not exists app_logs_event_idx on app_logs (event)`);
    } catch (err: any) {
      log.warn(`ensure app_logs failed: ${err?.message || err}`);
    }

    // Real-estate news tables. The migration file itself is the single source:
    // it is idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING) and lives in
    // db/drizzle, which — unlike db/sql — the Dockerfile copies into the image.
    // A failure warns and boots anyway: only the news endpoints need these.
    try {
      // 0062 (RSS sources, filter_kind) builds on 0061, and 0063 (moderated_by/at,
      // backfilled from app_logs, created above) on both, and 0064 (news_seen,
      // retention settings) and 0065 (judged_at) backfill from news_items — so strictly in order.
      for (const f of ["0061_re_news.sql", "0062_re_news_rss.sql", "0063_re_news_moderation.sql", "0064_re_news_retention.sql", "0065_re_news_judged_at.sql"]) {
        const newsSql = findSqlFile(join("drizzle", f));
        if (newsSql) await client.query(readFileSync(newsSql, "utf8"));
        else log.warn(`${f} not found — news tables not ensured`);
      }
    } catch (err: any) {
      log.warn(`ensure news tables failed: ${err?.message || err}`);
    }

    // finance-v2: Finance v2 (beta) ledger tables (docs/finance-v2/DESIGN.md §2.2).
    // Idempotent and additive only: it creates new tables, triggers and functions
    // and alters nothing that exists. One simple-query message, so it applies
    // atomically. If it fails, finance_settings is absent and the flag reads
    // off for every account, which is exactly master's behaviour.
    try {
      const fv2Sql = findSqlFile(join("drizzle", "0066_finance_v2.sql"));
      if (fv2Sql) await client.query(readFileSync(fv2Sql, "utf8"));
      else log.warn("0066_finance_v2.sql not found — Finance v2 tables not ensured");
    } catch (err: any) {
      log.warn(`ensure finance v2 tables failed: ${err?.message || err}`);
    }
    // finance-v2: tier 1/2 tables (0067: bank reconciliation, reminders built disabled). After 0066, same rules.
    try { // finance-v2:
      const fv2Tier2 = findSqlFile(join("drizzle", "0067_finance_v2_tier2.sql")); // finance-v2:
      if (fv2Tier2) await client.query(readFileSync(fv2Tier2, "utf8")); // finance-v2:
      else log.warn("0067_finance_v2_tier2.sql not found — Finance v2 tier-2 tables not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 tier-2 tables failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0068 ledger hardening (balance check no longer skippable from the session). After 0066, which it overrides.
    try { // finance-v2:
      const fv2Hard = findSqlFile(join("drizzle", "0068_finance_v2_hardening.sql")); // finance-v2:
      if (fv2Hard) await client.query(readFileSync(fv2Hard, "utf8")); // finance-v2:
      else log.warn("0068_finance_v2_hardening.sql not found — Finance v2 ledger hardening not applied"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 ledger hardening failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0069 tier 3 tables (suppliers, bills, supplier payments). After 0068, same rules.
    try { // finance-v2:
      const fv2Tier3 = findSqlFile(join("drizzle", "0069_finance_v2_tier3.sql")); // finance-v2:
      if (fv2Tier3) await client.query(readFileSync(fv2Tier3, "utf8")); // finance-v2:
      else log.warn("0069_finance_v2_tier3.sql not found — Finance v2 tier-3 tables not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 tier-3 tables failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0070 commission run (collected basis) and commission transfer tables. After 0069, same rules.
    try { // finance-v2:
      const fv2Com = findSqlFile(join("drizzle", "0070_finance_v2_commission.sql")); // finance-v2:
      if (fv2Com) await client.query(readFileSync(fv2Com, "utf8")); // finance-v2:
      else log.warn("0070_finance_v2_commission.sql not found — Finance v2 commission tables not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 commission tables failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0071 control-check runs (the accountant's control checks). After 0069, same rules.
    try { // finance-v2:
      const fv2Controls = findSqlFile(join("drizzle", "0071_finance_v2_controls.sql")); // finance-v2:
      if (fv2Controls) await client.query(readFileSync(fv2Controls, "utf8")); // finance-v2:
      else log.warn("0071_finance_v2_controls.sql not found — Finance v2 control-run table not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 control-run table failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0073 auto-invoicing of due installments (setting + per-installment links). After 0069, same rules.
    try { // finance-v2:
      const fv2Auto = findSqlFile(join("drizzle", "0073_finance_v2_autoinvoice.sql")); // finance-v2:
      if (fv2Auto) await client.query(readFileSync(fv2Auto, "utf8")); // finance-v2:
      else log.warn("0073_finance_v2_autoinvoice.sql not found — Finance v2 auto-invoice tables not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 auto-invoice tables failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0074 fixed assets, depreciation runs, external account codes. After 0069, same rules.
    try { // finance-v2:
      const fv2Assets = findSqlFile(join("drizzle", "0074_finance_v2_assets.sql")); // finance-v2:
      if (fv2Assets) await client.query(readFileSync(fv2Assets, "utf8")); // finance-v2:
      else log.warn("0074_finance_v2_assets.sql not found — Finance v2 fixed-asset tables not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 fixed-asset tables failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0075 commission basis per property (billed / collected). After 0074, same rules.
    try { // finance-v2:
      const fv2PropCom = findSqlFile(join("drizzle", "0075_finance_v2_property_commission.sql")); // finance-v2:
      if (fv2PropCom) await client.query(readFileSync(fv2PropCom, "utf8")); // finance-v2:
      else log.warn("0075_finance_v2_property_commission.sql not found — Finance v2 property commission basis not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 property commission basis failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0076 the trust account is mandatory in Manager mode (data only; accountant round 3). After 0075, same rules.
    try { // finance-v2:
      const fv2Trust = findSqlFile(join("drizzle", "0076_finance_v2_trust_mandatory.sql")); // finance-v2:
      if (fv2Trust) await client.query(readFileSync(fv2Trust, "utf8")); // finance-v2:
      else log.warn("0076_finance_v2_trust_mandatory.sql not found — Finance v2 Manager-mode trust accounts not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 trust accounts failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0079 the landlord payout's payment voucher (PV- number, request id). After 0076, same rules.
    try { // finance-v2:
      const fv2PayoutPv = findSqlFile(join("drizzle", "0079_finance_v2_payout_vouchers.sql")); // finance-v2:
      if (fv2PayoutPv) await client.query(readFileSync(fv2PayoutPv, "utf8")); // finance-v2:
      else log.warn("0079_finance_v2_payout_vouchers.sql not found — Finance v2 payout vouchers not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 payout vouchers failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:
    // finance-v2: 0080 manual journal meta (trust reason, last actor for maker-checker). After 0079, same rules.
    try { // finance-v2:
      const fv2MjMeta = findSqlFile(join("drizzle", "0080_finance_v2_manual_journal_meta.sql")); // finance-v2:
      if (fv2MjMeta) await client.query(readFileSync(fv2MjMeta, "utf8")); // finance-v2:
      else log.warn("0080_finance_v2_manual_journal_meta.sql not found — Finance v2 manual journal meta not ensured"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.warn(`ensure finance v2 manual journal meta failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:

    // Ejar Import v2: saved two-call lookups (and the index the lookup budget
    // counts with). Idempotent and additive. A failure warns and boots anyway:
    // only /ejar/lookup and /ejar/import need it, and both fail closed without it.
    try {
      const ejarLookups = findSqlFile(join("drizzle", "0077_ejar_lookups.sql"));
      if (ejarLookups) await client.query(readFileSync(ejarLookups, "utf8"));
      else log.warn("0077_ejar_lookups.sql not found — ejar_lookups table not ensured");
    } catch (err: any) {
      log.warn(`ensure ejar_lookups failed: ${err?.message || err}`);
    }
    // 0078: the lookup's Get Contracts body. After 0077, same rules.
    try {
      const ejarLookupsContracts = findSqlFile(join("drizzle", "0078_ejar_lookups_contracts_body.sql"));
      if (ejarLookupsContracts) await client.query(readFileSync(ejarLookupsContracts, "utf8"));
      else log.warn("0078_ejar_lookups_contracts_body.sql not found — ejar_lookups.contracts_body not ensured");
    } catch (err: any) {
      log.warn(`ensure ejar_lookups.contracts_body failed: ${err?.message || err}`);
    }
    // 0086: rental offers. Same rules — idempotent, and only /rental-offers
    // needs the table, so a failure warns and boots anyway.
    try {
      const rentalOffers = findSqlFile(join("drizzle", "0086_rental_offers.sql"));
      if (rentalOffers) await client.query(readFileSync(rentalOffers, "utf8"));
      else log.warn("0086_rental_offers.sql not found — rental_offers table not ensured");
      // 0087: contract-style cycles, escalation type. After 0086, same rules.
      const rentalOffersTerms = findSqlFile(join("drizzle", "0087_rental_offers_contract_terms.sql"));
      if (rentalOffersTerms) await client.query(readFileSync(rentalOffersTerms, "utf8"));
      else log.warn("0087_rental_offers_contract_terms.sql not found — rental_offers escalation_type not ensured");
      // 0089: grace extends the lease — free_months no longer < duration, capped at 36.
      const rentalOffersGrace = findSqlFile(join("drizzle", "0089_rental_offers_grace_extends.sql"));
      if (rentalOffersGrace) await client.query(readFileSync(rentalOffersGrace, "utf8"));
      else log.warn("0089_rental_offers_grace_extends.sql not found — rental_offers grace check not relaxed");
    } catch (err: any) {
      log.warn(`ensure rental_offers failed: ${err?.message || err}`);
    }

    // 0088: account limits — overrides, add-ons, events, and the
    // subscription_payments kind/addon_id/description columns. Idempotent.
    try {
      const accountLimits = findSqlFile(join("drizzle", "0088_account_limits.sql"));
      if (accountLimits) await client.query(readFileSync(accountLimits, "utf8"));
      else log.warn("0088_account_limits.sql not found — account limit tables not ensured");
    } catch (err: any) {
      log.warn(`ensure account limits failed: ${err?.message || err}`);
    }

    // 0090: plan transitions — account_plan_changes (history + steps of every
    // plan change) and finance_ledger_archives (Owner-mode ledgers a Manager
    // rebuild replaced, restorable). New tables + a one-off baseline. Idempotent.
    try {
      const planTransitions = findSqlFile(join("drizzle", "0090_plan_transitions.sql"));
      if (planTransitions) await client.query(readFileSync(planTransitions, "utf8"));
      else log.warn("0090_plan_transitions.sql not found — plan transition tables not ensured");
    } catch (err: any) {
      log.warn(`ensure plan transitions failed: ${err?.message || err}`);
    }

    // 0091: Ejar contract terms (auto-renewal, sublease, Ejar fee, broker) —
    // nullable columns on contracts, filled by the Ejar import. Idempotent.
    try {
      const contractEjarTerms = findSqlFile(join("drizzle", "0091_contract_ejar_terms.sql"));
      if (contractEjarTerms) await client.query(readFileSync(contractEjarTerms, "utf8"));
      else log.warn("0091_contract_ejar_terms.sql not found — contract Ejar term columns not ensured");
    } catch (err: any) {
      log.warn(`ensure contract Ejar terms failed: ${err?.message || err}`);
    }

    // 0092: co-landlords / co-tenants of an Ejar contract — a reference-only
    // JSON list on contracts (never a landlord / tenant row). Idempotent.
    try {
      const coParties = findSqlFile(join("drizzle", "0092_contract_co_parties.sql"));
      if (coParties) await client.query(readFileSync(coParties, "utf8"));
      else log.warn("0092_contract_co_parties.sql not found — contracts.co_parties not ensured");
    } catch (err: any) {
      log.warn(`ensure contract co-parties failed: ${err?.message || err}`);
    }

    // 0093: the mobile app's own session slot (users.mobile_token_version +
    // mobile_last_login_at) so web and app logins stop signing each other out.
    // JwtAuthGuard selects these columns on every request — if this fails,
    // every signed-in call 500s, so it is logged as an error, not a warning.
    try {
      const mobileSession = findSqlFile(join("drizzle", "0093_users_mobile_session.sql"));
      if (mobileSession) await client.query(readFileSync(mobileSession, "utf8"));
      else log.error("0093_users_mobile_session.sql not found — users.mobile_token_version missing; every authenticated request will fail");
    } catch (err: any) {
      log.error(`ensure users mobile session failed — every authenticated request will fail: ${err?.message || err}`);
    }

    // 0094: finance_settings.rent_revenue_basis (accrual | cash). Read by the
    // recognizer and the posting facts; a missing column only stops finance v2.
    try {
      const basis = findSqlFile(join("drizzle", "0094_finance_rent_revenue_basis.sql"));
      if (basis) await client.query(readFileSync(basis, "utf8"));
      else log.warn("0094_finance_rent_revenue_basis.sql not found — finance_settings.rent_revenue_basis not ensured");
    } catch (err: any) {
      log.warn(`ensure rent revenue basis failed: ${err?.message || err}`);
    }

    // 0095: properties.branch_name, the account's own label for a property.
    try {
      const branch = findSqlFile(join("drizzle", "0095_property_branch_name.sql"));
      if (branch) await client.query(readFileSync(branch, "utf8"));
      else log.warn("0095_property_branch_name.sql not found — properties.branch_name not ensured");
    } catch (err: any) {
      log.warn(`ensure property branch name failed: ${err?.message || err}`);
    }

    // 0096: linked accounts — account_groups, account_access, users.account_group_id.
    // Full-row selects of `users` read the new column, so a failure here is an error.
    try {
      const linked = findSqlFile(join("drizzle", "0096_linked_accounts.sql"));
      if (linked) await client.query(readFileSync(linked, "utf8"));
      else log.error("0096_linked_accounts.sql not found — users.account_group_id missing; full user selects will fail");
    } catch (err: any) {
      log.error(`ensure linked accounts failed: ${err?.message || err}`);
    }

    // 0097: recurring billing with Moyasar tokens — payment_methods, users.auto_renew/
    // next_billing_at/billing_state, subscription_payments.charge_type/renewal_of.
    // Full-row selects of `users` read the new columns, so a failure here is an error.
    try {
      const tok = findSqlFile(join("drizzle", "0097_moyasar_tokenization.sql"));
      if (tok) await client.query(readFileSync(tok, "utf8"));
      else log.error("0097_moyasar_tokenization.sql not found — users.auto_renew missing; full user selects will fail");
    } catch (err: any) {
      log.error(`ensure moyasar tokenization failed: ${err?.message || err}`);
    }

    // 0098: linked accounts — per-account special price in a shared package (account_groups.member_prices).
    // Full-row selects of account_groups read the column, so a failure here is an error.
    try {
      const mp = findSqlFile(join("drizzle", "0098_linked_member_prices.sql"));
      if (mp) await client.query(readFileSync(mp, "utf8"));
      else log.error("0098_linked_member_prices.sql not found — account_groups.member_prices missing");
    } catch (err: any) {
      log.error(`ensure linked member prices failed: ${err?.message || err}`);
    }

    // 0099: bank transfer — the uploaded receipt + admin review on subscription_payments.
    // Full-row selects of subscription_payments read the columns, so a failure here is an error.
    try {
      const bt = findSqlFile(join("drizzle", "0099_bank_transfer.sql"));
      if (bt) await client.query(readFileSync(bt, "utf8"));
      else log.error("0099_bank_transfer.sql not found — subscription_payments.receipt_key missing; full payment selects will fail");
    } catch (err: any) {
      log.error(`ensure bank transfer failed: ${err?.message || err}`);
    }

    // 0100: rental offer send history. Only the Offers tab reads it — warn and boot on failure.
    try {
      const ros = findSqlFile(join("drizzle", "0100_rental_offer_sends.sql"));
      if (ros) await client.query(readFileSync(ros, "utf8"));
      else log.warn("0100_rental_offer_sends.sql not found — rental_offer_sends not ensured");
    } catch (err: any) {
      log.warn(`ensure rental offer sends failed: ${err?.message || err}`);
    }

    // 0102: finance_settings — second-person approval for large manual journals. Read by the
    // manual-journal approval and the finance settings; a missing column only stops finance v2.
    try {
      const mj2 = findSqlFile(join("drizzle", "0102_finance_manual_journal_second_approval.sql"));
      if (mj2) await client.query(readFileSync(mj2, "utf8"));
      else log.warn("0102_finance_manual_journal_second_approval.sql not found — finance_settings.manual_journal_second_approval not ensured");
    } catch (err: any) {
      log.warn(`ensure manual journal second approval failed: ${err?.message || err}`);
    }
    // 0111: finance_write_offs — partial reversals (negative rows). The posting of every write-off reads the columns.
    try {
      const wor = findSqlFile(join("drizzle", "0111_finance_write_off_reversals.sql"));
      if (wor) await client.query(readFileSync(wor, "utf8"));
      else log.error("0111_finance_write_off_reversals.sql not found — write-offs cannot be posted or reversed");
    } catch (err: any) {
      log.error(`ensure write-off reversals failed: ${err?.message || err}`);
    }
    // 0103: subscription_payments.gateway / gateway_ref / gateway_invoice_id (Dhamen trial).
    // Full-row selects of subscription_payments read the columns, so a failure here is an error.
    try {
      const gw = findSqlFile(join("drizzle", "0103_subscription_gateway.sql"));
      if (gw) await client.query(readFileSync(gw, "utf8"));
      else log.error("0103_subscription_gateway.sql not found — subscription_payments.gateway missing; full payment selects will fail");
    } catch (err: any) {
      log.error(`ensure subscription gateway failed: ${err?.message || err}`);
    }
    // 0104: users.due_email_enabled + due_email_log (daily due-installments email). Profile
    // selects read the column, so a failure here is an error.
    try {
      const de = findSqlFile(join("drizzle", "0104_due_payment_email.sql"));
      if (de) await client.query(readFileSync(de, "utf8"));
      else log.error("0104_due_payment_email.sql not found — users.due_email_enabled missing");
    } catch (err: any) {
      log.error(`ensure due payment email failed: ${err?.message || err}`);
    }
    // 0112: users.due_reminder_days (reminders 7 / 3 / 1 days before an installment). Read by the profile too.
    try {
      const dr = findSqlFile(join("drizzle", "0112_due_reminder_days.sql"));
      if (dr) await client.query(readFileSync(dr, "utf8"));
      else log.error("0112_due_reminder_days.sql not found — users.due_reminder_days missing");
    } catch (err: any) {
      log.error(`ensure due reminder days failed: ${err?.message || err}`);
    }
    // 0105: «الملاك» → «المؤجرين» in the default agency account names (names only; a failure leaves the old names).
    try {
      const ln = findSqlFile(join("drizzle", "0105_landlord_account_names.sql"));
      if (ln) await client.query(readFileSync(ln, "utf8"));
      else log.warn("0105_landlord_account_names.sql not found — agency accounts keep their old Arabic names");
    } catch (err: any) {
      log.warn(`rename landlord account names failed: ${err?.message || err}`);
    }
    // 0106: rer_transactions + rer_sync_state (RER market map). Only the map reads them; a failure leaves the map empty.
    try {
      const rer = findSqlFile(join("drizzle", "0106_rer_transactions.sql"));
      if (rer) await client.query(readFileSync(rer, "utf8"));
      else log.warn("0106_rer_transactions.sql not found — the RER market map has no tables");
    } catch (err: any) {
      log.warn(`ensure rer transactions failed: ${err?.message || err}`);
    }
    // 0113: rer_inquiries (deed lookups at the Real Estate Registry). Only that tab reads it; a failure disables it.
    try {
      const ri = findSqlFile(join("drizzle", "0113_rer_inquiries.sql"));
      if (ri) await client.query(readFileSync(ri, "utf8"));
      else log.warn("0113_rer_inquiries.sql not found — the RER inquiries tab has no table");
    } catch (err: any) {
      log.warn(`ensure rer inquiries failed: ${err?.message || err}`);
    }
    // 0107: the admin assistant's sessions, messages and files. Only the /admin assistant reads them; a failure disables it.
    try {
      const as = findSqlFile(join("drizzle", "0107_admin_assistant.sql"));
      if (as) await client.query(readFileSync(as, "utf8"));
      else log.warn("0107_admin_assistant.sql not found — the admin assistant has no tables");
    } catch (err: any) {
      log.warn(`ensure admin assistant failed: ${err?.message || err}`);
    }
    // 0108: REGA rental indicators (places, monthly indicators, sync queue). Only the map's rent layer reads them; a failure leaves it empty.
    try {
      const rg = findSqlFile(join("drizzle", "0108_rega_indicators.sql"));
      if (rg) await client.query(readFileSync(rg, "utf8"));
      else log.warn("0108_rega_indicators.sql not found — the REGA rent indicators have no tables");
    } catch (err: any) {
      log.warn(`ensure rega indicators failed: ${err?.message || err}`);
    }
    // finance-v2: 0101 journal bills (a supplier's opening balance from a journal line). The bills list joins it, so a failure is an error.
    try { // finance-v2:
      const fv2Jb = findSqlFile(join("drizzle", "0101_finance_v2_journal_bills.sql")); // finance-v2:
      if (fv2Jb) await client.query(readFileSync(fv2Jb, "utf8")); // finance-v2:
      else log.error("0101_finance_v2_journal_bills.sql not found — finance_journal_bills missing; the Finance v2 bills list will fail"); // finance-v2:
    } catch (err: any) { // finance-v2:
      log.error(`ensure finance v2 journal bills failed: ${err?.message || err}`); // finance-v2:
    } // finance-v2:

    // Phase 1.6: refresh system role permissions on every boot. Keeps the
    // roles table in sync with code-side ROLE_PRESETS + EMPLOYEE_PRESETS
    // without requiring a hand-written migration each time we add a
    // permission. Upserts (insert if missing, update if present) so a new
    // preset added in code shows up in the DB on next boot.
    try {
      const { ROLE_PRESETS, ALL_PERMISSIONS, EMPLOYEE_PRESETS } = await import("../common/permissions");
      const presets: Array<{ key: string; perms: readonly string[]; labelAr: string; labelEn: string }> = [
        { key: "super_admin", perms: ALL_PERMISSIONS, labelAr: "مدير النظام", labelEn: "Super Admin" },
        { key: "admin",       perms: ROLE_PRESETS.admin, labelAr: "مشرف",         labelEn: "Admin" },
        { key: "admin_viewer", perms: ROLE_PRESETS.admin_viewer, labelAr: "اطلاع فقط", labelEn: "View only" },
        { key: "user",        perms: ROLE_PRESETS.user,  labelAr: "مالك / مدير",  labelEn: "Owner / Manager" },
        { key: "demo",        perms: ROLE_PRESETS.demo,  labelAr: "تجريبي",       labelEn: "Demo" },
      ];
      // Employee presets become first-class system roles: each one is a
      // distinct row keyed by its preset id (e.g. "accountant"). Linking
      // an employee to it via users.role_id is now the only way to grant
      // them a custom permission set.
      for (const [key, def] of Object.entries(EMPLOYEE_PRESETS)) {
        presets.push({ key, perms: def.permissions, labelAr: def.labelAr, labelEn: def.labelEn });
      }
      for (const r of presets) {
        await client.query(
          `insert into roles (key, label_ar, label_en, permissions, is_system, company_id)
                 values ($1, $3, $4, $2::jsonb, true, null)
           on conflict (key) where company_id is null do update set
             permissions = excluded.permissions,
             label_ar    = excluded.label_ar,
             label_en    = excluded.label_en,
             is_system   = true,
             updated_at  = now()`,
          [r.key, JSON.stringify(r.perms), r.labelAr, r.labelEn],
        );
      }
      log.log("System role presets refreshed ✓");
    } catch (err: any) {
      log.warn(`role refresh skipped: ${err?.message || err}`);
    }

    // RBAC (0081): `team.manage` / `company.manage` for a company-scoped role
    // that an account holder is linked to — the system roles above already got
    // them from ROLE_PRESETS. Idempotent; runs after the refresh on purpose.
    try {
      const rbacTeam = findSqlFile(join("drizzle", "0081_rbac_team_company_manage.sql"));
      if (rbacTeam) await client.query(readFileSync(rbacTeam, "utf8"));
      else log.warn("0081_rbac_team_company_manage.sql not found — account-holder company roles not granted team/company.manage");
    } catch (err: any) {
      log.warn(`ensure 0081 rbac grants failed: ${err?.message || err}`);
    }

    // Accounting permission keys (0109): once, after the presets, so custom roles keep the access they had.
    try {
      const acctPerms = findSqlFile(join("drizzle", "0109_accounting_permissions.sql"));
      if (acctPerms) await client.query(readFileSync(acctPerms, "utf8"));
      else log.error("0109_accounting_permissions.sql not found — custom roles lose access to accounting");
    } catch (err: any) {
      log.error(`ensure 0109 accounting permissions failed: ${err?.message || err}`);
    }

    // Legal documents, promotions, refunds and points (0110).
    try {
      const campaign = findSqlFile(join("drizzle", "0110_campaign_legal_points.sql"));
      if (campaign) await client.query(readFileSync(campaign, "utf8"));
      else log.error("0110_campaign_legal_points.sql not found — checkout and sign-up need its tables");
    } catch (err: any) {
      log.error(`ensure 0110 campaign failed: ${err?.message || err}`);
    }

    // Phase 2: seed data (only if users-table is empty and data.sql exists)
    const userCount = await client.query<{ count: string }>(
      `select count(*)::text as count from public.users`,
    );
    if (parseInt(userCount.rows[0]?.count ?? "0", 10) > 0) {
      log.log("Users table not empty — skipping data.sql");
      return;
    }
    const dataFile = findSqlFile("data.sql");
    if (!dataFile) {
      log.log("No data.sql to seed — DB is empty (this is fine for a green-field deploy).");
      return;
    }
    await runSqlFile(client, "data.sql", dataFile);
  } finally {
    client.release();
  }
}
