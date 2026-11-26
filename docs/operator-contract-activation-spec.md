# Operator Contract Gating & Activation — Spec for sign-off

> ⚠️ **SUPERSEDED (22 Nov 2026).** This v1 is **operator-anchored**. The shipped design is
> **anchored on person+user** (HR does person→user only; contract keyed by person_id; amoeba
> assigned by ops-supervisor *after* approval). See the `fleximos-operator-contract-gating`
> memory for the authoritative current model. Kept for history.

**Status:** Draft for owner sign-off (not yet implemented)
**Date:** 2026-11-20
**Owner decisions captured:** see §2. Do not start build until this doc is signed off.

---

## 1. Problem & goal

HR has begun onboarding operators with **no hiring approval and no contract in place**. We
want to keep HR's ability to add people freely (so the pipeline is visible), but make a live,
usable operator account **impossible** until:

1. the required personal details and a **signed guarantor document** are on file,
2. the **operator has accepted their own contract**, and
3. a **senior approver has approved the hire**.

The design must not disturb the existing architecture — everything upstream of activation
(person creation, operator creation, PIN mechanics) stays as-is except for the specific gates
below.

## 2. Locked decisions (owner, 20 Nov 2026)

| # | Decision |
|---|----------|
| D1 | Guarantor is handled by a **signed PDF uploaded by HR**, not a digital guarantor flow. |
| D2 | The guarantor PDF is **not a PIN gate**. It can be uploaded any time — at person creation, operator/PIN creation, or later. Instead it gates **account use**: with no PDF, the operator is blocked **at login** with a "your guarantor documentation is incomplete" message and **HR is prodded**; and the **approver cannot activate** without it. |
| D3 | Operator accepts **their own** contract digitally, in-app, on first login. |
| D4 | Final approver approves **the hire and everything** — single final gate. |
| D5 | Approval is a **permission** (`operator:approve`), multi-holder, and **approver ≠ creator**. |
| D6 | **Rejection is terminal**: a rejected person cannot be re-onboarded through the back door. |
| D7 | **No assisted acceptance** — the system officially assumes the operator is literate; acceptance is theirs alone. |
| D8 | Operators in `contract_pending` always get the **latest** template version; already-accepted operators keep the **frozen** version they accepted. |
| D9 | **Grandfather** every operator currently in an amoeba — no retroactive acceptance required. |
| D10 | Storage is the Seafile HR library, under a dedicated **`operator contracts`** subfolder (never the library top level), via the existing document store. |
| D11 | Template body is **versioned**; the only **per-operator merge fields** are personal identifiers (name, address, NIN, licence, phone, dates). Commercial terms live in the template version. The sample template content is a placeholder — final wording comes later and is out of scope here. |
| D12 | **Person creation is untouched.** The new fields and the guarantor PDF are captured only at **operator (user) creation**. |
| D13 | The **guarantor PDF is required for ALL operators**, every class — not driver-only. |

## 3. Design principle: gate at the end, reuse the existing `active` flag

`ops_operators.operator_status` already exists and already gates "is this operator live"
(login + assignment). We insert states **before** `active`, and add a fine-grained
`contract_stage` for UX/queueing. **Enforcement reads `operator_status`; UX reads `contract_stage`.**

## 4. Lifecycle state machine

```
                      HR creates person → operator (PIN issued, no gate)
                                 │   guarantor PDF may be uploaded any time, before or after
                                 ▼
   operator_status = pending_activation
   contract_stage  = awaiting_acceptance         ← operator logs in; see the login gate below
                                 │  operator reads + accepts their contract (frozen + stored)
                                 ▼
   contract_stage  = awaiting_approval           ← approver alerted; operator sees "awaiting approval"
                                 │  approver approves                │ approver rejects
                                 ▼                                   ▼
   operator_status = active                      operator_status = rejected (TERMINAL)
   contract_stage  = accepted                    (person_id UNIQUE already bars re-onboarding)
   activated_at, approved_by set

   Guarantor PDF is an independent precondition (not a stage). Checked at the login
   gate and at approval — see §5. Missing PDF blocks login use and blocks activation,
   whatever the contract_stage.
```

`deactivated` is unchanged and orthogonal (a previously-active operator being switched off).

## 5. Enforcement points (the entire blast radius)

PIN generation is **not** gated (§D2). The gates are:

1. **Login / account use (GATE 1).** The PIN authenticates normally, but the PWA session is
   **restricted** unless `operator_status = active`. Checked in priority order:
   - **Guarantor PDF missing** → blocked screen: *"Your guarantor documentation is incomplete."*
     HR is **prodded** (notification). This takes priority over the contract step — he can't
     accept T&Cs until the PDF is on file.
   - `awaiting_acceptance` (PDF present) → PWA pins the operator to the **contract screen** (read + Accept).
   - `awaiting_approval` → PWA shows **"Your contract is accepted and awaiting final approval."**
   - `rejected`/`deactivated` → access denied with a neutral message.
