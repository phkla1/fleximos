# Amoeba Target Model — Redesign Spec

**Status:** agreed in design review (12 Dec 2026), not yet built. Build QA-first.

## The problem

The amoeba/supervisor target is not a configured number — it is `Σ` over the
amoeba's active operators of each operator's expected revenue. Today each operator's
**rate** is keyed on `vehicle_type`, which is resolved only from (a) platform activity
*inside the selected date range* or (b) an assigned vehicle. If neither resolves, the
operator's target is **₦0**.

Consequence: the target **floats with data availability**. Two unrelated things both
silently lower the bar — a rider whose bike isn't registered yet, and a rider who was
simply absent today. Absence and missing-registration become indistinguishable from
genuine non-performance, and a real shortfall can read as wild over-performance
(Team Kainji: bar collapsed to ₦9,277, so ₦23,838 earned showed as 257%).

Floating targets are unacceptable. The target must be a **stable bar**; absence must
show as a shortfall *against* it, not move it.

## Principles (owner, 12 Dec 2026)

1. Floating targets are unacceptable.
2. HR does not assign an operator to an amoeba unless a vehicle already exists for them
   — so **assume every assigned operator has a vehicle**, registered in FlexiMOS or not.
3. The **only** thing that keeps an assigned operator off the revenue path is that we
   **cannot find them on any platform** (the mapping process). Nothing else.
4. It is not "the higher of vehicles and riders." It is about **properly capturing
   active operators**, on the blanket assumption that a vehicle preceded the assignment.
5. `operator_class` (rider/driver) decides the assumed vehicle (bike/car) **when there
   is a mapping but no registered vehicle**.
6. The ramp applies **from the day we assign someone to an amoeba** — a once-in-a-
   lifetime event. **No re-ramping, ever**, under any circumstance (transfer included).
7. There must be a **constantly visible** reminder to ops-admin about mismatches
   between registered vehicles and operators.

## The model

### Target population — mapping is the only gate
For any date `D`, the amoeba's target counts an operator iff:
- they are **mapped to ≥1 platform** (`ops_operator_platform_accounts`), evaluated
  **as of query time** — not as of `D`; and
- they were **assigned to the amoeba** and **activated** on/before `D`.

Unmapped assigned operators are **held off the revenue path and flagged** — never
silently zero-targeted. (They also have no attributable revenue, so excluding them
creates no false shortfall.)

### Retroactive / backfill semantics
Because mapping is evaluated as-of-now, **completing a mapping retrospectively adds
that operator's target to the past days they were assigned+active**. This is intended:
when a newly-mapped rider's revenue is backfilled, the supervisor's target for those
same days rises in lockstep. Target and revenue always appear together; neither
without the other. This is the *only* way a historical target can change — a
deliberate mapping event, not daily drift.

### Rate — always resolvable (no more ₦0-by-missing-data)
1. Registered vehicle → its `vehicle_type` → pace-profile rate (bike ₦25k / car ₦60k,
   accommodated variant where applicable).
2. Else → `operator_class`: **rider ⇒ bike ₦25k, driver ⇒ car ₦60k**. `operator_class`
   is 100% populated on PRD (40 riders / 18 drivers), so this never falls through.

### Ramp — once in a lifetime, immutable anchor
- Anchor = the operator's **first-ever activation / amoeba assignment**, stored once and
  **never changed** (not on reactivation, not on transfer). If `activated_at` is mutable
  on reactivation, persist a dedicated immutable `ramp_anchor_date` (first activation).
- Ramp-day for date `D` = `D − ramp_anchor_date`; target scaled by the ramp curve
  (`ramp_rider_default` / driver equivalent). Graduates once, then stays at steady state.

### Intraday pace
Unchanged. The full-day target is fixed; the intraday checkpoint curve only governs
"expected so far" within the current day. The UI must show the **fixed full-day
target** prominently so a mid-day partial does not read as a floating bar.

### Net effect on "floating"
| Situation | Today | Revised |
|---|---|---|
| Rider active, bike not registered | ₦0 target → bar collapses | class→bike rate, full ramped target |
| Mapped rider absent today | ₦0 → absence lowers the bar | full target stands → **shortfall** |
| Rider on no platform at all | sits in headcount, ₦0, invisible | **excluded + flagged**; mapping+backfill adds them later |

The bar for a given roster is fixed. It changes only on deliberate events: a mapping
completes (retroactively, with backfilled revenue) or a rider advances a ramp step.

## Headcount realignment
The displayed denominator becomes the **mapped on-path population**, with
**pending-mapping** shown as its own number — so the headcount and the target describe
the same set. (Ends the "`3/7` headcount vs a 3-rider bar" confusion.)

## Two standing indicators (always visible to ops-admin)
1. **Vehicle-registration mismatch** — per amoeba, operators without a registered
   vehicle. Does **not** affect the target (bike assumed, class covers the rate); it is
   a persistent backlog nag. Runs both ways on PRD today (Ikom 9 ops / 2 vehicles;
   Nok 14 vehicles / 7 mapped).
2. **Mapping backlog** — assigned operators findable on no platform (22 of 58 active on
   PRD). This one *gates* the target, so it must be worked down; it already has a home
   in the Mapping surface.

## Implementation notes
- Core change is in the per-operator board rollup (`OpsService.teamBoard`,
  `apps/ops-api/src/ops.service.ts` ~L3100–3149): resolve `vehicle_type` with the
  class fallback; gate the population on `ops_operator_platform_accounts`; anchor the
  ramp to the immutable first-activation date.
- Frontend (`apps/analytics-console/assets/app.js`): denominator = mapped on-path;
  surface pending-mapping; show fixed full-day target alongside pace-to-now.
- **Ramp grain:** today the rollup approximates the ramp at the range end
  (`rampTargetsForDate(to)`) and multiplies `dailyTarget × days`. For ranges that span
  ramp steps this is approximate; a per-operator-day computation is more correct.
  Decide during build whether to move to per-day (cleaner for the retroactive model) or
  keep the end-of-range approximation for now.
- **Historical amoeba membership:** targets use current `amoeba_id` (with
  `last_amoeba_id` for departed riders). Full per-day historical amoeba reassignment is
  not tracked; acceptable for now, noted as a limitation.

## Rollout
Land and verify on QA (`qamos`), then promote the identical change to PRD (`fleximos`)
only on owner approval. This touches the core target/pace stack — verify a few amoebas'
before/after numbers on QA against hand computation before promoting.
