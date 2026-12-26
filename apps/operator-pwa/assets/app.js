const query = new URLSearchParams(location.search);
const foundationBase = query.get("foundationApiBase") || window.flexiServiceBase("foundation", 4010);
const opsBase = query.get("opsApiBase") || window.flexiServiceBase("ops", 4030);
const storageKey = "fleximotion_operator_access_token";
const refreshKey = "fleximotion_operator_refresh_token";
const ids = [
  "loginView", "appView", "loginForm", "loginNotice", "appNotice", "operatorName",
  "logoutButton", "dateFrom", "dateTo", "connectionStatus", "liveStatus", "liveDot",
  "lastSeen", "revenueTotal", "paceLabel", "paceContext", "tripCount", "hoursOnline",
  "acceptancePct", "targetTotal", "assignment", "alertCount", "alertList", "mileage",
  "timeline", "leaderboard", "myRank", "myScore", "maintenanceForm", "supportButton",
  "sosButton", "sosDialog", "sosMessage", "sosSend", "sosCall",
  "accidentButton", "accidentDialog", "accidentForm", "accidentNotice", "accidentReports",
  "supportDialog", "incidentNote", "explainDialog", "explainContext", "explainReason",
  "explainNote", "alertDockBadge", "deliveryCard", "dispatchList", "dispatchSummary",
  "dispatchDockBadge", "podDialog", "podContext", "podSignature", "podSignatureClear",
  "failDialog", "failContext", "failReason", "failNote", "checkinCard", "earningsCard",
  "pointsBalanceChip", "pointsBalance", "pointsRemaining", "pointsToday",
  "pointsBikeNote", "pointsMilestones", "pointsWeek", "pointsDispute",
  "gateView", "gateName", "gateBody", "gateLogout",
  "trainingView", "trainingProgress", "trainingNowPlaying", "trainingNotice", "trainingLogout",
  "learnList", "learnNowPlaying", "learnPlayerWrap"
];
const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
let token = localStorage.getItem(storageKey);
let refreshToken = localStorage.getItem(refreshKey);
let currentOperator = null;
let currentAlerts = [];
let currentIncidents = [];
let currentAccidents = [];
let currentSos = [];
let currentFuel = [];
let currentAssignments = [];
let currentStops = [];
let activeStopId = null;

// Current date in Lagos (WAT). A function, not a load-time constant, so a PWA
// left open across midnight still checks in for the real "today", not yesterday.
const lagosDay = (value) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit"
}).format(new Date(value));
const lagosToday = () => lagosDay(Date.now());
el.dateFrom.value = lagosToday();
el.dateTo.value = lagosToday();

function escapeHtml(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/* ---------- plain-language copy ----------
   Everything a rider reads should sound like a person talking, not a system.
   Alert/status codes are translated to short everyday sentences here; anything
   not in a map falls back to the words with underscores removed. */
const ALERT_COPY = {
  revenue_pace_at_risk: "You're behind on today's earnings target",
  not_seen_today: "We haven't seen you working yet today",
  currently_offline: "Your app looks offline — go back online to get jobs",
  high_usage_low_earnings: "You've driven a lot but earned little today",
  fuel_without_activity: "You got fuel but haven't started working",
  delivery_behind_schedule: "You're running behind on your deliveries",
  inspection_overdue: "Your bike is due for its safety check"
};
const PACE_LABELS = {
  at_risk: "Behind target",
  behind: "Slightly behind",
  on_track: "On track",
  ahead: "Ahead",
  not_available: "Not started yet"
};
const LIVE_LABELS = {
  not_seen_today: "Not working yet",
  offline: "Offline",
  checked_in: "Working",
  checked_out: "Finished for today"
};
const plainWords = (value) => String(value ?? "").replaceAll("_", " ");
const alertTitle = (type) => ALERT_COPY[type] || plainWords(type);
const paceLabel = (status) => PACE_LABELS[status] || plainWords(status);
const liveLabel = (status) => LIVE_LABELS[status] || plainWords(status);
const alertWaitLabel = (status) =>
  status === "acknowledged" || status === "in_progress" || status === "snoozed"
    ? "Your supervisor has seen this"
    : "Waiting for your supervisor";

// Exchange the stored refresh token for a fresh access token. Returns true on
// success (tokens updated in place), false if the refresh is gone/expired.
async function tryRefresh() {
  if (!refreshToken) return false;
  try {
    const response = await fetch(`${foundationBase}/identity/v1/auth/refresh`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    if (!response.ok) return false;
    const session = await response.json();
    token = session.access_token;
    refreshToken = session.refresh_token;
    try { localStorage.setItem(storageKey, token); localStorage.setItem(refreshKey, refreshToken); } catch { /* private mode */ }
    return true;
  } catch { return false; }
}

async function api(base, path, options = {}, _retried = false) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      Authorization: token ? `Bearer ${token}` : undefined,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  // Access token expired → transparently refresh once and retry.
  if (response.status === 401 && !_retried && token && !path.includes("/auth/")) {
    if (await tryRefresh()) return api(base, path, options, true);
  }
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.error?.message || "Request failed.");
  return body;
}

const money = (value) => `₦${Number(value || 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const timeOf = (value) => new Date(value).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" });

function idempotencyKey(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function appMessage(message, error = false) {
  el.appNotice.textContent = message;
  el.appNotice.classList.toggle("error", error);
}

function showLogin(message = "") {
  token = null;
  refreshToken = null;
  localStorage.removeItem(storageKey);
  localStorage.removeItem(refreshKey);
  el.appView.hidden = true;
  if (el.gateView) el.gateView.hidden = true;
  if (el.trainingView) el.trainingView.hidden = true;
  teardownTrainingPlayer();
  el.loginView.hidden = false;
  el.loginNotice.textContent = message;
}

/* ---------- contract gate (locked until active) ---------- */

function showGate(contract, profile) {
  const gate = contract.gate || { state: "awaiting_approval", message: "Your account is awaiting activation." };
  el.loginView.hidden = true;
  el.appView.hidden = true;
  el.gateView.hidden = false;
  if (el.connectionStatus) el.connectionStatus.textContent = "Account pending";
  el.gateName.textContent = profile?.person?.display_name || profile?.person?.legal_name || "there";
  if (gate.state === "awaiting_acceptance" && contract.contract) {
    renderContractAccept(contract.contract);
    return;
  }
  const isError = gate.state === "blocked";
  el.gateBody.innerHTML = gateMessage(gate.message || "Your account is awaiting activation.", isError);
}

function gateMessage(text, error = false) {
  return `<div class="gate-msg${error ? " error" : ""}" style="margin:16px 0;padding:14px 16px;border-radius:12px;background:${error ? "#fbeaea" : "#eef5f1"};color:${error ? "#8a2b2b" : "#1b4a3c"};line-height:1.5">${escapeHtml(text)}</div>`;
}

function renderContractAccept(contract) {
  el.gateBody.innerHTML = `
    <p class="subtle" style="margin-top:4px">Please read your agreement and accept it to continue. Your account stays locked until you do and an approver activates it.</p>
    <h2 style="font-size:1.05rem;margin:14px 0 6px">${escapeHtml(contract.title || "Your agreement")}</h2>
    <div id="gateContract" style="white-space:pre-wrap;max-height:42vh;overflow:auto;border:1px solid #d7e3dd;border-radius:12px;padding:12px 14px;background:#fff;font-size:0.92rem;line-height:1.55">${escapeHtml(contract.rendered_body || "")}</div>
    <label style="display:flex;gap:10px;align-items:flex-start;margin:14px 0;font-size:0.95rem">
      <input type="checkbox" id="gateAgree" style="margin-top:3px" />
      <span>I have read and I agree to this agreement.</span>
    </label>
    <button id="gateAccept" disabled style="width:100%;padding:12px;border:none;border-radius:12px;background:#157a5c;color:#fff;font-size:1rem;opacity:0.5;cursor:not-allowed">Accept agreement</button>
    <p id="gateAcceptNote" class="notice" role="status" style="margin-top:10px"></p>`;
  const agree = document.getElementById("gateAgree");
  const btn = document.getElementById("gateAccept");
  const note = document.getElementById("gateAcceptNote");
  agree.addEventListener("change", () => {
    btn.disabled = !agree.checked;
    btn.style.opacity = agree.checked ? "1" : "0.5";
    btn.style.cursor = agree.checked ? "pointer" : "not-allowed";
  });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    note.textContent = "Submitting…";
    try {
      await api(opsBase, "/ops/v1/my-contract/accept", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey("contract-accept") },
        body: JSON.stringify({ device: navigator.userAgent })
      });
      el.gateBody.innerHTML = gateMessage("Thank you — your agreement is accepted. Your account is now awaiting final approval. You'll be able to sign in fully once it's approved.");
    } catch (error) {
      note.textContent = error.message || "Could not submit. Please try again.";
      note.classList.add("error");
      btn.disabled = false;
    }
  });
}

