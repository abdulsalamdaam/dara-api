# Dara — cross-repo working notes

Shared across `dara-web`, `dara-api`, `dara-mobile`. Identical copy in each.
This is hard-won context: things that cost real debugging time, and the
reasoning behind decisions that look arbitrary from the code alone.

---

## 1. Deployment — read this before promising anything is "live"

**Pushing to `main` does not deploy.** Coolify hosts both apps on one server
(`87.237.226.107`, ssh alias `dara-server`), and there is **no staging** — two
apps, both tracking `main`, both on production domains:

| app | domain |
|---|---|
| `dara-api` | `api.dara-sa.net` |
| `dara-web` | `dara-sa.net`, `app.dara-sa.net` |

Running images are tagged with the commit SHA, so what is actually live is:

```sh
ssh dara-server 'sudo -n docker ps --format "{{.Image}}" | grep -E "^(c7uop|q3orr)"'
```

Deployment history (read-only):

```sh
ssh dara-server 'sudo -n docker exec -i coolify-db psql -U coolify -d coolify -c \
  "select a.name, substring(q.commit,1,8), q.status, q.created_at \
   from application_deployment_queues q \
   join applications a on a.id::varchar = q.application_id \
   order by q.created_at desc limit 5;"'
```

**Auto-deploy now runs through GitHub Actions**, not the GitHub App.
`.github/workflows/deploy.yml` in `dara-api` and `dara-web` calls Coolify's
deploy API on every push to `main`, using a `COOLIFY_TOKEN` repository secret.
The job fails loudly on any non-200 or a response that did not queue a
deployment, so it cannot report green while nothing ships.

Manual deploy (same call the workflow makes):

```sh
curl -X POST -H "Authorization: Bearer $COOLIFY_TOKEN" \
  "https://coolify.dara-sa.net/api/v1/deploy?uuid=<app-uuid>&force=false"
```

App UUIDs: `dara-api` = `c7uop7f14t07mtrsn5060uoj`,
`dara-web` = `q3orrxshi028shi2eo6i79tg`.

**There is a staging pair now** — four apps, not two. `main` deploys
production, `master` deploys staging (both branches are kept identical):

| app | uuid | domain | database |
|---|---|---|---|
| `dara-api` | `c7uop7f14t07mtrsn5060uoj` | `api.dara-sa.net` | `postgres` on `qsihs45oexmpmiy7m237kict` |
| `dara-api-staging` | `rg2fzzvc8wnxd8njnyi1bqxu` | `api-staging.dara-sa.net` | `dara` on `d449y09yue9iiqkxfjmb9ymf` |
| `dara-web` | `q3orrxshi028shi2eo6i79tg` | `dara-sa.net`, `app.dara-sa.net` | — |
| `dara-web-staging` | `w1483fpizyf29c7dkzs5d1wf` | `staging.dara-sa.net`, `app-staging.dara-sa.net` | — |

**Two Postgres containers.** `qsihs45…` holds production; `d449y09…` is
staging and looks plausibly real (users, payments, contracts), so it is easy
to debug the wrong database for twenty minutes. Confirm which one an app uses
before believing a query: `docker exec <app> sh -lc 'echo $DATABASE_URL'`.

**Staging hostnames are single-label on purpose.** Cloudflare Universal SSL
covers `dara-sa.net` and `*.dara-sa.net`, and a wildcard matches exactly ONE
label — so `app.staging.dara-sa.net` has no certificate and the browser fails
the handshake (`ERR_SSL_VERSION_OR_CIPHER_MISMATCH`) without ever reaching
Coolify. It looks like a Coolify problem and is not one. Hence
`app-staging.dara-sa.net`, not `app.staging.…`. Multi-level wildcards need
Cloudflare Advanced Certificate Manager (paid). `dara-web/src/lib/portal-host.ts`
encodes the landing↔portal mapping so the middleware can never mint a host the
certificate cannot cover — it previously prefixed a literal `app.` and
redirected staging to `app.app-staging.dara-sa.net`.

**Why not the GitHub App:** the App `mlika-abdulsalam` (app_id 3660668,
installation 130992358) stopped delivering push events after 07 Aug, leaving a
week of commits undeployed.

- Repo-level webhooks **cannot** substitute. Tried: they return HTTP 200 but
  Coolify queues nothing, because a repo webhook payload has no `installation`
  object so a GithubApp-sourced application never matches. Don't retry this.
- **No personal access token can manage a GitHub App** — `/user/installations`
  returns 403 even for a classic PAT with full admin scopes. Repairing the App's
  webhook URL is browser-only, by the App owner, at `github.com/settings/apps/`
  → `https://coolify.dara-sa.net/webhooks/source/github/events`. Worth doing
  eventually, but the Actions workflow makes it non-blocking.

Deploy `dara-api` before `dara-web` when web changes depend on new API fields.

**The API `.env` `DATABASE_URL` points at production.** Running the API locally
with default env writes to the live database. Override `DATABASE_URL` *and*
`API_PORT` inline (`API_PORT` wins over `PORT`); do not rely on sourcing an env
file — a parse error mid-file silently leaves the old values and the app
happily connects to production.

**Who the visitor is (client IP).** The portal's `/api/*` is a Next rewrite that
calls the API through Cloudflare, so Cloudflare names OUR server as the client.
`dara-web`'s middleware copies the visitor's address into `x-dara-client-ip`
(always overwriting what was sent) and the API believes it only when the caller
is one of `WEB_PROXY_IPS` (runtime env on the API app; unset = every portal user
is logged and rate-limited as the server). Set on staging; **production needs it
set when this is promoted, API first, then web.** If the server's public address
changes, change the variable. The matcher must stay case-insensitive for `/api`
(the rewrite is), and `middlewareClientMaxBodySize` must stay above the API's
25 MB file limit, or Next silently cuts uploads at 10 MB. An internal API URL
(container to container) was considered and rejected: Docker DNS would send
requests to a new API container before it is healthy on every deploy.

---

## 2. Ejar (NHC) integration — verified behaviour

Six whitelisted endpoints in two groups, each keyed by exactly one identifier:

| group | endpoints | required |
|---|---|---|
| `/v1/ejarext/*` | GetRentalContracts, GetProperties, GetUnits | `id_number` |
| `/v1/ejar/*` | NationalAddress, RentalContractInvoices, RentalFinancialData | `contractNumber` |

**Tested live against UAT from the server:**

- `GetRentalContracts` honours **only** `id_number`. `contract_number` is
  **silently ignored** — passing it returns the entire 12,460-row dataset,
  byte-identical to an unfiltered call, HTTP 200, no warning. Combining
  CR + contract number does **not** work; the combined query returns exactly
  the same rows as `id_number` alone.
- `skip_filter_id_number=true` disables Ejar's own scoping. Alone it returns
  everything.
- `property_ids` on `GetProperties` **is** honoured (filtering by one id
  returns exactly that one).
- `RefId: 1` header is mandatory and undocumented. `/v1/ejarext/*` also needs
  `CallerReqTime`. A default undici User-Agent can trip Cloudflare with 403.
- Credentials live only in the API container's env; `EJAR_BASE_URL` is guarded
  against pointing at the production NHC gateway.

**Two gateways, one backend.** MOMRAH's Balady gateway
(`apiservicesstg.balady.gov.sa`, guide "Ejar Services Integration Guide
V1.1.0") serves the same Ejar data — verified 2026-10-08, its `data.result` is
byte-identical to the NHC `Body` for contracts and invoices. Auth is OAuth
client-credentials (`POST /oauth/v1/token`, Basic consumer key:secret → Bearer,
~5 h), then `RefId: 1`. Verified paths: `/v1/ejar-services/contracts`
(same query params as GetRentalContracts), `/contracts/{uuid}` (details),
`/contracts/{contractNumber}/invoices`. Our app is subscribed to "Ejar Rental
Contracts" and "Ejar Rental Contract Invoices" only; properties, units,
national address and financial data answer `401 no Api Product match found`
until MOMRAH adds them. The client routes an endpoint to Balady when it has a
`balady` route in `EJAR_ENDPOINTS` and `EJAR_BALADY_*` is set, else NHC — the
two credential sets are not interchangeable.

**Access gate.** `EJAR_ACCESS` (`all` default | `allowlist` | `off`) is checked
inside `EjarClientService.request`, the one funnel for every outbound call, and
again at the top of `POST /ejar/lookup` (so even a cache hit is gated).
`allowlist` admits only `EJAR_ALLOWED_USER_IDS` plus the unattended health
probe (userId null); a refused attempt writes an `ejar_api_logs` row with
`env = 'blocked'` and returns 403. Staging runs `allowlist` with user 1 only
since 2026-10-08. The hourly health probe is a Balady **token request only**
(`checkToken`) since Import v2 — it used to call NationalAddress every hour,
a data call per hour on a quota-limited gateway. Balady not configured reads
as "down", which unlocks manual entry (the import cannot work without it).

**Ejar Import v2 — the lookup (staging, Oct 2026).** The six-call flow is
retired: `/ejar/contracts`, the old `/ejar/preview`, `/ejar/call` and
`/ejar/logs/:id/replay` are removed, and the only code that calls Ejar is
`EjarLookupService`. All lookup calls are Balady-only and `noRetry`:

1. Invoices — `GET /v1/ejar-services/contracts/{contractNumber}/invoices`
   (`rentalContractInvoices`): the contract **UUID** (`data[0].id`) and the
   payment schedule. Unknown number → staging answers 400 "رقم العقد غير صحيح";
   we answer 404 `{code:"not_found"}` (1 call spent).
2. `EJAR_LOOKUP_SECOND_CALL=contracts` (default): Get Contracts by UUID —
   `GET /v1/ejar-services/contracts?id_number=1&contract_ids={uuid}&skip_filter_id_number=true&page[number]=1&page[size]=10`
   (`getRentalContracts`; verified on staging 11 Oct 2026: count 1, the
   `contracts` resource whose id = the UUID). It is the old list resource —
   contract facts, `property_*`, `region`, `units[]`, and `lessors[]`/`tenants[]`
   **with id_number, phone, email**. `id_number=1` is a placeholder the gateway
   wants; the client refuses this call without a UUID `contract_ids`, because
   `skip_filter_id_number=true` alone returns the whole dataset.
   **Renewed contracts:** the list holds the older version's id, so the query
   by the Invoices UUID returns count 0 (verified on 10963452116). Then — and
   when no resource's contract_number matches — the lookup falls back to
   Details (a third call). **Production:** Get Contracts answered 401, then
   count 0, until 26 Oct 2026; since 27 Oct it returns the contract → prod
   must run `EJAR_LOOKUP_SECOND_CALL=contracts` (see Import v3 below).
3. Details — `GET /v1/ejar-services/contracts/{uuid}` (`contractDetails`): the
   `details` mode's second call and the fallback. A non-UUID makes Balady
   answer 500, so the client refuses it before sending. Its parties carry
   **name + id type only — no ID number, phone or email**, and there is no
   property or unit.

**Budget semantics.** Still "one lookup = one Ejar request", counted **per
endpoint**: `EJAR_LOOKUP_LIMIT=50` (per `EJAR_LOOKUP_WINDOW` `day|month|total`,
default month, Riyadh boundaries) means at most 50 Invoices + 50 Get Contracts
+ 50 Details calls; `remaining = limit − max(the three)`, min'd with the
account's. Counted from what actually left the server — `ejar_api_logs` rows
for those endpoints with a `balady*` env. **Only successful calls are deducted
(28 Oct 2026, `SUCCESS_SQL`):** a 2xx that is not a wrong number, one per row —
4xx/5xx, gateway 429s, network failures and the 401 a token refresh resends are
free (logged, shown in Admin › Ejar usage, never taken off any allowance).
**Call pool:** `app_settings.ejar_call_pool` `{ total, since }` = the calls Dara
bought from the gateway (e.g. 500), set in Admin › Ejar usage (`PUT
/admin/ejar-usage/pool`). Spent = successful Balady calls since `since`, any
endpoint/account; under 2 left no lookup starts (429 `budget_exhausted`), the
Details fallback needs 1. `total: null` = no pool. The 360 view is `GET
/admin/ejar-usage` (+ `/calls`, `/calls/:id`), super-admin only. **Wrong numbers are free:** an Invoices call Ejar answered
400/404 ("no such contract") is left out of the budget and counted only against
`EJAR_LOOKUP_WRONG_NUMBERS_PER_DAY` (default 20 per account per Riyadh day;
`off` removes it) — at the cap every lookup is refused for the day with 429
`too_many_wrong_numbers` and nothing sent. A call with no HTTP status (network
failure) is not a wrong number (`coalesce(status, 0)`), but as an error it is free. A lookup starts only with a call of headroom on Invoices AND on
the second call it will make (and under `EJAR_LOOKUP_LIMIT_PER_ACCOUNT`,
optional; the account is the scope owner, so employees share it); otherwise
429 `{code:"budget_exhausted"}` and nothing is sent. The Details fallback needs
its own headroom; without it the lookup stops with 429
`{code:"details_unavailable"}` — no third call, nothing saved. 5xx/429 are
returned, not retried; the one token-refresh resend on a Balady 401 is made
and counted in `attempts`. Check-and-call runs under a session advisory lock
(own aux pool, like the ZATCA chain lock) plus an in-process queue, so
concurrent lookups — across containers too — cannot overshoot. Gateway
failures surface as 502 with the upstream status in the body (a passed-through
401/429 would read as "logged out" / "budget used up").

**Saved lookups and the import.** A successful lookup is saved in
`ejar_lookups` (one row per account + contract number: UUID and the raw
Invoices, Get Contracts — `contracts_body`, 0078 — and Details bodies). Repeat
lookups within `EJAR_LOOKUP_CACHE_HOURS` (default 24) are served from it for
free unless `refresh: true`. `POST /ejar/import` builds the record from that
saved lookup plus the user's completion and **never calls Ejar**: 409 without a
saved lookup or when already imported; every `existingId` must belong to
`scopeId(user)`. `required[]` is decided server-side (same code for lookup and
import) from what manual creation needs, minus what Ejar gave and what
resolves: party ID numbers are only required when Ejar sent none; property
name/type and unit number/type come from Get Contracts (types through
`EJAR_PROPERTY_TYPE`/`EJAR_UNIT_TYPE`), usage from the contract type
(residential/commercial), city from the region when a city option has that
key/name; a property/unit matched by Ejar UUID needs nothing. Unmet keys → 400 `{code:"missing_fields", missing}`.
**"Import all things" (27 Oct 2026).** A value Ejar supplied that resolves is
**not listed in `required[]` at all** (it used to be listed as optional, so the
review rendered it as an empty input and users retyped what Ejar had sent).
The lookup response carries `prefill` — property name / type id / usage id /
city id + Arabic label, the first unit's number / type / usage (Ejar's unit
usage, else the property's) / floor / area / rooms, and each party's contact —
and the web starts the draft from it, sending back only values the user
changed. With Get Contracts the review asks only a party's missing
phone/email, anything that did not resolve to an option, and the unit's
area (optional, prefilled from Ejar's when sent; one Ejar unit only — a typed
value wins). **District, address and deed are not asked (owner, 27 Oct
2026)**: the property is saved without them and no deed row is created
unless a number is sent.
**Already in the account → refused before Ejar (27 Oct 2026).** `POST
/ejar/lookup` first checks the account's contracts (soft-deleted included,
like the unique index) for this number — an imported one, or a manual
contract whose optional `ejar_contract_number` matches after normalising
(`common/ejar-contract-number.ts`: Latin digits, no spaces/dashes, no leading
zeros) — and answers 409 `contract_exists` (`contractId`, `contractNumber`)
before the cache, the budget lock and any call, so nothing is counted. The
manual contract create / PATCH / rebuild refuses an Ejar number already on
another live contract with 409 `ejar_number_taken` (an edit keeping its own
number is not re-checked); the wizard warns as the number is typed. An **organization** party has no
phone/email in `lessors[]`/`tenants[]`; its contact is its representative's
(`partyContact`), offered prefilled and saved on the landlord/tenant record.
The imported unit's `usage_lookup_id` is Ejar's unit usage, else the
property's (a mixed-use property still needs the unit's own).
**Account holder's rules (12 Oct 2026).** (1) Parties are never linked to an
existing landlord/tenant: `landlord.existingId` / `tenant.existingId` → 400
`invalid_field`, and the lookup's `matches.landlord` / `matches.tenant` are
always null. What Ejar lacks the user types for a new record. The writer still
reuses a row with the same ID/CR number in the account (dedupe, so a second
contract with the same parties creates no duplicates). Property/unit linking
is unchanged. (2) Rent VAT is never the user's choice: there is no
`contract.vatEnabled` in `required[]`, and a client-sent value is ignored. The
usage rule decides it on the final property/unit (`ejarRentVatVerdict`); when
usage cannot, Ejar's contract type does — commercial 15%, residential exempt.
(3) The import sends nothing: no file on its path imports a sender, and a
DB-backed test spies on the email/SMS/Twilio senders, records every outbound
fetch and counts the notification tables (`ejar.import.messages.spec.ts`).

