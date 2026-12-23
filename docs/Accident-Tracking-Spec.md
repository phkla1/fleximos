# Accident Tracking & Accident-Free KPI — Spec v1

Status: design decisions taken in-session (owner Wole, 22 Dec 2026). Built and on QA 23 Dec 2026; not committed, not on production.
Related: `Operator-Earnings-Wallet-Spec.md` (the accident-free KPI consumes this),
`fleximos-rider-compensation`, incident/SOS code in `depth.*` + operator PWA.

## 1. Why

The comp plan's third ₦20k KPI is **accident-free**, today shown "pending" in the
earnings screen because we have no fair way to score it. Accidents currently exist
only as one `incident_type` value in the generic `ops_incidents` table, with **no
fault determination**, no manager overrule, no technician reporting, and the
operator PWA **bundles SOS with incident reporting**. This spec makes accidents a
first-class, fault-aware record so the KPI can read a defensible result.

## 2. Scope

1. A dedicated **accident record** (not an incident subtype).
2. A **fault lifecycle**: a supervisor determines at-fault; a **manager can overrule**.
3. **Multi-surface reporting**: operator (PWA), supervisor (console), and maintenance
   technician (surface coming later) — the API is ready for all three now.
4. **Decouple SOS** (an urgent "I need help now" distress ping) from structured
   accident/incident reporting in the operator app.
5. A **severity-weighted** accident-free KPI driven by the *final* fault result.

Out of scope: the technician console itself (future), insurance workflow, the
generic breakdown/police/fuel/battery incidents (they stay as `ops_incidents`).

## 3. Accident record — `ops_accidents` (ops DB)

```
accident_id            TEXT PK
operator_id            TEXT NOT NULL → ops_operators
vehicle_id             TEXT → ops_vehicles
occurred_at            TIMESTAMPTZ NOT NULL
reported_at            TIMESTAMPTZ NOT NULL
reported_by_person_id  TEXT NOT NULL
reporter_role          TEXT NOT NULL   -- operator | supervisor | technician | other
location_desc          TEXT
gps_lat / gps_lng      NUMERIC
severity               TEXT NOT NULL DEFAULT 'minor'   -- minor | moderate | major
injuries               TEXT NOT NULL DEFAULT 'none'    -- none | rider | third_party | both
third_party_involved   BOOLEAN NOT NULL DEFAULT FALSE
police_report_ref      TEXT
vehicle_damage_cost_ngn NUMERIC
description             TEXT
media_ids              JSONB DEFAULT '[]'
-- fault lifecycle
review_status          TEXT NOT NULL DEFAULT 'reported'  -- reported | under_review | decided
fault                  TEXT            -- null until decided: at_fault | not_at_fault | undetermined
fault_decided_by_person_id TEXT
fault_decided_at       TIMESTAMPTZ
fault_reason           TEXT
-- manager overrule (optional, wins when present)
final_fault            TEXT            -- at_fault | not_at_fault | undetermined
override_by_person_id  TEXT
override_at            TIMESTAMPTZ
override_reason        TEXT
-- housekeeping
linked_incident_id     TEXT            -- if it originated from an incident/SOS
status                 TEXT NOT NULL DEFAULT 'open'   -- open | closed
created_at / updated_at TIMESTAMPTZ NOT NULL
```

`effective_fault = COALESCE(final_fault, fault)` — the single value the KPI reads.
`effective_severity` = the supervisor's adjusted `severity` (reporter sets an initial
value; the supervisor can correct it during review).

## 4. Fault lifecycle

```
reported ──(supervisor opens)──▶ under_review ──(supervisor decides)──▶ decided
                                                      │ fault = at_fault | not_at_fault | undetermined
                                                      ▼
                                          (manager may overrule any time)
                                          final_fault + override_reason
```

- **Supervisor** owns fault; must give `fault_reason`. May adjust `severity`.
- **Manager** may overrule to any value with `override_reason`; `final_fault` then wins.
- The KPI only ever counts `effective_fault = at_fault`. `not_at_fault` and
  `undetermined` never dock the bonus. An accident not yet decided is **pending** and
  does not dock the bonus until a determination exists (post-facto, §8).

## 5. Reporting surfaces

- **Operator (PWA)** — a dedicated "Report an accident" flow (separate from SOS, §6),
  capturing occurred_at, location, severity (plain words), injuries, photos.
- **Supervisor (console)** — can file on a rider's behalf and is the fault decider.
- **Maintenance technician** — future surface; the create API already accepts
  `reporter_role = technician`, so it plugs in with no model change.

All three hit the same `POST /ops/v1/accidents`; `reporter_role` records the source.

## 6. SOS ≠ accident (decoupling)

- **SOS** becomes a pure distress signal: the operator taps SOS → web-push to the
  supervisor ("help now") + ack back. It creates **no** incident/accident row.
- **Accident** and the other support types (breakdown/police/fuel/battery) are
  structured reports filed separately. Accident uses the new flow; the rest stay as
  `ops_incidents`.
- PWA: SOS button → SOS push only; a separate "Report an accident" and "Report a
  problem" entry point for the structured records. (Existing bundled dialog is split.)

## 7. Severity-weighted accident-free KPI