/* ---------- training gate (first login) ----------
   On first login — after the contract gate — a new operator must watch the
   training videos configured for their class before the working app unlocks.
   Riders and drivers get different sets. Videos play through the YouTube IFrame
   Player API on the privacy (youtube-nocookie) host; the link is never shown, so
   it isn't casually shared (deterrence, not a hard lock). Each video is marked
   complete server-side on the player's "ended" event. */

let ytApiPromise = null;
const ytPlayers = { gate: null, learn: null };
const trainingState = { outstanding: [], index: 0 };

// Load the IFrame Player API once; resolves when window.YT is ready.
function ensureYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previous === "function") { try { previous(); } catch { /* ignore */ } }
      resolve();
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => { ytApiPromise = null; reject(new Error("Could not load the video player.")); };
    document.head.appendChild(script);
  });
  return ytApiPromise;
}

// Create a stripped-down player inside a host element and call onEnded when the
// video finishes. host gets a fresh inner node each time so players recreate cleanly.
function mountPlayer(slot, hostId, videoId, onEnded) {
  destroyPlayer(slot);
  const host = document.getElementById(hostId);
  if (!host) return;
  host.innerHTML = "";
  const target = document.createElement("div");
  host.appendChild(target);
  ytPlayers[slot] = new window.YT.Player(target, {
    width: "100%",
    videoId,
    host: "https://www.youtube-nocookie.com",
    playerVars: { rel: 0, modestbranding: 1, controls: 1, playsinline: 1, iv_load_policy: 3, fs: 1 },
    events: {
      onStateChange: (event) => { if (event.data === window.YT.PlayerState.ENDED && typeof onEnded === "function") onEnded(); }
    }
  });
}

function destroyPlayer(slot) {
  const player = ytPlayers[slot];
  if (player && typeof player.destroy === "function") { try { player.destroy(); } catch { /* ignore */ } }
  ytPlayers[slot] = null;
}

function teardownTrainingPlayer() {
  destroyPlayer("gate");
  destroyPlayer("learn");
}

function showTraining(gate, profile) {
  el.loginView.hidden = true;
  if (el.gateView) el.gateView.hidden = true;
  el.appView.hidden = true;
  el.trainingView.hidden = false;
  el.trainingNotice.textContent = "";
  el.trainingNotice.classList.remove("error");
  trainingState.outstanding = Array.isArray(gate.outstanding) ? gate.outstanding : [];
  trainingState.index = 0;
  renderTrainingProgress();
  ensureYouTubeApi().then(playTrainingCurrent).catch((error) => {
    el.trainingNotice.textContent = `${error.message} Check your connection and try again.`;
    el.trainingNotice.classList.add("error");
  });
}

function renderTrainingProgress() {
  el.trainingProgress.innerHTML = trainingState.outstanding.map((item, index) => {
    const mark = index < trainingState.index ? "✓" : index === trainingState.index ? "▶" : (index + 1);
    const cls = index < trainingState.index ? "done" : index === trainingState.index ? "current" : "pending";
    return `<li class="training-step ${cls}"><span class="training-step-mark">${mark}</span>${escapeHtml(item.title)}</li>`;
  }).join("");
}

function playTrainingCurrent() {
  const item = trainingState.outstanding[trainingState.index];
  if (!item) return finishTraining();
  el.trainingNowPlaying.textContent = `Now playing: ${item.title}`;
  renderTrainingProgress();
  mountPlayer("gate", "trainingPlayer", item.youtube_video_id, onTrainingEnded);
}

async function onTrainingEnded() {
  const item = trainingState.outstanding[trainingState.index];
  if (!item) return;
  try {
    const gate = await api(opsBase, `/ops/v1/operator/training/${encodeURIComponent(item.training_video_id)}/complete`, {
      method: "POST", headers: { "Idempotency-Key": idempotencyKey("training-complete") }
    });
    trainingState.index += 1;
    renderTrainingProgress();
    if (gate && gate.cleared) return finishTraining();
    playTrainingCurrent();
  } catch (error) {
    el.trainingNotice.textContent = error.message;
    el.trainingNotice.classList.add("error");
  }
}

async function finishTraining() {
  teardownTrainingPlayer();
  el.trainingNowPlaying.textContent = "";
  el.trainingNotice.textContent = "All done — thank you! Loading your app…";
  el.trainingNotice.classList.remove("error");
  await load();
}

el.trainingLogout?.addEventListener("click", () => showLogin("Signed out."));

/* ---------- Learn tab (rewatch) ---------- */

function renderLearn(training) {
  const videos = (training && training.videos) || [];
  el.learnList.innerHTML = videos.length
    ? videos.map((video) => `
      <div class="card-row learn-row">
        <div class="learn-meta"><strong>${escapeHtml(video.title)}</strong>
          ${video.completed_at ? '<span class="learn-tag done">✓ watched</span>' : (video.required ? '<span class="learn-tag req">required</span>' : '<span class="learn-tag">optional</span>')}
        </div>
        <button type="button" class="ghost" data-learn-play="${escapeHtml(video.training_video_id)}" data-learn-yt="${escapeHtml(video.youtube_video_id)}">▶ Watch</button>
      </div>`).join("")
    : '<div class="empty">No training videos yet.</div>';
}

function stopLearnPlayer() {
  destroyPlayer("learn");
  if (el.learnPlayerWrap) el.learnPlayerWrap.hidden = true;
  if (el.learnNowPlaying) el.learnNowPlaying.textContent = "";
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-learn-play]");
  if (!button) return;
  const videoId = button.dataset.learnYt;
  const trainingVideoId = button.dataset.learnPlay;
  const title = button.closest(".learn-row")?.querySelector("strong")?.textContent || "";
  el.learnNowPlaying.textContent = title ? `Now playing: ${title}` : "";
  el.learnPlayerWrap.hidden = false;
  ensureYouTubeApi().then(() => {
    // Rewatching still records completion (idempotent) — handy for optional videos.
    mountPlayer("learn", "learnPlayer", videoId, () => {
      api(opsBase, `/ops/v1/operator/training/${encodeURIComponent(trainingVideoId)}/complete`, {
        method: "POST", headers: { "Idempotency-Key": idempotencyKey("training-rewatch") }
      }).catch(() => { /* best effort */ });
    });
    el.learnPlayerWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }).catch(() => { el.learnNowPlaying.textContent = "Couldn't load the video player."; });
});

/* ---------- tabs ---------- */

const TABS = ["dispatch", "today", "alerts", "rank", "points", "learn", "report"];
function activateTab(name) {
  const tab = TABS.includes(name) ? name : "today";
  document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.toggle("active", panel.dataset.tab === tab));
  document.querySelectorAll("[data-tab-link]").forEach((link) => link.classList.toggle("active", link.dataset.tabLink === tab));
  // Stop any rewatch video when leaving the Learn tab.
  if (tab !== "learn") stopLearnPlayer();
  window.scrollTo({ top: 0 });
}
window.addEventListener("hashchange", () => activateTab(location.hash.slice(1)));
activateTab(location.hash.slice(1));

/* ---------- gauges ---------- */

function renderGauge(id, pct, valueText, labelText, subText, tone) {
  const gauge = document.getElementById(id);
  const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const circumference = 2 * Math.PI * 50;
  const value = gauge.querySelector(".gauge-value");
  value.style.strokeDasharray = `${circumference}`;
  value.style.strokeDashoffset = `${circumference * (1 - clamped / 100)}`;
  gauge.dataset.tone = tone;
  gauge.querySelector("figcaption strong").textContent = valueText;
  if (labelText !== null) gauge.querySelector("figcaption span").textContent = labelText;
  gauge.querySelector("figcaption small").textContent = subText;
}

/* ---------- camera photo evidence (mirrors the supervisor app) ---------- */

const stagedPhotos = { incident: null, accident: null, maintenance: null, pod: null, fail: null };

function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const maxEdge = 1280;
      const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(image.src);
      resolve(canvas.toDataURL("image/jpeg", 0.8).split(",")[1]);
    };
    image.onerror = () => reject(new Error("Could not read the captured photo."));
    image.src = URL.createObjectURL(file);
  });
}

function currentPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => resolve(null),
      { timeout: 4000, maximumAge: 60000 }
    );
  });
}

async function stagePhoto(kind, file) {
  const statusEl = document.querySelector(`[data-photo-status="${kind}"]`);
  statusEl.textContent = "Processing…";
  try {
    const base64 = await compressPhoto(file);
    stagedPhotos[kind] = { base64, capturedAt: new Date().toISOString() };
    statusEl.textContent = `Photo attached ${timeOf(stagedPhotos[kind].capturedAt)} ✓`;
  } catch (error) {
    stagedPhotos[kind] = null;
    statusEl.textContent = error.message;
  }
}

