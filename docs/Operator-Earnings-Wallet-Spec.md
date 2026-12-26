# Operator Earnings & Wallet — Spec v1

Status: approved in-session (owner Wole, Dec 2026), not yet built.
Related: `fleximos-rider-compensation` (pay framework), `On-Time-Attendance-Spec.md`,
`Compensation-Tracking-Roadmap.md`, `fleximos-flexi-points`.

## 1. Problem & goal

Operators "act surprised when they get paid." The operator PWA's primary views show
only **today's** gross-vs-target (Today) and **bike progress** (Points). Neither shows
what the rider has **earned** or will be **paid**. This spec surfaces take-home-to-date
(naira + points) on the **Today** tab and a dedicated **Wallet** tab, computed from the
compensation plan — so pay accrues visibly and nothing is a surprise, good or bad.

Non-goal: changing the compensation policy, or the "today" gauge itself.

## 2. Compensation model (source of the numbers)

Per rider, per calendar month:

- **Basic ₦80,000** — guaranteed, no absence deduction. Shown in full (not pro-rated).
- **Performance bonus ₦60,000** — three independent **₦20,000** KPIs:
  1. **Daily-target KPI** — hit the daily net target on **≥ 23 days**.
  2. **Attendance KPI** — **≥ 23 worked days** (see §4).
  3. **Accident-free KPI** — not tracked yet → always shown "pending" in v1.
- **Daily cash bonus** — paid **same day, in cash, by the supervisor**. Earned when a
  day's net ≥ threshold: `₦2,000 + ₦1,000 × floor((net − threshold) / ₦5,000)`.
  Threshold = ₦32,000 standard / ₦35,000 accommodated. Accommodation is the only factor
  (owner, 24 Dec 2026): not the target, the learning ramp, an override or the vehicle.
  **Riders only.** Drivers have their own plan (`Supervisor-Dashboard-Changes-Spec.md` §9.2). The P&L uses it,
  but their Wallet does not show it yet.
  **Because it is already in hand, it is shown as "cash already taken", never folded
  into the owed/payday figure.**

All comp numbers are **net earnings** (`net_earnings_ngn`), never gross. All amounts
are **editable config/defaults** (the owner changes them over time) — see §8.

## 3. KPI math (the settled logic)

Each KPI is a **fixed 23-day bar** (where 85% × 26 lands). It is **not** re-scaled per
month. Opportunities are **all calendar days** — any day the rider works / hits target
counts, Sundays and public holidays included. There is **no working-day denominator**.

For a KPI with running `count` and `days_left` = calendar days remaining in the month
**after today** (today is still "counting", see §5):

- **Secured** — `count ≥ 23`. Locked; extra days are a bonus.
- **Missed** — `count + days_left < 23`. Mathematically impossible; bonus is ₦0.
- **Live** — otherwise. Needs `23 − count` of the next `days_left` days.

Impossibility is therefore by **calendar days, not working days**, which makes short
months (February) automatically stricter than long ones (December) with no holiday
config. The two KPIs are **independent trackers** — never bundle them (e.g. no
"missing a day costs ₦40,000").

### Cushion & warning
`cushion = count + days_left − 23` = catch-up days the rider can still afford to miss.
The attendance warning escalates off the cushion, not a fixed count:
- cushion ≥ 3 → quiet
- cushion = 1–2 → **amber**: "N catch-up days left, then you must work every day."
- cushion = 0 → **red**: "work/ hit target every remaining day."
- cushion < 0 → **red, lost**.

## 4. "Worked day" & verified absence

- A **worked day** = **real activity**: `(ride trips_completed + deliveries_completed) ≥ 1`
  **OR** `hours_online ≥ 4` (both config). Read from ingested `ops_platform_daily_records`
  (+ delivery records). **A bare check-in is NOT a worked day** — this closes the
  "check in on Sunday, do no work" gaming hole. Earnings alone are not the test (a
  rider online all day on a dry platform still worked).
- **Verified absence** — a no-activity day a supervisor excuses. Reuses the existing
  check-in **decision** pattern + `EXCUSE_REASON_CODES` (`approved_leave`, medical,
  bereavement, …). Excused days are **credited as worked** toward the 23 and never bite.
  Supervisor-initiated (an operator may request; it becomes verified only on supervisor
  approval). Unverified no-activity days simply don't count toward worked — they shrink
  the cushion via the §3 math (there is no separate "absence strike" counter).

## 5. Post-facto computation (no live API)

There is no live platform API; data arrives on a delay (Bolt API pull, Speedaf/Jumia
xlsx imports). Therefore:

- Worked/target flags, cash bonus and KPI standings are computed by a **nightly rollup**
  after the day's imports land, and cached per operator per month.