2. **Approval (GATE 2).** The approver **cannot activate** unless the contract is accepted **and**
   the guarantor PDF is on file. Approve → `active`; reject → `rejected` (terminal).
3. **Operational liveness (GATE 3).** A pending operator **may carry its (prospective) amoeba** —
   that is how a scoped manager becomes its approver — but it is **not live**: beds/accommodation,
   headcount and target counts are already keyed on `operator_status = 'active'` in the SQL, so a
   pending operator never counts or consumes a bed until approved. (Earlier draft hard-blocked the
   amoeba link itself; relaxed so manager-scoped approval can route.)

## 6. Operator (user) creation — new fields

**HR owns onboarding end-to-end in hr-admin** (not ops-admin — ops-admin stays operational,
placing *already-active* operators into amoeba/site/vehicle). HR creates the operator record in
the hr-admin **Operator onboarding** panel and attaches the guarantor PDF there.
**Person creation is untouched (§D12).** These are captured on the operator-creation form, which
picks an existing person:

| Field | Captured at | Notes |
|-------|-------------|-------|
| `residential_address` | operator creation | New. Contract address line. Stored on `people`, populated here (person-creation UI unchanged). |
| `drivers_licence_no` | operator creation | New. Required for **drivers**; null for riders. |
| `guarantor_name` | operator creation | Optional reference; from the signed PDF. |
| `guarantor_document_ref` | operator creation | **Required for all operators (§D13)** — the Seafile ref to the signed guarantor PDF. Blocks PIN until present. |

`nin`, `phone`, `legal_name` already exist on `people`. **Effective date** = activation date (derived).

## 7. Contract template subsystem (§D11)

The attached driver agreement is **mostly static legalese + a handful of identifiers**, so a
template-with-merge-fields model fits.

- **`ops_contract_templates`**: `template_id, operator_class ('rider'|'driver'), version INT,
  body TEXT (legalese with `{{merge}}` placeholders), status ('draft'|'active'|'retired'),
  effective_from, created_by, created_at`. **Exactly one `active` version per `operator_class`.**
- **Where the upload lives (frontend):** a **Contract Templates** section in the
  **hr-admin-console** (HR owns contracts), gated by permission `contract_template:manage`.
  The upload route stores the master file in the **Seafile HR folder** via the existing doc store
  and registers/activates the version row. This is the system-admin surface for rider & driver
  templates — see the mockup.
- **Merge fields (driver):** `{{effective_date}}`, `{{legal_name}}`, `{{residential_address}}`,
  `{{nin}}`, `{{drivers_licence_no}}`, `{{phone}}`. Rider set is the same minus the licence
  (plus any bike/helmet references the rider template carries).
- **Commercial terms stay in the body**, not as merge fields — which is exactly why
  "pending operators get the latest version" (§D8) is correct.
- ⚠️ **Template-owner action (not ours):** the sample's Clause 5 pay table is quoted on *weekly
  gross* with old thresholds; the live comp framework measures operators on **net** with
  different numbers. Reconcile the template body against the current framework **before** it
  becomes the binding version.

## 8. Operator acceptance & legal binding (§D3, D7)

On Accept, we freeze proof of exactly what was agreed:

- **`ops_contract_acceptances`** (immutable): `acceptance_id, operator_id, person_id,
  template_id, template_version, template_hash, rendered_document_ref (Seafile), accepted_at,
  accepted_ip, accepted_device`.
- Render the active template with the operator's values → **frozen PDF/HTML snapshot** → store
  in the Seafile HR folder via the existing doc store → record the acceptance row.
- Binding rests on: PIN-authenticated identity + timestamp + frozen rendered copy + version hash
  + device/IP. No assisted acceptance (§D7).

## 9. Guarantor handling (§D1, D2)

Driver/rider agreements carry a **personal guarantee + witness** block executed by a *third
party* who is not a FlexiMOS user — this cannot be click-accepted by the operator. Therefore:

- HR uploads the **signed guarantor + witness page as a PDF** — any time (§D2), from the hr-admin
  **Operator onboarding** pipeline (per-row Upload/Replace), stored as the `guarantor_form` doc type.
- Stored under Seafile `operator contracts/`.
- **No guarantor PDF → the operator is blocked at login** (GATE 1) with "guarantor documentation
  incomplete" + HR prod, and **cannot be activated** (GATE 2). It does **not** block the PIN.
- **Required for ALL operator classes (§D13)** — not driver-only.

## 10. Approver activation (§D4, D5)

- **Who approves:** owner/root always; a **manager** additionally needs **`operator:approve`**.
- **Who may grant `operator:approve`: OWNER/ROOT ONLY** — server-enforced in foundation (an HR
  `admin` is blocked, 403). If HR admins could grant it they'd manufacture a rubber-stamp approver
  and defeat the whole gate. In hr-admin the option only appears to an owner.