async function uploadStagedPhoto(kind, mediaKind) {
  const staged = stagedPhotos[kind];
  if (!staged) return [];
  const gps = await currentPosition();
  const media = await api(opsBase, "/ops/v1/media", {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey("pwa-media") },
    body: JSON.stringify({
      kind: mediaKind,
      content_type: "image/jpeg",
      content_base64: staged.base64,
      captured_at: staged.capturedAt,
      gps_lat: gps?.lat ?? null,
      gps_lng: gps?.lng ?? null
    })
  });
  stagedPhotos[kind] = null;
  const statusEl = document.querySelector(`[data-photo-status="${kind}"]`);
  if (statusEl) statusEl.textContent = "";
  return [media.media_id];
}

document.addEventListener("change", (event) => {
  const input = event.target.closest("[data-photo-input]");
  if (input?.files?.[0]) stagePhoto(input.dataset.photoInput, input.files[0]);
});

/* ---------- derived timeline ---------- */

function renderTimeline() {
  const events = [];
  // Times are shown without a date, so only the selected days belong here.
  const inRange = (at) => at && lagosDay(at) >= el.dateFrom.value && lagosDay(at) <= el.dateTo.value;
  for (const alert of currentAlerts) {
    events.push({ at: alert.fired_at, label: alertTitle(alert.alert_type), tone: "red" });
    if (alert.deviation_submitted_at) events.push({ at: alert.deviation_submitted_at, label: "You sent an explanation", tone: "yellow" });
    if (alert.resolved_at) events.push({ at: alert.resolved_at, label: "Alert resolved", tone: "green" });
  }
  for (const incident of currentIncidents.filter((item) => inRange(item.occurred_at))) {
    events.push({ at: incident.occurred_at, label: `You reported ${String(incident.incident_type).replaceAll("_", " ")}`, tone: incident.severity === "high" ? "red" : "yellow" });
  }
  for (const accident of currentAccidents.filter((item) => inRange(item.occurred_at))) {
    events.push({ at: accident.occurred_at, label: "You reported an accident", tone: "red" });
  }
  for (const sos of currentSos.filter((item) => inRange(item.raised_at))) {
    events.push({ at: sos.raised_at, label: "You sent an SOS", tone: "red" });
    if (sos.acknowledged_at) events.push({ at: sos.acknowledged_at, label: "Your supervisor answered your SOS", tone: "green" });
  }
  for (const issue of currentFuel) {
    events.push({ at: issue.issued_at, label: `Fuel/charge confirmed: ${Number(issue.quantity)} ${issue.unit}`, tone: "green" });
  }
  const rows = events.filter((event) => event.at)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 10);
  el.timeline.innerHTML = rows.length ? rows.map((event) => `
    <li class="tone-${event.tone}"><span>${timeOf(event.at)}</span>${escapeHtml(event.label)}</li>`).join("")
    : `<li class="tone-green"><span>—</span>Nothing recorded yet today. Stay safe out there.</li>`;
}

/* ---------- main load ---------- */

/* ---------- daily check-in (GPS + supervisor confirmation) ---------- */
let currentCheckin = null;
let attendanceOnTimePct = null; // month-to-date, this operator

function fenceText(checkin) {
  if (checkin.geofence_ok === true) return `At ${escapeHtml(checkin.matched_site_name || "an approved site")}`;
  if (checkin.geofence_ok === false) return `Outside the office${checkin.distance_m ? ` · ${Math.round(checkin.distance_m)}m away` : ""}`;
  return checkin.gps_lat == null ? "No location sent" : "Location recorded";
}

// Today's on-time standing, shown to the rider so they know where they stand on
// the attendance part of their pay. on_time null = no cutoff set → show nothing.
function timelinessText(checkin) {
  if (checkin.on_time === true) return "On time ✓";
  if (checkin.on_time === false) {
    return checkin.late_excused ? "Late · excused (counts on time)" : `Late${checkin.lateness_minutes ? ` by ${checkin.lateness_minutes}m` : ""}`;
  }
  return "";
}

function monthlyOnTimeLine() {
  if (attendanceOnTimePct === null || attendanceOnTimePct === undefined) return "";
  return `<span class="checkin-ontime-month">On time this month: <strong>${attendanceOnTimePct}%</strong></span>`;
}

function renderCheckin() {
  const checkin = currentCheckin;
  if (checkin && checkin.status === "approved") {
    el.checkinCard.className = "checkin-card approved";
    const tl = timelinessText(checkin);
    el.checkinCard.innerHTML = `<div class="checkin-status"><strong>✓ Checked in</strong>
      <span>Approved${checkin.matched_site_name ? ` · ${escapeHtml(checkin.matched_site_name)}` : ""} · ${timeOf(checkin.decided_at || checkin.requested_at)}${tl ? ` · ${tl}` : ""}</span></div>
      ${monthlyOnTimeLine()}`;
    return;
  }
  if (checkin && checkin.status === "pending") {
    el.checkinCard.className = "checkin-card pending";
    const tl = timelinessText(checkin);
    el.checkinCard.innerHTML = `<div class="checkin-status"><strong>⏳ Waiting for supervisor</strong><span>${fenceText(checkin)}${tl ? ` · ${tl}` : ""}</span></div>
      <button type="button" id="checkinButton" class="checkin-button ghost">Re-send location</button>`;
    return;
  }
  if (checkin && checkin.status === "rejected") {
    el.checkinCard.className = "checkin-card rejected";
    el.checkinCard.innerHTML = `<div class="checkin-status"><strong>✕ Check-in rejected</strong><span>${escapeHtml(checkin.decision_note || "Speak to your supervisor")}</span></div>
      <button type="button" id="checkinButton" class="checkin-button">Check in again</button>`;
    return;
  }
  el.checkinCard.className = "checkin-card";
  el.checkinCard.innerHTML = `<div class="checkin-status"><strong>Start your day</strong><span>Check in at the office to resume</span></div>
    <button type="button" id="checkinButton" class="checkin-button">Check in</button>`;
}

async function refreshCheckin() {
  if (!currentOperator) return;
  try {
    const result = await api(opsBase, `/ops/v1/checkins?check_in_date=${lagosToday()}`);
    currentCheckin = (result.data || []).find((row) => row.operator_id === currentOperator.operator_id) || null;
  } catch {
    currentCheckin = null;
  }
  // Month-to-date on-time %, scoped by the rider's own token to just them.
  try {
    const monthStart = `${lagosToday().slice(0, 7)}-01`;
    const summary = await api(opsBase, `/ops/v1/attendance-summary?date_from=${monthStart}&date_to=${lagosToday()}`);
    const mine = (summary.operators || []).find((row) => row.operator_id === currentOperator.operator_id) || (summary.operators || [])[0];
    attendanceOnTimePct = mine ? mine.on_time_pct : null;
  } catch {
    attendanceOnTimePct = null;
  }
  renderCheckin();
}

// The supervisor's approve/reject needs to surface on the rider's screen without
// a manual reload. Poll while waiting on a decision, and refetch when the rider
// returns to the tab. Started once, after sign-in.
let checkinPoll = null;
function startCheckinPolling() {
  if (checkinPoll) return;
  checkinPoll = setInterval(() => {
    if (currentOperator && currentCheckin && currentCheckin.status === "pending") refreshCheckin();
  }, 15000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && currentOperator) refreshCheckin();
  });
}

async function doCheckin() {
  const button = el.checkinCard.querySelector("#checkinButton");
  if (button) button.disabled = true;
  appMessage("Getting your location…");
  const coords = await new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  });
  try {
    await api(opsBase, "/ops/v1/checkins", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("checkin") },
      body: JSON.stringify({ check_in_date: lagosToday(), gps_lat: coords?.lat ?? null, gps_lng: coords?.lng ?? null })
    });
    appMessage(coords ? "Checked in — waiting for your supervisor to confirm." : "Checked in without GPS — waiting for your supervisor.");
  } catch (error) {
    appMessage(error.message, true);
  }
  await refreshCheckin();
}

el.checkinCard.addEventListener("click", (event) => {
  if (event.target.closest("#checkinButton")) doCheckin();
});

