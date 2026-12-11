# Platform Mapping — Standalone Surface (Spec for review)

Status: **DRAFT for owner review** — not yet built. Prepared 11 Dec 2026.

## Why

Operator ↔ platform identity resolution ("mapping") is currently scattered across
**three places in two consoles**, none of them obviously named "mapping":

| Today | Where | What it does |
|---|---|---|
| Unmapped platform drivers | ops-admin → **Data health** | Per-driver queue: a ride driver (Bolt/inDrive) earning with no operator link; pick the operator → map + replay held revenue. The real day-to-day tool. |
| Map a platform report | ops-admin → **Bulk import** | Batch file upload (Bolt *Drivers Performance* / inDrive *order_list_extract*); match by phone/NIN; preview → confirm → commit. Labelled "go-live migration". |
| Courier aliases | **ops-console → Deliver tab** | Speedaf delivery couriers matched to operators by courier name, site-scoped. A different console entirely. |
| (related) API backfill discover+map | ops-admin → **Data health** | Bolt API date-range pull also asks you to map unmapped ids before import. |

Problems this causes:
- Mapping is **unfindable** — buried under "Data health", "Bulk import" (go-live
  migration), and a second console.
- The **ride** story and the **delivery** story look unrelated, though they're the
  same job: attribute platform earnings to the right operator.
- No single view of **coverage** — e.g. that Oloibiri has 3/12 operators mapped and
  Kainji 3/7, or that a rider is registered on the wrong platform.
- The real-world failure modes we hit (name-order/spelling drift, wrong-platform
  registration, a "resolve" that attributes to nobody) have no home where they'd be
  caught.

## Goal

One **standalone "Mapping"** surface in the ops-admin console: the single home for
attributing platform activity (ride **and** delivery) to operators — showing what's
mapped, what's pending, where the gaps are, and the tools to fix both one-off and in
bulk.

Ownership stays **ops-admin / HR** (at map time the amoeba is unknown, so it isn't a
supervisor task) — unchanged from today.

## Placement

- New top-level nav item in **ops-admin**: `🔗 Mapping` (section title "Platform
  mapping"), grouped near Roster / Revenue sources.
- Remove the "Unmapped platform drivers" panel from Data health and the "Map a
  platform report" panel from Bulk import; leave a one-line "Moved to → Mapping"
  pointer for one release.
- Speedaf couriers: see **Open decision 1** below.

## Sections (top to bottom)

### 1. Coverage summary (header tiles)
At-a-glance, so gaps are visible without digging:
- Active operators: **mapped / unmapped** (count + %), with a drill to the unmapped list.
- Drivers **in quarantine** (pending), per platform, with ₦ held.
- Optionally: operators whose **registered platform ≠ where they're actually earning**
  (wrong-platform flag).

### 2. Needs attention — the unified pending queue (default open)
One list, tagged by platform, of everything earning but unattributed:
- **Ride** (Bolt/inDrive): from `ops_unmatched_platform_records` (status pending) —
  driver name, platform, date range, occurrences, ₦ held.
- **Delivery** (Speedaf): unmapped courier names (+ site) awaiting an alias.
- Sort by most recent / most ₦ held.
- **Action:** pick operator → map. Ride maps replay quarantined records (existing
  behaviour); delivery creates a site-scoped alias.
- **Fuzzy "did you mean…" suggestions:** because the live failure is *exact*-name
  drift ("Oluwaseun Job" ↔ "JOB OLUWASEUN"; "Muhammad Abdulbaqiu" ↔ "Abdulbakiu
  Salihu Muhammad"), show a suggested operator for confirmation. **Confirm-only —
  never auto-apply** a name-similarity match (identity-matching rule). Exact
  phone/NIN may auto-match; names may not.

### 3. Mapped registry (searchable)
Current state of every link:
- Ride: operator ↔ platform registration (`ops_operator_platform_accounts`).
- Delivery: operator ↔ courier alias (`ops_delivery_courier_aliases`).
- Columns: operator, amoeba, platform, external id / name, status, last activity.
- Filters: amoeba, platform, "unmapped operators only", "wrong-platform only".
- This is where you'd catch Muhammad (registered inDrive, earning Bolt) and Yekini
  Ayodele (no mapping at all).

### 4. Bulk map from report (collapsed)
The existing file tool, kept for go-live / large batches, relabelled an **optional
bulk accelerator** (not a required step — day-to-day you clear the queue in §2).

## Behaviours / rules (unchanged unless noted)
- Mapping an unmatched ride driver **replays** their quarantined records; affected
  days recompute.
- Name-similarity suggestions are **confirm-only**; phone/NIN may auto-match.
- Speedaf courier aliases stay **site-scoped** (a courier name is unique only within a site).
- A "resolve/dismiss" that attributes to **no** operator should be explicit and
  logged, not silent (see the Chris-Tete case) — **New**: make dismissal a distinct,
  reason-tagged action, separate from "map to operator".

## Explicitly out of scope
- Changing the ingest / auto-map engine itself.
- Adding APIs for inDrive / Speedaf (they have none).
- Manager / supervisor consoles.

## Open decisions for owner
1. **Speedaf couriers — move or mirror?**
   (a) Move courier-alias resolution fully into ops-admin Mapping; or
   (b) *(recommended)* surface the unmapped couriers + registry in ops-admin Mapping
   for resolution, but keep the actual xlsx **upload/import** in the ops-console
   Deliver tab where delivery import already lives. (b) avoids moving the import
   pipeline across consoles while still giving one place to *resolve*.
2. **Old panels — remove or redirect?** Recommend remove, with a one-release "Moved
   to → Mapping" pointer.
3. **Wrong-platform flag** in the coverage tile — include now, or defer to a later pass?