Minor at-fault accidents are tolerated; a serious one, or repeated ones, forfeit the
₦20k. Implemented as **severity points** accumulated over the month from **at-fault**
accidents (`effective_fault = at_fault`), using `effective_severity`:

| Severity | Points (config, default) |
|----------|--------------------------|
| minor    | 1 |
| moderate | 2 |
| major    | 4 |

- **Forfeit threshold** (config, default **4**): month at-fault points **≥ 4** → bonus lost.
  4 = one major, or two moderate, or four minor — "serious OR repeated".
- **Warn threshold** (config, default **2**): points **≥ 2** and below forfeit → amber.

### Where the parameters live and who changes them
These are **comp/safety policy**, not per-case data, so they are governed exactly like
the other comp knobs (Flexi Points config, pace profiles): a single audited config row,
edited by the owner/admin only — never by supervisors or managers.

- **Store:** a dedicated singleton table `ops_accident_config` (mirrors
  `ops_flexi_points_config`), seeded with the defaults below:
  `points_minor` (1), `points_moderate` (2), `points_major` (4), `warn_points` (2),
  `forfeit_points` (4), `major_forfeits_outright` (bool), plus `updated_by_person_id`,
  `updated_at`.
- **Change mechanism:** `GET /ops/v1/accidents/config` (read) and
  `POST /ops/v1/accidents/config` (update), the update **`requireSystemAdmin`-gated and
  audited** (before/after + actor + timestamp), identical to `flexi-points/config`.
- **Surface:** a **new "Accident / safety KPI" settings section in the hr-admin-console**
  (decided), beside the Flexi Points programme config (`#flexi-points`) — both are
  pay-KPI policy. (Daily targets / pace profiles stay separate, under ops-admin-console
  → "Targets & policy" `#controls`.) **Edit rights: owner + admin** (the existing
  system-admin gate, same as Flexi Points config); the save is audited.
- **Three distinct authority levels — do not conflate:**
  1. **Policy parameters** (points, thresholds above) → **owner/admin** only, via the
     config surface. Changes who *gets* the bonus in general.
  2. **Per-accident fault** (at-fault / not / undetermined, severity) → **supervisor**.
  3. **Fault overrule** → **manager**.
  A supervisor/manager acting on a case can never move the policy dials, and an
  owner/admin editing policy never adjudicates a specific accident.

### KPI state machine (differs from the day-count KPIs)
Accident-free can never be "secured" early — you could still crash tomorrow — it can
only be held or lost:

- **on_track** — 0 at-fault points so far.
- **at_risk** (amber) — `warn ≤ points < forfeit`.
- **forfeited** (red) — `points ≥ forfeit`; ₦20k gone this month.
- **earned** — month closed with `points < forfeit`.

The earnings payload maps these to the shared renderer: on_track/earned → green,
at_risk → amber, forfeited → red. Replaces the current always-`pending` accident row.

## 8. Post-facto / recompute

Fault is a human decision, not a feed, so the accident KPI updates when a supervisor
decides or a manager overrules — the nightly `recomputeMonth` (and on-read fallback)
re-reads the latest `effective_fault`/`effective_severity`. An undecided accident is
pending and does not affect the KPI until decided.

## 9. Endpoints (ops-api)

- `POST   ops/v1/accidents` — file an accident (any authenticated reporter; `reporter_role`).
- `GET    ops/v1/accidents` — list, scoped; filters status/fault/operator/period.
- `GET    ops/v1/accidents/:id` — one record.
- `POST   ops/v1/accidents/:id/fault` — supervisor: set fault + reason, adjust severity.
- `POST   ops/v1/accidents/:id/override` — manager: set final_fault + reason.
- `PATCH  ops/v1/accidents/:id` — details/media/close.
- `POST   ops/v1/sos` — raise a distress SOS (push only; no record) — or keep the
  existing push path, just unbound from incident creation.
- `GET/POST ops/v1/accidents/config` — read / update the policy parameters (§7).

**Authority map:** create = any authenticated actor within scope (operator, supervisor,
technician); `/fault` = **supervisor**-gated; `/override` = **manager**-gated (role
`manager`); `config` = **system-admin (owner/admin)**-gated and audited. These are
enforced server-side, not just hidden in the UI.

## 10. Build order

1. `ops_accidents` schema + config columns + `AccidentsService` (create/list/fault/
   override) + endpoints; unit-test the effective-fault/severity-points calc.
2. Wire the accident-free KPI into `EarningsService` (replace the pending stub) + show
   the real tracker on the Today earnings screen.
3. Supervisor console: accident queue + decide-fault; manager overrule.
4. Operator PWA: split SOS from reporting; add "Report an accident" flow.
5. Seed a few QA accidents across severities/fault to demo the KPI states.

Land on QA and verify (`fleximos-qa-before-prod`) before any prod promotion.

## 11. Open items to confirm
- Severity points (1/2/4) and thresholds (warn 2 / forfeit 4) — defaults above; tune.
- Whether a **major at-fault** should forfeit immediately regardless of points (i.e. a
  hard cap), or stay purely additive (4 pts = forfeit already does this).
- Who counts as **manager** for overrule (role `manager` vs a named approver).

*Resolved:* dedicated `ops_accidents` + `ops_accident_config`; severity-weighted KPI;
SOS decoupled; config in hr-admin-console, owner+admin, audited.