- **Today and any un-imported day are "pending / still counting"** — never counted as a
  confirmed absence, never final. A day becomes a **confirmed** worked/absent day only
  after its import window has closed with/without activity.
- Every screen is stamped **"as of last night"** so it is never read as live.

## 6. Data model (ops DB)

- Reuse `ops_platform_daily_records` (`net_earnings_ngn`, `trips_completed`,
  `hours_online`, `record_date`) and delivery records for worked/target/cash.
- **New** `ops_absence_excuses` — `(operator_id, excuse_date, reason, note,
  decided_by_person_id, decided_at)`, PK `(operator_id, excuse_date)`. Marks a date
  excused (credited as worked).
- **New** `ops_operator_earnings_month` — nightly cache: `(operator_id, period_ym,
  worked_days, target_days, excused_days, cash_bonus_ngn, target_kpi_state,
  attendance_kpi_state, projected_pay_ngn, computed_at)`, PK `(operator_id, period_ym)`.
  On-read falls back to live compute if stale/missing.
- **New** `ops_earnings_config` (singleton) — see §8.

## 7. Services, endpoints, jobs

- **`EarningsService`** — pure calc over the above; `monthStanding(operatorId, ym)`,
  `recomputeMonth(...)`, `amoebaStanding(amoebaId, ym)`.
- Endpoints (ops-api):
  - `GET  ops/v1/earnings/me` — signed-in operator's current-month standing.
  - `GET  ops/v1/earnings/summary?operator_id=` — supervisor/HR, one operator (scoped).
  - `GET  ops/v1/earnings/amoeba?amoeba_id=` — supervisor roster rollup (scoped).
  - `POST ops/v1/absences/:date/excuse` `{operator_id, reason, note}` — supervisor marks
    a date excused (system-admin/supervisor + dataScope).
  - `GET/POST ops/v1/earnings/config` — read / update config (system admin).
- **Nightly job** — recompute `ops_operator_earnings_month` for active operators.
  Requires `FLEXI_EMBED_JOBS=true` (see `fleximos-embed-jobs-gotcha`).

### Standing payload (per operator, current month)
```
basic_ngn, cash_taken_ngn,
kpis: [{key, amount_ngn, count, needed, days_left, cushion, state}],   // target, attendance, accident(pending)
projected_pay_ngn = basic_ngn + Σ amount_ngn where state in {secured, live},
computed_at
```

## 8. Config (editable defaults)

`basic_monthly_ngn=80000`, `kpi_portion_ngn=20000`, `target_days_required=23`,
`cash_bonus_base_ngn=2000`, `cash_bonus_step_ngn=1000`, `cash_bonus_step_size_ngn=5000`,
`cash_bonus_threshold_ngn=32000`, `cash_bonus_threshold_accommodated_ngn=35000`, `worked_min_jobs=1`, `worked_min_hours=4`.
Daily net target (25k/28k) stays sourced from the pace profiles / per-operator override.

## 9. UI

### Operator PWA
- **Dock reorder**: move **Today to far-left** (before Deliver); it is the default.
- **Today tab** gains (today's gauge unchanged, above or below):
  - "On track for payday" = basic (₦80k guaranteed) + on-track/secured bonus portions;
    "cash already taken" shown separately.
  - The three KPI trackers (count/23, bar, Secured/Live/Missed, cushion warning).
  - Points chip (unchanged source).
  - "as of last night" stamp; today marked "counting".
- **Wallet tab** — same figures expanded (per-day cash-bonus list, KPI detail, points).

### Supervisor view (amoeba)
- Amoeba roster earnings rollup (per-operator projected pay, KPI states, who's at risk),
  plus the **Excuse absence** action feeding `ops_absence_excuses`.

## 10. Worked example (DanjimohO, real QA Dec data, standard rider: target ₦25k, threshold ₦32k)

Daily contribution = (not applicable to basic — it's guaranteed monthly) + that day's
cash bonus. e.g. **Mon 14 Dec net ₦37,446** → cash `2,000 + 1,000×floor((37,446−32,000)/5,000)=₦3,000`.
Month-to-date (through 20 Dec): **cash taken ₦15,000** (7 qualifying days); **14 target
days**; basic ₦80,000 guaranteed. KPI states computed per §3 against calendar days left.

## 11. Build order

1. Schema + `EarningsService` + `recomputeMonth` + unit tests (calc only).
2. `GET earnings/me` + nightly job; verify on QA against seeded Island-1 data.
3. Operator PWA: dock reorder, Today earnings block, "as of last night".
4. Wallet tab.
5. Supervisor amoeba view + `POST absences/:date/excuse`.
6. Config endpoint + screen.

Land every step on QA (`qamos.hyve.com.ng`) and verify before any prod promotion
(`fleximos-qa-before-prod`, `fleximos-production-gate`). Accident-free KPI stays
"pending" until that data is tracked.