async function load() {
  if (!token) return showLogin();
  el.connectionStatus.textContent = "Loading";
  const profile = await api(foundationBase, "/identity/v1/me");
  // Contract gate (anchored on person+user): a new operator is held on a locked screen
  // — accept-your-agreement, then awaiting-approval — and never reaches the working app
  // until an approver activates them. This runs before any operator record exists.
  const contract = await api(opsBase, "/ops/v1/my-contract");
  if (contract.gate && contract.gate.state !== "active") {
    return showGate(contract, profile);
  }
  // Training gate: a new operator watches their class's required videos on first
  // login before the working app unlocks. Grandfathered/already-cleared operators
  // pass straight through. A gate lookup failure must never lock a working
  // operator out, so treat an error as cleared.
  const trainingGate = await api(opsBase, "/ops/v1/operator/training/gate").catch(() => ({ cleared: true }));
  if (!trainingGate.cleared) return showTraining(trainingGate, profile);
  // Resolve THIS person's own operator record (created at approval; works even if they
  // are also a supervisor, whose data scope would otherwise return their people).
  const operator = (await api(opsBase, "/ops/v1/operators/me")).data;
  if (!operator) throw new Error("No active Ops assignment is linked to this account.");
  currentOperator = operator;
  void refreshCheckin();
  startCheckinPolling();
  setupSosPush();
  let dateFrom = el.dateFrom.value || el.dateTo.value || lagosToday();
  let dateTo = el.dateTo.value || dateFrom;
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom];
  el.dateFrom.value = dateFrom;
  el.dateTo.value = dateTo;
  const range = `date_from=${dateFrom}&date_to=${dateTo}`;
  const date = dateTo;
  const weekStart = new Date(Date.parse(`${date}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  const [boardPage, performancePage, alertPage, mileagePage, fuelPage, incidentPage, leaderboardPage, deliveryPage, stopsPage, pacingPage] = await Promise.all([
    api(opsBase, `/ops/v1/team-board?${range}`),
    api(opsBase, `/ops/v1/daily-performance?${range}`),
    api(opsBase, `/ops/v1/alerts?operator_id=${encodeURIComponent(operator.operator_id)}&${range}`),
    api(opsBase, `/ops/v1/mileage-reconciliations?${range}`),
    api(opsBase, `/ops/v1/fuel-issues?${range}`).catch(() => ({ data: [] })),
    api(opsBase, "/ops/v1/incidents").catch(() => ({ data: [] })),
    api(opsBase, `/ops/v1/leaderboard?period_start=${weekStart}&period_end=${date}&amoeba_id=${encodeURIComponent(operator.amoeba_id)}`).catch(() => null),
    api(opsBase, `/ops/v1/delivery-assignments?${range}`).catch(() => ({ data: [] })),
    api(opsBase, `/ops/v1/delivery-stops?${range}`).catch(() => ({ data: [] })),
    api(opsBase, `/ops/v1/pacing?record_date=${date}`).catch(() => ({ data: [] }))
  ]);
  const [accidentPage, sosPage] = await Promise.all([
    api(opsBase, `/ops/v1/accidents?operator_id=${encodeURIComponent(operator.operator_id)}`).catch(() => ({ data: [] })),
    api(opsBase, "/ops/v1/sos").catch(() => ({ data: [] }))
  ]);
  currentAccidents = accidentPage.data;
  currentSos = sosPage.data.filter((item) => item.operator_id === operator.operator_id);
  const pointsSummary = await api(opsBase, "/ops/v1/flexi-points/me").catch(() => null);
  const earnings = await api(opsBase, "/ops/v1/earnings/me").catch(() => null);
  const board = boardPage.data[0] || {};
  const pace = (pacingPage.data || []).find((row) => row.operator_id === operator.operator_id) || null;
  const performance = performancePage.data;
  currentAlerts = alertPage.data.filter((alert) => alert.resolution_status !== "resolved");
  currentIncidents = incidentPage.data.filter((incident) => incident.operator_id === operator.operator_id);
  currentFuel = fuelPage.data.filter((issue) => issue.operator_id === operator.operator_id);
  const mileage = mileagePage.data.find((row) => row.operator_id === operator.operator_id);
  const rideEarned = performance.reduce((sum, row) => sum + Number(row.net_earnings_ngn || 0), 0);
  const trips = performance.reduce((sum, row) => sum + Number(row.trips_total || 0), 0);
  const hours = performance.reduce((sum, row) => sum + Number(row.hours_online || 0), 0);
  const acceptanceRows = performance.filter((row) => Number(row.acceptance_pct));
  const acceptance = acceptanceRows.length
    ? acceptanceRows.reduce((sum, row) => sum + Number(row.acceptance_pct), 0) / acceptanceRows.length
    : null;
  // The gauge shows COMBINED earnings (rides + scheduled deliveries) against the
  // day's target — the same pace the alert engine uses — so a rider doing
  // deliveries is never shown "behind" on ride revenue alone. Falls back to the
  // ride-only figure only when today's pacing isn't available.
  const earnedToday = pace ? Number(pace.combined_earned_ngn || 0) : rideEarned;
  const paceStatus = String(pace?.combined_pace_status || board.pace_status || "not_available");
  const target = Number(pace?.daily_revenue_target_ngn ?? board.range_revenue_target_ngn ?? board.daily_revenue_target_ngn ?? 0);
  const pacePct = target ? earnedToday / target * 100 : 0;

  el.operatorName.textContent = profile.person?.display_name || "Driver";
  // Onboarding ramp: the gauge target is already the ramped (fair) target; label
  // it as a training-day target so a new rider understands the lower number.
  const onboardingRamp = pace?.onboarding_ramp || board.onboarding_ramp || null;
  const targetLabel = onboardingRamp
    ? `Onboarding Day ${onboardingRamp.day_n}/${onboardingRamp.total_days} · target ${money(target)}`
    : (target ? `${Math.round(pacePct)}% of ${money(target)} target` : "No target set yet");
  renderGauge("earningsGauge", pacePct, money(earnedToday), null, targetLabel,
    ["ahead", "on_track"].includes(paceStatus) ? "green" : paceStatus === "behind" ? "yellow" : paceStatus === "at_risk" ? "red" : "green");
  el.paceLabel.textContent = paceLabel(paceStatus);
  el.paceLabel.className = `pace-status ${paceStatus}`;
  if (pace && Number(pace.scheduled_assigned || 0) > 0) {
    // Resumption-aware: after scheduled deliveries, show what's left to earn
    // online and by when the rider should be back on the apps.
    const deadline = pace.resumption_deadline ? ` · online by ${pace.resumption_deadline}` : "";
    el.paceContext.textContent =
      `Online target ${money(pace.online_target_ngn)} · earned ${money(pace.online_earned_ngn)}${deadline}`;
  } else {
    el.paceContext.textContent = board.expected_revenue_ngn
      ? `${money(board.expected_revenue_ngn)} expected by now`
      : "Waiting for you to start work";
  }

  const status = String(board.current_status || "not_seen_today");
  el.liveStatus.textContent = liveLabel(status);
  el.liveDot.className = `status-dot ${status}`;
  el.lastSeen.textContent = board.last_seen_at ? `Last seen ${timeOf(board.last_seen_at)}` : "";

  el.tripCount.textContent = trips;
  el.hoursOnline.textContent = `${hours.toFixed(1)}h`;
  el.acceptancePct.textContent = acceptance === null ? "—" : `${acceptance.toFixed(0)}%`;
  el.targetTotal.textContent = money(target);

  el.assignment.innerHTML = `
    <div class="card-row"><strong>${escapeHtml(operator.vehicle_plate || "No vehicle assigned")}</strong>
    <span>${escapeHtml([operator.site_name, operator.amoeba_name].filter(Boolean).join(" · "))}</span></div>
    ${(operator.platform_registrations || []).map((item) => `<div class="card-row"><strong>${escapeHtml(item.platform_display_name)}</strong><span>${escapeHtml(item.registration_status)}</span></div>`).join("")}`;

  el.alertCount.textContent = currentAlerts.length;
  el.alertDockBadge.hidden = !currentAlerts.length;
  el.alertDockBadge.textContent = currentAlerts.length;
  el.alertList.innerHTML = currentAlerts.length ? currentAlerts.map((alert) => `
    <div class="card-row alert-card tier-${escapeHtml(alert.tier)}"><strong>${escapeHtml(alertTitle(alert.alert_type))}</strong>
    <span>${escapeHtml(alertWaitLabel(alert.resolution_status))}</span>
    ${alert.deviation_reason_code
      ? `<span class="explain-status">You said: ${escapeHtml(plainWords(alert.deviation_reason_code))} — your supervisor is reviewing it.</span>`
      : `<button type="button" class="explain-button" data-explain-alert="${escapeHtml(alert.alert_id)}">Explain what happened</button>`}
    </div>
  `).join("") : `<div class="empty all-clear">No open alerts. Clean sheet. ✅</div>`;

  const leaderboard = leaderboardPage?.entries || [];
  const mine = leaderboard.find((entry) => entry.operator_id === operator.operator_id);
  renderGauge("rankGauge", mine ? mine.performance_score : 0,
    mine ? `#${mine.rank}` : "—", null,
    mine ? `Score ${Math.round(mine.performance_score)}/100` : "No activity yet this week",
    mine ? (mine.performance_score >= 75 ? "green" : mine.performance_score >= 50 ? "yellow" : "red") : "green");
  el.myScore.textContent = mine ? `Score ${Math.round(mine.performance_score)}/100` : "";
  const medals = { gold: "🥇", silver: "🥈", bronze: "🥉" };
  // Each component carries a state. A measured value or a real gap (0) shows its
  // number; a component held out of the score (not applicable, or on-demand data
  // not yet confirmed) shows a word, never a misleading 0 or 100.
  const comp = (value, stateVal) => {
    if (stateVal === "data_gap") return `${value ?? 0}⚠`;
    if (stateVal === "unconfirmed") return "pending";
    if (stateVal === "not_applicable" || value === null || value === undefined) return "—";
    return value;
  };
  const line = (entry) => {
    const st = entry.component_states || {};
    return `Acceptance ${comp(entry.components.acceptance_score, st.acceptance)} · Online ${comp(entry.components.time_online_score, st.time_online)} · Cash ${comp(entry.components.cash_receipt_score, st.cash_receipt)}`;
  };
  el.leaderboard.innerHTML = leaderboard.length ? leaderboard.slice(0, 5).map((entry) => `
    <div class="leader-row ${entry.operator_id === operator.operator_id ? "me" : ""}">
      <span class="leader-rank">${entry.badge ? medals[entry.badge] : entry.rank}</span>
      <div><strong>${entry.operator_id === operator.operator_id ? "You" : `Driver ${entry.rank}`}</strong>
      <span>${line(entry)}</span></div>
      <strong class="leader-score">${Math.round(entry.performance_score)}</strong>
    </div>
  `).join("") + (mine && mine.rank > 5 ? `
    <div class="leader-row me">
      <span class="leader-rank">${mine.rank}</span>
      <div><strong>You</strong><span>${line(mine)}</span></div>
      <strong class="leader-score">${Math.round(mine.performance_score)}</strong>
    </div>` : "") : `<div class="empty">Your team has no activity in the last 7 days.</div>`;
  // Tell the rider honestly when their own score is running on incomplete data.
  if (mine && mine.data_quality && mine.data_quality.confidence !== "ok") {
    el.leaderboard.insertAdjacentHTML("beforeend",
      `<div class="leader-note">⚠ Some of your score is missing today's data, so it may not be complete. Your supervisor can sort this out.</div>`);
  }

  const distanceKm = mileage && (mileage.official_distance_km ?? mileage.tracker_distance_km);
  el.mileage.innerHTML = mileage ? `
    <div class="card-row"><strong>${mileage.fuel_quantity === null ? "Fuel not confirmed yet" : `${Number(mileage.fuel_quantity)} ${escapeHtml(mileage.fuel_unit)} given`}</strong>
    <span>${distanceKm === null || distanceKm === undefined ? "Distance not in yet" : `${Number(distanceKm)} km so far today`}</span></div>
  ` : `<div class="empty">Nothing to show here yet.</div>`;

  const myDeliveries = deliveryPage.data.filter((assignment) => assignment.operator_id === operator.operator_id);
  currentAssignments = myDeliveries;
  currentStops = stopsPage.data.filter((stop) => myDeliveries.some((assignment) => assignment.assignment_id === stop.assignment_id));
  renderDispatch();
  if (myDeliveries.some((assignment) => assignment.batch_status !== "closed") && !location.hash) activateTab("dispatch");
  el.deliveryCard.innerHTML = myDeliveries.length ? `
    <div class="section-heading"><h2>Deliveries today</h2></div>
    <div class="card-list">${myDeliveries.map((assignment) => {
      const progress = Number(assignment.assigned_count) ? Math.min(100, Math.round(Number(assignment.delivered_count) / Number(assignment.assigned_count) * 100)) : 0;
      return `
      <div class="card-row">
        <strong>${escapeHtml(assignment.customer_name)} · ${Number(assignment.delivered_count)} of ${Number(assignment.assigned_count)} delivered</strong>
        <span>${Number(assignment.failed_count)} failed · ${money(assignment.earned_value_allocated_ngn)} earned of ${money(assignment.target_value_allocated_ngn)} target</span>
        <div class="progress-track" style="height:8px;border-radius:999px;background:#e6ede9;overflow:hidden"><span style="display:block;height:100%;width:${progress}%;background:linear-gradient(90deg,#157a5c,#2c9e6f)"></span></div>
      </div>`;
    }).join("")}</div>` : "";

  renderTimeline();
  renderAccidentReports();
  renderEarnings(earnings, pointsSummary);
  renderPoints(pointsSummary);
  api(opsBase, "/ops/v1/operator/training").then(renderLearn).catch(() => renderLearn({ videos: [] }));

  el.loginView.hidden = true;
  el.loginNotice.textContent = "";
  el.trainingView.hidden = true;
  el.appView.hidden = false;
  el.connectionStatus.textContent = "Connected";
  appMessage(`Updated ${timeOf(new Date())}`);
}