- **Where:** the approvals UI lives in the **manager-console** (admits owner/admin/manager/finance);
  owners and managers see it, and only a holder of `operator:approve` can act.
- **Scope:** a manager approves **only within their assigned amoebas** — enforced for free by their
  existing `dataScope` (the approve/reject/pipeline calls run scoped; out-of-scope → not found).
  Owners are unrestricted. Operators with no amoeba are owner-only approvals.
- **Separation of duties:** a runtime guard enforces **`approved_by.person_id ≠ created_by`**
  (can't self-approve a record you created).
- Approver screen shows: person details + the accepted contract (version + timestamp) + the
  guarantor PDF → **Approve** (→ `active`, set `activated_at`, `approved_by`) or **Reject**.

## 11. Rejection — terminal + back-door block (§D6)

- Reject sets `operator_status = rejected` (terminal) and records `rejected_by`, `rejected_at`,
  reason.
- To stop re-entry under a fresh record, the **rejected NIN is barred**: person-creation and
  operator-creation refuse a NIN tied to a rejected operator. **Override only by Owner/Root with
  an explicit logged reason** (so a genuine error can be corrected, but not silently).

## 12. Notifications & HR pipeline visibility

- On operator acceptance → **notify approvers** (reuse the existing web-push channel) + surface
  on the HR board.
- **Missing guarantor PDF at login** → **prod HR** (notification), so the blocked operator is chased.
- **HR pipeline board**: operators grouped by `contract_stage`, flagging **missing guarantor PDF**,
  with **aging** ("accepted, waiting 3 days on approver") so HR can chase. Escalate if
  `awaiting_approval` exceeds N days.

## 13. Migration / grandfathering (§D9)

- Backfill: every operator currently `operator_status = active` → set
  `contract_stage = grandfathered`. **No acceptance required; no lock-out of the live workforce.**
- Optional, **deferred**, separate campaign: force grandfathered operators to accept on next
  login. Never a side effect of this ship.

## 13a. Seafile layout

All artifacts live under a dedicated **`operator contracts`** subfolder of the HR library —
never dumped at the library top level (§D10). Proposed layout:
`HR / operator contracts / templates /` (master template versions) and
`HR / operator contracts / <operator> /` (frozen accepted contract + guarantor PDF).

## 14. Schema deltas (summary)

```sql
-- people (api-foundation)
ALTER TABLE people          ADD COLUMN IF NOT EXISTS residential_address TEXT;
ALTER TABLE people          ADD COLUMN IF NOT EXISTS drivers_licence_no  TEXT;

-- ops_operators (ops-api)
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS contract_stage          TEXT;   -- awaiting_documents|awaiting_acceptance|awaiting_approval|accepted|grandfathered
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS guarantor_document_ref  TEXT;
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS guarantor_name          TEXT;
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS approved_by             TEXT;
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS rejected_by             TEXT;
ALTER TABLE ops_operators   ADD COLUMN IF NOT EXISTS rejected_at             TIMESTAMPTZ;

-- new tables
CREATE TABLE IF NOT EXISTS ops_contract_templates (...);      -- §7
CREATE TABLE IF NOT EXISTS ops_contract_acceptances (...);    -- §8
-- rejected-NIN bar: either people.global_status='rejected' + creation check, or a dedicated table
```

`operator_status` gains two values: `rejected` (terminal) and continues to use
`pending_activation` → `active`.

## 15. Edge cases

- New template version published while operator is `awaiting_acceptance` → they get the latest
  (§D8). Already-accepted operators keep their frozen version.
- PIN reset does not change `contract_stage`.
- Re-activation of a `deactivated` operator keeps the prior acceptance (no re-accept), unless a
  future policy toggle says otherwise.
- Operator never accepts → stays `awaiting_acceptance`; HR sees it; approver can reject or HR can
  withdraw.
- Driver with no guarantor PDF → cannot get a PIN. By design.

## 16. Phasing

- **Phase 1 (control skeleton):** state machine + new creation fields + guarantor-PDF gate +
  PIN gate + login restriction + approver activate/reject + rejected-NIN bar + grandfather +
  HR pipeline board. Shippable value: no account goes live without docs + approval.
- **Phase 2 (digital acceptance):** template subsystem (versioned, rider/driver) + in-app render
  + accept + Seafile freeze, replacing manual contract handling.
- Both land on **QA first, then promote identical to PRD** (house rule).

## 17. Open items for owner

- **O1** — ✅ Resolved: guarantor PDF required for **all** operators (§D13).
- **O2** — Who are the `operator:approve` holders beyond Owner/Root (named role)?
- **O3** — Confirm the **rider template** exists / who authors it. (Template *content* is out of
  scope — placeholder for now, §D11.)
- **O4** — Rejected-NIN override: Owner/Root only? Any second-person check?
```
