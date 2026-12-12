# Jumia Logistics (Partners) Integration — Spec for Review

**Status:** draft for owner review (nothing built yet).
**Date:** 11 Dec 2026.
**Pattern:** a new no‑API delivery platform, modelled on the **inDrive** ingest pipeline
(per‑record source → aggregate per driver/day → map driver→operator by phone →
quarantine unmapped → roll up gross into `ops_platform_daily_records`). Only the
**connector** (portal scrape + session auth) is genuinely new; everything downstream
is existing machinery. Related: [[fleximos-platform-ingest-mapping]], Speedaf and
inDrive connectors, the Mapping surface (`docs/Platform-Mapping-Surface-Spec.md`).

---

## 1. Why

Jumia has given us access to their Logistics Partners portal (`partners.jumia.com`,
account `fleximotion03@gmail.com`). It carries real, current delivery + fee data for
our riders. Like Speedaf and inDrive it has **no API we can call** (the portal's own
Export button is broken), so we read it the way we read Speedaf — an authenticated
headless browser against the live UI — and fold the revenue into the same
per‑operator / per‑amoeba reporting as every other platform.

## 2. What the portal gives us (observed 11 Dec 2026)

Angular SPA at `partners.jumia.com`; backend `api-staging-services.jumia.com/partners`
(+ `/invoicing`). **NB:** the app self‑reports `production: false` / "staging" even
though the data is live — see Open Question Q2. Login is **Google OAuth (SSO), no 2FA**.

Three date‑filterable surfaces, which together give per‑rider daily revenue:

| Surface | Key fields | Role |
|---|---|---|
| **Package Details** (`/package-details`) | `TRACKING NUMBER`, **`RELATED ENTITY`**, `SERVICE CODE` (FDD), `PAYMENT METHOD`, `SIZE`, `ZONE`, **`EVENT DATE`**, `NODE NAME` (hub, e.g. "NG‑Lekki Phase 1‑Fleet"), **`RIDER NAME`** | who delivered what, when — **no money** |
| **Transaction Details** (Finance) | `INVOICE NUMBER`, `TRANSACTION NUMBER`, **`TRANSACTION TYPE`**, `TYPE LEVEL` (Fee), `TRANSACTION DATE`, **`RELATED ENTITY`**, **`TOTAL AMOUNT`**, `NOTES` | the money — **no rider** |
| **Drivers** (Driver Management) | `FIRST NAME`, `LAST NAME`, `EMAIL`, **`PHONE NUMBER`**, `DOCUMENT ID`, `STATUS`, `ACTIVE` | the mapping bridge: rider identity + phone |

**The join:** `Package.RELATED ENTITY` ⋈ `Transaction.RELATED ENTITY`. A package
delivered by `RIDER NAME` on `EVENT DATE` has a related‑entity id; the transactions
for that id carry the fees. The earning line is **`Delivery Agent - FWD - Customer
Door Delivery Fee`** (the ₦1,075 / ₦1,612.50 rows); `Last Mile - Exceptional
Surcharge Fee` is a smaller top‑up (see Q1).

**Package Details filter** confirmed to include: Tracking Number, Related Entity,
Service Code, Size, Zone, Payment Method, **Event Date (start/end + calendar)**, Node
Name, Rider Name. **Transaction Details** filters on a Creation/Transaction **date
range**. So a daily pull = filter each surface to the target date and page through.

## 3. Per‑rider daily revenue

**Earning transaction types (owner‑confirmed 11 Dec):** gross =
`Delivery Agent - FWD - Customer Door Delivery Fee` **+**
`Last Mile - Exceptional Surcharge Fee`. (Watch for other types when scraping a real
day — anything that isn't a rider earning, e.g. pure pass‑through/pickup fees, is
excluded and flagged for review.)

**One RELATED ENTITY = one rider** (owner‑confirmed; we've both only ever seen a
related‑entity carry a single rider across its parcel rows). It carries **multiple
parcel rows and multiple fee rows**, so the correct aggregation is per entity, **not**
a packages×transactions join (that cartesian multiplies the money):

```
for the rolling window (hourly pull):
  packages      -> (tracking_number, related_entity, rider_name, event_date, node, ...)
  transactions  -> (transaction_number, related_entity, transaction_type, total_amount, txn_date)

  per RELATED ENTITY e:
     rider(e)   = the single rider across e's package rows          (dedup; collision -> quarantine)
     event_date(e) = e's package EVENT DATE                          (attribution grain)
     gross(e)   = Σ total_amount over e's transactions               (unique by transaction_number)
                     where transaction_type ∈ {Delivery Agent - FWD - Customer Door Delivery Fee,
                                               Last Mile - Exceptional Surcharge Fee}
  per rider/day: gross = Σ gross(e) over that rider's entities on that EVENT DATE
```