/* ---------- MY PROGRESS (Flexi Points) ---------- */

// Month-to-date earnings & payday projection. Reads /ops/v1/earnings/me — a
// post-facto read model, so it is stamped "as of last night" and the current
// day stays "counting". Each KPI is a 23-day bar scored on calendar days; the
// warning escalates off the remaining cushion, not a fixed miss count.
function kpiCopy(kpi) {
  const left = Number(kpi.days_left || 0);
  const needed = Number(kpi.needed || 0);
  const cushion = Number(kpi.cushion || 0);
  if (kpi.key === "accident_free") return accidentKpiCopy(kpi);
  if (kpi.state === "secured") return { tone: "green", msg: "Secured — locked in for this month. Extra days are a bonus." };
  if (kpi.state === "missed") return { tone: "red", msg: `Out of reach with ${left} day${left === 1 ? "" : "s"} left — this one's gone for the month.` };
  const isTarget = kpi.key === "daily_target";
  const verb = isTarget ? "Hit target on" : "Work";
  const tail = isTarget ? "" : " Any day counts, Sundays included.";
  const tone = cushion <= 1 ? "red" : cushion <= 3 ? "amber" : "neutral";
  let msg;
  if (cushion <= 0) msg = `${verb} every one of your last ${left} days — no room left.${tail}`;
  else if (cushion <= 1) msg = `${verb} ${needed} of your last ${left} days — just ${cushion} day to spare.${tail}`;
  else if (cushion <= 3) msg = `${cushion} ${isTarget ? "off-target" : "catch-up"} days left, then you must deliver every day.${tail}`;
  else msg = `On track — ${needed} ${isTarget ? "target" : "worked"} day${needed === 1 ? "" : "s"} to go.${tail}`;
  return { tone, msg };
}

// Accident-free is held or lost, never counted up. Points come only from
// accidents the supervisor (or a manager's overrule) found to be the rider's fault.
function accidentKpiCopy(kpi) {
  const points = Number(kpi.points || 0);
  const waiting = Number(kpi.undecided_count || 0);
  const used = `${points} of ${kpi.forfeit_points} fault points used.`;
  const note = waiting ? ` ${waiting} report${waiting === 1 ? "" : "s"} waiting for your supervisor.` : "";
  if (kpi.state === "forfeited") return { tone: "red", msg: `Lost for this month — at-fault accidents reached the limit.${note}` };
  if (kpi.state === "earned") return { tone: "green", msg: `Earned.${note}` };
  if (kpi.state === "at_risk") return { tone: "amber", msg: `${used} At ${kpi.forfeit_points} you lose this bonus.${note}` };
  return { tone: "green", msg: `${points ? used : "No at-fault accidents this month."}${note}` };
}

// Points banner for the top of the Today earnings block. Guardrail: the Flexi
// Points programme forbids "ownership" language — Fleximotion owns the bike until
// the full target is reached and a transfer completes — so this stays "toward a
// bike", matching the Points tab.
function earningsPointsHtml(points) {
  if (!points) return "";
  const balance = Number(points.balance || 0);
  const target = Number(points.points_target || 0);
  const remaining = Number(points.points_remaining || 0);
  const pct = Number(points.progress_pct || (target ? balance / target * 100 : 0));
  const sub = remaining > 0 ? `${remaining.toLocaleString("en-NG")} more toward your bike` : "You've reached the bike target";
  return `
    <a class="earn-points" href="#points">
      <span class="earn-points-ico">★</span>
      <div class="earn-points-main">
        <div class="earn-points-row"><strong>${balance.toLocaleString("en-NG")} points</strong><small>${escapeHtml(sub)}</small></div>
        <div class="earn-points-bar"><i style="width:${Math.min(100, Math.round(pct))}%"></i></div>
      </div>
      <span class="earn-points-go">›</span>
    </a>`;
}