From a Get Contracts snapshot the import creates or reuses (by Ejar UUID) the
property and units with `ejar_source = 'ejar'` and the Ejar attributes in
`ejar_raw` (so they lock like before), and the parties with Ejar's IDs, phones
(canonicalised) and emails; typed input only fills gaps. The rent schedule is
Ejar's invoices (custom schedule), the deposit is Ejar's, rent VAT is derived
from usage as on a manual contract, else from Ejar's contract type. A property/unit/deed the user typed in is
written with `ejar_source = null`, so nothing freezes it.

**Import v3 QA fixes (27 Oct 2026).**
- *A refused lookup carries no contract.* `party_mismatch` (422) is
  `{code, role, message, budget}` only; `scope_mismatch` (403) likewise. When a
  pinned (عقاري / tenant plan) or locked account receives a contract it was not
  verified for — refused, or a call failed before the check — the lookup's
  `ejar_api_logs` rows get `response_body = {withheld: <reason>}` and
  `body_truncated = true` (so `GET /ejar/logs/:id` has nothing to return and
  EJAR_REPLAY never serves them). Refusals echo call logs without bodies.
- *Import is once per account + contract.* The runner takes
  `pg_advisory_xact_lock(730127, hashtext('<account>:<contract>'))` inside the
  import transaction and re-checks; a second request (double click) gets 409
  `already_imported` with the first one's `contractId`, and a 23505 from
  `contracts_user_contract_number_uq` maps to the same 409. The web also
  guards Import with a synchronous ref.
- *Rent comes from the invoices.* `rental_fees.total_rent_amount` is the rent
  **per contract year before VAT**, not the total (20498373268: 63,500/yr, while
  the six invoices and `total_value` are 238,125 = 63,500 × 3 × 1.25; Ejar does
  not itemise the 25% beyond 15% VAT). Dara stores
  `monthly = Σ invoices ÷ (1.15 if rent VAT) ÷ months` (months from Ejar's
  `period`), 2 decimals, so annual × 1.15 × years = the VAT-inclusive
  installments (5,751.81 / 69,021.72 / VAT 10,353.26 a year, 31,059.78 total).
  `ejar.rent.ts`; the writer re-derives it under the final VAT verdict. Open
  question: if the extra 10% is a service charge, the installments' extracted
  VAT overstates it — the API cannot tell.
- *Linked parties.* The lookup returns `linkedParties.{landlord,tenant}` — the
  existing record the writer will reuse (same ID/CR, else name; the landlord
  cap's looser match at the cap). The review shows its stored contact
  read-only; the import keeps it (only blank fields are filled). An
  `is_account_holder` row is never given Ejar's raw/lock/representative.
- Contract GET now returns `autoRenewal`, `subleaseAllowed`, `ejarFee`,
  `brokerName`, `brokerIdNumber`, `ejarCycle` (Ejar's frequency; the contract
  stays `custom`) and `ejarPeriodDays`.

**Several principal lessors / tenants (27 Oct 2026).** Ejar can name two or
more PRINCIPAL lessors (co-owners — e.g. two individuals) or tenants (e.g. a
company and an individual) on one contract; representatives
(`lessor_representative` / `tenant_representative`) are never principals.
Dara links one landlord and one tenant, so:
- The lookup returns `parties.lessors[]` / `parties.tenants[]` (principals, in
  Ejar's order) and `principals.{landlord,tenant} = {defaultIndex, lockedIndex,
  options[{index, party, required, prefill, linked}]}`; the top-level
  `parties` / `required` / `prefill` / `linkedParties` describe `defaultIndex`
  and the web swaps in the option the user picks (`viewForMain`).
- `POST /ejar/import` takes `landlord.mainIndex` / `tenant.mainIndex` (blank →
  the locked one, else 0; not a principal's index → 400 `invalid_field`). The
  main one is linked / created exactly as before (`withMain` puts it in the
  slot everything reads). The others go to **`contracts.co_parties`** (jsonb,
  migration 0092) as `{role: co_landlord|co_tenant, kind, name, idType,
  idNumber, crNumber, unifiedNumber, vatNumber, nationality ("saudi" for a
  national ID), phone, email, share, source: "ejar", referenceOnly: true}` —
  never an owners / tenants row, never in the landlord cap, nothing invoices,
  reports or messages them. Shown on the contract (under the landlord /
  tenant blocks) and, via `GET /ejar/co-parties?ownerId=|tenantId=`, on the
  landlord / tenant details, always labelled "for reference only".
- **Locks:** عقاري → the lessor carrying the account landlord's ID is the main
  one (preselected, `lockedIndex`); the tenant plan → the tenant carrying the
  account's CR / ID. Choosing another → 400 `main_party_locked`. Offices /
  Companies choose freely. (A عقاري lookup that matched only through
  `company_cr_number` has no principal to lock — free choice, and the landlord
  cap still decides.) Import-once and `contract_exists` are unchanged.
- Specs: `ejar.multiparty.spec.ts`, `ejar.multiparty.db.spec.ts` (invented
  `lookup-contracts-multiparty.json`). Staging replay seed: invented contract
  **20499000025** — lessors: an invented individual, then test-aqari's
  landlord 1077700002 (second, to prove the lock) + a representative;
  tenants: an invented individual, then test-tenant's company 1010777001
  (second) + a representative.

**Scoping:** tenant-package accounts are locked to their own CR
(`ejar.scope.ts`). Since Import v2 that means: a locked account may only look
up (and import) a contract whose Details parties include its own CR / unified
number — checked after Details and before anything is saved or returned, and
again on a cache hit and at import. Never add a new Ejar route without applying
the scope. It fails closed when no CR is on file; degrading to an unscoped
search is the thing it exists to prevent.

**Ejar Import v3 — the production Get Contracts shape + the landlord CR
(staging, 27 Oct 2026).** Production Get Contracts started answering on
27 Oct 2026 (count 1 for `id_number=1&contract_ids=<uuid>&skip_filter_id_number=true`),
so **production must run `EJAR_LOOKUP_SECOND_CALL=contracts`** when the import
is promoted (Details stays the fallback for renewed contracts). The prod host
stays blocked in `baladyConfig()` until then. What the import maps
(`ejar.lookup.map.ts` → `ejar.import.service.ts` → the writer):

| Get Contracts | Dara |
|---|---|
| `property_name`, `property_type`, `property_id` | `properties.name`, `type_lookup_id` (`EJAR_PROPERTY_TYPE`), `ejar_id` |
| `latitude`, `longitude` | `properties.map_url` = `https://www.google.com/maps?q=LAT,LNG` (what LocationPicker and the Map view read — no lat/lng columns) + `ejar_raw` |
| `region.key` | `region_lookup_id`; `city_lookup_id` when a city has that key/name |
| `unit_count` | property `ejar_raw` |
| `units[]` (`id`, `unit_number`, `unit_type`, and floor/area/rooms/usage if ever sent) | `units.ejar_id`, `unit_number`, `type_lookup_id`, `floor`, `area`, `bedrooms`, the entry verbatim in `ejar_raw` |
| `lessors[]` first lessor (no `role` key = lessor) | `owners`: org → `id_number` = `registration_number`; individual → national ID; phone (canonical), email |
| `lessors[]` `lessor_representative` | owner `original_owner_*` + contract `landlord_rep_*` |
| `tenants[]` (same shape) | `tenants` + `original_tenant_*`, contract `company_unified` / `rep_*` |
| extra **principal** lessors / tenants | the user picks the main one; the others → `contracts.co_parties` (reference only, **0092**) + `ejar_raw.otherParties` |
| `contract_type`, `start_time`, `end_time`, `created_time`, `status` | VAT fallback (commercial 15%), `start_date`, `end_date`, `signing_date`, `status` |
| `security_deposit_value` | `deposit_amount` |
| `auto_renewal_enabled`, `sublease_allowed`, `contract_creation_ejar_fee`, `broker_name`, `broker_national_id` | `contracts.auto_renewal`, `sublease_allowed`, `ejar_fee`, `broker_name`, `broker_id_number` (**migration 0091**) |
| `total_value`, `payment_frequency`, `unified_number`, `company_cr_number`, `period`, `installment_*` | contract `ejar_raw` |
| Invoices `payments` | the rent schedule (custom), as before |

`vat: 0` on a party is not a VAT number. `company_cr_number` was NOT any
lessor's or tenant's CR on the prod sample — it looks like the brokerage
office's CR.

**The inquiry is pinned to the account's own record** (`ejarPartyRole` in
`plan-features.ts`, `ejar.party-check.ts`): عقاري (`basic`) → the contract's
LESSOR must be the account's landlord (the account-holder owner row, else the
only owner row; its `id_number` = CR or national ID); the `tenant` plan → the
contract's TENANT must be the account (company `commercial_reg`, else the
account-holder tenant row's `national_id`). Offices / Companies → unpinned,
contract number only. The ID is NEVER typed: the server reads it from the
stored record (a client-sent `landlord_cr` is ignored) and `GET /ejar/budget`
returns it as `partyCheck {role, idNumber}` so the web shows it read-only.
Matching is local (Balady does not filter by CR): lessor side = lessor-role
parties' CR / unified / national ID or `company_cr_number`; tenant side =
tenant-role parties' CR / unified / national ID — never a representative. No
ID on file → 409 `party_id_missing` before any call (the web sends the user to
complete the landlord / account record); mismatch → 422 `party_mismatch`
(`role`) after the calls (spent, counted), nothing saved; a cache hit and the
import re-check against the record as it is now. The tenant scope
(`ejar.scope.ts`) also falls back to the account-holder tenant's national ID
when the company has no CR. Specs: `ejar.import-v3.spec.ts`,
`ejar.party-check.spec.ts`, with the invented `lookup-contracts-prod.json`.

**Staging replay seeds** (`ejar_api_logs`, env `replay-seed`, keyed by
`params.contractNumber` / `params.contract_ids`), anonymized — fake names,
IDs, CRs, phones, no IBAN: 1171/1172 Invoices/Details for the prod sample
contract (its number is in the staging memory note, not here — this repo is
public) and a Get Contracts row for it (lessor org CR 1010999001, tenant org
1010999002, company_cr 2050999003; plaza «مجمع النخيل التجاري», shop SH-01,
lat/long 24.93113797, 46.64426996) — the MISMATCH contract for test-aqari and
test-tenant, the plain one for test-office; and an invented residential
contract 20499000017 (Invoices + Get Contracts) whose lessor is test-aqari's
own landlord (1077700002) and whose tenant is test-tenant's company
(1010777001) — the MATCH contract for both. Staging runs
`EJAR_LOOKUP_SECOND_CALL=contracts` + `EJAR_REPLAY=on`.

**Ejar field locks** (`ejar.locks.ts`) are **advisory only** — computed by one
GET endpoint so the UI can render fields read-only. There is no write-side
rejection. Phone and email are deliberately exempt (contact details go stale);
identity fields — name, ID/CR, tax number — stay locked.

Ejar and bulk import **insert rows directly**, bypassing the controllers. New
controller-level validation therefore does not affect imports — which is
usually what you want, but check before assuming a rule is universal.

---

**Deploy timings, why they are slow, and the duplicate-container bug** are
measured in **`DEPLOY-PERFORMANCE.md`** (same copy in `dara-api`). Short
version: a deploy is 90% docker build; two containers per app for ~25–65s is
normal rolling-update overlap, but Coolify silently swallows a failed cleanup
and can leave the old build serving traffic for minutes — so confirm a deploy
by behaviour, never by the green tick.

## 2b. ZATCA (Fatoora) — which environment we are actually in

**Production has never submitted a real e-invoice.** Audited against the
production database on 25 Aug 2026:

| | |
|---|---|
| VAT-registered landlords | 22 |
| …with any `zatca_credentials` row | 7 |
| …actually on `active_environment = 'production'` | **1** |
| …still on `sandbox` (with sandbox certs) | 6 |
| e-invoices ever submitted | 7 — **all** `environment = 'sandbox'` |
| e-invoices submitted to production | **0** |

The six sandbox rows are internally consistent — sandbox env, sandbox cert — so
they look fine in isolation. They are not: those landlords are live in the
product and every invoice they approve goes to the **developer portal**, which
means that to ZATCA the invoice does not exist. Consistency is not correctness,
and this is the trap to check for first. Each needs real production onboarding
with its own OTP, generated by that taxpayer in the Fatoora portal.

The remaining 15 VAT-registered landlords have no credentials row at all, so
their invoices skip submission entirely (`not_linked`).

**`active_environment` must always name a slot that HAS credentials.** It is
the only thing `isOnboarded()` (`common/invoice-readiness.ts`) and
`submitZatca()` read to pick which certificate columns to use, and neither
falls back. On 25 Aug 2026 the first real production onboarding (owner 264)
produced a row with a complete production CSID, `prod_slot_env = 'production'`
— and `active_environment` still `'sandbox'`, whose columns were empty:
`isOnboarded()` returned false, the readiness gate refused **every** invoice
that landlord tried to issue, and a valid production certificate sat unused in
the next column. `saveProfile` hardcodes `'sandbox'` on insert; issuing the
production CSID now moves the pointer, because the only other writer —
`switchEnvironment()` — is absent from the production UI *and* refuses to flip
to production until a test cycle the blocked seller cannot run. A dead end with
no way out of it from the app.