Attribution grain is the package **EVENT DATE** (when the delivery happened), not the
transaction date — a fee can post later, so the hourly pull reads a rolling window of
both and joins by related‑entity, crediting the event date. `gross` → `ride_revenue_ngn`;
net via the **standard allocation** we apply across all platforms (owner: "any money
figures here are actual gross… doesn't change the generic amount we allocate for driver
performance"), so **no Jumia‑specific payout model**. `data_quality = "derived"`
(scraped + computed), same call as inDrive.

## 4. Rider → operator mapping

Jumia has a **stable driver identity with phone + document id**, so this is the
**ride‑platform** mapping model (like Bolt/inDrive), *not* Speedaf's free‑text courier
aliases:

- Each Jumia driver is a `platform_operator` under a `jumia` platform account; the
  `platform_operator_id` = the Jumia driver's id (`DOCUMENT ID`, or the portal's
  internal driver id if exposed in the DOM — to be confirmed at build).
- **Auto‑map by phone** against our operators (foundation `people.phone`, matched on
  **last‑10 digits** as Bolt/inDrive do), with **document id / NIN** as a second key.
  The Jumia **Drivers roster** is scraped into a cache so a package's `RIDER NAME`
  resolves → Jumia driver → phone → our operator. **Name matching is NOT reliable and
  must not be the primary key** — verified 11 Dec, the Jumia display names are in a
  different order/spelling from ours ("Emeje Stephen" vs "Steven Michael Emeje",
  "Ononogbo Uche" vs "Uche Ononogbo", "Erinfolami" vs "Erinfolamin"); phone matched all
  of them, name would have missed most. Name is a weak confirm only.
- Unmatched drivers **quarantine** into the shared `ops_unmatched_platform_records`
  and surface in the existing **Mapping queue** (ops‑admin) with the retained ₦, the
  confirm‑only suggestion, Map & backfill, and Park — no new UI. The names already
  match our people (Francis Eze, Uche Ononogbo, Steven Michael Emeje…), so most
  auto‑map on phone.

## 5. Architecture (mirrors inDrive, new connector)

New platform key **`jumia`** (delivery class). Components:

1. **`connectors/jumia.connector.ts`** *(new, the only novel part)* — Playwright,
   `jumiaConfigFromEnv()` gate (off unless a session is configured). Methods:
   `pullDay(date)` → returns `{ packages[], transactions[], drivers[] }` scraped from
   the three surfaces for that Event Date; `healthCheck()`. Scrapes the **rendered
   DOM/table** (the Export is broken) — no token lifting, no private‑API replay.
   Auth = a **persisted authenticated session** (see §6).