function renderEarnings(standing, points) {
  if (!el.earningsCard) return;
  const pointsHtml = earningsPointsHtml(points);
  if (!standing) { el.earningsCard.innerHTML = pointsHtml; el.earningsCard.classList.toggle("has-content", Boolean(pointsHtml)); return; }
  if (!standing.pay_plan) {
    el.earningsCard.classList.add("has-content");
    el.earningsCard.innerHTML = `${pointsHtml}<p class="earn-sub">Your pay and bonuses are not shown in the app yet. Ask your supervisor about your pay.</p>`;
    return;
  }
  const pct = (kpi) => kpi.required ? Math.min(100, Math.round(Number(kpi.count) / Number(kpi.required) * 100)) : 0;
  const unit = { daily_target: "target days", attendance: "worked days" };
  const icon = { daily_target: "◎", attendance: "✓", accident_free: "⛊" };
  const trackers = (standing.kpis || []).map((kpi) => {
    const c = kpiCopy(kpi);
    const showBar = kpi.key !== "accident_free";
    return `
      <div class="kpi kpi-${c.tone}">
        <div class="kpi-head"><span>${icon[kpi.key] || "•"} ${escapeHtml(kpi.label)}</span><span>${money(kpi.amount_ngn)}</span></div>
        ${showBar ? `<div class="kpi-count"><strong>${kpi.count}</strong> <small>/ ${kpi.required} ${unit[kpi.key] || ""}</small></div>
        <div class="kpi-bar"><i style="width:${pct(kpi)}%"></i></div>` : ""}
        <div class="kpi-msg">${escapeHtml(c.msg)}</div>
      </div>`;
  }).join("");
  const pendingNote = standing.today_pending ? ` · today still counting` : "";
  el.earningsCard.classList.add("has-content");
  el.earningsCard.innerHTML = `
    ${pointsHtml}
    <div class="earn-head">
      <span>Coming on payday <small>if you finish strong</small></span>
      <em>as of last night${pendingNote}</em>
    </div>
    <div class="earn-pay">${money(standing.projected_pay_ngn)}</div>
    <p class="earn-sub">${money(standing.basic_ngn)} basic guaranteed + bonuses you're on track for</p>
    <div class="earn-cash"><span>Cash already taken<small>daily bonuses, paid in hand</small></span><strong>${money(standing.cash_taken_ngn)}</strong></div>
    <div class="earn-kpis-label">Your ${money((standing.kpis || []).reduce((s, k) => s + Number(k.amount_ngn || 0), 0))} performance bonus</div>
    <div class="earn-kpis">${trackers}</div>`;
}

function renderPoints(summary) {
  if (!summary) {
    el.pointsBalanceChip.hidden = true;
    renderGauge("pointsGauge", 0, "—", null, "Points aren't available right now", "green");
    el.pointsToday.innerHTML = "";
    el.pointsBikeNote.textContent = "";
    el.pointsMilestones.innerHTML = `<div class="empty">Check back soon.</div>`;
    el.pointsWeek.innerHTML = "";
    return;
  }

  const balance = Number(summary.balance || 0);
  const target = Number(summary.points_target || 0);
  const remaining = Number(summary.points_remaining || 0);

  el.pointsBalanceChip.hidden = false;
  el.pointsBalanceChip.textContent = `${balance} of ${target}`;
  renderGauge("pointsGauge", Number(summary.progress_pct || 0), String(balance), null,
    remaining > 0 ? `${remaining} more to earn a bike` : "You've reached the bike target", "green");

  // Today's points, explained in plain numbers.
  const today = summary.today || {};
  const earnedToday = Number(today.points || 0);
  el.pointsToday.className = `points-today ${earnedToday > 0 ? "earned" : ""}`;
  el.pointsToday.innerHTML = `
    <div class="points-today-head"><strong>Today</strong><span>${earnedToday > 0 ? `+${earnedToday} point${earnedToday === 1 ? "" : "s"}` : "0 points"}</span></div>
    <p>${escapeHtml(today.message || "")}</p>`;

  // The programme's guardrail, shown word for word.
  el.pointsBikeNote.textContent = summary.bike_note || "";

  // Milestones are standings only for now (display-only in this phase).
  const milestones = summary.milestones || [];
  el.pointsMilestones.innerHTML = milestones.length ? milestones.map((m) => `
    <div class="points-milestone ${m.reached ? "reached" : ""}">
      <span class="points-milestone-mark">${m.reached ? "✓" : ""}</span>
      <div><strong>${escapeHtml(m.label)}</strong><span>${Number(m.points)} points</span></div>
    </div>`).join("") : `<div class="empty">No milestones set.</div>`;

  // This week, most recent day first.
  const days = [...(summary.this_week?.days || [])].sort((a, b) => b.record_date.localeCompare(a.record_date));
  el.pointsWeek.innerHTML = days.length ? days.map((day) => `
    <div class="card-row">
      <strong>${dayLabel(day.record_date)} · ${day.points} point${day.points === 1 ? "" : "s"}</strong>
      <span>${money(day.verified_revenue_ngn)} confirmed</span>
    </div>`).join("") : `<div class="empty">No confirmed earnings yet this week.</div>`;
}

// Short friendly day label, e.g. "Mon 3 Nov".
function dayLabel(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-NG", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC"
  });
}

el.pointsDispute.addEventListener("click", () => {
  appMessage("To question a day's points, tell your supervisor for now. You'll be able to do it here soon.");
});

/* ---------- MY DISPATCH ---------- */

function renderDispatch() {
  const open = currentAssignments.filter((assignment) => assignment.batch_status !== "closed");
  const pendingStops = currentStops.filter((stop) => !["delivered", "failed"].includes(stop.status)).length;
  el.dispatchDockBadge.hidden = !pendingStops;
  el.dispatchDockBadge.textContent = pendingStops;
  const totals = currentAssignments.reduce((sum, item) => {
    sum.assigned += Number(item.assigned_count); sum.delivered += Number(item.delivered_count);
    sum.failed += Number(item.failed_count); return sum;
  }, { assigned: 0, delivered: 0, failed: 0 });
  el.dispatchSummary.textContent = currentAssignments.length
    ? `${totals.delivered} of ${totals.assigned} delivered · ${totals.failed} failed · ${Math.max(0, totals.assigned - totals.delivered - totals.failed)} left`
    : "";

  el.dispatchList.innerHTML = currentAssignments.length ? currentAssignments.map((assignment) => {
    const stops = currentStops
      .filter((stop) => stop.assignment_id === assignment.assignment_id)
      .sort((a, b) => a.sequence - b.sequence);
    const closed = assignment.batch_status === "closed";
    const nextStop = stops.find((stop) => !["delivered", "failed"].includes(stop.status));
    const progress = Number(assignment.assigned_count)
      ? Math.min(100, Math.round(Number(assignment.delivered_count) / Number(assignment.assigned_count) * 100)) : 0;
    return `
    <div class="card-row">
      <strong>${escapeHtml(assignment.customer_name)} · ${Number(assignment.delivered_count)}/${Number(assignment.assigned_count)} delivered</strong>
      <span>${Number(assignment.failed_count)} failed · ${money(assignment.earned_value_allocated_ngn)} earned of ${money(assignment.target_value_allocated_ngn)} target${closed ? " · batch closed" : ""}</span>
      <div class="progress-track" style="height:8px;border-radius:999px;background:#e6ede9;overflow:hidden"><span style="display:block;height:100%;width:${progress}%;background:linear-gradient(90deg,#157a5c,#2c9e6f)"></span></div>
      ${closed ? "" : assignment.status === "assigned"
        ? `<button type="button" class="start-route" data-start-route="${escapeHtml(assignment.assignment_id)}">🚀 START ROUTE</button>` : ""}
      ${stops.length ? stops.map((stop) => {
        const active = !closed && nextStop && stop.stop_id === nextStop.stop_id && assignment.status !== "assigned";
        return `
        <div class="stop-row status-${escapeHtml(stop.status)}">
          <div class="stop-head"><span class="stop-seq">${stop.sequence}</span>
            <div><strong>${escapeHtml(stop.customer_name)}</strong><span> · ${stop.parcel_count} parcel${stop.parcel_count === 1 ? "" : "s"} · ${escapeHtml(String(stop.status).replaceAll("_", " "))}${stop.failed_reason ? ` (${escapeHtml(String(stop.failed_reason).replaceAll("_", " "))})` : ""}</span>
            ${stop.address ? `<span>${escapeHtml(stop.address)}</span>` : ""}</div>
          </div>
          ${active ? `
          <div class="stop-actions">
            ${stop.address ? `<a class="secondary" target="_blank" rel="noopener" href="https://maps.google.com/?q=${encodeURIComponent(stop.address)}">🗺 Navigate</a>` : ""}
            ${stop.phone ? `<a class="secondary" href="tel:${escapeHtml(stop.phone)}">📞 Call</a>` : ""}
            ${stop.status !== "arrived" ? `<button type="button" data-stop-arrived="${escapeHtml(stop.stop_id)}">📍 Arrived</button>` : ""}
            <button type="button" data-stop-deliver="${escapeHtml(stop.stop_id)}">✅ Delivered</button>
            <button type="button" class="danger" data-stop-fail="${escapeHtml(stop.stop_id)}">✖ Failed</button>
          </div>` : ""}
        </div>`;
      }).join("") : closed ? "" : `
      <div class="count-steppers" data-assignment-steppers="${escapeHtml(assignment.assignment_id)}">
        <label>Delivered<input type="number" min="0" value="${Number(assignment.delivered_count)}" data-field="delivered_count" /></label>
        <label>Failed<input type="number" min="0" value="${Number(assignment.failed_count)}" data-field="failed_count" /></label>
        <button type="button" class="explain-button" data-save-progress="${escapeHtml(assignment.assignment_id)}">Save progress</button>
      </div>`}
    </div>`;
  }).join("") : `<div class="empty">No deliveries assigned for these dates. Your supervisor adds them.</div>`;
}