Simulation deliberately does **not** move the pointer: it fills the same
`prod_*` columns, and a record marked live while holding a simulation
certificate signs every real invoice with something `/core` rejects.

**A linked seller's tax identity is frozen** (Oct 2026, `common/zatca-lock.ts`):
while the account holds live credentials (`isOnboarded`: not deleted, not
revoked), `PATCH /companies/me` refuses a CHANGE to `vatNumber` / `taxNumber` /
`commercialReg`, and `PATCH /owners/:id` a change to the account holder's
`taxNumber` / `idNumber` or to any landlord's `taxNumber` when THAT landlord is
linked — 409 `{code: "VAT_LOCKED_ZATCA_LINKED", fields, message}`. The same value
or an omitted field passes. Reads carry the state: `GET /companies/me` →
`zatcaLinked`, `lockedFields`; each `GET /owners` row → `zatcaLinked`,
`vatLocked`, `lockedFields`. Onboarding/unlink write only `zatca_credentials`.

`seller_id_scheme` is per-INVOICE (`PartyIdentification/@schemeID`), not baked
into the CSR — so it can be corrected on a live seller without re-onboarding.
An individual landlord is `NAT` (national ID) or `IQA` (iqama), never `CRN`.

The three environments differ by URL prefix *and* by CSR certificate template
(`zatca-api.service.ts` + `csr.service.ts`), and both must match or onboarding
fails in ways that look like a credential problem:

| env | path prefix | CSR template | OTP |
|---|---|---|---|
| sandbox | `/e-invoicing/developer-portal` | `TSTZATCA-Code-Signing` | fixed `123456` |
| simulation | `/e-invoicing/simulation` | `PREZATCA-Code-Signing` | from Fatoora simulation portal |
| production | `/e-invoicing/core` | `ZATCA-Code-Signing` | issued per taxpayer, out of band |

Going live is **not** a config flip. Per ZATCA's own guidance each seller has
to: onboard against simulation, pass the compliance cycle (3+ invoices of each
type: standard, simplified, credit, debit) on that compliance CSID, then
request a production CSID with an OTP the taxpayer generates in the Fatoora
portal. That OTP cannot be automated — it belongs to the taxpayer, per VAT
number. Only then does `activeEnvironment` move to `production`.

Also: ZATCA only *wants* documents from VAT-registered sellers, and the billing
module deliberately skips ones whose lines are all exempt/out-of-scope
(residential rent) — a skipped submission there is correct behaviour, not a
broken integration. Note this is no longer the same thing as who may ISSUE:
since 01 Sep 2026 the gate requires every seller of a tax invoice to be linked,
registered or not (§2b-iii), so a seller can be obliged to link for documents
ZATCA will then decline to receive. In production 12 of 19 VAT-registered landlords have no
credentials row at all, so their invoices skip with `not_linked`.

### 2b-i. ZATCA onboarding flow, the B2C signing wall, and how to test it

Hard-won from a full production debugging run for owner 264 (user 47). Read this before touching ZATCA onboarding.

**The correct onboarding sequence (what ZATCA requires):**
1. `saveProfile` — seller profile (name, VAT, CRN/ID, national address, EGS
   serial `1-Dara|2-PMS|3-<ownerId>`, invoiceType).
2. `issueComplianceCsid(env, otp)` — CSR + OTP → a COMPLIANCE CSID. On
   production the OTP is generated by the taxpayer in the Fatoora portal, is
   single-use, and expires in ~1h. Stored in the prod_* columns for env=production
   (prodSlotEnv="production"); issueComplianceCsid now also sets
   active_environment to the env so the suite below can read this CSID.
3. **compliance suite** — sign + submit ALL doc types the CSR declared, to
   `/core/compliance/invoices`, and they must ALL pass. This step was MISSING
   and is the whole saga below.
4. `issueProductionCsid` — exchanges the compliance CSID for the PRODUCTION
   CSID at `/core/production/csids`. ZATCA refuses (`Missing-ComplianceSteps`)
   unless step 3 passed for every declared type. Issuing it OVERWRITES the
   prod_* columns (the compliance CSID is gone) and sets active_environment
   "production". The EGS device then appears in Fatoora.

**invoiceType decides how many docs step 3 needs.** `1100` = standard(B2B) +
simplified(B2C) → all 6 (invoice/credit/debit × both). `1000` = standard only →
3 docs. A B2B-only landlord (VAT-registered tenant) can onboard as `1000` and
skip B2C entirely.

**Fixes shipped (production, in order): c5b6669** run the suite before the
production CSID; **a1f0966** correct SignedProperties attribute order + count
"already completed" as a pass. (7240fc2 was a wrong C14N attempt, superseded by
a1f0966.) The onboarding UI (ZatcaIntegrationView.submit) still calls
doOnboard → promoteToProduction; the suite now runs server-side inside
`POST /zatca/onboarding/production`.

**The B2C wall — closed (28 Aug 2026).** It was never a ZATCA quirk. Three of
our signing recipes were wrong, and the reporting endpoint was the only caller
strict enough to notice — clearance re-stamps a standard invoice and never
checks ours, which is exactly why only B2C failed.

Settled against ZATCA's OWN published signed sample rather than by argument:
`Data/Samples/Simplified/Invoice/Simplified_Invoice.xml` in the e-invoicing SDK
(mirrored at `mrsool/zatca`, `einvoicing-sdk/`). Its numbers are reproducible
offline and now pinned in `invoice-signer.service.spec.ts`:

| recipe | what we did | what ZATCA's sample proves |
|---|---|---|
| SignedProperties digest | `sha256 → base64` (44 chars) | `sha256 → hex text → base64` (88 chars) — the same encoding the cert hash already used |
| `ds:SignatureValue` | signed the C14N `SignedInfo` (plain XMLDSig) | signs the **invoice hash bytes**; the sample verifies against those and not against SignedInfo |
| `X509IssuerName` | `CN=…,DC=…` | `CN=…, DC=…` — RDNs joined with `", "`, and the issuer is one of the four values the digest is built from |

The wrong stamp also went into QR tag 7, so the QR was wrong on every B2C
invoice we ever signed.

Two more things the sample settles, both of which we already had right:
the invoice hash (XSL strip → `--c14n11` → sha256 reproduces its DigestValue
byte-for-byte) and the SignedProperties indentation (36/40/44/48/52 spaces,
closing tag at 32). **ZATCA does not canonicalize SignedProperties** — a real
exclusive-C14N differs from the string it hashed by exactly one thing, `<a/>`
expanded to `<a></a>`, so it rebuilds the element from a fixed template.
Indentation and the `", "` in the issuer are therefore load-bearing bytes, not
formatting. The element goes INTO the document without namespace declarations
(both prefixes are already in scope) and is hashed WITH them.

Result on production, owner 264, 28 Aug 2026: **6/6**. The three simplified
documents report REPORTED; the three standard ones return `NOT_CLEARED` with no
errors, which is what the compliance endpoint says for a document it validated
but was never asked to clear.

**Owner 264 is now live.** The production CSID was issued straight after
(`/core/production/csids`, HTTP 200) — which is the only proof that matters,
because ZATCA answers `Missing-ComplianceSteps` unless it has all six on
record. The stored certificate is issued by `CN=PRZEINVOICESCA1-CA` (the
production CA; the test one is `TSZEINVOICE-SubCA-1`) and runs to 26 Aug 2031.
`active_environment` and `prod_slot_env` are both `production`.

**The certificate subject is double-encoded** — the seller's Arabic name appears as
`Ø§Ø¨Ø±Ø§Ù‡ÙŠÙ……`. The CSR config has no `utf8 = yes`, so openssl reads
already-UTF-8 Arabic as Latin-1 and re-encodes it. Harmless for invoices (the
seller name on the document comes from the XML, not the certificate) and not
worth a re-onboard, which would cost a fresh taxpayer OTP — but fix
`ZATCA_CSR_TEMPLATE` before onboarding the remaining 21 sellers.

### 2b-ii. Validating invoices offline with ZATCA's own SDK

`.github/workflows/zatca-validate.yml` runs ZATCA's Fatoora SDK over one of
every document shape Dara issues, on every push, and fails the build on
anything it rejects. `scripts/zatca-sample-matrix.ts` builds and signs that
matrix — standard/simplified × invoice/credit/debit, plus the exempt
residential-rent, mixed exempt+taxable, zero-rated and multi-line cases.

It checks what we could not check before: XSD, EN16931, the KSA business rules,
the QR, the signature and the PIH. The job ends with a **negative control** — it
corrupts a digest and requires the SDK to notice — because a validation harness
that has quietly stopped validating reports green forever.

Three things that harness taught us, all of them easy to get wrong again:

- **Use JDK 11.** SunEC dropped `secp256k1` after JDK 15, and ZATCA mandates
  that curve. On a newer JDK the SDK logs `Curve not supported` and the
  signature check is meaningless rather than failing loudly.
- **`Data/Certificates/cert.pem` is a bare base64 body, not a PEM.** Feeding it
  a real PEM produces `Illegal base64 character 2d` — the `-` of `-----BEGIN`.
  That error is about the SDK's configuration, not about the invoice.
- **The signature check compares against that configured certificate**, so it
  must be the one the documents were signed with, or every document "fails"
  with `wrong X509SerialNumber`.

To validate against a REAL seller's certificate rather than the SDK's test one,
sign the matrix inside the API container (where the private key can be
decrypted) and run the validator over the output. Owner 264's ten documents
passed 6/6 checks that way on 28 Aug 2026 — with the production CSID, before
anything was submitted.
**The B2C wall — still open.** On production, the 3 STANDARD docs CLEAR, the 3
SIMPLIFIED docs fail `Invalid signed properties hashing, SignedProperties
id='xadesSignedProperties'`. Proven facts (do not re-chase these):
- The error is MISLEADING. Our SignedProperties digest is correct: literal,
  inclusive C14N, and exclusive C14N of the embedded element ALL produce the
  same hash, which equals the DigestValue we emit. The embedded element is
  already in canonical form (attribute order fixed in a1f0966).
- The QR is correct: all 9 Phase-2 tags present; tag 8 = 88-byte SPKI DER, tag
  9 = 70-byte DER cert signature — both byte-match the wes4m reference and
  openssl. Tags 6/7 are base64 strings of the invoice hash / signature.
- ZATCA SANDBOX accepts our simplified invoices fully (REPORTED). Only
  production reporting rejects them. Same code, differs only by the certificate.
- extractCertSignature matches openssl for both the sandbox and production certs.
So every field we send is provably correct and sandbox-accepted; production's
reporting endpoint rejects B2C for a reason its error text hides. This is a
widely-reported, undocumented ZATCA B2C issue (Fatoora developer community has
many threads; none with a definitive fix). Likely needs ZATCA support to give a
clearer error, or a diff against a known-good production-accepted simplified XML
from another solution.

**How to test all 6 on production WITHOUT a new OTP or creating invoices.**
The compliance suite persists nothing and simplified is re-runnable; standard,
once passed, returns "already completed" (now counted as a pass). Owner 264
already holds a compliance CSID (prod_compliance_request_id 1787837521875,
active_environment=production). To run the suite + attempt promotion:
1. Mint a 5-min JWT INSIDE the API container (secret never leaves it):
   `ssh dara-server 'n=$(sudo -n docker ps --format "{{.Names}}"|grep ^c7uop|head -1); sudo -n docker exec "$n" sh -lc "cd /app && node -e \"const p=require(\\\"/app/node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken\\\");console.log(p.sign({id:47,email:\\\"alageel2006@hotmail.com\\\",role:\\\"user\\\",kind:\\\"user\\\",tv:0},process.env.JWT_SECRET,{expiresIn:\\\"5m\\\"}))\""'`
2. `POST https://api.dara-sa.net/api/zatca/onboarding/production {"source":"production","ownerId":264}` with that Bearer token. Returns the per-doc suite result; issues the production CSID if all 6 pass.
   Add `"dryRun":true` to get the six verdicts and stop there — no promotion,
   nothing spent. Inside the container the API listens on **4000**, not 3000,
   and there is no `curl` in the image; use `node -` with `fetch`.
   (The public `/zatca/compliance-suite` is guarded off for a "live-looking"
   record — 409 — so use the onboarding endpoint, which passes skipLiveGuard.)
A temporary `debug-sign` endpoint that returns the signed XML was added then
reverted (commit 9629227 + its revert) — re-add it on a branch to capture the
signed simplified XML for analysis; it reads getActiveCredentials, so set
active_environment to the slot holding the compliance CSID first.

**Do NOT trust `docker ps` image tags alone.** Coolify repeatedly left a STALE
old container running beside the new one on `dara-api-staging` (and once on
`dara-web`), so Traefik load-balanced between builds and a fix "didn't take" for
half the requests. Always confirm by BEHAVIOUR, and stop the stale container:
`sudo -n docker ps --format '{{.Names}}\t{{.Image}}'|grep <uuid>` → `docker stop <old>`.

**seller_id_scheme = OTH is correct** for a national ID. ZATCA's only valid
SELLER schemes are CRN, MOM, MLS, SAG, OTH, 700 (BR-KSA-08, verified against its
validator). NAT and IQA are NOT valid for the seller — they were briefly added
to the UI and removed (859d2a7). The BUYER list (BR-KSA-14) is wider and DOES
include NAT and IQA; see §2b-iii. "NID" is not a scheme anywhere. Since Sep
2026 the scheme is inferred from the number when not chosen (7… → 700, 1…/2… →
OTH) and validated server-side; `POST /zatca/profile` refuses anything else.

**Onboarding is not logged on production.** The compliance-check logging fix
(534cfc0) is on master/staging only. Cherry-pick it if you need the endpoint
responses server-side; otherwise read the HTTP response the call returns.

### 2b-ii-a. Exemption reasons are per line, and never guessed