2. **`jumia-ingest.service.ts`** *(new, modelled on `indrive-ingest.service.ts`)* —
   idempotent upsert of raw rows; aggregate fees **per related entity** (unique by
   transaction number) and resolve each entity's single rider from its package rows;
   driver‑roster cache refresh; auto‑map driver→operator (phone/doc‑id) or quarantine;
   `rollupDailyRevenue` pushes per‑driver/day gross through the existing
   `ingestDailyRecords` **only for drivers with a mapped operator and non‑zero gross**
   (no 0‑earnings pacing pollution, same guard as inDrive's gmv filter).
   **Multi‑rider‑per‑entity guard (owner‑requested):** the whole revenue model assumes
   one related entity = one rider. If a related entity ever resolves to **more than one
   distinct rider** (Jumia changes behaviour), the ingest must **not** silently
   misattribute: it (a) does NOT collapse the entity to a single rider, (b) **holds
   that entity's revenue out of the daily rollup**, (c) quarantines it with a
   `multi_rider_entity` reason, and (d) **fires a data‑health alert** to ops‑admin/HR
   (reuse the `alertMissingGmv`‑style notification path). Fallback attribution, once
   flagged, is **per‑parcel** (each package's own tracking → its rider) if/when we
   decide to credit it — but never an automatic silent split.
3. **Scheduled job `jumia-operational-ingest`** — **hourly** (owner‑confirmed), gated,
   registered in `scheduled-jobs.ts` + `scheduler.service.ts` + `job-runner.service.ts`,
   requires `FLEXI_EMBED_JOBS=true` (already set on QA+PRD). Re‑reads a rolling window
   and idempotent‑upserts, so it self‑heals and back‑fills.
4. **Platform account** `platform_jumia_lagos` seeded in `database.service` initDb
   (integration_mode `file`/`scrape`), active once a session is configured.
5. **No Mapping‑surface changes** — once Jumia records flow, `jumia` appears in the
   coverage, queue and registry automatically (it reads all platforms).

### New tables (idempotent `CREATE TABLE IF NOT EXISTS`)

- **`ops_jumia_packages`** — `tracking_number` (PK), `related_entity`, `rider_name`,
  `rider_name_norm`, `event_date`, `node_name`, `service_code`, `size`, `zone`,
  `payment_method`, `operator_id` (nullable, healed on map), `payload` jsonb,
  timestamps. Idempotent on `tracking_number`.
- **`ops_jumia_transactions`** — `transaction_number` (PK), `invoice_number`,
  `related_entity`, `transaction_type`, `type_level`, `transaction_date`,
  `total_amount_ngn`, `notes`, `payload` jsonb. Idempotent on `transaction_number`.
- **`ops_jumia_drivers`** — `jumia_driver_id`/`document_id` (PK), `first_name`,
  `last_name`, `full_name_norm`, `phone`, `email`, `status`, `active`, `operator_id`
  (resolved), `updated_at`. The roster cache + mapping bridge.

(Reuses, unchanged: `ops_operator_platform_accounts`, `ops_unmatched_platform_records`,
`ops_platform_daily_records`, `ops_platform_accounts`.)

## 6. Auth / session strategy — the real engineering risk

Login is **Google OAuth**, which an unattended headless job cannot reliably script
(Google bot‑detection, "verify it's you"). Approach, in order of preference:

1. **Persisted session (recommended).** One assisted sign‑in (owner completes Google
   SSO once, in a headful browser on the box or via a captured `storageState`); we
   persist Jumia's cookies/session on the box, chmod 600, out of git. The scheduled
   job reuses it. When Jumia expires it, the job's `healthCheck` fails → we alert
   ops‑admin/HR (reuse the data‑health alert path) and re‑capture. Need to learn
   Jumia's session lifetime (Q4).
2. **Fallback — assisted periodic pull.** If sessions prove short‑lived, a human
   signs in and the job runs piggy‑backed on that session window; worst case, a manual
   trigger. Robust but not unattended.

We will **not** store Google credentials and will **not** script the Google password
step. Session capture is a one‑time owner action, repeated only on expiry.

## 7. Decisions & remaining questions

**Resolved by owner (11 Dec 2026):**
- **Q1 — revenue scope:** gross = `Delivery Agent - FWD - Customer Door Delivery Fee`
  **+** `Last Mile - Exceptional Surcharge Fee`. (Other types excluded + flagged.)
- **Q3 — cadence:** **hourly**. Weekend/weekday is a non‑issue — an hourly idempotent
  pull simply gets new rows or doesn't; no weekend handling in the design.
- **Q6 — related‑entity cardinality:** one related_entity = one rider (multiple parcels
  + fees). Aggregate fees **per entity**, attribute to that rider — never a
  packages×transactions cartesian. (§3.)
- **Driver identity:** phone (primary) → DOCUMENT ID/NIN (secondary), via the scraped
  Drivers roster; package `RIDER NAME` → roster → operator; collisions → quarantine;
  prefer a DOM driver id if one is exposed when scraping.

**Still open (don't block phase 1):**
- **Q2 — portal URL stability:** the app reports `staging` / `production:false`.
  Worth confirming with Jumia that `partners.jumia.com` is the stable URL they intend
  us to keep using. (If it moves, only the connector's base URL + selectors change.)
- **Q4 — session lifetime:** how long a Jumia login stays valid before forcing re‑auth
  — determines the §6 persisted‑session cadence. Learned empirically once we run it.
- **Q5 — driver id field:** confirm `DOCUMENT ID` vs a Jumia internal driver id in the
  DOM as the stable `platform_operator_id` — settled by inspecting the Drivers/Package
  DOM at build.

## 7a. Live verification pass (11 Dec 2026) — all confirmed on real data

Done read‑only in the browser (no tokens, no API replay), against 10 Dec 2026 data:

- **One entity = one rider:** every repeated RELATED ENTITY in the package list had a
  single rider (e.g. `85834170`×3 → all Steven Michael Emeje; `85798409`×2 → both
  Erinfolamin Saheed). Holds across all duplicates seen.
- **The join works:** filtering packages by a *transaction's* entity `85812653`
  returned exactly one package, rider **Erinfolamin Saheed**. That transaction = ₦1,075
  delivery + ₦107.50 surcharge = **₦1,182.50**, cleanly attributable to him.
- **Internal field name:** RELATED ENTITY is `stopId` in the app
  (`/package-details?stopId=<id>`, `/transaction-details?stopId=<id>` — both surfaces
  filter by it). A `stopId` is one delivery **stop** (one customer/drop).
- **One fee per stop, regardless of parcel count (verified directly):** entity
  `85834170` = **3 parcels** (one stop, rider Steven), yet its transactions are just
  **one** delivery fee ₦1,612.50 + one surcharge ₦161.25 = ₦1,773.75 — NOT 3× the fee.
  So gross is summed per stop, never per parcel (per-parcel would have invented
  ₦3,225 of phantom delivery fee). Surcharge ≈ 10% of the fee; the fee itself varies
  by size/parcel-count (1‑parcel size‑S stop `85812653` paid ₦1,075), but is always a
  single fee per stop — which is all the aggregation relies on.
- **Phone mapping validated against our DB:** 5 of 6 sampled Jumia riders matched our
  operators on last‑10 phone — **despite name order/spelling differing** (phone caught
  all, name would have missed most). One (`Sholola Dare`) is an **inactive/former**
  operator (→ last‑amoeba path). One (`Jamiu Adisa`) had **no match** → quarantine /
  Mapping queue, as designed.
- **Payment method varies** (JumiaPayPost, CashOnDelivery) — stored, not a revenue
  factor.

## 8. Build plan (phased, QA‑first, spec‑before‑code honoured)

1. **Connector + scrape** against the live portal with a captured session: land the
   three scrapers (packages, transactions, drivers) for one Event Date; dump parsed
   rows to verify fields + the related‑entity join on real data. — **DONE** (connector
   `jumia.connector.ts`; pure parse/join unit‑tested 6/6 against real 10 Dec data; the
   Playwright `scrapeDay` scaffold is marked LIVE‑VALIDATION‑REQUIRED, step 5).
2. **Schema + ingest service** (raw upsert, join, driver cache, auto‑map/quarantine,
   rollup) — mirror `indrive-ingest.service.ts`. — **DONE** (`jumia-ingest.service.ts`).
   Notes:
   - **Schema lives in the ingest's own idempotent `ensureSchema()`**, not in
     `database.service.ts`, to avoid colliding with the concurrent amoeba‑target edit
     to that shared file. `CREATE TABLE IF NOT EXISTS` makes a later relocation into
     `initDb` a no‑op if we want the convention; nothing is "held pending" — the
     service self‑provisions on first pull. Tables: `ops_jumia_packages`,
     `ops_jumia_transactions`, `ops_jumia_drivers`, `ops_jumia_entity_flags`
     (multi‑rider guard), plus a `platform_jumia_lagos` seed into `ops_platform_accounts`.
   - **Net/commission:** `COMMISSION_RATE = 0` → `net_earnings_ngn = ride_revenue_ngn`
     (gross). **Owner‑confirmed 12 Dec 2026: net = gross, keep the rate at 0.** No
     Jumia discount; a single constant if that ever changes.
   - Rollup feeds the existing `ingestDailyRecords`, which owns operator attribution +
     quarantine (shared `ops_unmatched_platform_records` → the existing Mapping queue +
     `alertUnmatchedDrivers`). Multi‑rider entities are held out of the rollup and
     alerted via `alertJumiaMultiRiderEntities` (new, in job‑runner).
   - Wired: `app.module.ts`, `job-runner.service.ts` (`jumia-operational-ingest`
     handler), `scheduler.service.ts` (hourly, env‑gated), `scheduled-jobs.ts` registry.
3. **Scheduled job + account seed**, gated; deploy to **QA**, run one manual pull,
   verify: raw rows upserted, drivers auto‑mapped by phone, unmatched quarantined +
   in the Mapping queue, daily records rolled up with correct gross. — **PENDING**:
   needs a configured source (a local fixture of a real day, kept off‑repo for PII, or
   the captured session) and the owner's call on net/commission first.
4. **Owner review on QA** (numbers against the portal for a known day), then promote
   to PRD + push, same flow as every change this session. — PENDING.
5. Wire the **session‑capture** on the box (one assisted sign‑in) and arm the job. — PENDING.

**Net/commission — DECIDED (owner, 12 Dec 2026):** §3 feeds **gross** as
`ride_revenue_ngn`, and **`net_earnings_ngn` = gross** (`COMMISSION_RATE = 0`). No
Jumia‑specific discount, unlike inDrive's 0.13. One constant if it ever changes.

## 9. Risks & edge cases

- **Session expiry** (§6) — the main operational risk; mitigated by healthCheck +
  alert + re‑capture.
- **DOM drift** — scraping the rendered table breaks if Jumia changes markup; keep the
  selectors isolated in the connector and fail loudly (healthCheck) rather than
  silently zeroing (lesson from the inDrive gmv‑column rename).
- **Name collisions / un‑rostered riders** — handled by the existing quarantine +
  Mapping queue; phone is the strong key.
- **Pagination volume** — a day may be many pages; the scraper pages to completion and
  the upsert is idempotent per tracking/transaction number.
- **Staging label** (Q2) — if Jumia moves us to a different prod URL later, only the
  connector's base URL + selectors change.