async function stopStatus(stopId, payload, message) {
  await api(opsBase, `/ops/v1/delivery-stops/${stopId}/status`, {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey("stop") },
    body: JSON.stringify(payload)
  });
  await load();
  appMessage(message);
}

/* signature pad */
const signature = { drawing: false, used: false };
function signatureContext() {
  const canvas = el.podSignature;
  const context = canvas.getContext("2d");
  context.lineWidth = 2.4; context.lineCap = "round"; context.strokeStyle = "#17231f";
  return context;
}
function signaturePoint(event) {
  const rect = el.podSignature.getBoundingClientRect();
  const source = event.touches ? event.touches[0] : event;
  return {
    x: (source.clientX - rect.left) * (el.podSignature.width / rect.width),
    y: (source.clientY - rect.top) * (el.podSignature.height / rect.height)
  };
}
for (const [start, move, end] of [["mousedown", "mousemove", "mouseup"], ["touchstart", "touchmove", "touchend"]]) {
  el.podSignature.addEventListener(start, (event) => {
    event.preventDefault();
    signature.drawing = true; signature.used = true;
    const point = signaturePoint(event);
    const context = signatureContext();
    context.beginPath(); context.moveTo(point.x, point.y);
  });
  el.podSignature.addEventListener(move, (event) => {
    if (!signature.drawing) return;
    event.preventDefault();
    const point = signaturePoint(event);
    const context = el.podSignature.getContext("2d");
    context.lineTo(point.x, point.y); context.stroke();
  });
  el.podSignature.addEventListener(end, () => { signature.drawing = false; });
}
function clearSignature() {
  el.podSignature.getContext("2d").clearRect(0, 0, el.podSignature.width, el.podSignature.height);
  signature.used = false;
}
el.podSignatureClear.addEventListener("click", clearSignature);

async function uploadSignature() {
  if (!signature.used) return [];
  const base64 = el.podSignature.toDataURL("image/png").split(",")[1];
  const gps = await currentPosition();
  const media = await api(opsBase, "/ops/v1/media", {
    method: "POST",
    headers: { "Idempotency-Key": idempotencyKey("pod-sig") },
    body: JSON.stringify({
      kind: "delivery_pod_signature", content_type: "image/png", content_base64: base64,
      captured_at: new Date().toISOString(), gps_lat: gps?.lat ?? null, gps_lng: gps?.lng ?? null
    })
  });
  return [media.media_id];
}

document.addEventListener("click", async (event) => {
  const startRoute = event.target.closest("[data-start-route]");
  if (startRoute) {
    try {
      await api(opsBase, `/ops/v1/delivery-assignments/${startRoute.dataset.startRoute}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": idempotencyKey("route") },
        body: JSON.stringify({ status: "out_for_delivery" })
      });
      await load();
      appMessage("Route started — safe riding. 🏍");
    } catch (error) { appMessage(error.message, true); }
    return;
  }
  const arrived = event.target.closest("[data-stop-arrived]");
  if (arrived) {
    try { await stopStatus(arrived.dataset.stopArrived, { status: "arrived" }, "Arrival recorded."); }
    catch (error) { appMessage(error.message, true); }
    return;
  }
  const deliver = event.target.closest("[data-stop-deliver]");
  if (deliver) {
    activeStopId = deliver.dataset.stopDeliver;
    const stop = currentStops.find((item) => item.stop_id === activeStopId);
    el.podContext.textContent = `${stop.customer_name} · ${stop.parcel_count} parcel${stop.parcel_count === 1 ? "" : "s"}. Photo and signature are optional, but they prove you delivered it.`;
    stagedPhotos.pod = null;
    const status = document.querySelector('[data-photo-status="pod"]');
    if (status) status.textContent = "";
    clearSignature();
    el.podDialog.showModal();
    return;
  }
  const fail = event.target.closest("[data-stop-fail]");
  if (fail) {
    activeStopId = fail.dataset.stopFail;
    const stop = currentStops.find((item) => item.stop_id === activeStopId);
    el.failContext.textContent = `${stop.customer_name} · ${stop.parcel_count} parcel${stop.parcel_count === 1 ? "" : "s"}.`;
    el.failNote.value = "";
    stagedPhotos.fail = null;
    el.failDialog.showModal();
    return;
  }
  const saveProgress = event.target.closest("[data-save-progress]");
  if (saveProgress) {
    const wrap = document.querySelector(`[data-assignment-steppers="${saveProgress.dataset.saveProgress}"]`);
    const payload = {};
    for (const input of wrap.querySelectorAll("input[data-field]")) payload[input.dataset.field] = Number(input.value || 0);
    try {
      await api(opsBase, `/ops/v1/delivery-assignments/${saveProgress.dataset.saveProgress}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": idempotencyKey("self-progress") },
        body: JSON.stringify({ ...payload, status: "out_for_delivery" })
      });
      await load();
      appMessage("Saved — your supervisor will confirm at the end of the day.");
    } catch (error) { appMessage(error.message, true); }
  }
});

el.podDialog.addEventListener("close", async () => {
  if (el.podDialog.returnValue !== "deliver" || !activeStopId) return;
  appMessage("Recording delivery...");
  try {
    const photoIds = await uploadStagedPhoto("pod", "delivery_pod_photo");
    const signatureIds = await uploadSignature();
    await stopStatus(activeStopId, { status: "delivered", media_ids: [...photoIds, ...signatureIds] }, "Delivered — proof attached. ✅");
  } catch (error) { appMessage(error.message, true); }
  activeStopId = null;
});

el.failDialog.addEventListener("close", async () => {
  if (el.failDialog.returnValue !== "fail" || !activeStopId) return;
  if (el.failReason.value === "other" && !el.failNote.value.trim()) {
    appMessage("Add a note when choosing Other.", true);
    return;
  }
  appMessage("Recording failed delivery...");
  try {
    const photoIds = await uploadStagedPhoto("fail", "delivery_fail_evidence");
    await stopStatus(activeStopId, {
      status: "failed", failed_reason: el.failReason.value,
      notes: el.failNote.value.trim() || null, media_ids: photoIds
    }, "Failure recorded — your supervisor can see the reason.");
  } catch (error) { appMessage(error.message, true); }
  activeStopId = null;
});

/* ---------- auth ---------- */

el.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  el.loginNotice.textContent = "Signing in...";
  el.loginNotice.classList.remove("error");
  try {
    const values = Object.fromEntries(new FormData(el.loginForm));
    values.phone_or_email = String(values.phone_or_email || "").replace(/[\s\-()]/g, "");
    values.pin = String(values.pin || "").trim();
    const session = await api(foundationBase, "/identity/v1/auth/login", {
      method: "POST", body: JSON.stringify(values)
    });
    token = session.access_token;
    refreshToken = session.refresh_token;
    localStorage.setItem(storageKey, token);
    try { localStorage.setItem(refreshKey, refreshToken); } catch { /* private mode */ }
    await load();
  } catch (error) {
    showLogin(error.message);
    el.loginNotice.classList.add("error");
  }
});
el.logoutButton.addEventListener("click", async () => {
  // Best-effort server-side revocation so the session can't be reused.
  try {
    await fetch(`${foundationBase}/identity/v1/auth/logout`, {
      method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
  } catch { /* offline — local clear still signs out this device */ }
  showLogin("Signed out.");
});
el.gateLogout?.addEventListener("click", () => showLogin("Signed out."));
el.dateFrom.addEventListener("change", () => load().catch((error) => appMessage(error.message, true)));
el.dateTo.addEventListener("change", () => load().catch((error) => appMessage(error.message, true)));

/* ---------- SOS (distress signal only — files no report) ---------- */

document.addEventListener("click", (event) => {
  const close = event.target.closest("[data-close-dialog]");
  if (close) document.getElementById(close.dataset.closeDialog).close();
});

let sosPoll = null;
function openSosDialog() {
  clearInterval(sosPoll);
  el.sosMessage.textContent = "This alerts your supervisor right now and shares your location.";
  el.sosSend.hidden = false;
  el.sosSend.disabled = false;
  el.sosSend.textContent = "🆘 Send SOS";
  el.sosCall.hidden = true;
  el.sosDialog.showModal();
}
el.sosButton.addEventListener("click", openSosDialog);
document.getElementById("sosFab").addEventListener("click", openSosDialog);
el.sosDialog.addEventListener("close", () => clearInterval(sosPoll));

el.sosSend.addEventListener("click", async () => {
  if (!currentOperator) return;
  el.sosSend.disabled = true;
  el.sosMessage.textContent = "Sending…";
  try {
    const gps = await currentPosition();
    const sos = await api(opsBase, "/ops/v1/sos", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("pwa-sos") },
      body: JSON.stringify({ operator_id: currentOperator.operator_id, gps_lat: gps?.lat ?? null, gps_lng: gps?.lng ?? null })
    });
    el.sosSend.hidden = true;
    const who = sos.supervisor_name || "your supervisor";
    // Never claim someone was reached when no phone took the alert.
    el.sosMessage.textContent = sos.devices_reached
      ? `Sent to ${who}'s phone. Waiting for an answer…`
      : `SOS sent, but it did not ring on ${who}'s phone. Call now.`;
    if (sos.supervisor_phone) {
      el.sosCall.href = `tel:${sos.supervisor_phone}`;
      el.sosCall.textContent = `📞 Call ${who}`;
      el.sosCall.hidden = false;
    }
    sosPoll = setInterval(async () => {
      const page = await api(opsBase, "/ops/v1/sos").catch(() => ({ data: [] }));
      if (page.data.find((item) => item.sos_id === sos.sos_id)?.acknowledged_at) {
        clearInterval(sosPoll);
        el.sosMessage.textContent = `✅ ${who} has seen your SOS. Help is on the way.`;
      }
    }, 8000);
    void load().catch(() => {});
  } catch (error) {
    el.sosMessage.textContent = `Not sent: ${error.message}`;
    el.sosSend.disabled = false;
    el.sosSend.textContent = "🆘 Try again";
  }
});