The builder used to label EVERY exempt (E) subtotal `VATEX-SA-30` ("real estate
transactions, Article 30") and every zero-rated one `VATEX-SA-32` ("export of
goods"), because the only exempt supply anyone had in mind was residential
rent. Any line a landlord left VAT-unticked — water, electricity, a fee —
therefore went to ZATCA as an Article-30 real-estate exemption: a false
statement on a signed document that the sandbox accepts without a word (the
live owner-264 document of 30 Aug 2026 carried one on its water line). Worse,
`normalizeItems` dropped `vatCategory` from every line, so the category could
never be anything but `vat ? S : E`.

The rule now (`common/vat-exemption.ts`, both repos):

- ZATCA's code list is transcribed from the SDK's BR-KSA-CL-04 (R3.4.8): E =
  29, 29-7, 30; Z = 32, 33, 34-1…5, 35, 36, EDU, HEA, MLTRY, DIPLOMAT,
  DUTYFREE, ROYALDECREE, 32(bis); O = OOS. The 2023 PDF is missing the last
  three. There is NO lease-specific code: residential rent is `E` + `VATEX-SA-30`.
- The reason is a property of the LINE (`exemptionReason` on the item,
  `exemptionReasonCode` on the builder's line). The builder REFUSES a non-S line
  without a valid reason for its category; only `O` defaults (to OOS, its only
  code). Subtotals stay one per category + rate; EN16931 sums every line of a
  category into ONE breakdown (BR-E-08 — the SDK warned when we tried two), so
  lines of one category with DIFFERENT reasons are refused: one exempt ground
  per document, a second needs its own.
- Rent lines built from a contract's installments state `VATEX-SA-30` at the
  source (web `lib/vat-exemption.ts` → `rentExemption`). A fee line without VAT
  states nothing; the invoice form asks for a reason when the document is
  otherwise taxable, and the approve path refuses with a `document` blocker
  (`missing: ["exemptionReason"]`, `name` = the lines) if one is still missing.
  `runZatcaSubmission` refuses the same way for notes and rebuilds, before any
  ICV moves. An all-exempt document is not e-invoiced and is not asked.
- `POST /invoices` validates category and reason per line and refuses a
  `simplified` profile when the buyer carries a VAT number.

**Wording (BT-120) — only out-of-scope lines take the landlord's own words**
(26 Sep 2026). A line's `exemptionReasonText` (≤300 chars, trimmed, control
characters stripped) is kept ONLY on a category `O` line; on `E`/`Z` it is
dropped, not refused, so those always print ZATCA's official text for the code.
The reason: ZATCA's standard expects the official wording for E/Z (only OOS is
"taxpayer free text"); the SDK's text-matches-code check exists but is
commented out (R3.3.9 rules file), so a contradicting text would pass today and
is still a false statement on a signed document. Limits: text 1–1000 chars
(BR-KSA-F-06-C16); a missing text is only a warning (BR-KSA-83) — the builder
always fills the canonical one. Because one breakdown per category carries one
text, `exemptionReasonConflicts` also refuses O lines whose texts differ
(custom vs default counts as different) — otherwise which line's words print
would depend on line order. Contract fee lines (`installments.ts`) carry no
custom text yet. Validated: sample-matrix cases 21/22 (OOS text with `& < > "`
and Arabic), CI run 36192523144, all PASSED. Also fixed: the OOS Arabic text
reads "غير الخاضعة" (was "الغير خاضعة").

**The web form.** Staging (`master`) and production (`main`) differ here —
take `master`'s version when syncing the branches. On `master` each line uses
`VatTreatmentPicker`: a category (15% / 0% / exempt / out of scope), then a
reason for 0% or exempt. The document-wide VAT checkbox is gone (e0c4067): it
was a second, contradictory 15% control, since each line already states its
treatment. A document with no 15% line adds no VAT; an all-exempt one is not
e-invoiced. An `O` line gets an optional free-text box (≤300 chars), and out-of-
scope lines whose wordings differ are refused on save. `main` got an interim
single-select design (7eb9fa7) that `master` supersedes; it offered SA-30 and
OOS first and the rest under "other", because for a landlord rent on Saudi
property is never an export. Commercial rent, commissions, brokerage and
separate services are 15% and need no reason. The utility and penalty
guidance (residential utilities follow the rent as SA-30; a deposit, a
pass-through or a penalty is OOS) is the usual reading of the rules, not a
ruling: the facts decide, so point landlords to their accountant.

**Contract fees carry the wording too** (web 77b1769, api e91a41c). The
shared `VatTreatmentPicker` itself offers the optional box whenever a
treatment is `O`, so the contract wizard's fees, the Ejar-import fees step
and the invoice editor all ask the same way. A fee stores
`exemptionReasonText` (O only — `reasonTextField` on the web). Invoices from
its installments inherit it: `contractLineExemption` on the web prefill, and
`feeLineTreatment` on a tenant's payment confirmation, which cleans it with
`normalizeExemptionReasonText`. SDK run 36243244424 on master: PASSED.

**The CI validator is pinned to SDK R3.4.8** (`aashahin/zatca-sdk` mirror,
commit + jar SHA-256), not R3.2.7 — R3.2.7 (Dec 2023) predates the format rules
BR-KSA-F-07…F-13, BR-KSA-99 and the three newest Z codes. Two traps in R3.4.x:
`config.json` ships with Windows paths and its own `install.sh` writes
`Data/Rules/schematrons` while the folder is `Schematrons`, so the workflow
writes `config.json` itself; and BR-KSA-F-13 warns on IDs with an 8-digit run
or sequence (`00000000`, `12345678`), so synthetic fixtures avoid those.

**This repository (`dara-api`) is PUBLIC on GitHub.** The sample matrix, the
spec files and these notes carried a real landlord's and tenant's names, VAT
numbers, national/unified numbers and addresses from 7 Sep to 13 Sep 2026
(commit b1f8105). Fixtures are synthetic now; nothing about a real person
belongs in this repo, in CI logs, or in these notes beyond a row id.

### 2b-ii. The invoice gate is split in two, and ZATCA can be unlinked

**One `checkInvoiceReadiness` call, two verdicts** (`common/invoice-readiness.ts`).
The reason is that the two halves are different kinds of problem and the user
can act on them at different moments:

| verdict | covers | refused by |
|---|---|---|
| `draftOk` / `draftBlockers` | the parties' own data — name, e-mail, phone, ID/CR, VAT number, national address, on tenant **and** landlord | `POST /simple-invoices` (saving the draft) |
| `ok` / `blockers` | all of the above **plus** the landlord's ZATCA link | `POST /simple-invoices/:id/approve`, and `POST /invoices` |

A missing VAT number is a mistake in the document being drafted, and the moment
to catch it is while the user is still on the form with the record one click
away. Linking ZATCA is an account errand — a certificate and an OTP the taxpayer
generates in the Fatoora portal — that nobody can do from an invoice form, so it
must never stand between a user and the save button. Both live in one function
so the two can't drift; `draftBlockersOf()` is just `blockers` minus
`entity: "zatca"`.

The web mirrors it: `InvoiceReadinessPanel` takes `stage="create" | "approve"`.
At create, `draftBlockers` render red (and disable Save) while the ZATCA blocker
renders amber underneath as "this saves, but it can't be approved until…". At
approve, everything is red. `useInvoiceGate` returns both `notReady` (approval)
and `cannotSave` (the save); **only `cannotSave` may disable a control in the
create flow.**

**Unlinking a landlord from ZATCA** — `DELETE /zatca/landlords/:ownerId/link`
(and `DELETE /zatca/link` for the legacy account-level seller),
`ZatcaOnboardingService.unlink`, gated on `ZATCA_PROMOTE_PRODUCTION`, audited by
the global DELETE interceptor. It wipes every certificate, key, secret, token,
compliance-request id and onboarding timestamp in **both** slots, and resets
`activeEnvironment` to `sandbox` with `prodSlotEnv` null — never leave the
pointer naming an emptied slot (§2b).

Three things it deliberately does NOT do, each of which breaks a later re-link:

- **It does not soft-delete the row.** `zatca_credentials_user_owner_uniq` is
  plain, with no `deleted_at` predicate, and `upsertProfile` looks up with
  `deletedAt IS NULL` and then INSERTs — soft-delete + re-link is a raw 23505.
- **It does not reset ICV/PIH.** Those are not credentials; they are the
  landlord's position in a sequence ZATCA requires to be monotonic, and
  `invoices_user_owner_env_icv_uniq` enforces the same thing locally. That index
  is now partial — `deleted_at is null and status in ('cleared','reported',
  'submitted')` — so `reset-chain`'s soft-delete does free the ICV slots it
  zeroes the counter past, which it never used to. Zeroing them still makes the
  first invoice after a re-link collide with a submitted one, because a
  submitted one is exactly what the index still counts.
- **It does not clear `prodSlotEnv`,** even though the slot it describes is now
  empty. Simulation and production share `prod_icv`/`prod_pih`, so that column
  is the only record of which chain the retained counter came from; erase it and
  nobody can ever tell afterwards. Safe to keep — every reader of it
  (`listLandlordStatus`, `switchEnvironment`, the compliance-check guard in
  `InvoiceService`) gates on `prodCertPem` or `activeEnvironment` first, and
  unlink clears both.
- **It does not touch invoices already filed.** They are legal documents and the
  seller party is snapshotted on each, so they keep printing with no credentials
  row to join against.

The landlord drops back to "profile saved, not integrated" — the same state as
between saving a profile and issuing a CSID — so the Onboard action returns and
nothing else in the app needs to learn a new state. **ZATCA is not told**: its
API has no revoke call, so the CSID stays valid on their side and the device has
to be deleted in Fatoora separately. Say that in any UI that offers this.

---

### 2b-iii. The free invoice, the buyer's identity, and losing the link from the far side

**A document with no contract is no longer waved through.** `checkInvoiceReadiness`
returned `ok: true` for a null `contractId` — "no parties to validate against" —
which was true of the buyer only in the sense that nobody had looked. A free
invoice has a buyer (on the document) and a seller (the account); both are now
checked, with the same draft/approve split as everywhere else. Pass the buyer as
the 4th argument (`InvoiceBuyerInput`); the buyer is resolved three ways, in
order: `tenantId` → a picked tenant, `client.ownerId` + `client.kind ===
"landlord"` → a picked landlord, otherwise the `client` block itself (an
external customer, whose blocker carries `entity: "buyer"`, `action:
"edit_document"` and a null id — there is no record to deep-link to).

**The buyer's `type` is required, and it is not decoration.** It decides what
else is required and how the buyer is identified:

| buyer | also required | ZATCA `schemeID` | document |
|---|---|---|---|
| `individual` | — | `NAT` (1…) / `IQA` (2…) / `OTH` | simplified → **reported** |
| `company` | VAT number + full national address | `CRN`, or `700` for a 7-prefixed unified number | standard → **cleared** |

The VAT NUMBER, not the type, is what actually selects the profile
(`billing.module.ts`) — registration is what makes a buyer B2B, and an
individual can be registered too. The type decides the scheme and lets the gate
insist a company really carries the VAT number and address that clearance
needs. `BuyerSnapshot` gained `id`/`idScheme` and the builder now emits
`<cac:PartyIdentification>` inside `AccountingCustomerParty` — **standard
invoices only**: a B2C buyer has no identifier to state and ZATCA does not ask
for one. The scheme is chosen by the number's SHAPE first and the type second
(`buyerIdScheme` in `common/vat-exemption.ts`): a 7-prefixed ten-digit number
is the unified establishment number and goes out as `700` whatever the type
says (BR-KSA-F-09 would flag it under CRN); a company's other number is `CRN`;
an individual's 1-prefixed number is `NAT`, 2-prefixed `IQA`, anything else
`OTH`. The BUYER list (BR-KSA-14) is TIN, CRN, MOM, MLS, 700, SAG, NAT, GCC,
IQA, PAS, OTH — NAT and IQA are valid HERE, unlike on the seller. The buyer ID
is mandatory on a standard invoice only when the buyer VAT number is absent
(BR-KSA-81); with the VAT number present it is optional, and the SDK passed
all three of CRN / 700 / omitted for the same VAT-registered buyer (matrix
samples 11–13) and NAT / IQA for a registered individual (14–15).

**No tax invoice is issued by an unlinked seller — unconditionally.** The gate
first demanded the ZATCA link only of a VAT-registered seller, on the reasoning
that e-invoicing is an obligation of registered sellers and an unregistered one
should not be blocked on a link they do not owe. The product rule is stricter:
issuing a tax invoice requires the seller to be linked, whatever their
registration says. Applied identically on the contract path, the free path and
`checkSellerLink` (which `POST /invoices` uses) — except for credit and debit
notes, which the billing side has always exempted because they correct an
invoice that already went out, and which `POST /invoices` now exempts too.

**The link implies a VAT number, so the gate names both.** Onboarding cannot
proceed without one: `POST /zatca/profile` requires it, the settings tab
replaces the Onboard button with "N/A" without it, and ZATCA keys the CSR to it.
Telling an unregistered seller only "link with ZATCA" therefore sent them to a
screen offering them nothing — a dead end with no way out. `sellerVatBlocker`
names the missing VAT number alongside the link, so the route is add-then-link.
The VAT half refuses the SAVE (it is a field on a record) and the link half only
the approval (it is an account errand), which is the same split as everywhere.

**The cost is large and deliberate.** Measured on staging, 01 Sep 2026: 52
landlords, of which 22 are VAT-registered and **7 actually onboarded**; 5 of 19
accounts hold any ZATCA link at all. So 45 of 52 landlords cannot approve
anything until they onboard. Drafts are unaffected — this is the one blocker
excluded from `draftBlockers` — so bookkeeping continues and only issuance
waits. Note also that a document whose lines are all exempt (residential rent)
still needs the link even though `runZatcaSubmission` would skip it as
`not_required`: the seller must be linked to issue, regardless of whether that
particular document is ever submitted. If that combination needs relaxing, the
condition to restore is the VAT check on `sellerZatcaBlocker`'s three call sites.

**Who signs a free invoice.** `resolveStandaloneSellerId`: the account-level
credentials row (`owner_id IS NULL`) when one exists, otherwise the
`is_account_holder` landlord. The fallback exists because **nothing in the
product can create the account-level row** — the settings tab always sends an
`ownerId` — so every free invoice used to report "landlord not linked" about a
link the user had no way to make. The readiness gate and `resolveOwnerId` call
the same resolver, so the seller the gate checks is the seller the submission
uses.

**A compliance certificate is not a production one, and `prod_slot_env` now
says which it is.** Onboarding is four steps; step 2 returns a COMPLIANCE CSID
into the very same `prod_*` columns. That step used to stamp the slot with the
FINAL environment (`production`) plus `prod_onboarded_at`, so a row that had
reached step 2 and stopped was byte-for-byte indistinguishable from a finished
one. When step 4 then failed — `Already-Generated`, most often — the seller read
as LIVE while holding a certificate `/core` refuses, and every invoice came back
401 with nothing naming the cause. Owner 264 sat in exactly that state on
01 Sep 2026, with no device visible in Fatoora because no production CSID had
ever been issued.

`prod_slot_env` therefore takes four values: `compliance-production`,
`compliance-simulation` (written by `issueComplianceCsid`) and `production`,
`simulation` (written only by a successful `issueProductionCsid`). `isOnboarded`
and its SQL twin in the admin view both refuse a `compliance%` slot outside
sandbox, and `switchEnvironment` refuses it too.

**`Already-Generated` must never be softened into success.** ZATCA issues a
production CSID once per EGS and does NOT hand the existing one back, so a
"success" there cements the compliance certificate as live — the exact bug
above. It is now its own refusal (`zatca_production_csid_exists`) that says the
link did not complete and what to do. Note the EGS serial is fixed per landlord
(`1-Dara|2-PMS|3-<ownerId>`), so deleting the device in Fatoora and re-onboarding
presents ZATCA the same unit; if it keeps refusing, the unit has to be released
on ZATCA's side or given a new serial. Promotion also short-circuits when the
slot already holds a real production CSID, so a second click reports the
onboarding that already finished instead of a red error.

