# Operator Training Gate — Spec

**Status:** awaiting owner sign-off (19 Dec 2026). Build on QA first, then promote identical to PRD.

## Goal
On first login, a newly-onboarded operator must watch a set of training videos before the working app unlocks. Riders and drivers watch different sets. Videos are hosted on YouTube (no video-serving infra), with the link kept out of the UI so it isn't casually shared outside Fleximos. Completion is tracked, reported to HR/supervisors, and persisted against the operator's record because it is believed to affect performance/ramp-up.

## Locked decisions
1. **Host/privacy:** YouTube **Unlisted** + hidden embed. Deterrence against casual sharing, *not* a hard access lock (documented honestly below).
2. **Gate:** **blocking** on first login, immediately after agreement + guarantor PDF + manager approval.
3. **Scope:** **first-login-only.** Operators already live at launch are grandfathered (not retro-blocked). The gate applies to anyone whose first PWA login happens after launch.
4. **Content:** **multiple** videos per class, configuration-driven. Build ships with an empty list; **an empty required-set is not a lock** (can't trap operators behind videos that don't exist). The gate activates automatically once HR configures the first required video.
5. **Completion:** must finish **every `required` video, in `order`**; each marked complete on the player's "ended" event. Attested (client-reported), not proctored.
6. **Ownership:** **HR** owns the class→video configuration and the completion report (hr-admin-console).
7. **Persistence:** completion rows are keyed to the **operator record** and persist as part of their history.

## User flow
```
accept agreement → guarantor PDF → manager approval → [TRAINING GATE] → app unlocked
```
- First login lands on a training screen listing the operator's required videos in order.
- Working tabs (Today/Deliver/etc.) are blocked until all required videos are complete.
- After completion the gate steps aside; a persistent **Training** entry remains in the menu for rewatching (required + optional).

## Data model (ops DB)
**`ops_training_videos`** — HR-managed config:
- `training_video_id` (pk)
- `youtube_video_id` — the Unlisted YT id; **server-held, never shipped in the bundle or shown as a link**
- `title`
- `audience` — enum: `rider` | `driver` | `both`
- `display_order` (int)
- `required` (bool, default true)
- `created_by_person_id`, `created_at`, `updated_at`

A video is live the moment it is saved; there is no active/draft toggle. To take one out of the gate, remove the row (or flip `required` off to keep it as optional rewatch content).

**`ops_operator_training`** — completion, keyed to the operator:
- `operator_id` + `training_video_id` (composite pk)
- `started_at`, `completed_at` (null until "ended")
- `last_position_sec` / `progress_pct` (optional, for resume + partial reporting)
- `updated_at`

**Grandfathering (first-login-only):** at launch, operators with a prior successful PWA login are marked cleared/exempt (one-time backfill), so only future first-logins hit the gate.

## API
- `GET /ops/v1/operator/training` (operator-authenticated) → the caller's videos for their class, in order, with their completion state. Returns the `youtube_video_id` only to the authenticated operator; no public/link form.
- `POST /ops/v1/operator/training/:id/complete` (operator-authenticated) → records `completed_at` on the player "ended" event. Idempotent.
- `GET /ops/v1/operator/training/gate` (operator-authenticated) → `{ cleared: bool, outstanding: [...] }` for the PWA to decide whether to block.
- HR config CRUD: `GET/POST/PATCH/DELETE /ops/v1/training-videos` (HR-gated).
- Report: `GET /ops/v1/training/report` (HR + supervisor-scoped to their amoeba) → per-operator status (not started / in progress / complete) with per-video dates.

## PWA (operator app)
- Blocking training screen on first login; gate evaluated via the gate endpoint.
- Player: privacy embed (`youtube-nocookie.com`) driven by the **IFrame Player API** (gives "ended" for completion + resume position). Chrome stripped: no share / related / "Watch on YouTube", right-click/context-menu suppressed, no visible or clickable URL.
- Persistent **Training** menu entry for rewatching.
- Note: multiple videos on mobile data — show total runtime and a wifi suggestion; not blocking.

## hr-admin-console
- Config surface: add/edit/reorder videos per audience (rider/driver/both), set `required`. Paste the YouTube link; the console extracts the 11-char id and stores it server-side. A video is live as soon as it is saved (no active/draft state).
  - **Preview:** each config row has a Preview button that plays the stored embed inline, so HR can confirm the right video loaded before relying on it (the only check available without a YouTube API key).
- Report surface: completion by operator, filterable, with per-video dates; supervisors see their amoeba.

## Deterrence — honest limitation
The YouTube id lives in the embed source, so a determined technical person can still extract it. This design stops casual forwarding (no visible link, Unlisted, stripped chrome) — it is **not** a hard lock. A hard lock would need Vimeo domain-restriction or signed URLs (both declined for now).

## Out of scope / later
- True access control (Vimeo/signed URLs).
- Retro-gating existing operators.
- Quiz/assessment after videos.
- Localisation.

## Open: none blocking. Defaults assumed
- Optional (`required=false`) videos are watchable but don't block the gate.
- Completion is per-video "ended"; re-ordering config does not reset existing completions.