/* ---------- accident reports ---------- */

// datetime-local carries no timezone; the app always works in Lagos time.
const lagosNowLocal = () => new Date(Date.now() + 3600000).toISOString().slice(0, 16);

el.accidentButton.addEventListener("click", () => {
  el.accidentForm.reset();
  el.accidentForm.elements.occurred_at.value = lagosNowLocal();
  el.accidentForm.elements.occurred_at.max = lagosNowLocal();
  el.accidentNotice.textContent = "";
  stagedPhotos.accident = null;
  document.querySelector('[data-photo-status="accident"]').textContent = "";
  el.accidentDialog.showModal();
});

el.accidentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentOperator) return;
  const button = el.accidentForm.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(el.accidentForm));
  button.disabled = true;
  el.accidentNotice.textContent = "";
  try {
    const gps = await currentPosition();
    const mediaIds = await uploadStagedPhoto("accident", "incident_evidence");
    await api(opsBase, "/ops/v1/accidents", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("pwa-accident") },
      body: JSON.stringify({
        operator_id: currentOperator.operator_id,
        reporter_role: "operator",
        occurred_at: `${values.occurred_at}:00+01:00`,
        location_desc: values.location_desc,
        severity: values.severity,
        injuries: values.injuries,
        description: values.description,
        media_ids: mediaIds,
        gps_lat: gps?.lat ?? null,
        gps_lng: gps?.lng ?? null
      })
    });
    el.accidentDialog.close();
    appMessage("Accident report sent to your supervisor.");
    await load().catch(() => {});
  } catch (error) {
    // Keep the form open so nothing they typed is lost.
    el.accidentNotice.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

function renderAccidentReports() {
  const severity = { minor: "Small", moderate: "Medium", major: "Serious" };
  const outcome = {
    at_fault: ["Your fault", "red"],
    not_at_fault: ["Not your fault", "green"],
    undetermined: ["Fault unclear — not counted", "green"]
  };
  el.accidentReports.innerHTML = currentAccidents.slice(0, 5).map((accident) => {
    const [label, tone] = outcome[accident.effective_fault]
      || [accident.review_status === "under_review" ? "Being reviewed" : "Waiting for your supervisor", "amber"];
    const reason = accident.final_fault ? accident.override_reason : accident.fault_reason;
    return `
      <div class="card-row accident-row">
        <strong>${dayLabel(lagosDay(accident.occurred_at))} · ${severity[accident.severity] || ""} accident</strong>
        <span class="accident-outcome ${tone}">${label}${accident.final_fault ? " (manager's decision)" : ""}</span>
        ${reason ? `<span>${escapeHtml(reason)}</span>` : ""}
      </div>`;
  }).join("");
}

/* ---------- problems (incidents, with optional photo) ---------- */

function openSupportDialog() {
  el.incidentNote.value = "";
  stagedPhotos.incident = null;
  const statusEl = document.querySelector('[data-photo-status="incident"]');
  if (statusEl) statusEl.textContent = "";
  el.supportDialog.showModal();
}
el.supportButton.addEventListener("click", openSupportDialog);

el.supportDialog.addEventListener("close", async () => {
  const incidentType = el.supportDialog.returnValue;
  if (!incidentType || incidentType === "cancel" || !currentOperator) return;
  appMessage("Sending your report...");
  try {
    const gps = await currentPosition();
    const mediaIds = await uploadStagedPhoto("incident", "incident_evidence");
    await api(opsBase, "/ops/v1/incidents", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("pwa-incident") },
      body: JSON.stringify({
        operator_id: currentOperator.operator_id,
        incident_type: incidentType,
        description: el.incidentNote.value.trim() || null,
        media_ids: mediaIds,
        gps_lat: gps?.lat ?? null,
        gps_lng: gps?.lng ?? null
      })
    });
    await load();
    appMessage(mediaIds.length ? "Your supervisor has been notified — photo attached." : "Your supervisor has been notified.");
  } catch (error) {
    appMessage(error.message, true);
  }
});

/* ---------- explain (deviation reasons) ---------- */

let explainingAlertId = null;
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-explain-alert]");
  if (!button) return;
  explainingAlertId = button.dataset.explainAlert;
  const alert = currentAlerts.find((item) => item.alert_id === explainingAlertId);
  el.explainContext.textContent = `This is about: “${alertTitle(alert.alert_type)}”. Tell your supervisor what happened.`;
  el.explainNote.value = "";
  el.explainDialog.showModal();
});

el.explainDialog.addEventListener("close", async () => {
  if (el.explainDialog.returnValue !== "send" || !explainingAlertId) return;
  appMessage("Sending your explanation...");
  try {
    await api(opsBase, `/ops/v1/alerts/${explainingAlertId}/deviation-reason`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("pwa-deviation") },
      body: JSON.stringify({
        reason_code: el.explainReason.value,
        note: el.explainNote.value.trim() || null
      })
    });
    explainingAlertId = null;
    await load();
    appMessage("Explanation sent to your supervisor.");
  } catch (error) {
    appMessage(error.message, true);
  }
});

/* ---------- maintenance (with optional photo) ---------- */

el.maintenanceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentOperator?.vehicle_id) return appMessage("No vehicle is assigned to your account.", true);
  const values = Object.fromEntries(new FormData(el.maintenanceForm));
  appMessage("Reporting the issue...");
  try {
    const mediaIds = await uploadStagedPhoto("maintenance", "maintenance_evidence");
    await api(opsBase, "/ops/v1/maintenance-reports", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("pwa-maintenance") },
      body: JSON.stringify({
        vehicle_id: currentOperator.vehicle_id,
        operator_id: currentOperator.operator_id,
        category: values.category,
        description: values.description || null,
        media_ids: mediaIds
      })
    });
    el.maintenanceForm.reset();
    appMessage(mediaIds.length ? "Maintenance issue sent — photo attached." : "Maintenance issue sent to your supervisor.");
  } catch (error) {
    appMessage(error.message, true);
  }
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("./service-worker.js").catch(() => {});

/* ---------- SOS push opt-in (so your supervisor's "on my way" reaches you) ---------- */
let sosPushWired = false;
function setupSosPush() {
  const control = document.getElementById("sosPushControl");
  const button = document.getElementById("sosPushBtn");
  const status = document.getElementById("sosPushStatus");
  const push = window.flexiPush;
  if (!control || !button || !push) return;
  control.hidden = false;

  async function paint() {
    if (!push.supported()) {
      button.hidden = true;
      status.textContent = "To get alerts on iPhone, add this app to your Home Screen first.";
      return;
    }
    if (push.permission() === "denied") {
      button.hidden = true;
      status.textContent = "Alerts are blocked. Turn them on for this app in your phone settings.";
      return;
    }
    const on = await push.isSubscribed();
    button.hidden = false;
    button.textContent = on ? "Turn off alerts" : "Turn on alerts";
    button.dataset.on = on ? "1" : "";
    status.textContent = on ? "On — we'll tell you when your supervisor is on the way." : "";
  }

  if (!sosPushWired) {
    sosPushWired = true;
    button.addEventListener("click", async () => {
      button.disabled = true;
      const wasOn = button.dataset.on === "1";
      try {
        if (wasOn) await push.disable(opsBase, token);
        else await push.enable(opsBase, token);
      } catch (error) {
        status.textContent = error.message || "Could not change alerts.";
      } finally {
        button.disabled = false;
        await paint();
      }
    });
  }
  void paint();
}

load().catch((error) => showLogin(error.message));