**The certificate's SAN is Latin-1, and it fails silently.** `utf8 = yes` sits in
`[ req ]` and governs `distinguished_name` only. The
`subjectAltName = dirName:alt_names` path is parsed with `MBSTRING_ASC`
whatever the config says, so Arabic there is double-encoded — the same bug the
subject was fixed for, still live in the other half. Worse, past roughly forty
doubled bytes openssl abandons the attribute, **drops it and every attribute
after it, and exits 0**: a real Riyadh address produced a CSR with no
`registeredAddress` and no `businessCategory`, both ZATCA-mandated, with nothing
raised anywhere. `csrField` now refuses non-ASCII in the five SAN fields
(`serialNumber`, `organizationIdentifier`, `invoiceType`, `locationAddress`,
`industryCategory`) and the onboarding screen sends the numeric parts of the
national address instead. Arabic stays where it works: the subject, and the
invoice XML's PostalAddress.

**CSR fields are openssl CONFIG, not string literals.** They were substituted
into the `.cnf` unescaped, so a newline started a new directive — enough to
rewrite the `subjectAltName` that identifies the EGS unit — and `$ENV::NAME` was
expanded by openssl, writing this process's secrets (`APP_ENCRYPTION_KEY`,
`DATABASE_URL`) into a certificate subject the onboarding endpoint hands back and
every invoice signature then carries. `csrField` refuses `\r`, `\n`, `$`
anywhere, empty values and anything over 64 code points, at the single point all
callers pass through.

**Losing the link from ZATCA's side.** The taxpayer can delete our EGS device in
the Fatoora portal, or ZATCA can revoke the CSID, and nothing tells us: the row
still holds a certificate, a key and a secret, so every local check passes and
every invoice is signed into a void. The gateway reports it as **401/403**
(`isCredentialRejection`).

- `InvoiceService.issue` aborts on it **before** inserting the `invoices` row and
  before `commitInvoiceState`. Nothing was filed, so nothing may be recorded as
  filed: a row would set `zatca_invoice_id`, which `isSubmittedToZatca` reads as
  "this reached ZATCA" and uses to block a contract rebuild forever, and the
  chain head must not move for a document ZATCA never authenticated. This
  bail-out post-dates the damage it prevents — before it existed, a 401 fell
  through to a `commitInvoiceState` that ran after every completed call, and a
  live landlord's `prod_pih` was left holding the hash of a refused document
  (see §2b-v).
- `zatca_credentials.link_invalid_at` / `link_invalid_reason` record it (added by
  `bootstrap.ts`, not a migration — so **deploy the API before anything reads
  the column**; a failed ALTER only warns, and every read of the table would
  then 500). `isOnboarded()` returns false while it is set — as does its SQL
  twin in the admin 360 view, which must be kept in step — so readiness reports
  `zatcaLinkRevoked` and approval refuses.
- **Getting back out matters as much as getting in.** The flag is raised by an
  HTTP status, and a 403 can be a gateway or IP hiccup, so a self-lock with no
  escape would be worse than the bug: approvals are blocked, and an approval was
  the only other thing that could clear the flag. So a 403 carrying
  `validationResults` is treated as a rejected DOCUMENT and never flags, and the
  "فحص" (compliance-check) button both clears the flag on a pass and raises it on
  a 401/403 — a real submission under the real credentials, needing no fresh
  Fatoora OTP. It is also cleared by any accepted document, by re-onboarding and
  by `unlink`.
- It deliberately does **not** erase the credentials: a 403 can be a gateway or
  IP problem, and deleting a seller's private key on one HTTP status is not an
  automatic decision. Flagging is reversible; erasing is not.
- The document gets `zatca_status = "pending"`, grouped with the other "nothing
  was sent" codes, so it stays re-submittable and does not block a rebuild.

**And the bug this uncovered:** `submitApprovedDocToZatca` derived the status
from the PROFILE alone — `standard ⇒ cleared, otherwise reported` — where
`submitted: true` meant only that the call returned. So a document ZATCA
**rejected**, or answered 401 to, was stamped `cleared` with no error recorded,
and `isSubmittedToZatca` then blocked the contract rebuild over an invoice that
had never been accepted. It now reads `invoices.status` and claims success only
for `cleared`/`reported`.

---

### 2b-iv. The ZATCA chain is serial, and `POST /invoices` is a gate too

**One seller, one submission at a time** — `services/chain-lock.ts`. A ZATCA
chain is genuinely sequential: invoice N+1 carries ICV N+1 and a PIH that is the
hash of invoice N. `issue()` read the counter, spent up to 30s at ZATCA, then
wrote it back, so two approvals for one landlord arriving together computed the
same ICV — colliding on `invoices_user_owner_env_icv_uniq` *after* the document
was signed and submitted. `withSellerChainLock(userId, ownerId, fn)` now spans
the whole submission.

Three things about it that are not obvious and were each a bug first:

- **A waiter must hold no connection.** The blocking `pg_advisory_lock` parks the
  waiter on a connection; a queue on one busy landlord then eats the pool. Hence
  `pg_try_advisory_lock` in a jittered retry loop, releasing between attempts.
- **The holder must not draw on the REQUEST pool.** It holds a connection idle
  across the ZATCA call while its own work needs one. With `max: 20` and 24
  unrelated landlords approving at once, every connection is held by a holder
  and each holder waits for a connection only another holder can free — a
  deadlock that appears only above the pool size, and never in a small test.
  Hence `createAuxPool` and a dedicated pool of 6.
- **A failed unlock must not pool the connection.** A session-scoped lock lives
  on the connection, so returning it would wedge that seller for the life of the
  connection with nothing to explain it — `client.release(true)` destroys it
  instead. And the unlock must never replace the body's error: `fn` throwing is
  routine, and losing "ZATCA rejected this" to a driver message hides the only
  useful fact.

A chain that stays busy past the deadline throws `zatca_chain_busy`, which maps
to `zatca_status = "pending"` — nothing was sent and no counter moved, so it must
stay retryable and must not block a contract rebuild. `resetChain` takes the same
lock; it is the only other writer of the counter.

**`POST /invoices` no longer skips its gate.** The readiness check sat inside
`if (body.contractId)`, so a contract-less call was checked for nothing at all.
It now validates the seller's link and, on every path, the buyer — before
anything is signed, because a refusal after signing has already spent an ICV that
cannot be reclaimed. `eInvoiceBuyerBlockers` is deliberately NOT `buyerBlockers`:
that one governs our RECORD of a customer (e-mail, phone, so an invoice can be
delivered), this one governs the DOCUMENT — only what ZATCA reads off the XML,
which for a standard invoice is a VAT number, the national address, and `id`
**with** `idScheme` (the builder emits the identification only when it has both).

`CreateInvoiceDto` is a TS *interface*, so `ValidationPipe({whitelist:true})`
resolves its metatype to `Object` and validates nothing: `profile`, `docType`,
`submitTo` and `ownerId` are raw client input at runtime. They are checked
explicitly now. `submitTo` may not contradict the profile (clearance is B2B,
reporting is B2C) and `compliance` cannot be requested at all — the service
chooses it for sandbox and simulation, and a live seller asking for it would
spend a real ICV on a document ZATCA files nowhere.

---

### 2b-v. The chain moves only for a document ZATCA accepted, and a refused one must be retryable

Three defects, one rule between them (06 Sep 2026).

**`prod_icv` / `prod_pih` are not a local sequence.** `issue()` used to call
`commitInvoiceState` after every completed HTTP call, with a comment saying it
advanced "regardless of ZATCA acceptance — the chain is local". It is not local:
those two columns are our copy of ZATCA's position in the seller's chain, and
the next document must carry the counter after the last one ZATCA HOLDS with a
PIH that is the hash of that document. A live landlord's 401-refused invoice
advanced `prod_pih` to the hash of a document ZATCA never authenticated; his
next invoice would have chained onto something that does not exist, and the row
was corrected by hand. `common/zatca-acceptance.ts` now holds the one definition
of "accepted" — `cleared`, `reported`, `submitted` — used by the chain advance,
by the retry short-circuit and, as a SQL twin, by the ICV index.

`submitted` is in the set because it is a 2xx with no clearance or reporting
verdict, which is exactly what ZATCA's COMPLIANCE endpoint answers for a
document it validated and was never asked to clear — and every sandbox and
simulation submission goes to that endpoint, so it is the only terminal status
those sellers reach. Leaving it out would pin their counter and collide their
next invoice on its own ICV, after signing. `error` is out: we do not know
whether it arrived, and treating unknown as accepted breaks the chain for every
later invoice rather than costing one retry.

**The commit now happens BEFORE the row is inserted.** The two writes cannot be
made atomic with ZATCA, so one of them is exposed, and this is the cheaper
exposure. Commit last and a failed insert leaves the chain BEHIND a document
ZATCA is holding — the next invoice re-uses a spent ICV and a stale PIH and is
refused, as is the one after that, until somebody edits the database. Commit
first and a failed insert costs our own copy of one filed document. Recoverable
beats unrecoverable, and the commit is also the far smaller write.

**A rejected document used to block its own retry, twice over.**
`POST /simple-invoices/:id/submit-zatca` short-circuited with "already filed
with ZATCA" on the mere EXISTENCE of an `invoices` row, so a landlord whose
invoice ZATCA refused was told it had worked. Only an accepted row
short-circuits now; an unaccepted one is soft-deleted as superseded and the
document is re-issued from scratch — re-issued, not resent, because the usual
reason to retry is that the seller has re-onboarded and the stored XML carries a
certificate ZATCA has already refused.

That needed both unique indexes to gain predicates, since neither had one:

| index | now | why |
|---|---|---|
| `invoices_user_invoice_number_uniq` | `where deleted_at is null` | the dead row held `INV-000002` for ever, so `issue()` answered 409 to every retry before signing anything |
| `invoices_user_owner_env_icv_uniq` | `where deleted_at is null and status in ('cleared','reported','submitted')` | with the chain no longer advancing for a refusal, the retry computes the same ICV — and collided with the corpse of the first attempt, after signing and sending |

Both are rewritten in place by `bootstrap.ts` (a `do` block, so drop+create is
one transaction and uniqueness is never unenforced), which also drops the
account-wide `invoices_user_env_icv_uniq` that `db/init.sql` still ships. Safe
on existing data in both directions: a partial unique index covers a subset of
the rows the total one covered, so if the total index holds today the partial
one holds too. **`db/init.sql` predates `invoices.owner_id` and does not declare
the column** — the owner-scoped index has only ever existed via `drizzle-kit
push`, which is why bootstrap is where it lives and why that block warns rather
than throwing.

`resubmit()` now takes the seller chain lock and can advance the chain, which it
never needed to before: a resubmission is the moment a document whose first
attempt left the chain standing still finally enters it. It only commits when
the document was not accepted before and is now, when the active slot is the
environment it was signed for, and when the head sits exactly one ICV behind it
— otherwise this document's frozen ICV and PIH are stale and rewinding to them
would strand everything filed in between.

---

## 3. Packages, roles and account classification

- Packages: `tenant`, `basic`, `professional`, `enterprise`. Two modes:
  `tenant` (self-tracker) and `landlord` (full portal). `broker` is the
  `users.package_plan` column default (an unassigned account) and resolves to
  `professional` via `LEGACY_ALIASES`. The old `advanced` tier and the
  `individual_owner` alias were dropped (Oct 2026; no rows used them).
- **Quotas plus two feature gates** (`src/common/plan-features.ts`, Oct 2026).
  Every plan opens the same portal (no tab whitelist; `mode` shapes content,
  not access) and units/properties are unlimited; tiers differ by seats
  (tenant 1, basic 2, pro 4, enterprise unlimited — the account holder counts),
  by landlords (basic «مؤجر واحد», every other plan unlimited) and by two
  features, exactly as the pricing table promises:

  | plan | `accounting` | `advanced_reports` |
  |---|---|---|
  | tenant, basic (عقاري) | ✗ | ✗ |
  | professional, enterprise | ✓ | ✓ |
  | broker / null / unknown (→ professional) | ✓ | ✓ |

  Accounts already above a new cap (pro went 6 → 4, basic 3 → 2, basic
  landlords unlimited → 1) keep what they have and cannot add more.
  - **Landlord cap (عقاري = 1).** Counts every live `owners` row of the account
    (`landlordCount`: account holder, drafts, inactive, Ejar-imported; not
    soft-deleted), owner-scoped so employees add against it. Every path that
    inserts an owners row is gated: `POST /owners` and bulk import
    (`assertWithinQuota(…, "landlords")`; a bulk row is refused whole, reported
    with `code`), and the Ejar import writer (`ejar.landlord-cap.ts`): after its
    own ID/name match finds nothing, an account at the cap gets one looser match
    against its own rows (any Ejar ID/CR/700 number = row ID or tax number, or
    the same name on a row with no ID — which then gains it); no match is
    refused before the import's first write. Onboarding (and the dead admin
    `ensureSoleLandlord`) only insert the account's first row, so need no gate;
    there is no admin landlord-create endpoint. Refusal is **403**
    `{statusCode, code: "PLAN_LIMIT_LANDLORDS", requiredPlan: "professional", limit: 1, message}`.
    `/me/package` adds `limits: {landlords|users: {used, limit (null = unlimited), canAdd}}`.

  Always the ACCOUNT OWNER's plan (`users.package_plan` of `scopeId(user)`),
  like the seat quota. `requiredPlan` is always `professional`. Clients get
  `planFeatures` on `GET /auth/me` and `features` on `GET /me/subscription`.
  - `advanced_reports` = six ops reports (`LOCKED_OPS_REPORTS`:
    defaulting_tenants, tenant_payment_behavior, landlord_portfolio,
    property_performance, occupancy_trend, contract_movement). Enforced by
    `OpsPlanGateInterceptor` (`reports/ops/ops-plan-gate.ts`): the catalog gains
    `locked` / `requiredPlan`; running a locked one is **403**
    `{code: "PLAN_UPGRADE_REQUIRED", feature, requiredPlan, message, teaser: {kpis: ≤2 of its own KPIs} | null}`
    — never rows. The other eight ops reports, the legacy accounting page and
    all exports stay open.
  - `accounting` = Finance v2 entirely. **Effective = stored flag && plan.**
    `FinanceFlagService` folds the plan into `on` (it also reports `flagOn` and
    `planLocked`), so the guard (404), the legacy forks (via
    `FinanceV2Hooks.resolve`) and reminders agree; jobs that list accounts in SQL
    (worker, recognizer, repair sweep, control checks, commission run,
    auto-invoice, depreciation) add `fv2PlanEntitledSql(col)`. The stored
    `finance_v2_enabled` is never written by a plan change: downgrade → off,
    upgrade → back on (≤15 s cache), and "ledger behind" + the nightly catch-up
    close the gap. `/finance/v2/status` adds `planLocked` / `requiredPlan`;
    the admin finance-v2 list shows `planLocked` / `effective` next to the
    stored `enabled`.
    Becoming entitled (approval, admin plan change, a paid upgrade) DOES
    switch it on: automatic provisioning sets the stored flag and starts the
    ledger with no admin step (§10 "Auto-activation"). A downgrade still never
    writes the flag. Admin backfill / ledger-start still read the stored flag,
    so an admin can start a ledger on a plan-locked account.
  - The custom report builder (`custom_reports`) was withdrawn on every plan
    (Oct 2026) and is no longer a key in `planFeatures` / `features`.
