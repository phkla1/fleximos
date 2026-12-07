# On-Time Attendance Spec (v0.1)

**Status:** BUILT + deployed on QA (2026-12-07); not yet committed to git or promoted to PRD
**Date:** 2026-12-07
**Owner decisions:** Wole (this thread)
**Relates to:** `Compensation-Tracking-Roadmap.md` (on-time attendance is a comp input), existing check-in / resumption discipline in `apps/ops-api/src/attendance.service.ts`.

## Why

On-time attendance is an input to the operator compensation scheme, but the system currently produces no on-time signal at all. Check-ins today are GPS-geofenced + supervisor-approved with a **today-only** date gate and **no time-of-day cutoff**, so "on time vs late" cannot be measured. The only morning time value in the system is a hardcoded `DEFAULT_DISPATCH_MINUTES = 8 * 60` (08:00) in `apps/ops-api/src/pacing.service.ts:9`, used purely as a pacing fallback — not an attendance rule.

This spec delivers the **measurement, policy, and reporting** that make on-time attendance trustworthy and visible. It deliberately does **not** wire the on-time % into the bonus/penalty arithmetic — that is a follow-on once the comp formula is confirmed.

## Decisions (locked)

| # | Decision | Value |
|---|----------|-------|
| 1 | Cutoff scope | **Org-wide, single value.** Not per-amoeba or per-class. |
| 2 | Seed cutoff | **08:30** Lagos wall-clock, HR-configurable thereafter. |
| 3 | Excused late → comp | **Counts as on-time for pay.** A supervisor excuse fully restores the on-time status. |
| 4 | Policy owner | **HR**, in `hr-admin-console`. |
| 5 | Soft cap on abuse | **Yes, HR-configurable** excuse-rate threshold, **seed 30%**; crossing it flags the supervisor (does not block). |
| 6 | Operator self-visibility | **Yes** — operator sees their own on-time % in the PWA. |
| 7 | Reporting metrics (per operator, per period) | **Three numbers only:** total check-ins (N), on-time %, excused-late %. Everything else is derived. |

### Role note
`hr-admin-console` is gated `owner,admin` today. If the HR staff who set policy are full admins, reuse that. Otherwise add a dedicated `hr` role. **Default: reuse `owner,admin`** unless HR needs its own login tier.

## Data model

Extend `ops_operator_checkins` (additive, nullable):

- `on_time BOOLEAN` — raw: did `requested_at` fall at/before the cutoff in force for `check_in_date`. Computed once at request, immutable. `NULL` for check-ins filed before any cutoff existed (excluded from %).
- `cutoff_minute_applied INT` — the cutoff value used, frozen for history.
- `lateness_minutes INT` — `max(0, requested_minute − cutoff_minute)`.
- `late_excused BOOLEAN DEFAULT FALSE` — supervisor excused this late check-in.
- `excuse_reason_code TEXT`, `excuse_note TEXT`, `excused_by_person_id TEXT`, `excused_at TIMESTAMPTZ`.

Derived (not stored): `counts_on_time = on_time OR late_excused`.

New policy table `ops_attendance_policy` (effective-dated so changes never rewrite history):

- `cutoff_minute INT` (e.g. 08:30 → 510)
- `excuse_rate_soft_cap NUMERIC` (0–1; supervisor excuse rate above this is flagged)
- `effective_from DATE`, `set_by_person_id TEXT`, `created_at`.

A policy change inserts a new effective-dated row; stamping always reads the row in force for the check-in's date.

Excuse reason codes: fixed server list (illness, vehicle_breakdown, sanctioned_errand, approved_leave, gps_network_failure, other), mirroring the existing `deviationReasonCodes` pattern. Not HR-configurable in v0.1.

## Behaviour

### Stamping (immutable)
On each check-in request, read the cutoff in force for `check_in_date`, stamp `on_time`, `cutoff_minute_applied`, `lateness_minutes`. Computed once; never recomputed when policy later changes.

### Approval vs excuse (two separate concerns)
- **Approve / reject** is unchanged = "is this valid attendance." Still mandatory, still supervisor-only, still today-scoped.
- **Excuse** is new, applies only to a *late* check-in. When approving a late check-in the supervisor may attach an excuse: **required reason code + note**. `late_excused = true` → `counts_on_time = true` → pay-equivalent to on-time.
- Every excuse is audited (decisions already audit via `attendance.service.ts`).

### Anti-abuse
Because an excuse fully restores pay, the control is visibility, not prevention:
- Reason code + note mandatory on every excuse.
- **Supervisor excuse rate** = excused-late ÷ late, computed per supervisor per period.
- **HR-configurable soft cap**: when a supervisor's excuse rate exceeds `excuse_rate_soft_cap`, flag them (visible to manager, ops-admin, HR). Non-blocking.

## Reporting

Minimal per-operator, per-period set (shared denominator N = total check-ins under a cutoff regime):

- **N** = total check-ins
- **on-time %** = raw on-time ÷ N
- **excused-late %** = excused-late ÷ N

Derivations (computed in UI, not stored or re-sent):
- comp-on-time % (pay) = on-time % + excused-late %
- late % = 100 − on-time %
- unexcused-late % = 100 − on-time % − excused-late %
- supervisor excuse rate = excused-late % ÷ (100 − on-time %)

### Visibility matrix

| Surface | Login roles | Scope | Attendance view added |
|---------|-------------|-------|------------------------|
| operator-pwa | operator (PIN) | own | own on-time % over a period (new) |
| ops-console (Supervisor) | owner,admin,manager,supervisor | own operators | team on-time % + **own excuse rate** (self-visible) |
| manager-console | owner,admin,manager,finance | their amoebas | on-time % + supervisors' excuse rates + soft-cap flags |
| ops-admin-console (Operations admin) | owner,admin | unrestricted | on-time % + excuse-rate columns on existing register + flags |
| hr-admin-console (HR) | owner,admin (or `hr`) | unrestricted | **policy editor (cutoff + soft cap) + full org on-time report + supervisor excuse-rate table + flags** — the critical HR view |

## API

- `GET /ops/v1/attendance-policy` — current + history. HR/admin.
- `PUT /ops/v1/attendance-policy` — set cutoff + soft cap (new effective-dated row). HR/admin.
- `GET /ops/v1/checkins` — extend rows with on_time / lateness / excuse fields (scope unchanged).
- `POST /ops/v1/checkins/:id/decision` — accept optional excuse `{reason_code, note}` when the check-in is late.
- `GET /ops/v1/attendance-summary?date_from&date_to[&amoeba_id]` — the 3-number per-operator roll-up + supervisor excuse-rate roll-up + soft-cap flags, scoped by data scope.

## Out of scope (follow-on)

- The bonus/penalty arithmetic that consumes on-time %. This build produces and surfaces the number; wiring it to pay happens once the comp formula is confirmed (`Compensation-Tracking-Roadmap.md`).
- HR-configurable reason codes.
- Per-amoeba / per-class cutoffs.

## Delivery

Build on QA, verify, promote identical to PRD (standing QA-before-prod rule). Historical check-ins stay `on_time = NULL` and are excluded from % until a cutoff regime exists.

## Known consequence (accepted)

Because excused-late fully equals on-time for pay, a lenient supervisor can neutralise the cutoff for their whole team by excusing everyone. The soft cap + excuse-rate surfacing to manager/ops-admin/HR is the agreed mitigation; it flags, it does not block.