- **Billing cycles:** quarterly (default), semiannual and yearly, priced from a
  yearly list (tenant 1,000 · basic 4,200 · pro 5,400): six months costs the
  yearly +10% annualised, three months +20% (basic: 4,200 / 2,310 / 1,260 per
  payment). List prices EXCLUDE VAT: `planPrice()` adds 15% on top only when
  `DARA_SELLER_VAT` is set (the same `isTaxInvoice` rule as the invoice, which
  extracts it back out); unregistered, no VAT is charged at all. Monthly is
  withdrawn for new payments but stays a valid stored
  value — old rows and accounts carry it; `purchasableCycle()` moves it up to
  quarterly on renewal.
- **Subscription payments activate on the Moyasar webhook**, with `POST
  /me/subscription/sync` as the fallback the web calls on return from checkout:
  it fetches each recent pending invoice and activates only a verified, fully
  settled one. Staging needs it — Moyasar's webhook is registered against prod.
- **Ejar lookup quota per plan** (`PLAN_EJAR_LOOKUPS_PER_YEAR`): tenant 30,
  basic 90, pro 150 a year, enterprise uncapped — prorated to the paid period
  (quarterly basic = 22) and counted from `subscription_started_at`, on top of
  the gateway-wide `EJAR_LOOKUP_LIMIT`. Deliberately not shown on the landing
  or the package pages; only the Ejar import screen shows it — as "attempts
  available" alone: `GET /ejar/budget` (and the lookup's `budget`) is
  `{enabled, available, remaining}`, where `remaining` is the account's own
  enforced entitlement (period quota ± admin override/add-ons, min'd with
  `EJAR_LOOKUP_LIMIT_PER_ACCOUNT`); the shared gateway `EJAR_LOOKUP_LIMIT`
  only shows as 0 once shut (an uncapped plan sees the gateway headroom).
  Allowance and usage stay admin-only. Customers get no "limit reached" banner.
- **Admin approval grants the package it displays.** `PATCH
  /admin/registrations/:id/approve` 400s on an unknown plan key rather than
  falling back to `basic` — it used to accept the legacy `broker` a fresh row
  carries, fail `isPackagePlan`, and silently grant something else. Approval
  without a grant leaves `pending_payment`, and then **the plan the user PAYS
  for wins**; `trialDays` / `grantWithoutPayment` / `subscriptionEndsAt` grant
  the chosen plan outright and clear the user's `desired*` selection.
  `users.subscription_is_trial` marks a granted window as a trial and is
  cleared by any real payment.
- **Plan changes are recorded** (`account_plan_changes`, 0090): all three
  plan-write paths signal the plan-transition orchestrator, which never writes
  `package_plan` itself. A downgrade out of accounting with client money or
  third-party landlords is 409 `DOWNGRADE_NEEDS_SUPPORT` for the customer
  (admin: `force` + `reason`). Details in §10 "Plan transitions".
- **`tenant` is company-only** (`PackageDef.requiresUserType`). Enforced on all
  three paths that write `users.package_plan`: self-registration, admin
  approval, admin package change. Fails closed on a missing account type.
- A company registration creates a `companies` row and links `users.company_id`.
  The registrant **is** the General Manager — they get the `general` role (43
  permissions vs `user`'s 40). There is no separate employee row; employees are
  `users` rows and email is unique, so a second row would need a second email.
- **Account classification is by topology, not role key.** `isCustomerAccount()`
  = no owner above it, and not staff. The old `roleKey === "user"` test broke
  the moment a company owner held the `general` role — such an account vanished
  from the admin's registrations list and could never be approved. Four call
  sites in `admin.module.ts` depend on this.
- Permissions resolve **only** from `roles.permissions`, joined at request time.
  Changing a user's permissions means changing their role.
- `listEmployees` includes the account holder, flagged `isOwner`. Owner-first
  ordering is done in JS: the owner's `ownerUserId` is NULL and Postgres sorts
  NULLs last. The seat quota (`employeeCount`) counts the owner too
  (`id = owner OR ownerUserId = owner`), so `maxUsers` is the whole team.

---

## 4. Money, VAT and installment status

- **Rent VAT is decided by usage AND the landlord's registration, not by the
  client** (R1, see "VAT decision rules" below). Residential is exempt,
  everything else taxable — expressed as an allowlist of residential usages so a
  new usage defaults to **taxable**. Under-charging VAT is a liability;
  over-charging is visible and gets corrected. Mirrored in
  `dara-api/src/common/usage-vat.ts` and `dara-web/src/lib/usage-vat.ts`.
- A `mixed` (سكني - تجاري) property resolves VAT from the **unit's** usage. Units
  on mixed properties must declare one; elsewhere `NULL` means "inherit".
- **Nothing ever writes `payments.status = 'overdue'`.** It is derived from the
  due date at read time — `common/payment-status.ts`, a TS helper plus a
  matching SQL expression. Use `liveStatusSql` for filtering and aggregating;
  filtering the stored column is how the "متأخرة" tab ended up permanently
  empty while the summary card above it counted correctly. Both resolve "today"
  in **Asia/Riyadh**, not UTC.

### VAT decision rules (Oct 2026)

Staging only (branch `fix/vat-commission`). One rule each, one place each:

| | Rule | Enforced in |
|---|---|---|
| **R1** rent | 15% iff the usage is taxable (above) **and** the LANDLORD is VAT-registered = non-empty `owners.tax_number` of `properties.owner_id` (the readiness gate's source). Unregistered landlord → no VAT even on commercial rent, and a rent receipt instead of a tax invoice. Multi-unit contract: taxable if ANY unit is. No landlord linked → usage alone. | `common/landlord-vat.ts` (`decideRentVat`, `rentVatForUnits`); contracts create / rebuild (`resolveRentVat`), plain PATCH (a sent `vatEnabled` is re-derived), `generate-installments` (re-derived and stored before building). Ejar-imported contracts (`ejar_source`) keep Ejar's verdict — their amounts are VAT-inclusive. `GET /contracts/vat-preview?unitIds=1,2` → `{vatEnabled, locked, reason: residential\|taxable_usage\|landlord_not_registered\|undecided, landlordVatRegistered, usage}` |
| **R2** commission | 15% iff the OFFICE is VAT-registered (company VAT, else the account-holder/default landlord's tax number) — never by usage, never by the landlord's status. | `finance-v2/account-seller.ts` `commissionCarriesVat`, used by v2 commission, the monthly run, the agency fee and now the legacy paired commission (`billing.module.ts maybeCreateCommissionInvoice` forced 15% before; unregistered → line `O`). |
| **R3** standard vs simplified | By the BUYER's nature, not its VAT number: business (`type = 'company'`) or VAT-registered → standard; individual → simplified. A company without a VAT number is identified by its CR (`schemeID="CRN"`, `700` for a 7-prefixed unified number) and no buyer VAT. | `finance-v2/office-supply.ts` `buyerProfileByType`; applied to the office's supplies only (commission, agency fee: the v2 ZATCA transforms put an `officeSupply` marker on the doc and `billing.module.ts runZatcaSubmission` honours it; `eInvoiceBuyerBlockers(…, {idInsteadOfVat})`). **Rent keeps the buyer-VAT rule** — a company tenant without VAT is still refused by the readiness gate. Sample matrix 27–28. |
| **R4** agency fee (AGF-) | The OFFICE's supply to the TENANT. 15% iff the office is registered (linked or not). Unregistered → `O`, approves, never sent. Registered + unlinked → held (409 `OFFICE_NOT_LINKED`). Registered + linked → approves and is reported to ZATCA under the office's standalone seller, tenant as buyer (R3). A registered office's old VAT-less AGF draft → 409 `AGENCY_FEE_VAT_MISSING` (cancel, re-issue). | `finance-v2/overrides/agency-fee-approve.ts` (`agencyFeeRouting`, guard, `agencyFeeZatcaDocV2`); billing approve submits it after `approveV2Kind`; flag on only. Sample matrix 29–31. |

Changing a property's usage or landlord never rewrites its live contracts:
`PATCH /properties/:id` adds `vatImpact: {activeContracts, usageChanged, ownerChanged}`
so the web can warn; the edit wizard / generate-installments re-derive.
`managementFeePercent` on a landlord: 0–100, two decimals; a plan without
commission (عقاري) may not SET a positive one (400 `COMMISSION_NOT_IN_PLAN`;
re-sending the stored value passes).

### Moyasar webhooks

`secret_token` from the Moyasar dashboard must equal `MOYASAR_WEBHOOK_SECRET`
in the API container **exactly**. When it does not, the guard returns before any
database work and the subscription never activates. Nothing looks wrong from
Moyasar's side: the response is a 2xx, so its dashboard records "delivered
successfully".

Subscriptions still activate, which hides this — `POST /me/subscription/pay`
re-checks the invoice and self-heals a paid one. The tell is timing and a NULL
column: activation lags payment by however long the user took to return to the
billing page, and `subscription_payments.moyasar_payment_id` stays NULL because
only the webhook path passes it. A user who pays and closes the tab is never
activated at all.

Staging and production share one Moyasar account (same `MOYASAR_SECRET_KEY`).
The webhook looks up `metadata.subscriptionPaymentId` **by primary key with no
user scoping**, so a staging payment can activate an unrelated production
account. Scope that lookup before relying on staging for payment testing.

### Recurring billing — saved cards (Moyasar tokens), staging only (16 Nov 2026)

Replaces "send an invoice link every period" with a saved card charged by the
API. Off unless the flags are set; with them off the hosted-invoice flow is
exactly as before, so existing subscribers keep working. Their next payment
goes through the in-app checkout and that saves the card.

- **Flow.** `POST /me/subscription/checkout` → the Moyasar.js form in the
  browser (publishable key, `save_card: true`) → back on `?checkout=<row>&id=`,
  `POST …/checkout/:id/complete` confirms with `GET /v1/payments/:id`. The
  webhook does the same for a payment event with no invoice id. The token
  (`source.token`) goes in `payment_methods`, and `users.next_billing_at` =
  the period end.
- **Renewal job** (`RecurringBillingScheduler`, hourly, `BILLING_AUTORENEW_ENABLED=true`)
  charges `POST /v1/payments` with `source.type=token` (secret key, no 3DS for
  an active token).
- **No double charge.** One renewal row per (account, period end), enforced by
  a unique index. The row is claimed `processing` before any call. Each
  attempt's `given_id` is stored first, and Moyasar returns the existing
  payment for a repeated id. A run that died mid-call is recovered by looking
  that id up after 15 minutes, never by charging again.
- **Dunning.** A failure sets `past_due` and retries on day 1, 3 and 7 after
  the period end, each with an "update your card" email. Then it stops, and
  the existing 15-day grace locks the account. A token that is not `active`,
  or a renewal the issuer wants 3DS for, gets no charge and no retries, only
  the email.
- **Apple Pay.** Moyasar does not document recurring Apple Pay charges, so
  Apple Pay tokens are not kept unless `BILLING_APPLEPAY_RECURRING=true`. When
  that is on and a renewal fails, the user is asked for a card.
- **Environment tag.** Checkout and renewal payments carry `metadata.app` (the
  app host), and `verifyMoyasarPaid` refuses another environment's payment.
  Staging and prod share one Moyasar account, and staging has prod's ids.
- **Env.** `MOYASAR_PUBLISHABLE_KEY`, `BILLING_TOKENIZATION_ENABLED`,
  `BILLING_AUTORENEW_ENABLED`, `BILLING_APPLEPAY_RECURRING`, and
  `BILLING_EMAIL_ALLOWLIST` (staging: renewal emails only to the account holder).
  Staging must use `sk_test_`/`pk_test_` keys.
- **Testing.** `POST /admin/billing/renew/:userId` (super admin) runs one
  renewal now; `scripts/renew-one.ts` calls it. DB specs are in
  `recurring-billing.db.spec.ts`.
- Migration `0097`, applied at boot by `bootstrap.ts`.

---

## 4b. SMS — Taqnyat, and why the OTP lifecycle is ours

**The SMS provider is Taqnyat (taqnyat.sa), not Twilio.** Twilio Verify was a
verification *service* (it generated, expired and checked codes for us);
Taqnyat is a plain gateway that sends text. So the code lifecycle now lives in
`PhoneOtpService` + the `phone_otp_tokens` table: 4 digits, bcrypt hash only,
10-minute expiry, 5 attempts then the row is burned, single use, 60-second
resend cooldown enforced in the DB, and the code is bound to
(phone, purpose) so a tenant's code cannot be replayed against the landlord
login. Same hardening as the email OTP, deliberately — these are the product's
only two login paths.

Env on the API: `TAQNYAT_API_KEY` + `TAQNYAT_SENDER`. It **fails closed** —
without both, phone login 503s rather than falling back to anything, so set
the env BEFORE deploying a container that expects it.

Gotchas that cost real time:

- Recipients must be `9665XXXXXXXX` — **no `+`, no `00`**, the opposite of what
  Twilio wanted. A wrong shape is a 400 or a silent `rejected: [...]` inside a
  2xx, so `TaqnyatService.send` treats a non-empty `rejected` as a failure.
- `sender` must be a name already approved on the account and is
  **case-sensitive**. We use `DaamTech`, NOT `DaamTech-AD` — the `-AD` suffix
  marks an advertising sender under CITC rules and OTP is transactional.
- An expired account, an empty balance and an unapproved sender name all look
  identical from the app ("the code never arrived"). `GET /api/admin/sms/status`
  answers all three without sending anything.
- Their `/verify.php` API would have been a smaller change but answers
  "number already verified" (19) / "already activated" (13) — states designed
  for one-time activation, not a login people repeat daily. Don't reach for it.
- Arabic is UCS-2, so ~70 chars per segment. The OTP body is one segment
  (0.092 SAR); lengthen it and every login costs double.

### The QA login bypasses, and the only honest staging signal

`TWILIO_DEV_BYPASS` (legacy name; `SMS_DEV_BYPASS` is the current one) is
**"true" on both staging apps and "false" on production**, which makes it the
one env var that actually distinguishes the two. Nothing else does: `APP_ENV`
is literally `staging` on the production containers and `NODE_ENV` is
`production` on all four, so any code that tries to infer the environment
infers it wrong. When something must be staging-only on the API, hang it off
this flag and let it **fail closed**.

Armed, it accepts fixed codes for a real login and sends nothing: `1234` for
the phone OTP, `111111` for the email OTP. That is a full authentication
bypass, which is why it is env-driven.

It has burned us once already: the email-OTP path had `code === "111111"`
hardcoded with no flag at all, under a `TODO: remove before production` that
was never actioned — so for as long as it was deployed, **every account on the
live API could be entered with a six-character constant**. Fixed by routing it
through `src/common/qa-bypass.ts`. Do not reintroduce a code-level bypass; the
flag exists precisely so nobody has to remember to flip one back.

## 5. Fonts and Arabic typography

Readex Pro carries Arabic and Latin. `dara-web/scripts/patch_font_metrics.py`
rewrites its vertical metrics and **must be re-run if the font is replaced**.

- The shipped font declares descent −250 while Arabic ي reaches −499, so
  anything clipping at the line box cut the bottoms off ي ج ح خ (`تجاري`
  rendered as `تجارى`).
- Metrics are derived from the **repertoire the product renders** — Arabic,
  presentation forms, Latin-1, punctuation, currency — deliberately excluding
  Latin Extended Additional. Taking them from every glyph in the font yields
  1157/−555, driven by ~60 glyphs that never render, and inflates the line box
  to 1.71em.
- Current: uniform **1080/−520 = 1.600 em** across all weights, so mixed-weight
  text shares a baseline grid.
- **CSS overflows its line box; React Native does not.** RN maps `lineHeight`
  onto NSParagraphStyle and iOS *trims the glyph, from the top*, when the font's
  box is taller. Mobile line heights are therefore derived from `LINE_BOX_EM`
  (`dara-mobile/src/theme`), never hand-tuned, and the Heading components
  compute line height from whatever `fontSize` actually applies — call sites
  override the size inline and used to keep the old size's line height.
- Fonts are bundled into the binary: a font change needs a **new mobile build**.
- The web font exists **twice**: `src/fonts` for next/font (hashed, app-only)
  and `public/fonts` for the invoice PDF export, which cannot use a hashed URL.
  `patch_font_metrics.py` lists both — patch one and the printed documents
  regress to stock metrics (clipped Arabic descenders) with nothing wrong on
  screen to show it.

---

## 6. Invoice / voucher PDFs

Rendered client-side: the document HTML (`lib/export-invoice.ts`) is written
into a detached iframe, rasterized by html2canvas-pro and wrapped by jsPDF. No
server Chromium. Two failure modes, both of which produce *plausible-looking*
Arabic rather than an obvious error:

- **html2canvas does not rasterize where the element lives.** It clones the
  subtree into a sandbox parented to the HOST document and measures text there.
  The iframe names `'Readex Pro'`; the host page loads that same file under
  next/font's *hashed* family, so the literal name resolves to nothing in the
  host. It then measures Tahoma and paints Readex, and every word lands at a
  slightly wrong offset — real spaces collapse (`فاتورةإلى`) and phantom ones
  open inside Latin runs (`a.alsbr406 @gmail .com`). It reads exactly like a
  bidi or shaping bug and is neither. `ensureHostFontLoaded()` declares the
  face in the host document; it must run **before** html2canvas.
- **`foreignObjectRendering: true` is worse, not better** — it drops most of
  the document. Do not reach for it.

Also: `letter-spacing` on Arabic makes html2canvas fall back to per-character
rendering (isolated forms at mismatched advances), which is why
`latinOnlyTracking` is empty in RTL. Wrap user-supplied values in `<bdi>` —
names, addresses, phones, emails, VAT ids — or the surrounding Arabic reorders
their punctuation.

Two entry points share all of this: the modal's download button and
`use-invoice-pdf.ts` (auto-store on approve / voucher create).

**The render is cached per open document and the mobile upload is
fire-and-forget.** Download used to rebuild the page from scratch on every
click — rasterize, JPEG-encode, upload to MinIO, PATCH the key — and hand the
file over only after both round trips. Measured on staging: 2169 ms cold,
~115 ms once cached; a confirmed document pre-renders on open, so the first
click is ~123 ms. The cache key is every input the page can change under
(status, credit notes, the signed QR, language, and the queries that may not
have resolved at first render — the logo especially). Speed must never serve a
PDF that disagrees with the screen.

**PDF/A-3 buyer copy** — `GET /simple-invoices/:id/pdfa3` (`PdfA3Service`).
ZATCA lets the e-invoice be shared as XML **or** PDF/A-3 carrying that XML, and
this builds the second form by wrapping the already-stored PDF: attachment as
`/AF` with `AFRelationship /Alternative`, an sRGB OutputIntent (sRGB-v2-micro,
CC0, 456 bytes, inlined), XMP claiming PDF/A-3B, and a trailer `/ID`. **No
Chromium** — it wraps rather than renders, which is why it runs in the API
image as it stands. The XML is embedded verbatim: it is the stamped document,
and a changed byte no longer matches what ZATCA cleared.

Two things measured rather than assumed, both of which contradicted a
confident guess:

- **The `/ID` is load-bearing.** PDF/A clause 6.1.3 wants a file identifier.
  jsPDF writes one, so the current renderer passed *by luck*; pdf-lib adds none.
- **Stripping jsPDF's 14 unembedded standard-font dicts is NOT.** veraPDF passes
  either way — embedding rules bind fonts actually used for rendering — and
  stripping them corrupts any PDF whose content stream draws text. Removed.

`.github/workflows/pdfa3.yml` runs veraPDF over a freshly built file on every
change, against `dist/`. It also asserts the UNWRAPPED source still FAILS: a
broken validator install would otherwise leave a green tick that can never go
red. The XMP claims PDF/A-3B to whoever receives the invoice; the gate is what
makes that claim true rather than aspirational.

---

## 7. Repo-specific gotchas

**dara-web**
- Tailwind v4. `@theme inline` substitutes values, it does **not** emit
  variables. Brand colours are applied by retuning the ramps (blue-600 = Royal,
  indigo-600 = Cobalt) rather than editing thousands of colour classes.
- The fetch client throws `ApiError` with the reason in `.message`. Use
  `apiErrorMessage(err, fallback)` — **never** `err.response.data.error`, an
  axios shape this app never produces (it silently swallowed the real
  registration error for months).
- shadcn primitives ship LTR-hardcoded. Prefer logical utilities (`text-start`,
  `end-4`, `gap-*`); Tailwind's `space-x-*` emits a physical `margin-left` that
  does not flip in RTL.
- App Router: `_`-prefixed folders are non-routable; `styled-jsx` breaks
  page-data collection.
- `tsc --noEmit` has a **7-error baseline** (NewContractModal, PropertyUnitsModal,
  api/core.ts). Compare against 7, not 0.
- The account's own landlord/tenant record is the row flagged
  `is_account_holder` — **never** `owners[0]` and never `is_default`. Ejar
  imports insert a party row per imported contract and the list endpoints
  return newest-first, so `[0]` is usually an imported stranger; `is_default`
  means "new properties auto-link here" and the user can move it anywhere.
- Manual record creation is gated by `ManualAddGate` — off unless Ejar is down
  or an admin forces it on. `TENANT_TABS` in `DashboardPage.tsx` whitelists
  which tabs a tenant-package account may open; anything missing silently
  redirects to the dashboard.

**dara-api**
- See CLAUDE.md for the migration procedure (drizzle-kit migrate hangs).
- `ValidationPipe({ whitelist: true })` strips any property not on the DTO.
  Adding a field to a service signature without adding it to the DTO means it
  silently never arrives.
- `is_account_holder` (owners/tenants) is **server-owned**: deliberately absent
  from every controller field allowlist, claimable once on create while the
  account has none, and the row cannot be deleted. Keep it out of `FIELDS` —
  the whole point is that no request body can move the account's identity onto
  an Ejar-imported party.
- A PATCH whose keys all fall outside `FIELDS` used to reach `set({})` and
  crash the driver. Both owners and tenants now 400 instead; add the same guard
  to any new controller that builds an update from an allowlist.

**dara-mobile**
- Expo SDK 54, EAS builds. `appVersionSource: remote` — `autoIncrement` moves
  the **build number only**, never `CFBundleShortVersionString`. Bump the
  version by hand in `app.json`.
- **Check whether the current version is already released before building.**
  Apple closes a version's train once approved: `ITMS-90186` / `ITMS-90062`.
  `curl "https://itunes.apple.com/lookup?id=6778570855&country=sa"` shows the
  live version.
- EAS submissions are **server-side jobs**. Killing the CLI does not cancel
  them — check the submission record before retrying, or you queue duplicates
  that Apple rejects.
- App icon is generated by `scripts/generate_icon.py` from the same polygon
  geometry the web `Logo` draws. iOS output must be opaque RGB (no alpha, no
  pre-applied rounding).
- `react-native-maps` on iOS uses Apple Maps and needs no key. **Android needs
  `android.config.googleMaps.apiKey`** or the map renders blank.

---

## 8. Outstanding / flagged, not resolved

- Moyasar `secret_token` does not match `MOYASAR_WEBHOOK_SECRET` — every
  webhook is rejected and subscriptions activate only via the pay-endpoint
  fallback. Fix in Coolify (both API apps), then redeploy. See §1.
- The Moyasar webhook resolves `metadata.subscriptionPaymentId` by primary key
  with no user scoping, and staging shares the production Moyasar account.
- ~~`TWILIO_DEV_BYPASS=true` in production~~ — **resolved 20 Aug 2026.** The
  hardcoded "SMS paused / accept 1234" block in `auth.service.ts` is gone and
  phone OTP is live. The env flag is the only bypass: `false` on `dara-api`,
  `true` on `dara-api-staging` (QA, code `1234`). Never set it true in
  production — tenant and landlord phone login is a full login path, so a
  bypass there is an authentication bypass.
- **Import from Ejar is switched off in the product** and presented as
  paid-packages-only, behind `dara-web/src/lib/ejar-import-lock.ts`. The API's
  `/ejar/*` routes are untouched — the lock is presentational, so don't treat
  it as authorization.
- **Nationality (الجنسية) is lookup-backed on both parties.** `owners
  .nationality_lookup_id` (the text column was dropped in 0024) and, since
  0058, `tenants.nationality_lookup_id` alongside the legacy text. Clients send
  a human value under `nationality`; the controller resolves it, responses
  return the Arabic label. Ejar imports fill it from the payload, or infer
  "سعودي" from `id_type = national_id` — an iqama/passport says the holder is
  not Saudi but not what they are, so those stay null.
- The SSH private key and the Postgres password were both exposed in a chat
  transcript. **Rotate both.**
- `dara-api` is a **public** GitHub repo — confirm that is deliberate.
- Ejar `/preview` group-A endpoints (financials, invoices, national address) are
  keyed by contract number alone and have no scoping for **landlord-mode**
  accounts. Closed for tenant-package accounts only.
- VAT was applied to new contracts only; existing rows keep their stored
  `vatEnabled` because some have been reported to ZATCA.
- `APP_ENV=staging` is set on the **production** API and web apps too. Nothing
  in the code reads it (there is no `APP_ENV`/`NODE_ENV` branch anywhere in
  `dara-api`), so it is misleading rather than harmful — but it makes a
  container's env useless for telling prod from staging. Use `COOLIFY_FQDN` or
  `DATABASE_URL` instead.
- Coolify → Settings → Instance Domain is `https://coolify.dara-sa.net`; the
  legacy `*.oqudk.com` routers live in
  `/data/coolify/proxy/dynamic/dara-rebrand.yaml`, which Coolify does not manage.

- **ZATCA B2C (simplified) onboarding is fixed** (28 Aug 2026, `8891e1e`) —
  three signing recipes were wrong; owner 264 now passes 6/6 on production.
  See §2b-i for what they were and the sample that proves each one. Every
  simplified invoice signed before that commit carries a wrong QR tag 7 and a
  wrong SignedProperties digest, so anything already sent to sandbox is not a
  usable precedent. Owner 264 has since been promoted and holds a real
  PRODUCTION CSID.
- **A landlord with no VAT number cannot save a tax invoice, and no landlord can
  approve one without a ZATCA link.** The create-time gate requires
  `owner.taxNumber`, so a non-VAT-registered landlord (most residential-only
  ones — residential rent is exempt) is refused at SAVE; and since 01 Sep 2026
  the approval gate demands the ZATCA link of every seller unconditionally, so
  45 of 52 landlords on staging cannot approve at all until they onboard. Both
  are deliberate product decisions, and both are dead ends for that population.
  The honest fix remains a non-tax document type for sellers outside
  e-invoicing, rather than a gate that lets a tax invoice through. Decide before
  anyone in that group tries to bill.

- **`prod_icv` / `prod_pih` survive a simulation rehearsal into production.**
  Neither `issueComplianceCsid` nor `issueProductionCsid` resets them, and
  simulation writes to the same two columns — so a seller who rehearses on
  simulation up to ICV 30 and then onboards for real files their FIRST
  production invoice as ICV 31, carrying a PIH from a chain that only ever
  existed on simulation. Pre-existing and unrelated to unlink (which is why
  unlink now preserves `prod_slot_env`: it is the only thing that records which
  chain the counter belongs to). Nobody has hit it because no invoice has ever
  cleared in production — fix it before the first one does.

- **ZATCA B2C (simplified) onboarding is blocked on production** — standard
  clears, simplified fails `Invalid signed properties hashing` for a reason
  ZATCA's error hides (every field we send is provably correct and
  sandbox-accepted). See §2b-i. Workaround: onboard B2B-only sellers with
  invoiceType `1000`. Owner 264 is mid-onboarding (compliance CSID held, 3
  standard already passed on ZATCA, awaiting the 3 simplified or a `1000`
  re-onboard with a fresh OTP).

### The subscription webhook activated on an anonymous request (28 Aug 2026)

`POST /api/subscription/webhook` is unauthenticated by design — Moyasar calls
it — and it was meant to verify rather than trust. It only did so when the
payload happened to carry an `invoice_id`. Without one, `paid` was read
straight from the request body, so an anonymous

```json
{"data":{"status":"paid","metadata":{"subscriptionPaymentId":N}}}
```

activated that subscription. The shared-secret guard did not close it: a WRONG
`secret_token` was rejected, but an OMITTED one only logged a warning and
carried on. `parseInt` on the row id meant `"3.7"` resolved to row 3, and a
13-digit value passed `Number.isSafeInteger` and then overflowed int4 — a 500
on a public route.

Found on 28 Aug 2026 while verifying an unrelated fix, and proven by activating
a real staging row (reverted). Fixed on **master/staging** (`9ca04ae`): a
configured secret is now required rather than merely checked when present; the
payload's own status is trusted only when that secret proves the sender;
otherwise the row must be confirmed with Moyasar or the request is refused. A
transient Moyasar failure refuses rather than activates — Moyasar retries.

**This fix is not on `main`.** Production still runs the version that activates
on an anonymous request.

Two neighbours found at the same time, also master-only: an employee created
without a `preset` silently inherited the account-owner role (40 permissions,
including deletes and `subscription.manage`) because the resolver defaulted to
`"user"`; and `/me/subscription/pay` was the one path to `users.package_plan`
that skipped `planAllowedForUserType`, so an individual could buy the
company-only tenant plan.

### ZATCA — what "compliant" still needs (25 Aug 2026)

The mechanics are fixed and tested. Compliance is a separate claim and is **not
established**. Do not tell anyone it is until at least the first item is done.

1. **No invoice has ever cleared in production.** Zero rows in `invoices` with
   `environment = 'production'`. One real clearance is the gate on everything
   else here: it proves the submission path, and it produces the first genuine
   cleared XML. Owner 264 is currently the only account that
   can do it — and as of 28 Aug 2026 it now can: it passes the compliance suite
   6/6 and holds a production CSID (§2b-i). What is left is a real invoice
   through `/core`, which nothing has done yet.
   can do it.
2. **Six landlords are live on the sandbox** (see §2b). Their invoices are not
   e-invoices. Each needs production onboarding with its own Fatoora OTP.
3. **15 VAT-registered landlords have no credentials at all.**
4. **PDF/A-3 is staging-only.** `main` and `master` are diverged; production has
   neither the endpoint nor the button. It has only ever been validated against
   a **synthetic** cleared XML (staging `invoices` id 12, `is_demo = true`) —
   re-run veraPDF against a real clearance before promoting.
5. **The printed QR is only as good as the submission.** A cleared standard
   invoice shows ZATCA's stamped QR; anything unsubmitted falls back to a 5-tag
   Phase-1 QR that no verifier can check. That fallback is correct for drafts
   and exempt supplies and wrong to rely on for anything else.
6. ~~`seller_id_scheme` should be `NAT`~~ — **wrong, and left here because it
   was acted on.** `NAT` is not a scheme ZATCA accepts; `OTH` is correct for a
   national ID (see §2b-i, commit 859d2a7). Nothing to change on owner 264.
6. **`seller_id_scheme = 'OTH'` on owner 264** where the value is a national ID.
   `NAT` is the correct scheme. It is per-invoice (`PartyIdentification/@schemeID`),
   not baked into the CSR, so it is a one-row fix with no re-onboarding.
7. Beyond this repo entirely: onboarding every VAT-registered seller, reporting
   simplified invoices within 24h, and archiving. Those belong to a ZATCA
   advisor, not to the code.

---

## 9. Real-estate news (staging only, Sep 2026)

A daily job fetches posts from admin-managed X accounts. Claude filters and
summarises them, and landlords read the feed at `/dashboard/news`. Super-admins
manage it at `/admin?tab=news`. It lives in `dara-api` `src/modules/news`
(migration `0061`, applied by `ensureSchema` on boot) and on the `feat/re-news`
branch in both repos, merged to `master` only.

- **Inert until keys are set on the staging API:** `ANTHROPIC_API_KEY` plus one
  of `X_BEARER_TOKEN` / `TWITTERAPI_IO_KEY`. Until then, scheduled runs are
  recorded as `skipped` and Run now returns 400 naming the missing vars.
- **The scheduler is in-process:** a 60 s tick with an atomic claim and a pg
  advisory lock. Set `NEWS_SCHEDULER_DISABLED=1` for local runs. The API `.env`
  points at production, so never run the scheduler locally against it.
- **Tweet text is untrusted.** It is wrapped as data for the model, and
  `news.guard.ts` holds any post that tries to steer the AI. Keep both if the
  prompt changes.
- **Full runbook, spec, design and QA:** `docs/news/README.md`. The full set is
  in `dara-web`; `dara-api` (public) carries the runbook, contract and business
  spec.

---

## 10. Finance v2 (beta) — double-entry ledger (staging only, Sep 2026)

A full ledger (chart of accounts, journal, periods, 26 reports, bank/cash,
expenses, bank reconciliation, AP) behind a **per-account flag**, merged to
`master` (staging) in both repos. **On by default for every plan-entitled
account** (professional / enterprise / unassigned `broker`) since Oct 2026 —
provisioned automatically, see "Auto-activation" below. Not on `main`.

- **The flag:** `finance_settings.finance_v2_enabled`, one row per account
  (`account_user_id` = scope). **A missing row means off.** The API reads it via
  `FinanceFlagService` (pool, never the caller's tx; 15 s cache; stale-if-error),
  resolved once per request. `/api/finance/v2/*` returns **404** when off; the
  web asks `GET /api/finance/v2/status` and treats loading/error as off.
- **Toggle:** super-admin only — admin console → Companies → "Finance v2 (Beta)",
  or `PATCH /api/admin/finance-v2/:accountUserId {enabled, accountingMode, reason}`.
  Reason is required; each change writes `finance_settings_events` plus an
  `audit_logs` row under the target account (visible in its activity log). The
  first enable seeds the chart, two years of periods, and a cash + bank account
  (+ the trust account in Manager mode). Since auto-activation the toggle is
  for exceptions: switching an account OFF (sticky) or back ON.
- **Auto-activation (Oct 2026, `auto-provision.service.ts`).** Effective =
  plan-entitled AND not explicitly switched off by an admin. A live customer
  account (no owner above it, not staff, `is_active`, `account_status =
  'active'`, not deleted) whose plan includes `accounting` and that is off
  without an admin OFF gets, with no admin step: (1) the SAME provisioning as
  the admin first enable (`FinanceSetupService`: chart, two fiscal years,
  cash + bank + trust, collected commission basis) in **Manager** mode —
  Owner mode is never chosen automatically (DESIGN §4.2: only a suggestion an
  admin confirms; the mode freezes at the first posting); (2) a `full` **dry
  run**; only if it is balanced with 0 failed and 0 pending, (3) the **real**
  backfill (sets `ledger_started_at`). A dirty dry run leaves it
  enabled-but-not-started (nothing posts) and records why.
  - **Triggers** (fire-and-forget, one in-process serial queue, the user action
    never waits): `signalFv2Entitlement()` from admin approve, admin package
    change, admin re-activation (`PATCH /admin/companies/:id isActive:true`)
    and `activateFromPaidRow` (Moyasar webhook, pay self-heal, `/me/subscription/sync`);
    `GET /finance/v2/status` for an entitled account still off (≤ once / 30 min
    per account; response unchanged); and a **daily sweep at 02:30 Riyadh**
    (catch-up on boot, like the others). Registration creates `pending`
    accounts, so it is not a trigger — approval is.
  - **Admin OFF is sticky:** the latest `finance_settings_events` row with
    `field='finance_v2_enabled'` decides — `false` (any admin OFF, even on a
    never-provisioned account, as an opt-out) and the sweep/triggers leave it
    alone; an admin ON re-enables as before. No migration: automatic rows use
    `actor_user_id = 0`, `enabled_by` null.
  - **Not started → visible:** each attempt writes an `auto_provision` event
    (`new_value.outcome`: `started` · `started_with_errors` · `dry_run_not_clean`
    · `dry_run_error`) — in the Customer-360 history, and
    `GET /admin/finance-v2/accounts` now adds `autoProvision {outcome, reason,
    at, dryRunId, realRunId}` and `adminOff`; the dry run itself is in
    `backfill-runs` (actor 0). An auto-enabled, not-started account is retried
    by the sweep at most once a day (triggers: every 10 min at most). An account
    an ADMIN enabled and has not backfilled is left to the admin.
  - **Concurrency:** a session `pg_try_advisory_lock(acct, -192)`
    (`LOCK_KEYS.AUTO_PROVISION`) across enable + backfill, the SETUP xact lock
    + a re-check inside the enable transaction (serialises with the admin
    toggle), and the backfill's own account lock: two triggers seed and
    backfill once.
  - **Kill switch:** `FINANCE_V2_AUTO_PROVISION_DISABLED=1` (or
    `FINANCE_V2_WORKER_DISABLED=1`) — no sweep, signals are no-ops.
- **Plan transitions (Oct 2026, staging only; `src/modules/plan-transition/`,
  migration `0090`).** Every write of `users.package_plan` (admin approve,
  admin package change, `activateFromPaidRow`) also calls
  `signalPlanChanged`, which records an `account_plan_changes` row (from/to,
  features, direction by feature set, source, actor, payment id, `steps`) and
  runs its steps on an in-process queue. 0090 gives every existing account an
  `initial` baseline row. An hourly sweep re-runs `pending`/`failed` changes and
  records plans written without a signal (`source='sweep'`).
  - **Upgrade into accounting:** no ledger → auto-provision (unchanged; the
    step waits for its `auto_provision` event). **Owner-mode ledger** →
    `ModeMigrationService`: blockers from `LedgerResetService.inspect(manager)`
    → `blocked` (nothing changes, admin queue); otherwise archive the derived
    ledger into `finance_ledger_archives`, reset to Manager (trust account),
    full dry run, real run only when clean (`migrated_not_started` otherwise).
    An admin OFF stays off (`skipped_admin_off`). Lateral changes (pro ⇄
    enterprise) do no ledger work, and an account an admin deliberately keeps
    in Owner mode is never migrated without an upgrade or the guard below.
  - **Commission start (D1):** an upgrade stores `commission_from` (Riyadh
    date). No COM- (legacy pairing or v2 billed) for rent DUE before it; the
    collected run floors at its month (`src/common/commission-start.ts`).
    Null for accounts always on Offices/Companies.
  - **Downgrade (D2):** `pay()` and the admin package change refuse 409
    `DOWNGRADE_NEEDS_SUPPORT` (body carries `preview`) while trust ≠ 0, the
    landlord payable ≠ 0, or a third-party landlord has an active contract;
    the admin passes `force: true` + `reason`. The ledger, mode and fees are
    kept; accounting is plan-locked as before.
  - **Guards:** 400 `COMMISSION_ON_OWN_LANDLORD` (fee > 0 being set on the
    holder's landlord row / a holder-owned property); in Owner mode, moving a
    property with an active contract to a third-party landlord tries the
    migration first, else 409 `OWNER_MODE_THIRD_PARTY` + an admin-queue row
    (`source='owner_mode_guard'`); `POST /payments/:id/collections` also runs
    `guardTrust`.
  - **Endpoints:** `GET /me/plan-change/preview?plan=`, `GET
    /me/plan-change/latest` (change + checklist for 30 days); admin `GET
    /admin/users/:id/plan-changes`, `GET /admin/plan-changes?status=`, `GET
    /admin/users/:id/package-preview?plan=`, `POST
    /admin/plan-changes/:id/retry {reason}`, `POST
    /admin/plan-changes/:id/restore-ledger {reason, confirm:"<id>"}` (409
    `RESTORE_BLOCKED` while the rebuilt ledger has blockers; entries come back
    with their ids, `posted_at` is the restore time by the ledger's
    same-transaction rule).
  - **Kill switches:** `PLAN_TRANSITION_SWEEP_DISABLED=1`,
    `PLAN_TRANSITION_AUTO_MIGRATE_DISABLED=1` (the migration step is left
    `attention`). Billing proration is NOT part of this (open decision O3).
- **Two switches.** The flag turns on UI, forks and enqueueing; nothing posts
  until `finance_settings.ledger_started_at` is set by the first **real**
  backfill. Until then reports show "ledger not started".
- **Schema:** migrations `0066`–`0069`, applied at boot by `bootstrap.ts` (each
  in its own try/catch; a failure reads as flag off). 35 new tables, **no
  existing table or schema file altered** — v2 attributes live in 1:1 side
  tables so no legacy JSON body changes. Never `pnpm db:push`.
- **Posting engine** (`src/modules/finance-v2/`): an outbox + per-account serial
  worker (5 s tick, retries, posting-errors list; a failure never reaches the
  user action), a due-date **recognizer** (00:10 Riyadh), and a nightly
  **repair** sweep (catch-up backfill, 03:30 Riyadh). All act only on accounts
  with `ledger_started_at`. Kill switches (value `1`):
  `FINANCE_V2_WORKER_DISABLED` (all three), `FINANCE_V2_RECOGNIZER_DISABLED`,
  `FINANCE_V2_REPAIR_DISABLED`. Set them for any local run.
- **Commission run (collected basis, migration 0070):** month-end, per agent
  landlord, rent collected before VAT (from the ledger) × the property/landlord
  rate → one tax invoice per landlord issued by the OFFICE through the billing
  approve handler, reported to ZATCA under the office's own seller (standard if
  the landlord is a company or has a VAT number, else simplified — R3, §4). Scheduled at 23:00 Riyadh on
  the month's last day, with catch-up; `FINANCE_V2_COMMISSION_DISABLED=1` (or the
  worker switch) turns it off, and each account has an auto-run switch. New
  Manager-mode accounts start on "collected"; existing ones keep their basis.
  Commission transfer (TRF-) moves it trust → operating (rule E15T). DESIGN §9 E1-C.
- **`FINANCE_REMINDERS_ENABLED` must stay unset** everywhere. Rent reminders are
  built disabled and the only sender is a dry-run one.
- **Additive-diff CI gate:** `scripts/finance-v2-additive-diff.ts` (in
  `ci.yml`, needs `fetch-depth: 0`). Protected legacy files may only gain lines
  carrying a `// finance-v2:` marker; any removed line fails unless its hunk is
  in `scripts/finance-v2-removed-lines.allow`. Web has its own allowlist and is
  checked by the same script with `--profile web` (not wired into web CI). Behaviour changes fork at the handler top into
  `finance-v2/overrides/`; the legacy body is not edited.
- **Enable an account by hand** (an account that is not entitled, wants Owner
  mode, or whose automatic dry run was not clean): (1) toggle on with a reason and a mode (Manager is
  the default; Owner is refused if the account has third-party landlords); (2) **dry-run** backfill (Customer-360
  drawer → Backfill, or `POST /api/admin/finance-v2/:id/backfill
  {"mode":"full","dryRun":true}`) — must balance with 0 failures; (3) the same
  with `"dryRun":false` (sets `ledger_started_at`); (4) check the trial balance
  balances, Reconciliation R1–R8 are all 0, and posting errors
  (`GET /api/admin/finance-v2/:id/posting-errors`) is empty. A second dry run
  should find 0 new events. CLI equivalent: `scripts/finance-v2-backfill.ts`
  (never loads `.env`; refuses port 4000; real run needs `--yes`).
- **Turn off:** the same PATCH with `enabled:false` + reason. Every v2 row is
  kept; re-enabling shows "ledger behind by N" until a `catchup` backfill runs.
  The OFF sticks — auto-activation never turns it back on; only an admin ON does.
- **Changes that apply with the flag OFF** (approved at the merge gate):
  - **EX-1** (web): billing and receipts Excel exports page through 200 rows
    (`fetchAllPages`) — `pageSize=1000` was a 400 for everyone.
  - **EX-2** (web): ZATCA settings integrated-row actions wrap
    (`flex-wrap justify-end`); the table overflowed at 1440 px.
  - **EX-3** (api): `POST /reports/expenses` and `/reports/landlord-payouts`
    refuse another account's landlord/property ids (400) — a cross-account
    reference bug.
  - **EX-4** (api): legacy approve refuses the v2-only `rent_receipt` /
    `agency_fee` kinds (409) and ZATCA submission skips them, so a non-tax
    document never reaches ZATCA, even after a flag flip-back. The four signing
    files are untouched. Exception since Oct 2026 (R4, §4): with the flag ON, a VAT-bearing
    agency fee of a registered + linked office is reported under the office's
    seller; flag off it is still skipped.
  - Also structural: one extra `GET /status` per portal load; a 3 MB body limit
    on the two v2 bank-statement routes only; admin hard-delete also purges v2
    rows.
- **Docs:** `docs/finance-v2/DESIGN.md` (flag mechanics, schema, posting rules
  E01–E37, backfill, report definitions, bug decisions E1–E9, open accountant
  questions), `DISCOVERY.md` (the legacy finance surface as found),
  `TEST-REPORT.md` (tests, flag-off snapshot proof, reviews),
  `JOURNAL-EXPORT.md` (journal CSV format).
