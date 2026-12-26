const state = {
  people: [],
  operators: [],
  alerts: [],
  teamBoard: [],
  pacing: [],
  topAwards: [],
  modeDeviations: [],
  dailyPerformance: [],
  fuelIssues: [],
  hospitals: null,
  mileageReconciliations: [],
  incidents: [],
  accidents: [],
  accidentConfig: null,
  sos: [],
  inspections: [],
  compliance: null,
  maintenance: [],
  vehicles: [],
  closeouts: [],
  deliveryBatches: [],
  deliveryAssignments: [],
  deliveryExceptions: [],
  deliveryCustomers: [],
  revenueSources: [],
  deliveryStops: [],
  deliverySummary: null,
  checkins: [],
  onDemandToConfirm: [],
  vehiclePositions: { positions: [], no_feed: [] },
  integrationStatus: [],
  operatingDate: null,
  dateFrom: null,
  dateTo: null
};

const el = Object.fromEntries([
  "notice", "connectionText", "teamBoard", "boardUpdated", "performanceList",
  "dateFrom", "dateTo", "actionDialog", "dialogTitle", "dialogContext",
  "dialogNotes", "confirmActionButton", "fuelIssueForm", "mileageList", "fuelIssueList",
  "fuelReceiptDialog", "fuelReceiptContext", "fuelReceiptExisting", "fuelReceiptFile",
  "fuelReceiptPpu", "fuelReceiptTotal", "fuelReceiptResult", "fuelReceiptSave",
  "sosList", "accidentList", "accidentLabel", "accidentForm", "accidentDialog", "accidentFileDialog", "accidentFileNotice",
  "accidentReviewForm", "accidentFacts", "accidentImpact", "accidentReviewNotice",
  "incidentList", "inspectionForm", "inspectionList", "inspectionComplianceLabel",
  "maintenanceForm", "maintenanceList", "alertList", "alertFilter",
  "topActions", "conditionGrid", "carRevenueChip", "bikeRevenueChip",
  "deliveryList", "deliveryBatchForm", "deliverySummaryLabel", "deliveryFeeds", "onDemandConfirm",
  "teamCountChip", "closeoutList", "alertDockBadge", "scopeLabel",
  "operatorDialog", "operatorDialogTitle", "operatorDialogBody",
  "pinDialog", "pinDialogTitle", "pinValue", "pinCopyButton",
  "boardListToggle", "boardMapToggle", "boardPaceToggle", "boardMapView",
  "boardPaceView", "paceBoard", "vehicleMap", "boardListExtras",
  "mapStatus", "mapPositionList", "mapNoFeed", "trackerSources", "controlDialog",
  "hospitalToggle", "hospitalTypeFilter", "hospitalMapStatus",
  "controlDialogTitle", "controlDialogContext", "controlReason",
  "controlOverrideField", "controlOverride", "confirmControlButton",
  "kpiStrip", "driverTable", "vehicleTable", "exportDriversCsv",
  "exportVehiclesCsv", "incidentForm", "weeklySummary", "exportWeeklyCsv",
  "dialogCostField", "dialogCost", "checkinApprovals", "importCustomer",
  "attendanceRows", "attendanceSummary",
  "importDate", "importFile", "importRun", "importResult",
  "mapperCustomer", "mapperFrom", "mapperTo", "mapperLoad", "mapperResult",
  "pointsRiderSelect", "pointsLedger", "topPerformerCard"
].map((id) => [id, document.getElementById(id)]));

const query = new URLSearchParams(location.search);
const opsApiBase = query.get("opsApiBase") || window.flexiServiceBase("ops", 4030);
const foundationApiBase = query.get("foundationApiBase") || window.flexiServiceBase("foundation", 4010);
const token = window.flexiServiceToken();
let actorPersonId = query.get("actorPersonId") || "person_founder_wole";
let openOperatorId = null;
let closeoutDetailOpen = false;
// Current date in Lagos (WAT). A function, not a load-time constant, so a tab
// left open across midnight still reads the real "today" on every use.
const lagosToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit"
}).format(new Date());
const lagosHourNow = () => Number(new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos", hour: "2-digit", hourCycle: "h23"
}).format(new Date()));
// The evening closeout window, as set on the server (18:00–04:00 by default).
const closeoutWindow = () => ({
  start: Number(state.fleetPolicy?.closeout_window_start_hour ?? 18),
  end: Number(state.fleetPolicy?.closeout_window_end_hour ?? 4)
});
// After midnight, until the window shuts, the day being closed is the one that just ended.
function closeoutDay() {
  const { start, end } = closeoutWindow();
  const today = lagosToday();
  if (start <= end || lagosHourNow() >= end) return today;
  return new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}
// First day of the current month in Lagos (used by the "This month" preset).
const lagosMonthStart = () => `${lagosToday().slice(0, 7)}-01`;
// The date n days before today (Lagos), by pure UTC date math so the browser's
// own timezone can't shift it.
const lagosDaysAgo = (n) => {
  const [y, m, d] = lagosToday().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - n);
  return dt.toISOString().slice(0, 10);
};
// Open on the LAST 7 DAYS (today included): a supervisor signing in sees their
// amoeba's recent activity/revenue — proof the system is live — rather than a
// near-empty single day. The range presets (esp. "Today") make switching obvious.
el.dateFrom.value = lagosDaysAgo(6);
el.dateTo.value = lagosToday();

// Light up whichever preset matches the current range (or none), so the active
// window is clear and "Today" is visibly one click away.
function markActiveQuickRange() {
  const from = el.dateFrom.value, to = el.dateTo.value, today = lagosToday();
  let active = "";
  if (to === today) {
    if (from === today) active = "today";
    else if (from === lagosDaysAgo(6)) active = "7d";
    else if (from === lagosMonthStart()) active = "month";
  }
  document.querySelectorAll("[data-quick-range]").forEach((b) => {
    const on = b.dataset.quickRange === active;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

/* ---------- helpers ---------- */

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setNotice(message, error = false) {
  el.notice.textContent = message;
  el.notice.classList.toggle("error", error);
}
// Inline message on one closeout card. A closeout being blocked by policy (wrong
// hour, missing note) or rejected by the API is a business outcome, NOT a
// connection failure — so it shows here on the card and never flips the
// connection indicator or writes to the cockpit notice.
function closeoutMessage(amoebaId, text) {
  const node = document.querySelector(`[data-closeout-msg="${CSS.escape(amoebaId)}"]`);
  if (node) { node.textContent = text || ""; node.hidden = !text; }
}

// Show a freshly-issued PIN once. It is never retrievable again.
function revealPin(title, pin) {
  el.pinDialogTitle.textContent = title;
  el.pinValue.textContent = pin;
  el.pinDialog.showModal();
}
el.pinCopyButton?.addEventListener("click", () => {
  navigator.clipboard?.writeText(el.pinValue.textContent).then(() => setNotice("PIN copied.")).catch(() => {});
});

function setConnection(status, text) {
  const root = document.querySelector(".connection-status");
  root.classList.remove("connected", "error");
  if (status) root.classList.add(status);
  el.connectionText.textContent = text;
}

function key(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function request(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.error?.message || `Request failed: ${response.status}`);
  return body;
}

const ops = (path, options) => request(opsApiBase, path, options);
const foundation = (path) => request(foundationApiBase, path);
const personName = (id) => state.people.find((person) => person.person_id === id)?.display_name || id;
const personPhone = (id) => state.people.find((person) => person.person_id === id)?.phone || null;
const money = (value) => `₦${Number(value || 0).toLocaleString()}`;
const timeOf = (value) => new Date(value).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" });

/* ---------- camera photo evidence ---------- */

// Captured photos staged per form until submit. The input uses
// capture="environment" so phones open the camera directly (not the
// gallery); captured_at is stamped at capture time and the server can
// enforce a freshness window via MEDIA_STRICT_CAPTURE.
const stagedPhotos = { inspection: null, maintenance: null, dexception: null, sincident: null, saccident: null };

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
  const media = await ops("/ops/v1/media", {
    method: "POST",
    headers: { "Idempotency-Key": key("media") },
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

async function openEvidence(mediaId) {
  try {
    const response = await fetch(`${opsApiBase}/ops/v1/media/${mediaId}/content`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!response.ok) throw new Error("Could not load the photo.");
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    window.open(objectUrl, "_blank");
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (error) { showError(error); }
}

function evidenceChips(mediaIds) {
  const ids = Array.isArray(mediaIds) ? mediaIds : [];
  return ids.map((id, index) =>
    `<button type="button" class="evidence-chip" data-open-evidence="${escapeHtml(id)}">📷 Photo ${ids.length > 1 ? index + 1 : ""}</button>`
  ).join("");
}

/* ---------- tab navigation ---------- */

const TABS = ["cockpit", "board", "alerts", "deliveries", "fuel", "field", "attendance", "closeout"];
function activateTab(name) {
  const tab = TABS.includes(name) ? name : "cockpit";
  document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.toggle("active", panel.dataset.tab === tab));
  document.querySelectorAll("[data-tab-link]").forEach((link) => link.classList.toggle("active", link.dataset.tabLink === tab));
  window.scrollTo({ top: 0 });
}
window.addEventListener("hashchange", () => activateTab(location.hash.slice(1)));
activateTab(location.hash.slice(1));

/* ---------- derived team analysis ---------- */

function vehicleIssueIds() {
  const overdue = new Set((state.compliance?.vehicles || [])
    .filter((vehicle) => vehicle.inspection_status !== "current")
    .map((vehicle) => vehicle.vehicle_id));
  const inRepair = new Set(state.maintenance
    .filter((report) => report.status !== "resolved")
    .map((report) => report.vehicle_id));
  return { overdue, inRepair };
}

function analyseTeam() {
  const issues = vehicleIssueIds();
  const fuelConfirmed = new Set(state.fuelIssues.map((issue) => issue.operator_id));
  // Real mileage exceptions as the backend actually labels them: the fuel-economy
  // variance and the tracker-vs-official variance each resolve to "exception".
  const mileageExceptions = state.mileageReconciliations.filter((row) =>
    row.official_distance_status === "exception" || row.tracker_variance_status === "exception");
  const exceptionOperatorIds = new Set(mileageExceptions.map((row) => row.operator_id));

  const rows = state.teamBoard.map((item) => {
    const operator = state.operators.find((candidate) => candidate.operator_id === item.operator_id);
    const alerts = state.alerts.filter((alert) => alert.operator_id === item.operator_id && alert.resolution_status !== "resolved");
    const openIncidents = state.incidents.filter((incident) => incident.operator_id === item.operator_id && incident.status !== "resolved");
    const vehicleIssue = operator?.vehicle_id && (issues.overdue.has(operator.vehicle_id) || issues.inRepair.has(operator.vehicle_id));
    const fuelRisk = exceptionOperatorIds.has(item.operator_id)
      || (operator?.vehicle_id && !fuelConfirmed.has(item.operator_id) && state.dateTo === lagosToday());
    const offlineAfterOnline = item.current_status === "offline" && Number(item.hours_online) > 0;
    return { ...item, operator, alerts, openIncidents, vehicleIssue, fuelRisk, offlineAfterOnline };
  });

  const onDeliveryIds = new Set(state.deliveryAssignments
    .filter((assignment) => assignment.batch_status !== "closed" && assignment.status !== "completed")
    .map((assignment) => assignment.operator_id));
  const groups = [
    { id: "on_delivery", label: "On delivery", tone: "green", rows: rows.filter((row) => onDeliveryIds.has(row.operator_id)) },
    { id: "not_seen", label: "Not seen today", tone: "red", rows: rows.filter((row) => row.current_status === "not_seen_today" && !onDeliveryIds.has(row.operator_id)) },
    { id: "offline_after_online", label: "Offline after coming online", tone: "red", rows: rows.filter((row) => row.offlineAfterOnline) },
    { id: "open_alert", label: "Open alert", tone: "red", rows: rows.filter((row) => row.alerts.length || row.openIncidents.length) },
    { id: "behind", label: "Behind pace", tone: "yellow", rows: rows.filter((row) => ["behind", "at_risk"].includes(row.pace_status) && row.current_status !== "not_seen_today") },
    { id: "fuel_risk", label: "Fuel or mileage risk", tone: "yellow", rows: rows.filter((row) => row.fuelRisk) },
    { id: "vehicle_issue", label: "Vehicle issue", tone: "yellow", rows: rows.filter((row) => row.vehicleIssue) },
    { id: "on_track", label: "Online and on track", tone: "green", rows: rows.filter((row) => !["not_seen_today", "offline"].includes(row.current_status) && !["behind", "at_risk"].includes(row.pace_status) && !row.alerts.length) }
  ];
  
  return { rows, groups, mileageExceptions, fuelConfirmed, issues };
}

/* ---------- comparison metrics (supervisor review round) ---------- */

function rangeDayList() {
  const days = [];
  const cursor = new Date(`${state.dateFrom}T00:00:00`);
  const end = new Date(`${state.dateTo}T00:00:00`);
  while (cursor <= end && days.length < 92) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function ageDays(value) {
  if (!value) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 86400000));
}

const round1 = (value) => Math.round(value * 10) / 10;

// One consolidated row per driver: money in, distance, fuel (litres and ₦),
// Incidents counted and costed for contribution are scoped to the selected
// range by occurred_at — the day the incident happened — so they line up with
// the range-scoped fuel and maintenance figures rather than a lifetime total.
// Accidents are their own record now, but they still count and cost the same here.
function incidentsInRange() {
  const accidents = state.accidents.map((accident) => ({
    operator_id: accident.operator_id,
    occurred_at: accident.occurred_at,
    cost_implication_ngn: accident.vehicle_damage_cost_ngn
  }));
  return [...state.incidents, ...accidents].filter((incident) => {
    const day = String(incident.occurred_at).slice(0, 10);
    return day >= state.dateFrom && day <= state.dateTo;
  });
}

// attendance and incidents — the flat view the supervisors asked for.
function driverMetrics(analysis) {
  const rangeIncidents = incidentsInRange();
  return analysis.rows.map((row) => {
    const recon = state.mileageReconciliations.filter((record) => record.operator_id === row.operator_id);
    // Tracker distance is the truthful road KM (includes off-app
    // movement); platform distance is the fallback where no tracker
    // reports. ₦/KM and fuel ratios build on this figure.
    const km = recon.reduce((sum, record) =>
      sum + Number(record.tracker_distance_km ?? record.official_distance_km ?? 0), 0);
    const litres = recon.reduce((sum, record) =>
      sum + (record.fuel_unit === "litres" ? Number(record.fuel_quantity || 0) : 0), 0);
    const fuelCost = recon.reduce((sum, record) => sum + Number(record.fuel_cost_ngn || 0), 0);
    // fuelCost is the mileage-derived estimate; ₦/km stays honest by using the
    // actual dispensed spend over distance, not the (degenerate) estimate/km.
    const actualFuelCost = recon.reduce((sum, record) => sum + Number(record.actual_fuel_cost_ngn || 0), 0);
    const target = Number(row.range_revenue_target_ngn ?? row.daily_revenue_target_ngn ?? 0);
    const earnings = Number(row.net_earnings_ngn || 0);
    const trips = Number(row.trips_total || 0);
    const operatorIncidents = rangeIncidents.filter((incident) => incident.operator_id === row.operator_id);
    const incidents = operatorIncidents.length;
    const incidentCost = operatorIncidents.reduce((sum, incident) => sum + Number(incident.cost_implication_ngn || 0), 0);
    return {
      operator_id: row.operator_id,
      name: personName(row.person_id),
      plate: row.vehicle_plate || "",
      target,
      earnings,
      variance: Math.round((earnings - target) * 100) / 100,
      targetPct: target ? Math.round(earnings / target * 100) : 0,
      trips,
      km: round1(km),
      kmPerTrip: trips && km ? round1(km / trips) : 0,
      earningsPerKm: km ? Math.round(earnings / km) : 0,
      fuelCost: Math.round(fuelCost),
      fuelCostPerKm: km && actualFuelCost ? Math.round(actualFuelCost / km * 100) / 100 : 0,
      kmPerLitre: litres && km ? round1(km / litres) : 0,
      attendance: String(row.current_status).replaceAll("_", " "),
      incidents,
      incidentCost: Math.round(incidentCost),
      pace: String(row.pace_status || "—").replaceAll("_", " ")
    };
  });
}

// One row per vehicle: who has it, what it earned, and where it stood
// idle. Hour-level downtime is a deliberate placeholder until tracker
// telemetry exists (owner-directed, 30 Aug 2026).
function vehicleMetrics(analysis) {
  const days = rangeDayList();
  const tripsByOperatorDay = new Map();
  for (const record of state.dailyPerformance) {
    const dayKey = `${record.operator_id}|${String(record.record_date).slice(0, 10)}`;
    tripsByOperatorDay.set(dayKey, (tripsByOperatorDay.get(dayKey) || 0) + Number(record.trips_total || 0));
  }
  return state.vehicles.map((vehicle) => {
    const operator = state.operators.find((candidate) => candidate.vehicle_id === vehicle.vehicle_id);
    const row = operator ? analysis.rows.find((item) => item.operator_id === operator.operator_id) : null;
    const metrics = row ? driverMetrics({ rows: [row] })[0] : null;
    const idleDays = operator
      ? days.filter((day) => !(tripsByOperatorDay.get(`${operator.operator_id}|${day}`) > 0)).length
      : days.length;
    const openReports = state.maintenance.filter((report) => report.vehicle_id === vehicle.vehicle_id && report.status !== "resolved");
    const maintenanceCost = state.maintenance
      .filter((report) => report.vehicle_id === vehicle.vehicle_id
        && String(report.created_at).slice(0, 10) >= state.dateFrom
        && String(report.created_at).slice(0, 10) <= state.dateTo)
      .reduce((sum, report) => sum + Number(report.cost_ngn || 0), 0);
    const status = openReports.length ? "in maintenance" : operator ? "assigned" : "unassigned";
    return {
      vehicle_id: vehicle.vehicle_id,
      plate: vehicle.plate,
      type: vehicle.vehicle_type,
      driver: operator ? personName(operator.person_id) : "—",
      status,
      earnings: metrics?.earnings || 0,
      trips: metrics?.trips || 0,
      km: metrics?.km || 0,
      fuelCost: metrics?.fuelCost || 0,
      idleDays,
      maintenanceCost: Math.round(maintenanceCost),
      maintenanceState: openReports.length ? String(openReports[0].status).replaceAll("_", " ") : "clear"
    };
  });
}

const tableSort = {
  driver: { key: "earnings", dir: -1 },
  vehicle: { key: "earnings", dir: -1 }
};

function sortedBy(rows, sort) {
  return rows.slice().sort((a, b) => {
    const left = a[sort.key];
    const right = b[sort.key];
    if (typeof left === "string" || typeof right === "string") {
      return String(left).localeCompare(String(right)) * sort.dir;
    }
    return (Number(left) - Number(right)) * sort.dir;
  });
}

function comparisonTable(tableEl, tableName, columns, rows) {
  const sort = tableSort[tableName];
  const sorted = sortedBy(rows, sort);
  tableEl.innerHTML = `
    <thead><tr>${columns.map((column) => `
      <th data-table="${tableName}" data-sort-key="${column.key || ""}" class="${column.key === sort.key ? "sorted" : ""}${column.numeric ? " numeric" : ""}">
        ${escapeHtml(column.label)}${column.key === sort.key ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
      </th>`).join("")}</tr></thead>
    <tbody>${sorted.map((row) => `<tr>${columns.map((column) => `
      <td class="${column.numeric ? "numeric" : ""}">${column.render ? column.render(row) : escapeHtml(row[column.key])}</td>`).join("")}</tr>`).join("")}
    </tbody>`;
  return sorted;
}

function downloadCsv(filename, columns, rows) {
  const csvEscape = (value) => {
    const text = String(value ?? "");
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [
    columns.map((column) => csvEscape(column.label)).join(","),
    ...rows.map((row) => columns.map((column) => csvEscape(column.csv ? column.csv(row) : row[column.key])).join(","))
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const DRIVER_COLUMNS = [
  { key: "name", label: "Driver" },
  { key: "plate", label: "Vehicle" },
  { key: "target", label: "Target ₦", numeric: true, render: (row) => money(row.target) },
  { key: "earnings", label: "Earnings ₦", numeric: true, render: (row) => money(row.earnings) },
  { key: "variance", label: "Variance ₦", numeric: true, render: (row) => `<span class="${row.variance < 0 ? "neg" : "pos"}">${money(row.variance)}</span>` },
  { key: "targetPct", label: "Target %", numeric: true, render: (row) => `${row.targetPct}%` },
  { key: "trips", label: "Trips", numeric: true },
  { key: "km", label: "KM", numeric: true },
  { key: "kmPerTrip", label: "KM/trip", numeric: true },
  { key: "earningsPerKm", label: "₦/KM", numeric: true },
  { key: "fuelCost", label: "Fuel ₦ (est.)", numeric: true, render: (row) => row.fuelCost ? money(row.fuelCost) : "—" },
  { key: "fuelCostPerKm", label: "Fuel ₦/KM (actual)", numeric: true, render: (row) => row.fuelCostPerKm || "—" },
  { key: "kmPerLitre", label: "KM/L", numeric: true, render: (row) => row.kmPerLitre || "—" },
  { key: "attendance", label: "Attendance" },
  { key: "incidents", label: "Incidents", numeric: true },
  { key: "incidentCost", label: "Incident ₦", numeric: true, render: (row) => row.incidentCost ? money(row.incidentCost) : "—" },
  { key: "pace", label: "Status" }
];

const VEHICLE_COLUMNS = [
  { key: "plate", label: "Vehicle" },
  { key: "type", label: "Type" },
  { key: "driver", label: "Driver" },
  { key: "status", label: "Status" },
  { key: "earnings", label: "Earnings ₦", numeric: true, render: (row) => money(row.earnings) },
  { key: "trips", label: "Trips", numeric: true },
  { key: "km", label: "KM", numeric: true },
  { key: "fuelCost", label: "Fuel ₦ (est.)", numeric: true, render: (row) => row.fuelCost ? money(row.fuelCost) : "—" },
  { key: "idleDays", label: "Idle days", numeric: true },
  { key: "downtime", label: "Downtime hrs", render: () => `<span class="subtle">— awaiting tracker telemetry</span>`, csv: () => "awaiting telemetry" },
  { key: "maintenanceState", label: "Maintenance" },
  { key: "maintenanceCost", label: "Maint. ₦", numeric: true, render: (row) => row.maintenanceCost ? money(row.maintenanceCost) : "—" }
];

// Per-team money-in/money-out rollup for the selected range; the This
// week chip turns this into the weekly report. Contribution = earnings −
// fuel − maintenance − incident cost (full opex stays in the manager console).
function teamSummaries(analysis) {
  const drivers = driverMetrics(analysis);
  const amoebaIds = [...new Set(state.operators.map((operator) => operator.amoeba_id))];
  return amoebaIds.map((amoebaId) => {
    const operatorIds = new Set(state.operators.filter((operator) => operator.amoeba_id === amoebaId).map((operator) => operator.operator_id));
    const teamDrivers = drivers.filter((driver) => operatorIds.has(driver.operator_id));
    const earnings = teamDrivers.reduce((sum, driver) => sum + driver.earnings, 0);
    const target = teamDrivers.reduce((sum, driver) => sum + driver.target, 0);
    const fuelCost = teamDrivers.reduce((sum, driver) => sum + driver.fuelCost, 0);
    const teamVehicleIds = new Set(state.operators.filter((operator) => operatorIds.has(operator.operator_id)).map((operator) => operator.vehicle_id).filter(Boolean));
    const maintenanceCost = state.maintenance
      .filter((report) => teamVehicleIds.has(report.vehicle_id)
        && String(report.created_at).slice(0, 10) >= state.dateFrom
        && String(report.created_at).slice(0, 10) <= state.dateTo)
      .reduce((sum, report) => sum + Number(report.cost_ngn || 0), 0);
    const teamIncidents = incidentsInRange().filter((incident) => operatorIds.has(incident.operator_id));
    const incidents = teamIncidents.length;
    const incidentCost = teamIncidents.reduce((sum, incident) => sum + Number(incident.cost_implication_ngn || 0), 0);
    const absent = analysis.rows.filter((row) => operatorIds.has(row.operator_id) && row.current_status === "not_seen_today").length;
    const exceptions = analysis.mileageExceptions.filter((record) => operatorIds.has(record.operator_id)).length
      + state.deliveryExceptions.filter((exception) => exception.amoeba_id === amoebaId && exception.status === "open").length;
    return {
      team: amoebaId.replace("amoeba_", "").replace(/^\w/, (char) => char.toUpperCase()),
      drivers: teamDrivers.length,
      earnings: Math.round(earnings),
      target: Math.round(target),
      targetPct: target ? Math.round(earnings / target * 100) : 0,
      trips: teamDrivers.reduce((sum, driver) => sum + driver.trips, 0),
      km: round1(teamDrivers.reduce((sum, driver) => sum + driver.km, 0)),
      fuelCost: Math.round(fuelCost),
      maintenanceCost: Math.round(maintenanceCost),
      incidentCost: Math.round(incidentCost),
      contribution: Math.round(earnings - fuelCost - maintenanceCost - incidentCost),
      absent,
      incidents,
      exceptions
    };
  });
}

// A checklist line is CRITICAL (true blocker, red) when it hides risk that
// must not be waved through — escalated/high-tier alerts and open
// high-severity incidents. Everything else is a warning (amber): submit
// records it as an exception, visible to the manager, but the day can end.
function closeoutChecklist(analysis) {
  const openAlerts = state.alerts.filter((alert) => ["open", "escalated"].includes(alert.resolution_status));
  const criticalAlerts = openAlerts.filter((alert) => alert.resolution_status === "escalated" || Number(alert.tier) >= 2);
  const openIncidents = state.incidents.filter((incident) => incident.status !== "resolved");
  const criticalIncidents = openIncidents.filter((incident) => incident.severity === "high");
  const overdueInspections = (state.compliance?.vehicles || []).filter((vehicle) => vehicle.inspection_status !== "current");
  const openMaintenance = state.maintenance.filter((report) => report.status !== "resolved");
  const unconfirmedFuel = state.operators.filter((operator) =>
    operator.vehicle_id && !analysis.fuelConfirmed.has(operator.operator_id));
  const openDeliveryExceptions = state.deliveryExceptions.filter((exception) => exception.status === "open").length;
  const unclosedBatches = state.deliveryBatches.filter((batch) => batch.status !== "closed").length;
  return [
    { id: "alerts", label: "Unresolved alerts", count: openAlerts.length, criticalCount: criticalAlerts.length, tab: "alerts" },
    { id: "deliveries", label: "Delivery exceptions / open batches", count: openDeliveryExceptions + unclosedBatches, criticalCount: 0, tab: "deliveries" },
    { id: "sos", label: "Unanswered SOS", count: unansweredSos().length, criticalCount: unansweredSos().length, tab: "field" },
    { id: "accidents", label: "Accidents waiting for your fault decision", count: undecidedAccidents().length, criticalCount: 0, tab: "field" },
    { id: "incidents", label: "Open incidents", count: openIncidents.length, criticalCount: criticalIncidents.length, tab: "field" },
    { id: "inspections", label: "Overdue inspections", count: overdueInspections.length, criticalCount: 0, tab: "field" },
    { id: "fuel", label: "Fuel / charge not confirmed", count: unconfirmedFuel.length, criticalCount: 0, tab: "fuel" },
    { id: "mileage", label: "Mileage exceptions", count: analysis.mileageExceptions.length, criticalCount: 0, tab: "fuel" },
    { id: "maintenance", label: "Maintenance blockers", count: openMaintenance.length, criticalCount: 0, tab: "field" }
  ];
}

const unansweredSos = () => state.sos.filter((item) => !item.acknowledged_at);
const undecidedAccidents = () => state.accidents.filter((item) => !item.effective_fault);

function topActionCandidates(analysis) {
  const actions = [];
  for (const sos of unansweredSos()) {
    actions.push({
      weight: 1000,
      tone: "red",
      label: `🆘 SOS — ${personName(sos.person_id)} needs help now`,
      button: `<button type="button" data-answer-sos="${escapeHtml(sos.sos_id)}">Answer</button>`
    });
  }
  const waiting = undecidedAccidents();
  if (waiting.length) {
    actions.push({
      weight: waiting.some((item) => item.severity === "major" || item.injuries !== "none") ? 900 : 95,
      tone: waiting.some((item) => item.severity === "major" || item.injuries !== "none") ? "red" : "yellow",
      label: `${waiting.length} accident${waiting.length === 1 ? "" : "s"} waiting for your fault decision`,
      button: `<button type="button" data-goto-tab="field">Review</button>`
    });
  }
  for (const alert of state.alerts.filter((item) => item.resolution_status === "open").sort((a, b) => b.tier - a.tier).slice(0, 3)) {
    actions.push({
      weight: 100 + Number(alert.tier) * 10,
      tone: "red",
      label: `Acknowledge ${String(alert.alert_type).replaceAll("_", " ")} — ${personName(alert.person_id)}`,
      button: `<button type="button" data-alert-action="acknowledge" data-alert-id="${escapeHtml(alert.alert_id)}">Acknowledge</button>`
    });
  }
  for (const incident of state.incidents.filter((item) => item.status === "open").slice(0, 2)) {
    actions.push({
      weight: incident.severity === "high" ? 140 : 90,
      tone: "red",
      label: `Respond to ${String(incident.incident_type).replaceAll("_", " ")} — ${personName(incident.person_id)}`,
      button: `<button type="button" data-incident-action="acknowledge" data-incident-id="${escapeHtml(incident.incident_id)}">Acknowledge</button>`
    });
  }
  const pendingDeviations = state.alerts.filter((alert) => alert.deviation_reason_code && alert.deviation_review_status === "pending");
  if (pendingDeviations.length) {
    actions.push({
      weight: 70,
      tone: "yellow",
      label: `${pendingDeviations.length} operator explanation${pendingDeviations.length === 1 ? "" : "s"} waiting for your decision`,
      button: `<button type="button" data-goto-tab="alerts">Review</button>`
    });
  }
  const checklist = closeoutChecklist(analysis);
  const overdue = checklist.find((item) => item.id === "inspections");
  if (overdue?.count) {
    actions.push({
      weight: 60,
      tone: "yellow",
      label: `${overdue.count} vehicle${overdue.count === 1 ? "" : "s"} overdue for 48h inspection`,
      button: `<button type="button" data-goto-tab="field">Inspect</button>`
    });
  }
  const fuel = checklist.find((item) => item.id === "fuel");
  if (fuel?.count && state.dateTo === lagosToday()) {
    actions.push({
      weight: 50,
      tone: "yellow",
      label: `Confirm fuel/charge for ${fuel.count} operator${fuel.count === 1 ? "" : "s"}`,
      button: `<button type="button" data-goto-tab="fuel">Confirm fuel</button>`
    });
  }
  return actions.sort((a, b) => b.weight - a.weight).slice(0, 3);
}


/* ---------- live vehicle map (Board · Map view) ---------- */

let boardMapInstance = null;

function positionPopup(row) {
  const driver = row.person_id ? personName(row.person_id) : "Unassigned";
  const battery = row.battery_state ? ` · battery ${escapeHtml(row.battery_state)}` : "";
  const seen = row.position_age_minutes === null ? "" :
    row.position_age_minutes === 0 ? "just now" : `${row.position_age_minutes} min ago`;
  const unverified = row.fix_valid === false ? " · ⚠ unverified fix (last known)" : "";
  return `<strong>${escapeHtml(row.plate)}</strong> · ${escapeHtml(driver)}<br />
    ${escapeHtml(String(row.movement))} · ${row.speed_kmh === null ? "—" : `${row.speed_kmh} km/h`}${battery}<br />
    <small>${escapeHtml(row.provider)} · ${escapeHtml(seen)}${unverified}</small><br />
    ${row.controllable ? `
      <button type="button" data-battery-control="0" data-control-vehicle="${escapeHtml(row.vehicle_id)}" data-control-plate="${escapeHtml(row.plate)}" data-control-moving="${row.movement === "moving" ? "1" : "0"}">⛔ Power off</button>
      <button type="button" data-battery-control="1" data-control-vehicle="${escapeHtml(row.vehicle_id)}" data-control-plate="${escapeHtml(row.plate)}" data-control-moving="0">▶ Power on</button>` : ""}`;
}

// HMO (Flexicare) facility reference layer (Phase F). Coloured by provider type;
// facilities geocoded only to LGA level are drawn dimmed and labelled approximate.
const HOSPITAL_COLORS = {
  "Hospital": "#c0392b",
  "Optical / Ophthalmology": "#8e44ad",
  "Pharmacy": "#16a085",
  "Dentist": "#2980b9",
  "Diagnostic Centres": "#d35400",
  "Mental Wellbeing": "#2c3e50",
  "Physiotherapist": "#7f8c8d",
  "Gym/Fitness Centres": "#27ae60"
};
const hospitalColor = (h) => HOSPITAL_COLORS[h.provider_type] || "#c0392b";
function hospitalPopup(h) {
  const approx = h.coords_quality && h.coords_quality !== "street" && h.coords_quality !== "authoritative"
    ? `<br /><small>⚠ approximate (${escapeHtml(h.coords_quality === "lga_centroid" ? "LGA area" : h.coords_quality)})</small>` : "";
  return `<strong>${escapeHtml(h.name)}</strong><br />
    <small>${escapeHtml(h.provider_type || "Facility")}${h.lga ? " · " + escapeHtml(h.lga) : ""}</small><br />
    ${h.address ? escapeHtml(h.address) + "<br />" : ""}${h.phone ? "☎ " + escapeHtml(h.phone) : ""}${approx}`;
}

// Load the facility list once (lazily, on first use). Populates the type filter.
async function ensureHospitals() {
  if (state.hospitals) return;
  try {
    const res = await ops("/ops/v1/hospitals?active=true");
    state.hospitals = res.data || [];
    const types = [...new Set(state.hospitals.map((h) => h.provider_type).filter(Boolean))].sort();
    el.hospitalTypeFilter.innerHTML = '<option value="">All types</option>'
      + types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  } catch { state.hospitals = []; }
}

function renderHospitalLayer() {
  const on = el.hospitalToggle.checked;
  el.hospitalTypeFilter.hidden = !on;
  if (!boardMapInstance) {
    // No live map (Leaflet unavailable): the control still reflects state, but
    // there is nothing to plot onto.
    el.hospitalMapStatus.textContent = on && window.flexiMap?.failed ? "Map unavailable." : "";
    return;
  }
  if (!on) { boardMapInstance.showReference(false); el.hospitalMapStatus.textContent = ""; return; }
  const all = state.hospitals || [];
  const type = el.hospitalTypeFilter.value;
  const filtered = type ? all.filter((h) => h.provider_type === type) : all;
  const plotted = boardMapInstance.setReference(filtered, hospitalPopup, { color: hospitalColor });
  boardMapInstance.showReference(true);
  const approx = filtered.filter((h) => h.coords_quality !== "street" && h.coords_quality !== "authoritative").length;
  el.hospitalMapStatus.textContent = `${plotted} facilit${plotted === 1 ? "y" : "ies"} shown${approx ? ` · ${approx} at LGA level` : ""}.`;
}

function positionRow(row) {
  const driver = row.person_id ? personName(row.person_id) : "Unassigned";
  return `
    <article class="mileage-row">
      <div><strong>${escapeHtml(row.plate)}</strong><small>${escapeHtml(driver)} · ${escapeHtml(row.provider)}${row.fix_valid === false ? " · ⚠ unverified fix" : ""}</small></div>
      <dl>
        <div><dt>State</dt><dd>${escapeHtml(String(row.movement))}</dd></div>
        <div><dt>Speed</dt><dd>${row.speed_kmh === null ? "—" : `${row.speed_kmh} km/h`}</dd></div>
        <div><dt>Battery</dt><dd>${escapeHtml(row.battery_state || "—")}</dd></div>
        <div><dt>Seen</dt><dd>${row.position_age_minutes === null ? "—" : `${row.position_age_minutes} min ago`}</dd></div>
      </dl>
      <div class="row-actions">${row.controllable ? `
        <button type="button" data-battery-control="0" data-control-vehicle="${escapeHtml(row.vehicle_id)}" data-control-plate="${escapeHtml(row.plate)}" data-control-moving="${row.movement === "moving" ? "1" : "0"}">⛔ Power off</button>
        <button type="button" class="secondary" data-battery-control="1" data-control-vehicle="${escapeHtml(row.vehicle_id)}" data-control-plate="${escapeHtml(row.plate)}" data-control-moving="0">▶ Power on</button>` : ""}</div>
    </article>`;
}

function renderVehicleMap() {
  const { positions, no_feed: noFeed } = state.vehiclePositions;
  const usingLeaflet = window.flexiMap?.available();
  if (!usingLeaflet && !el.boardMapView.hidden) window.flexiMap?.load().then((ok) => (ok ? renderVehicleMap() : null));
  if (usingLeaflet && !boardMapInstance && !el.boardMapView.hidden) {
    boardMapInstance = window.flexiMap.mount("vehicleMap");
  }
  if (boardMapInstance) {
    boardMapInstance.update(positions, positionPopup);
    boardMapInstance.invalidate();
    renderHospitalLayer(); // re-apply the reference layer after each map refresh
  }
  const dot = { ok: "🟢", degraded: "🟡", down: "🔴", not_configured: "⚪" };
  el.trackerSources.innerHTML = state.integrationStatus.length ? state.integrationStatus.map((row) => {
    const since = row.status_since && row.status !== "ok"
      ? ` since ${new Date(row.status_since).toLocaleDateString("en-NG", { day: "numeric", month: "short" })}` : "";
    return `<span class="provider-chip status-${escapeHtml(row.status)}" title="${escapeHtml(row.detail)}${escapeHtml(since)}">${dot[row.status] || "⚪"} ${escapeHtml(row.label)}</span>`;
  }).join("") : "";

  el.mapStatus.textContent = positions.length
    ? `${positions.length} vehicle${positions.length === 1 ? "" : "s"} reporting a position${usingLeaflet ? "" : window.flexiMap?.failed ? " — map unavailable, showing the list only" : " — loading map"}.`
    : "No vehicle in your amoeba is reporting a position yet — tracker feeds appear here as they connect.";
  el.mapPositionList.innerHTML = positions.map(positionRow).join("");
  el.mapNoFeed.innerHTML = noFeed.length ? noFeed.map((row) => `
    <article class="mileage-row">
      <div><strong>${escapeHtml(row.plate)}</strong><small>${row.person_id ? escapeHtml(personName(row.person_id)) : "Unassigned"}</small></div>
      <div class="mileage-status"><span class="pill pending">${escapeHtml(row.reason)}</span></div>
    </article>`).join("") : `<div class="empty">Every active vehicle in scope has a position feed.</div>`;
}

/* ---------- renderers ---------- */

function renderGauge(id, pct, valueText, subText, tone) {
  const gauge = document.getElementById(id);
  const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const circumference = 2 * Math.PI * 50;
  const value = gauge.querySelector(".gauge-value");
  value.style.strokeDasharray = `${circumference}`;
  value.style.strokeDashoffset = `${circumference * (1 - clamped / 100)}`;
  gauge.dataset.tone = tone;
  gauge.querySelector("figcaption strong").textContent = valueText;
  gauge.querySelector("figcaption small").textContent = subText;
}

function operatorTile(row, compact = false) {
  const target = Number(row.range_revenue_target_ngn ?? row.daily_revenue_target_ngn ?? 0);
  const revenue = Number(row.net_earnings_ngn || 0);
  const progress = target ? Math.min(100, Math.round(revenue / target * 100)) : 0;
  const paceLabel = String(row.pace_status || "not_available").replaceAll("_", " ");
  const expected = Number(row.expected_revenue_ngn || 0);
  const expectedLabel = state.operatingDate < lagosToday() ? "Expected by close" : "Expected now";
  return `
    <button type="button" class="operator-tile pace-${escapeHtml(row.pace_status || "none")}" data-open-operator="${escapeHtml(row.operator_id)}">
      <div class="tile-heading">
        <div><strong>${escapeHtml(personName(row.person_id))}</strong><small>${escapeHtml(row.vehicle_plate || "No vehicle")}</small></div>
        <span class="pace-status ${escapeHtml(row.pace_status || "none")}">${escapeHtml(paceLabel)}</span>
      </div>
      <div class="tile-status"><span class="status-dot ${escapeHtml(row.current_status)}"></span>${escapeHtml(String(row.current_status).replaceAll("_", " "))}<small>${row.last_seen_at ? `Last seen ${timeOf(row.last_seen_at)}` : "No platform activity"}</small></div>
      <div class="progress-label"><span${Number(row.delivery_net_earnings_ngn || 0) > 0 ? ` title="Ride ${money(row.ride_net_earnings_ngn)} + delivery ${money(row.delivery_net_earnings_ngn)}"` : ""}>${money(revenue)} of ${money(target)}</span><strong>${progress}%</strong></div>
      <div class="progress-track"><span style="width:${progress}%"></span></div>
      <div class="tile-stats"><span><strong>${Number(row.trips_total)}</strong> trips</span><span><strong>${Number(row.hours_online).toFixed(1)}</strong> hrs</span><span><strong>${row.alerts ? row.alerts.length : Number(row.open_alerts)}</strong> alerts</span></div>
      <div class="platform-line">${(row.platforms || []).map((platform) => `<span class="${platform.vehicle_type === "car" ? "car" : "bike"}">${escapeHtml(platform.vehicle_type === "car" ? "Car" : "Bike")} · ${escapeHtml(platform.display_name)}</span>`).join("")}${Number(row.delivery_parcels || 0) > 0 ? `<span class="delivery" title="Attributed delivery earnings: ${money(row.delivery_net_earnings_ngn)} from ${Number(row.delivery_parcels)} parcels">Delivery · ${Number(row.delivery_parcels)} parcels</span>` : ""}${(row.platforms || []).length || Number(row.delivery_parcels || 0) > 0 ? "" : "<span>No feed</span>"}${compact ? "" : `<small>${escapeHtml(expectedLabel)} ${money(expected)}</small>`}</div>
    </button>`;
}

function alertRow(alert) {
  const deviation = alert.deviation_reason_code
    ? `<div class="deviation-line ${escapeHtml(alert.deviation_review_status || "pending")}">
        <span>Operator reason: <strong>${escapeHtml(String(alert.deviation_reason_code).replaceAll("_", " "))}</strong>${alert.deviation_reason_note ? ` — “${escapeHtml(alert.deviation_reason_note)}”` : ""}</span>
        ${alert.deviation_review_status === "pending"
          ? `<span class="row-actions">
              <button type="button" data-deviation-decision="accepted" data-alert-id="${escapeHtml(alert.alert_id)}">Accept</button>
              <button type="button" class="secondary" data-deviation-decision="rejected" data-alert-id="${escapeHtml(alert.alert_id)}">Reject</button>
            </span>`
          : `<span class="pill ${escapeHtml(alert.deviation_review_status)}">${escapeHtml(alert.deviation_review_status)}</span>`}
      </div>`
    : "";
  return `
    <article class="alert-row tier-${escapeHtml(alert.tier)}">
      <div><strong>${escapeHtml(String(alert.alert_type).replaceAll("_", " "))}</strong><small>${escapeHtml(personName(alert.person_id))} · ${escapeHtml(alert.platform_display_name || "General")} · Tier ${escapeHtml(alert.tier)} · ${timeOf(alert.fired_at)}${alert.resolution_status !== "resolved" && ageDays(alert.fired_at) > 0 ? ` · <strong>open ${ageDays(alert.fired_at)} day${ageDays(alert.fired_at) === 1 ? "" : "s"}</strong>` : ""}</small></div>
      <div><span class="pill ${escapeHtml(alert.resolution_status)}">${escapeHtml(String(alert.resolution_status).replaceAll("_", " "))}</span></div>
      <div class="row-actions">
        ${alert.resolution_status === "open" ? `<button type="button" data-alert-action="acknowledge" data-alert-id="${escapeHtml(alert.alert_id)}">Acknowledge</button>` : ""}
        ${alert.resolution_status !== "resolved" ? `<button type="button" class="secondary" data-alert-action="resolve" data-alert-id="${escapeHtml(alert.alert_id)}">Resolve</button>` : ""}
        ${!["resolved", "escalated"].includes(alert.resolution_status) ? `<button type="button" class="secondary" data-alert-action="escalate" data-alert-id="${escapeHtml(alert.alert_id)}">Escalate</button>` : ""}
      </div>
      ${deviation}
    </article>`;
}

function renderCockpit(analysis) {
  const live = analysis.rows.filter((row) => !["offline", "not_seen_today"].includes(row.current_status)).length;
  const totals = analysis.rows.reduce((sum, row) => {
    sum.revenue += Number(row.net_earnings_ngn || 0);
    sum.expected += Number(row.expected_revenue_ngn || 0);
    return sum;
  }, { revenue: 0, expected: 0 });
  const revenueByType = state.dailyPerformance.reduce((sum, record) => {
    const type = record.platform_vehicle_type || record.vehicle_type;
    if (type === "car") sum.car += Number(record.net_earnings_ngn || 0);
    if (type === "motorbike") sum.bike += Number(record.net_earnings_ngn || 0);
    return sum;
  }, { car: 0, bike: 0 });

  const pacePct = totals.expected ? totals.revenue / totals.expected * 100 : 0;
  renderGauge("paceGauge", pacePct, `${Math.round(pacePct)}%`,
    `${money(totals.revenue)} of ${money(totals.expected)} expected`,
    pacePct >= 95 ? "green" : pacePct >= 75 ? "yellow" : "red");

  const utilisationPct = analysis.rows.length ? live / analysis.rows.length * 100 : 0;
  renderGauge("utilisationGauge", utilisationPct, `${live}/${analysis.rows.length}`,
    "operators live now", utilisationPct >= 80 ? "green" : utilisationPct >= 60 ? "yellow" : "red");

  const checklist = closeoutChecklist(analysis);
  const clearItems = checklist.filter((item) => !item.count).length;
  const readinessPct = checklist.length ? clearItems / checklist.length * 100 : 100;
  renderGauge("closeoutGauge", readinessPct, `${clearItems}/${checklist.length}`,
    "checklist lines clear", readinessPct === 100 ? "green" : readinessPct >= 60 ? "yellow" : "red");
  // The 7 checklist lines behind the "X/7", revealed when the gauge is tapped.
  const closeoutDetail = document.getElementById("closeoutDetail");
  if (closeoutDetail) {
    closeoutDetail.innerHTML = checklist.map((item) => `
      <li class="${item.count ? (item.criticalCount ? "blocker" : "warning") : "clear"}">
        <span>${escapeHtml(item.label)}</span>
        <strong>${item.count ? `${item.count}${item.criticalCount ? " · blocks closeout" : ""}` : "clear"}</strong>
      </li>`).join("");
    closeoutDetail.hidden = !closeoutDetailOpen;
  }

  el.carRevenueChip.textContent = `Cars ${money(revenueByType.car)}`;
  el.bikeRevenueChip.textContent = `Bikes ${money(revenueByType.bike)}`;
  el.teamCountChip.textContent = `${analysis.rows.length} active · ${live} live`;

  // At-a-glance KPI strip: the raw range numbers the supervisors asked
  // for, before any grouping or gauges.
  const vehicles = vehicleMetrics(analysis);
  const drivers = driverMetrics(analysis);
  const targetTotal = drivers.reduce((sum, driver) => sum + driver.target, 0);
  const rangeIncidentCost = incidentsInRange().reduce((sum, incident) => sum + Number(incident.cost_implication_ngn || 0), 0);
  const kpis = [
    { label: "Vehicles", value: `${vehicles.length}`, sub: `${vehicles.filter((vehicle) => vehicle.status === "assigned" && vehicle.trips > 0).length} active · ${vehicles.filter((vehicle) => vehicle.status !== "in maintenance" && !(vehicle.trips > 0)).length} idle · ${vehicles.filter((vehicle) => vehicle.status === "in maintenance").length} maint.` },
    { label: "Drivers", value: `${analysis.rows.length}`, sub: `${analysis.rows.filter((row) => row.current_status !== "not_seen_today").length} working · ${analysis.rows.filter((row) => row.current_status === "not_seen_today").length} absent` },
    { label: "Net earnings", value: money(totals.revenue), sub: `of ${money(targetTotal)} target · ${targetTotal ? Math.round(totals.revenue / targetTotal * 100) : 0}%` },
    { label: "Trips", value: `${drivers.reduce((sum, driver) => sum + driver.trips, 0)}`, sub: `${round1(drivers.reduce((sum, driver) => sum + driver.km, 0))} km` },
    { label: "Fuel", value: drivers.some((driver) => driver.fuelCost) ? money(drivers.reduce((sum, driver) => sum + driver.fuelCost, 0)) : "—", sub: "issued this range" },
    { label: "Incidents", value: `${state.incidents.filter((incident) => incident.status !== "resolved").length}`, sub: rangeIncidentCost ? `open now · ${money(rangeIncidentCost)} cost (range)` : "open now" }
  ];
  el.kpiStrip.innerHTML = kpis.map((kpi) => `
    <div class="kpi-cell"><strong>${kpi.value}</strong><span>${escapeHtml(kpi.label)}</span><small>${escapeHtml(kpi.sub)}</small></div>`).join("");

  const actions = topActionCandidates(analysis);
  el.topActions.innerHTML = actions.length ? actions.map((action) => `
    <article class="top-action tone-${action.tone}">
      <span>${escapeHtml(action.label)}</span>
      <span class="row-actions">${action.button}</span>
    </article>`).join("") : `<div class="empty all-clear">All clear — nothing needs your action right now. 🏁</div>`;

  const conditions = [
    ...analysis.groups.filter((group) => group.id !== "on_track").map((group) => ({
      label: group.label, count: group.rows.length, tone: group.rows.length ? group.tone : "green", tab: "board"
    })),
    { label: "Open alerts", count: state.alerts.filter((alert) => alert.resolution_status === "open").length, tone: state.alerts.some((alert) => alert.resolution_status === "open") ? "red" : "green", tab: "alerts" },
    { label: "Packages left", count: Number(state.deliverySummary?.packages_outstanding || 0), tone: Number(state.deliverySummary?.packages_outstanding) ? "yellow" : "green", tab: "deliveries" },
    { label: "Closeout blockers", count: checklist.reduce((sum, item) => sum + (item.count ? 1 : 0), 0), tone: checklist.some((item) => item.count) ? "yellow" : "green", tab: "closeout" }
  ];
  el.conditionGrid.innerHTML = conditions.map((condition) => `
    <button type="button" class="condition-card tone-${condition.tone}" data-goto-tab="${escapeHtml(condition.tab)}">
      <strong>${condition.count}</strong><span>${escapeHtml(condition.label)}</span>
    </button>`).join("");

  const openAlertCount = state.alerts.filter((alert) => alert.resolution_status === "open").length + unansweredSos().length;
  el.alertDockBadge.hidden = !openAlertCount;
  el.alertDockBadge.textContent = openAlertCount;
}

let latestDriverMetrics = [];
let latestVehicleMetrics = [];

function renderBoard(analysis) {
  latestDriverMetrics = comparisonTable(el.driverTable, "driver", DRIVER_COLUMNS, driverMetrics(analysis));
  latestVehicleMetrics = comparisonTable(el.vehicleTable, "vehicle", VEHICLE_COLUMNS, vehicleMetrics(analysis));
  el.teamBoard.innerHTML = analysis.rows.length ? analysis.groups
    .filter((group) => group.rows.length)
    .map((group) => `
      <details class="board-group tone-${group.tone}" ${group.tone === "red" ? "open" : ""}>
        <summary><span class="group-count">${group.rows.length}</span>${escapeHtml(group.label)}</summary>
        <div class="team-board">${group.rows.map((row) => operatorTile(row)).join("")}</div>
      </details>`).join("")
    : `<div class="empty">No assigned operators match this view.</div>`;

  if (!el.boardPaceView.hidden) renderPaceBoard();

  el.performanceList.innerHTML = state.dailyPerformance.length ? state.dailyPerformance.map((record) => `
    <article class="performance-row">
      <div class="performance-person"><strong>${escapeHtml(personName(record.person_id))}</strong><small>${escapeHtml(record.platform_vehicle_type === "car" ? "Car" : "Bike")} · ${escapeHtml(record.platform_display_name)}${state.dateFrom !== state.dateTo ? ` · ${escapeHtml(String(record.record_date).slice(0, 10))}` : ""}</small></div>
      <dl>
        <div><dt>Trips</dt><dd>${escapeHtml(record.trips_total)}</dd></div>
        <div><dt>Net earn</dt><dd title="Gross ride price (GMV): ${money(record.ride_revenue_ngn)}">${money(record.net_earnings_ngn)}</dd></div>
        <div><dt>Hours</dt><dd>${Number(record.hours_online).toFixed(1)}</dd></div>
        <div><dt>Acceptance</dt><dd>${Number(record.acceptance_pct || 0).toFixed(0)}%</dd></div>
      </dl>
      <span class="pill">${escapeHtml(String(record.current_status).replaceAll("_", " "))}</span>
    </article>
  `).join("") : `<div class="empty">No performance records for this range.</div>`;
  renderOnDemandConfirm();
  populatePointsRiders();
}

// Flexi Points ledger (read-only) — the supervisor picks one of their riders
// and sees that rider's day-by-day points from confirmed combined revenue.
function populatePointsRiders() {
  if (!el.pointsRiderSelect) return;
  const riders = (state.operators || []);
  const previous = el.pointsRiderSelect.value;
  el.pointsRiderSelect.innerHTML = `<option value="">Choose a rider…</option>`
    + riders.map((operator) => `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))}</option>`).join("");
  if (previous && riders.some((operator) => operator.operator_id === previous)) {
    el.pointsRiderSelect.value = previous;
  } else if (previous) {
    el.pointsLedger.innerHTML = "";
  }
}

async function loadPointsLedger(operatorId) {
  if (!el.pointsLedger) return;
  if (!operatorId) { el.pointsLedger.innerHTML = `<div class="empty">Choose a rider to see their points.</div>`; return; }
  el.pointsLedger.innerHTML = `<div class="empty">Loading…</div>`;
  try {
    const summary = await ops(`/ops/v1/flexi-points/summary?operator_id=${encodeURIComponent(operatorId)}`);
    renderPointsLedger(summary);
  } catch {
    el.pointsLedger.innerHTML = `<div class="empty">Couldn't load this rider's points.</div>`;
  }
}

function renderPointsLedger(summary) {
  const days = [...(summary.ledger || [])].sort((a, b) => b.record_date.localeCompare(a.record_date));
  const head = `
    <div class="points-ledger-head">
      <div><span>Balance</span><strong>${summary.balance} / ${summary.points_target}</strong></div>
      <div><span>Remaining</span><strong>${summary.points_remaining}</strong></div>
      <div><span>Daily threshold</span><strong>${money(summary.threshold_ngn)}${summary.accommodated ? " · accommodated" : ""}</strong></div>
    </div>`;
  const table = days.length ? `
    <div class="table-scroll"><table class="compare-table">
      <thead><tr><th>Day</th><th>Ride</th><th>Delivery</th><th>Confirmed</th><th>Points</th></tr></thead>
      <tbody>${days.map((day) => `<tr>
        <td>${escapeHtml(day.record_date)}</td>
        <td>${money(day.ride_revenue_ngn)}</td>
        <td>${money(day.delivery_earned_ngn)}</td>
        <td>${money(day.verified_revenue_ngn)}</td>
        <td>${day.points}</td></tr>`).join("")}</tbody>
    </table></div>` : `<div class="empty">No confirmed earnings yet for this rider.</div>`;
  el.pointsLedger.innerHTML = head + table;
}

el.pointsRiderSelect?.addEventListener("change", (event) => loadPointsLedger(event.target.value));

// Operators with no on-demand (ride-hailing) data for the operating day that the
// supervisor hasn't yet accounted for. Each can be confirmed as "delivery-only"
// (which legitimately drops acceptance/cash from their score) — or the figures
// entered via the normal daily-record path. Clears the leaderboard flag the
// manager sees.
function renderOnDemandConfirm() {
  if (!el.onDemandConfirm) return;
  const rows = state.onDemandToConfirm || [];
  if (!rows.length) { el.onDemandConfirm.innerHTML = ""; return; }
  el.onDemandConfirm.innerHTML = `
    <div class="odc-head"><strong>On-demand data to confirm</strong>
      <span class="subtle">${rows.length} operator${rows.length === 1 ? "" : "s"} had no ride-hailing data for ${escapeHtml(state.operatingDate)}. Confirm delivery-only, or enter their figures.</span></div>
    ${rows.map((row) => `
      <article class="odc-row">
        <div><strong>${escapeHtml(personName(row.person_id))}</strong><small>${escapeHtml(row.issues.map((i) => i.reason).join(" "))}</small></div>
        <button type="button" class="secondary" data-confirm-no-on-demand="${escapeHtml(row.operator_id)}">Confirm: delivery-only</button>
      </article>`).join("")}`;
}

const PACE_TONE = { at_risk: "red", behind: "yellow", on_track: "green", ahead: "green", not_available: "grey" };
const PACE_ORDER = { at_risk: 0, behind: 1, not_available: 2, on_track: 3, ahead: 4 };

function pacePill(status) {
  const label = String(status || "not_available").replaceAll("_", " ");
  return `<span class="pace-pill tone-${PACE_TONE[status] || "grey"}">${escapeHtml(label)}</span>`;
}

function pct(part, whole) {
  const w = Number(whole || 0);
  if (w <= 0) return part > 0 ? 100 : 0;
  return Math.round((Number(part || 0) / w) * 100);
}

function paceTile(row) {
  const scheduled = Number(row.scheduled_assigned || 0) > 0
    ? `${row.scheduled_delivered}/${row.scheduled_assigned} · ${pct(row.scheduled_delivered, row.scheduled_assigned)}%${row.behind_schedule ? ` <span class="pace-flag">behind</span>` : ""}`
    : "—";
  const resumption = row.checked_in
    ? `✓ ${escapeHtml(row.resumption_time)}`
    : `<span class="pace-flag">not in</span>`;
  const deadline = row.resumption_deadline ? ` · online by ${escapeHtml(row.resumption_deadline)}` : "";
  const online = `${money(row.online_earned_ngn)} / ${money(row.online_target_ngn)} · ${pct(row.online_earned_ngn, row.online_target_ngn)}%`;
  const combined = `${money(row.combined_earned_ngn)} / ${money(row.daily_revenue_target_ngn)} · ${pct(row.combined_earned_ngn, row.daily_revenue_target_ngn)}%`;
  const ramp = row.onboarding_ramp
    ? `<span class="pace-flag ramp-chip">ramping · Day ${row.onboarding_ramp.day_n}/${row.onboarding_ramp.total_days}</span>`
    : "";
  return `
    <article class="pace-tile tone-${PACE_TONE[row.combined_pace_status] || "grey"}">
      <div class="pace-head">
        <strong>${escapeHtml(personName(row.person_id))}</strong>
        ${ramp}${pacePill(row.combined_pace_status)}
      </div>
      <dl class="pace-metrics">
        <div><dt>Resumed</dt><dd>${resumption}${deadline}</dd></div>
        <div><dt>Scheduled</dt><dd>${scheduled}</dd></div>
        <div><dt>Online</dt><dd>${online}</dd></div>
        <div><dt>Combined vs target</dt><dd>${combined}</dd></div>
      </dl>
    </article>`;
}

// Decimal hour-of-day in Lagos for a timestamp (14.5 = 14:30), or null.
function lagosHourOf(ts) {
  if (!ts) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ts));
  const h = Number(parts.find((p) => p.type === "hour")?.value);
  const m = Number(parts.find((p) => p.type === "minute")?.value);
  return Number.isNaN(h) ? null : h + (Number.isNaN(m) ? 0 : m) / 60;
}

function checkinMark(checkin, leftPct) {
  if (!checkin) return "";
  const cls = checkin.status === "approved" ? "ok" : checkin.status === "rejected" ? "bad" : "pending";
  const glyph = checkin.status === "approved" ? "✓" : checkin.status === "rejected" ? "✕" : "•";
  return `<span class="pt-mark ${cls}" style="left:${leftPct}%" title="Check-in ${escapeHtml(checkin.status)} · ${timeOf(checkin.requested_at)}">${glyph}</span>`;
}

// Pace as a live timeline: one bar per rider from check-in (go-online) to now
// (or to their last-seen time if they have since dropped offline, so the bar
// visibly stops short of now). Colour = pace, worst pace first. Tap a row to
// drill into the rider. We have no stored session segments, so a single bar
// per rider — not per online stretch — is the honest view of the data.
function renderPaceBoard() {
  const rows = latestAnalysis ? latestAnalysis.rows : [];
  if (!rows.length) { el.paceBoard.innerHTML = `<div class="empty">No assigned operators for this day.</div>`; return; }
  const viewingToday = state.dateTo === lagosToday();
  const checkinByOp = new Map((viewingToday ? (state.checkins || []) : []).map((item) => [item.operator_id, item]));
  const nowH = viewingToday ? (lagosHourOf(new Date().toISOString()) ?? 18) : 18;

  const model = rows.map((row) => {
    const checkin = checkinByOp.get(row.operator_id);
    let startH = lagosHourOf(checkin && checkin.requested_at);
    if (startH == null && Number(row.hours_online) > 0 && row.last_seen_at) {
      startH = (lagosHourOf(row.last_seen_at) ?? nowH) - Number(row.hours_online);
    }
    const online = !["offline", "not_seen_today"].includes(row.current_status);
    const notSeen = row.current_status === "not_seen_today" || startH == null;
    const endH = online ? nowH : (lagosHourOf(row.last_seen_at) ?? startH ?? nowH);
    const target = Number(row.range_revenue_target_ngn ?? row.daily_revenue_target_ngn ?? 0);
    const earned = Number(row.net_earnings_ngn || 0);
    const status = notSeen ? "absent" : (row.pace_status || "not_available");
    return { row, checkin, startH, endH, online, notSeen, target, earned, status, pctValue: target > 0 ? Math.round(earned / target * 100) : 0 };
  });

  const ORDER = { absent: -1, at_risk: 0, behind: 1, not_available: 2, on_track: 3, ahead: 4 };
  model.sort((a, b) => (ORDER[a.status] ?? 2) - (ORDER[b.status] ?? 2) || a.pctValue - b.pctValue);

  const axisStart = 6;
  const axisEnd = Math.max(8, Math.ceil(nowH));
  const span = axisEnd - axisStart || 1;
  const x = (h) => Math.max(0, Math.min(100, ((h - axisStart) / span) * 100));
  const ticks = [];
  for (let h = axisStart; h <= axisEnd; h += 2) ticks.push(h);
  const tickBars = ticks.map((h) => `<span class="pt-tick" style="left:${x(h)}%"></span>`).join("") + `<span class="pt-tick pt-now-line" style="left:100%"></span>`;
  const axisLabels = ticks.map((h) => `<span class="pt-axis-label" style="left:${x(h)}%">${String(h).padStart(2, "0")}:00</span>`).join("") + `<span class="pt-axis-label pt-now">now</span>`;

  const body = model.map((m) => {
    let track;
    if (m.notSeen) {
      track = tickBars + `<span class="pt-empty">no check-in today</span>`;
    } else {
      const left = x(m.startH);
      const width = Math.max(1.5, x(m.endH) - left);
      const offTail = (!m.online && m.endH < nowH) ? `<span class="pt-offtail" style="left:${x(m.endH)}%;width:${Math.max(0, 100 - x(m.endH))}%" title="Offline since ${timeOf(m.row.last_seen_at)}"></span>` : "";
      track = tickBars + offTail + `<span class="pt-seg ${escapeHtml(m.status)}" style="left:${left}%;width:${width}%"></span>` + checkinMark(m.checkin, x(m.startH));
    }
    const sub = m.notSeen ? "not checked in" : `/ ${money(m.target)} · ${m.pctValue}%`;
    return `
      <button type="button" class="pt-row" data-open-operator="${escapeHtml(m.row.operator_id)}">
        <span class="pt-name"><span class="pt-name-main">${escapeHtml(personName(m.row.person_id))}</span><span class="pt-name-sub">${escapeHtml(String(m.row.current_status).replaceAll("_", " "))}</span></span>
        <span class="pt-track">${track}</span>
        <span class="pt-metric"><span class="pt-metric-main">${money(m.earned)}</span><span class="pt-metric-sub tone-${PACE_TONE[m.status] || "grey"}">${escapeHtml(sub)}</span></span>
      </button>`;
  }).join("");

  el.paceBoard.innerHTML = `
    <div class="pt-legend">
      <span class="pt-lc"><i class="on_track"></i>on track</span>
      <span class="pt-lc"><i class="behind"></i>behind</span>
      <span class="pt-lc"><i class="at_risk"></i>at risk</span>
      <span class="pt-lc"><i class="pt-lc-empty"></i>not checked in</span>
      <span class="pt-lc pt-lc-mark"><span class="pt-mark ok">✓</span>check-in</span>
    </div>
    <div class="pt-head"><span></span><span class="pt-axis">${axisLabels}</span><span></span></div>
    <div class="pt-rows">${body}</div>`;
}

function incidentAlertRow(incident) {
  return `
    <article class="alert-row ${incident.severity === "high" ? "tier-3" : "tier-1"}">
      <div><strong>${escapeHtml(String(incident.incident_type).replaceAll("_", " "))}</strong><small>${escapeHtml(personName(incident.person_id))} · ${timeOf(incident.occurred_at)}</small></div>
      <div><span class="row-label">Severity</span><strong>${escapeHtml(incident.severity)}</strong><small>${escapeHtml(incident.description || "No notes")}</small></div>
      <div><span class="pill ${escapeHtml(incident.status)}">${escapeHtml(incident.status)}</span></div>
      <div class="row-actions"><button type="button" class="secondary" data-goto-tab="field">Open in Field</button></div>
    </article>`;
}

function renderAlerts() {
  const filter = el.alertFilter.value;
  const alerts = filter ? state.alerts.filter((alert) => alert.resolution_status === filter) : state.alerts;
  const groups = [...alerts.reduce((map, alert) => {
    const groupKey = alert.alert_type;
    if (!map.has(groupKey)) map.set(groupKey, []);
    map.get(groupKey).push(alert);
    return map;
  }, new Map()).entries()].sort((a, b) => b[1].length - a[1].length);

  // SOS and incidents are separate streams that live on Field — but the most
  // urgent events belong on Alerts too, so they lead the list unless filtered
  // to resolved.
  const sosGroup = (filter !== "resolved" && unansweredSos().length) ? `
    <details class="board-group tone-red" open>
      <summary><span class="group-count">${unansweredSos().length}</span>SOS<small>needs an answer now</small></summary>
      <div class="alert-list">${unansweredSos().map(sosRow).join("")}</div>
    </details>` : "";
  const openIncidents = (state.incidents || []).filter((item) => item.status !== "resolved");
  const incidentGroup = (filter !== "resolved" && openIncidents.length) ? `
    <details class="board-group tone-red" open>
      <summary><span class="group-count">${openIncidents.length}</span>Incidents<small>operator-raised · also on Field</small></summary>
      <div class="alert-list">${openIncidents.map((item) => incidentAlertRow(item)).join("")}</div>
    </details>` : "";

  const alertGroups = groups.map(([type, groupAlerts]) => {
    const people = new Set(groupAlerts.map((alert) => alert.person_id));
    const maxTier = Math.max(...groupAlerts.map((alert) => Number(alert.tier)));
    return `
      <details class="board-group tone-${maxTier >= 2 ? "red" : "yellow"}" open>
        <summary><span class="group-count">${people.size}</span>${escapeHtml(String(type).replaceAll("_", " "))}<small>${groupAlerts.length} alert${groupAlerts.length === 1 ? "" : "s"} · highest tier ${maxTier}</small></summary>
        <div class="alert-list">${groupAlerts.map((alert) => alertRow(alert)).join("")}</div>
      </details>`;
  }).join("");

  el.alertList.innerHTML = (sosGroup + incidentGroup + alertGroups) || `<div class="empty">No alerts or incidents match this view.</div>`;
}

/* ---------- SOS + accidents ---------- */

const mapLink = (row) => row.gps_lat === null || row.gps_lat === undefined ? ""
  : `<a href="https://maps.google.com/?q=${Number(row.gps_lat)},${Number(row.gps_lng)}" target="_blank" rel="noopener">See on map</a>`;
const dateTimeOf = (value) => new Date(value).toLocaleString("en-NG", {
  timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
});
const faultText = { at_fault: "At fault", not_at_fault: "Not at fault", undetermined: "Can't be determined" };
const injuryText = { none: "No injuries", rider: "Rider hurt", third_party: "Third party hurt", both: "Rider and third party hurt" };

function sosRow(sos) {
  const phone = personPhone(sos.person_id);
  return `
    <article class="alert-row ${sos.acknowledged_at ? "tier-0" : "tier-3"}">
      <div><strong>🆘 ${escapeHtml(personName(sos.person_id))}</strong><small>${sos.vehicle_plate ? `${escapeHtml(sos.vehicle_plate)} · ` : ""}${dateTimeOf(sos.raised_at)}</small></div>
      <div><span class="row-label">Location</span>${mapLink(sos) || "<strong>Not shared</strong>"}</div>
      <div><span class="pill ${sos.acknowledged_at ? "resolved" : "open"}">${sos.acknowledged_at ? `Answered ${timeOf(sos.acknowledged_at)}` : "Not answered"}</span></div>
      <div class="row-actions">
        ${sos.acknowledged_at ? "" : `<button type="button" data-answer-sos="${escapeHtml(sos.sos_id)}">Answer — help is coming</button>`}
        ${phone ? `<a class="call-button" href="tel:${escapeHtml(phone)}">📞 Call</a>` : ""}
        <button type="button" class="secondary" data-report-accident="${escapeHtml(sos.sos_id)}">Report accident</button>
      </div>
    </article>`;
}

function accidentRow(accident) {
  const decided = Boolean(accident.effective_fault);
  const overruled = Boolean(accident.final_fault);
  const reason = overruled ? accident.override_reason : accident.fault_reason;
  const points = Number(accident.points || 0);
  const tier = !decided ? (accident.severity === "minor" ? "tier-1" : "tier-3") : "tier-0";
  return `
    <article class="alert-row ${tier}">
      <div><strong>${escapeHtml(personName(accident.person_id))} · ${escapeHtml(accident.severity)}</strong><small>${accident.vehicle_plate ? `${escapeHtml(accident.vehicle_plate)} · ` : ""}${dateTimeOf(accident.occurred_at)}</small></div>
      <div><span class="row-label">${escapeHtml(injuryText[accident.injuries] || "")}</span><strong>${escapeHtml(accident.description || "No description")}</strong><small>${escapeHtml(accident.location_desc || "")} ${mapLink(accident)}</small></div>
      <div><span class="pill ${decided ? "resolved" : "open"}">${decided ? faultText[accident.effective_fault] : "Needs your decision"}</span>
        <small class="subtle">${[
          overruled ? "manager's decision" : "",
          points ? `${points} point${points === 1 ? "" : "s"}` : "",
          accident.vehicle_damage_cost_ngn ? `damage ${money(accident.vehicle_damage_cost_ngn)}` : "",
          accident.status === "closed" ? "closed" : ""
        ].filter(Boolean).join(" · ")}</small>${reason ? `<small class="subtle">“${escapeHtml(reason)}”</small>` : ""}${evidenceChips(accident.media_ids)}</div>
      <div class="row-actions">
        ${!overruled && accident.status === "open" ? `<button type="button" ${decided ? 'class="secondary"' : ""} data-review-accident="${escapeHtml(accident.accident_id)}">${decided ? "Change decision" : "Review"}</button>` : ""}
        ${decided && accident.status === "open" ? `<button type="button" class="secondary" data-close-case="${escapeHtml(accident.accident_id)}">Close case</button>` : ""}
      </div>
    </article>`;
}

function renderSosAndAccidents() {
  el.sosList.innerHTML = state.sos.length ? state.sos.map(sosRow).join("")
    : `<div class="empty">No SOS in the last 24 hours.</div>`;
  const waiting = undecidedAccidents();
  el.accidentLabel.textContent = waiting.length ? `${waiting.length} waiting for your decision` : "Nothing waiting";
  const settled = state.accidents.filter((item) => item.effective_fault);
  el.accidentList.innerHTML = state.accidents.length ? [...waiting, ...settled].slice(0, 20).map(accidentRow).join("")
    : `<div class="empty">No accidents reported in your amoeba.</div>`;
  const rider = el.accidentForm.elements.operator_id;
  const chosen = rider.value;
  rider.innerHTML = `<option value="">Choose…</option>` + state.operators.map((operator) =>
    `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))}</option>`).join("");
  if (chosen) rider.value = chosen;
}

// What this decision would do to the rider's ₦ bonus, before it is saved.
let reviewingAccident = null;
function renderAccidentImpact() {
  const cfg = state.accidentConfig;
  const { fault, severity } = Object.fromEntries(new FormData(el.accidentReviewForm));
  if (!cfg || !fault || !reviewingAccident) { el.accidentImpact.textContent = ""; return; }
  if (fault !== "at_fault") { el.accidentImpact.textContent = "No effect on the accident-free bonus."; return; }
  const month = (value) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit" }).format(new Date(value));
  const others = state.accidents.filter((item) => item.operator_id === reviewingAccident.operator_id
    && item.accident_id !== reviewingAccident.accident_id && month(item.occurred_at) === month(reviewingAccident.occurred_at));
  const total = others.reduce((sum, item) => sum + Number(item.points || 0), 0) + Number(cfg[`points_${severity}`]);
  const outright = cfg.major_forfeits_outright && [severity, ...others.filter((item) => item.points).map((item) => item.severity)].includes("major");
  el.accidentImpact.textContent = outright || total >= Number(cfg.forfeit_points)
    ? `${total} fault points for the month: the rider loses the accident-free bonus.`
    : `${total} of ${cfg.forfeit_points} fault points for the month: the rider keeps the bonus.`;
}

function openAccidentReview(accidentId) {
  const accident = state.accidents.find((item) => item.accident_id === accidentId);
  if (!accident) return;
  reviewingAccident = accident;
  el.accidentFacts.innerHTML = `
    <strong>${escapeHtml(personName(accident.person_id))}${accident.vehicle_plate ? ` · ${escapeHtml(accident.vehicle_plate)}` : ""}</strong>
    <span>${dateTimeOf(accident.occurred_at)} · ${escapeHtml(accident.location_desc || "No location given")} ${mapLink(accident)}</span>
    <span>${escapeHtml(injuryText[accident.injuries] || "")} · reported by ${escapeHtml(accident.reporter_role)}</span>
    <p>${escapeHtml(accident.description || "No description")}</p>${evidenceChips(accident.media_ids)}`;
  const form = el.accidentReviewForm.elements;
  form.fault.value = accident.fault || "";
  form.severity.value = accident.severity;
  form.fault_reason.value = accident.fault_reason || "";
  form.vehicle_damage_cost_ngn.value = accident.vehicle_damage_cost_ngn ?? "";
  form.police_report_ref.value = accident.police_report_ref || "";
  el.accidentReviewNotice.textContent = "";
  renderAccidentImpact();
  el.accidentDialog.showModal();
  // Opening the case is what tells the rider it is being looked at.
  if (accident.review_status === "reported") {
    ops(`/ops/v1/accidents/${accidentId}`, {
      method: "PATCH", headers: { "Idempotency-Key": key("accident-open") }, body: JSON.stringify({ review_status: "under_review" })
    }).catch(() => {});
  }
}

el.accidentReviewForm.addEventListener("change", renderAccidentImpact);
el.accidentReviewForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = el.accidentReviewForm.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(el.accidentReviewForm));
  const url = `/ops/v1/accidents/${reviewingAccident.accident_id}`;
  button.disabled = true;
  el.accidentReviewNotice.textContent = "";
  try {
    await ops(url, {
      method: "PATCH",
      headers: { "Idempotency-Key": key("accident-details") },
      body: JSON.stringify({ vehicle_damage_cost_ngn: values.vehicle_damage_cost_ngn, police_report_ref: values.police_report_ref })
    });
    await ops(`${url}/fault`, {
      method: "POST",
      headers: { "Idempotency-Key": key("accident-fault") },
      body: JSON.stringify({ fault: values.fault, severity: values.severity, fault_reason: values.fault_reason })
    });
    el.accidentDialog.close();
    await refresh("Fault decision saved. The rider can see it.");
  } catch (error) {
    el.accidentReviewNotice.textContent = error.message;
  } finally { unlockSubmitButtons(); button.disabled = false; }
});

// Opened from an SOS, the rider, time and place come from the signal itself: the
// rider may be in no state to tell anyone.
const lagosInput = (value) => new Date(new Date(value).getTime() + 3600000).toISOString().slice(0, 16);
let reportingSos = null;
function openAccidentReport(sosId) {
  const form = el.accidentForm.elements;
  reportingSos = state.sos.find((item) => item.sos_id === sosId) || null;
  el.accidentForm.reset();
  stagedPhotos.saccident = null;
  document.querySelector('[data-photo-status="saccident"]').textContent = "";
  el.accidentFileNotice.textContent = "";
  form.occurred_at.max = lagosInput(Date.now());
  form.occurred_at.value = lagosInput(reportingSos?.raised_at || Date.now());
  form.operator_id.value = reportingSos?.operator_id || "";
  if (reportingSos && mapLink(reportingSos)) form.location_desc.value = "Where the SOS was sent from";
  el.accidentFileDialog.showModal();
}

el.accidentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.accidentForm));
  // The signal's position only holds while the report is still about its rider.
  const fromSos = reportingSos?.operator_id === values.operator_id ? reportingSos : null;
  el.accidentFileNotice.textContent = "";
  try {
    const mediaIds = await uploadStagedPhoto("saccident", "incident_evidence");
    await ops("/ops/v1/accidents", {
      method: "POST",
      headers: { "Idempotency-Key": key("saccident") },
      body: JSON.stringify({
        operator_id: values.operator_id,
        reporter_role: "supervisor",
        occurred_at: `${values.occurred_at}:00+01:00`,
        location_desc: values.location_desc,
        severity: values.severity,
        injuries: values.injuries,
        description: values.description,
        gps_lat: fromSos?.gps_lat ?? null,
        gps_lng: fromSos?.gps_lng ?? null,
        media_ids: mediaIds
      })
    });
    el.accidentFileDialog.close();
    await refresh("Accident reported. Decide fault when you have the facts.");
  } catch (error) {
    unlockSubmitButtons();
    if (el.accidentFileDialog.open) el.accidentFileNotice.textContent = error.message;
    else showError(error);
  }
});

document.addEventListener("click", async (event) => {
  const report = event.target.closest("[data-report-accident]");
  if (report) return openAccidentReport(report.dataset.reportAccident);
  if (event.target.closest("[data-close-report]")) return el.accidentFileDialog.close();
  const review = event.target.closest("[data-review-accident]");
  if (review) return openAccidentReview(review.dataset.reviewAccident);
  if (event.target.closest("[data-close-accident]")) {
    el.accidentDialog.close();
    return refresh(undefined, { quiet: true }).catch(() => {});
  }
  const answer = event.target.closest("[data-answer-sos]");
  const closeCase = event.target.closest("[data-close-case]");
  if (!answer && !closeCase) return;
  const button = answer || closeCase;
  button.disabled = true;
  try {
    if (answer) {
      await ops(`/ops/v1/sos/${answer.dataset.answerSos}/acknowledge`, {
        method: "POST", headers: { "Idempotency-Key": key("sos-answer") }, body: "{}"
      });
      await refresh("SOS answered. The rider has been told help is coming.");
    } else {
      await ops(`/ops/v1/accidents/${closeCase.dataset.closeCase}`, {
        method: "PATCH", headers: { "Idempotency-Key": key("accident-close") }, body: JSON.stringify({ status: "closed" })
      });
      await refresh("Accident closed.");
    }
  } catch (error) { button.disabled = false; showError(error); }
});

function renderField() {
  renderSosAndAccidents();
  el.incidentForm.elements.operator_id.innerHTML = state.operators.map((operator) =>
    `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))}</option>`).join("");
  el.incidentList.innerHTML = state.incidents.length ? state.incidents.map((incident) => {
    const age = incident.status === "resolved" ? null : ageDays(incident.occurred_at);
    const ownership = [
      incident.status !== "resolved" && age !== null ? `open ${age === 0 ? "today" : `${age} day${age === 1 ? "" : "s"}`}` : null,
      incident.owner_person_id ? `owner ${personName(incident.owner_person_id)}` : null,
      incident.cost_implication_ngn ? `cost ${money(incident.cost_implication_ngn)}` : null
    ].filter(Boolean).join(" · ");
    return `
    <article class="alert-row ${incident.severity === "high" ? "tier-3" : "tier-1"}">
      <div><strong>${escapeHtml(String(incident.incident_type).replaceAll("_", " "))}</strong><small>${escapeHtml(personName(incident.person_id))}${incident.vehicle_plate ? ` · ${escapeHtml(incident.vehicle_plate)}` : ""} · ${timeOf(incident.occurred_at)}</small></div>
      <div><span class="row-label">Details</span><strong>${escapeHtml(incident.description || "No notes")}</strong><small>${incident.required_action ? `Action: ${escapeHtml(incident.required_action)}` : incident.gps_lat ? `GPS ${Number(incident.gps_lat).toFixed(3)}, ${Number(incident.gps_lng).toFixed(3)}` : "No GPS"}</small></div>
      <div><span class="pill ${escapeHtml(incident.status)} ${age !== null && age >= 2 ? "aged" : ""}">${escapeHtml(incident.status)}</span>${ownership ? `<small class="subtle">${escapeHtml(ownership)}</small>` : ""}</div>
      <div class="row-actions">
        ${incident.status === "open" ? `<button type="button" data-incident-action="acknowledge" data-incident-id="${escapeHtml(incident.incident_id)}">Acknowledge</button>` : ""}
        ${incident.status !== "resolved" ? `<button type="button" class="secondary" data-incident-action="resolve" data-incident-id="${escapeHtml(incident.incident_id)}">Resolve</button>` : ""}
      </div>
    </article>`;
  }).join("") : `<div class="empty">No incidents reported by your amoeba.</div>`;

  if (state.compliance) {
    const scoped = state.compliance.vehicles;
    const current = scoped.filter((vehicle) => vehicle.inspection_status === "current").length;
    const intervalHours = Number(state.compliance.inspection_interval_hours || 48);
    el.inspectionComplianceLabel.textContent = !scoped.length
      ? "No active vehicles in scope"
      : `${Math.round(current / scoped.length * 100)}% of vehicles inspected in the last ${intervalHours}h · ${scoped.length - current} overdue`;
  }
  const complianceByVehicle = new Map((state.compliance?.vehicles || []).map((item) => [item.vehicle_id, item]));
  el.inspectionForm.elements.vehicle_id.innerHTML = state.vehicles.map((vehicle) => {
    const status = complianceByVehicle.get(vehicle.vehicle_id)?.inspection_status;
    const suffix = status === "current" ? "" : status === "overdue" ? " — OVERDUE" : " — never inspected";
    return `<option value="${escapeHtml(vehicle.vehicle_id)}">${escapeHtml(vehicle.plate)}${suffix}</option>`;
  }).join("");
  el.maintenanceForm.elements.vehicle_id.innerHTML = state.vehicles.map((vehicle) =>
    `<option value="${escapeHtml(vehicle.vehicle_id)}">${escapeHtml(vehicle.plate)}</option>`).join("");

  el.inspectionList.innerHTML = state.inspections.length ? state.inspections.slice(0, 8).map((inspection) => `
    <article class="mileage-row">
      <div><strong>${escapeHtml(inspection.vehicle_plate)}</strong><small>${new Date(inspection.inspected_at).toLocaleString("en-NG")}</small></div>
      <dl>
        <div><dt>Condition</dt><dd>${escapeHtml(String(inspection.condition).replaceAll("_", " "))}</dd></div>
        <div><dt>Odometer</dt><dd>${inspection.odometer_km === null ? "—" : `${Number(inspection.odometer_km)} km`}</dd></div>
        <div><dt>Fuel</dt><dd>${inspection.fuel_level_pct === null ? "—" : `${Number(inspection.fuel_level_pct)}%`}</dd></div>
        <div><dt>Review</dt><dd>${escapeHtml(String(inspection.review_status).replaceAll("_", " "))}</dd></div>
      </dl>
      <div class="mileage-status"><span class="pill ${inspection.condition === "ok" ? "" : "open"}">${escapeHtml(String(inspection.condition).replaceAll("_", " "))}</span>${evidenceChips(inspection.media_ids)}</div>
    </article>
  `).join("") : `<div class="empty">No inspections submitted yet.</div>`;

  el.maintenanceList.innerHTML = state.maintenance.length ? state.maintenance.map((report) => `
    <article class="alert-row ${report.status === "open" ? "tier-2" : "tier-0"}">
      <div><strong>${escapeHtml(report.vehicle_plate)} · ${escapeHtml(String(report.category).replaceAll("_", " "))}</strong><small>${escapeHtml(report.description || "No description")}</small></div>
      <div><span class="row-label">Reported</span><strong>${new Date(report.created_at).toLocaleDateString("en-NG")}</strong></div>
      <div><span class="row-label">Cost</span><strong>${report.cost_ngn === null ? "—" : money(report.cost_ngn)}</strong></div>
      <div><span class="pill ${escapeHtml(report.status)}">${escapeHtml(String(report.status).replaceAll("_", " "))}</span>${evidenceChips(report.media_ids)}</div>
      <div class="row-actions">
        ${report.status === "open" ? `<button type="button" data-maintenance-status="in_repair" data-maintenance-id="${escapeHtml(report.maintenance_id)}">Start repair</button>` : ""}
        ${report.status !== "resolved" ? `<button type="button" class="secondary" data-maintenance-status="resolved" data-maintenance-id="${escapeHtml(report.maintenance_id)}">Resolve</button>` : ""}
      </div>
    </article>
  `).join("") : `<div class="empty">No maintenance reports for your fleet.</div>`;
}

function renderFuel() {
  const fuelOperators = state.operators.filter((operator) => operator.vehicle_id);
  el.fuelIssueForm.elements.operator_id.innerHTML = fuelOperators.map((operator) =>
    `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))} · ${escapeHtml(operator.vehicle_plate)}</option>`
  ).join("");
  renderFuelIssueList();
  el.mileageList.innerHTML = state.mileageReconciliations.length ? state.mileageReconciliations.map((record) => `
    <article class="mileage-row">
      <div><strong>${escapeHtml(personName(record.person_id))}</strong><small>${escapeHtml(record.plate)} · ${escapeHtml(record.vehicle_type)}${state.dateFrom !== state.dateTo ? ` · ${escapeHtml(record.operating_date)}` : ""}</small></div>
      <dl>
        <div><dt>Fuel issued</dt><dd>${record.fuel_quantity === null ? "Not confirmed" : `${Number(record.fuel_quantity)} ${escapeHtml(record.fuel_unit)}`}</dd></div>
        <div><dt>Expected</dt><dd>${record.expected_distance_km === null ? "Unavailable" : `${Number(record.expected_distance_km)} km`}</dd></div>
        <div><dt>Official</dt><dd>${record.official_distance_km === null ? "No platform data" : `${Number(record.official_distance_km)} km`}</dd></div>
        <div><dt>Tracker</dt><dd>${record.tracker_distance_km === null ? escapeHtml(record.tracker_variance_status.replaceAll("_", " ")) : `${Number(record.tracker_distance_km)} km`}</dd></div>
      </dl>
      <div class="mileage-status">
        <span class="pill ${escapeHtml(record.official_distance_status)}">${escapeHtml(record.official_distance_status.replaceAll("_", " "))}</span>
        <span class="pill ${escapeHtml(record.tracker_variance_status)}">${escapeHtml(record.tracker_variance_status.replaceAll("_", " "))}</span>
      </div>
    </article>
  `).join("") : `<div class="empty">No assigned vehicles available for reconciliation.</div>`;
}

function renderCloseout(analysis) {
  const checklist = closeoutChecklist(analysis);
  const amoebaIds = [...new Set(state.operators.map((operator) => operator.amoeba_id))];
  const closeoutFor = (amoebaId) => state.closeouts.find((closeout) =>
    closeout.amoeba_id === amoebaId && String(closeout.record_date).slice(0, 10) === state.dateTo);

  el.closeoutList.innerHTML = amoebaIds.length ? amoebaIds.map((amoebaId) => {
    const operatorIds = new Set(state.operators.filter((operator) => operator.amoeba_id === amoebaId).map((operator) => operator.operator_id));
    const scopedChecklist = checklist.map((item) => ({ ...item }));
    // Scope operator-linked counts to the amoeba where the data allows it.
    const amoebaAlerts = state.alerts.filter((alert) => ["open", "escalated"].includes(alert.resolution_status) && operatorIds.has(alert.operator_id));
    const alertItem = scopedChecklist.find((item) => item.id === "alerts");
    alertItem.count = amoebaAlerts.length;
    alertItem.criticalCount = amoebaAlerts.filter((alert) => alert.resolution_status === "escalated" || Number(alert.tier) >= 2).length;
    const amoebaIncidents = state.incidents.filter((incident) => incident.status !== "resolved" && operatorIds.has(incident.operator_id));
    const incidentItem = scopedChecklist.find((item) => item.id === "incidents");
    incidentItem.count = amoebaIncidents.length;
    incidentItem.criticalCount = amoebaIncidents.filter((incident) => incident.severity === "high").length;
    const existing = closeoutFor(amoebaId);
    const blockers = scopedChecklist.filter((item) => item.count);
    const criticalTotal = scopedChecklist.reduce((sum, item) => sum + (item.criticalCount || 0), 0);
    return `
      <article class="closeout-card ${existing ? "submitted" : blockers.length ? "blocked" : "ready"}">
        <div class="closeout-head">
          <div><strong>${escapeHtml(amoebaId.replace("amoeba_", "").replace(/^\w/, (char) => char.toUpperCase()))}</strong><small>Closeout for ${escapeHtml(state.dateTo)}</small></div>
          ${existing
            ? `<span class="pill ${existing.status === "submitted" ? "resolved" : "open"}">${escapeHtml(String(existing.status).replaceAll("_", " "))} · ${timeOf(existing.submitted_at)}</span>`
            : criticalTotal
              ? `<span class="pill open">${criticalTotal} critical</span>`
              : `<span class="pill ${blockers.length ? "pending" : "resolved"}">${blockers.length ? `${blockers.length} warning${blockers.length === 1 ? "" : "s"}` : "Ready"}</span>`}
        </div>
        <ul class="closeout-checklist">
          ${scopedChecklist.map((item) => `
            <li class="${item.count ? (item.criticalCount ? "flagged critical" : "flagged warning") : "clear"}">
              <span class="check-mark">${item.count ? (item.criticalCount ? "!" : "⚠") : "✓"}</span>
              <span>${escapeHtml(item.label)}${item.criticalCount ? ` — <strong>${item.criticalCount} critical</strong>` : ""}</span>
              <span class="check-count">${item.count || "Clear"}</span>
              ${item.count ? `<button type="button" class="linklike" data-goto-tab="${escapeHtml(item.tab)}">Review</button>` : ""}
            </li>`).join("")}
        </ul>
        ${existing ? existing.notes ? `<p class="subtle">Note: ${escapeHtml(existing.notes)}</p>` : "" : state.dateTo > closeoutDay() ? `
          <p class="subtle">${escapeHtml(state.dateTo)} has not ended yet. The day to close out now is ${escapeHtml(closeoutDay())}.</p>
          <button type="button" data-show-closeout-day="${escapeHtml(closeoutDay())}">Go to ${escapeHtml(closeoutDay())}</button>` : `
          ${criticalTotal ? `<p class="subtle critical-note">⛔ ${criticalTotal} critical issue${criticalTotal === 1 ? "" : "s"} (escalated or high-severity) — submitting records them as exceptions in the manager's escalation view; they cannot be hidden.</p>` : ""}
          <label class="closeout-note">Supervisor note (${criticalTotal ? "required — explain the critical issues" : "optional — explain anything still open"})
            <textarea rows="2" data-closeout-note="${escapeHtml(amoebaId)}"></textarea>
          </label>
          <button type="button" data-submit-closeout="${escapeHtml(amoebaId)}" data-critical-count="${criticalTotal}">${criticalTotal ? `Submit with ${criticalTotal} critical exception${criticalTotal === 1 ? "" : "s"}` : blockers.length ? "Submit with warnings" : "Submit closeout"}</button>
          <p class="closeout-msg" data-closeout-msg="${escapeHtml(amoebaId)}" role="alert" hidden></p>`}
      </article>`;
  }).join("") : `<div class="empty">No operating units in scope.</div>`;

  const summaries = teamSummaries(analysis);
  el.weeklySummary.innerHTML = summaries.length ? summaries.map((summary) => `
    <article class="closeout-card ready">
      <div class="closeout-head">
        <div><strong>${escapeHtml(summary.team)}</strong><small>${escapeHtml(state.dateFrom)} → ${escapeHtml(state.dateTo)} · ${summary.drivers} driver${summary.drivers === 1 ? "" : "s"}</small></div>
        <span class="pill ${summary.targetPct >= 95 ? "resolved" : "open"}">${summary.targetPct}% of target</span>
      </div>
      <dl class="sheet-stats">
        <div><dt>Earnings</dt><dd>${money(summary.earnings)}</dd></div>
        <div><dt>Target</dt><dd>${money(summary.target)}</dd></div>
        <div><dt>Trips</dt><dd>${summary.trips}</dd></div>
        <div><dt>KM</dt><dd>${summary.km}</dd></div>
        <div><dt>Fuel ₦</dt><dd>${summary.fuelCost ? money(summary.fuelCost) : "—"}</dd></div>
        <div><dt>Maintenance ₦</dt><dd>${summary.maintenanceCost ? money(summary.maintenanceCost) : "—"}</dd></div>
        <div><dt>Incident ₦</dt><dd>${summary.incidentCost ? money(summary.incidentCost) : "—"}</dd></div>
        <div><dt>Contribution</dt><dd><strong>${money(summary.contribution)}</strong></dd></div>
        <div><dt>Absent</dt><dd>${summary.absent}</dd></div>
        <div><dt>Incidents</dt><dd>${summary.incidents}</dd></div>
        <div><dt>Exceptions</dt><dd>${summary.exceptions}</dd></div>
      </dl>
    </article>`).join("") : `<div class="empty">No amoebas in scope.</div>`;
}

function renderDeliveries() {
  const summary = state.deliverySummary;
  el.deliverySummaryLabel.textContent = summary
    ? `${summary.batches} batch${summary.batches === 1 ? "" : "es"} · ${summary.delivered} delivered · ${summary.packages_outstanding} left · ${summary.open_exceptions} exception${summary.open_exceptions === 1 ? "" : "s"}`
    : "";

  const customerOptions = state.deliveryCustomers.filter((customer) => customer.status === "active");
  el.deliveryBatchForm.elements.delivery_customer_id.innerHTML = customerOptions.map((customer) =>
    `<option value="${escapeHtml(customer.delivery_customer_id)}">${escapeHtml(customer.name)}</option>`).join("");

  // Per-customer feed strip: how today's parcels arrive for each delivery
  // customer, and whether the supervisor should expect an automatic pull, do a
  // file upload, or enter by hand. Manual entry is always a valid fallback.
  if (el.deliveryFeeds) {
    const feeds = (state.revenueSources || []).filter((source) => source.kind === "delivery_customer" && source.status === "active");
    const feedHow = (source) => {
      if (source.integration_mode === "headless" || source.integration_mode === "api") {
        return source.connector && source.connector.configured
          ? { cls: "ok", label: "Auto-pull on", note: "feed set up — parcels arrive automatically" }
          : { cls: "warn", label: "Auto-pull off", note: "connector not configured yet — import or enter by hand" };
      }
      if (source.integration_mode === "file") return { cls: "warn", label: "File upload", note: "upload the customer's export, or enter by hand" };
      return { cls: "", label: "Manual", note: "enter the batch by hand" };
    };
    el.deliveryFeeds.innerHTML = feeds.length ? feeds.map((source) => {
      const how = feedHow(source);
      return `<div class="feed-chip ${how.cls}">
        <strong>${escapeHtml(source.name)}</strong>
        <span class="feed-tag">${escapeHtml(how.label)}</span>
        <small>${escapeHtml(how.note)}</small></div>`;
    }).join("") : `<div class="feed-chip"><small>No delivery customers active. An admin defines them under Revenue sources.</small></div>`;
  }
  const amoebas = [...new Set(state.operators.map((operator) => operator.amoeba_id))];
  el.deliveryBatchForm.elements.amoeba_id.innerHTML = amoebas.map((amoebaId) =>
    `<option value="${escapeHtml(amoebaId)}">${escapeHtml(amoebaId.replace("amoeba_", ""))}</option>`).join("");

  const exceptionsByBatch = new Map();
  for (const exception of state.deliveryExceptions) {
    if (!exceptionsByBatch.has(exception.batch_id)) exceptionsByBatch.set(exception.batch_id, []);
    exceptionsByBatch.get(exception.batch_id).push(exception);
  }
  const assignmentsByBatch = new Map();
  for (const assignment of state.deliveryAssignments) {
    if (!assignmentsByBatch.has(assignment.batch_id)) assignmentsByBatch.set(assignment.batch_id, []);
    assignmentsByBatch.get(assignment.batch_id).push(assignment);
  }

  el.deliveryList.innerHTML = state.deliveryBatches.length ? state.deliveryBatches.map((batch) => {
    const closed = batch.status === "closed";
    const assignments = assignmentsByBatch.get(batch.batch_id) || [];
    const exceptions = exceptionsByBatch.get(batch.batch_id) || [];
    const assignableOperators = state.operators.filter((operator) =>
      operator.amoeba_id === batch.amoeba_id && !assignments.some((assignment) => assignment.operator_id === operator.operator_id));
    return `
    <details class="board-group tone-${closed ? "green" : Number(batch.open_exceptions) ? "red" : "yellow"}" ${closed ? "" : "open"}>
      <summary><span class="group-count">${Number(batch.delivered_count)}/${Number(batch.received_count)}</span>
        ${escapeHtml(batch.customer_name)} · ${escapeHtml(String(batch.batch_date).slice(0, 10))}
        <small>${escapeHtml(batch.manifest_ref || "No manifest ref")} · <span class="pill ${closed ? "resolved" : "pending"}">${escapeHtml(batch.status.replaceAll("_", " "))}</span></small>
      </summary>
      <div>
        <div class="count-ladder">
          <span>expected<strong>${Number(batch.expected_count)}</strong></span>
          <span>received<strong>${Number(batch.received_count)}</strong></span>
          <span>sorted<strong>${Number(batch.sorted_count)}</strong></span>
          <span>assigned<strong>${Number(batch.assigned_count)}</strong></span>
          <span>delivered<strong>${Number(batch.delivered_count)}</strong></span>
          <span class="${Number(batch.failed_count) ? "flag" : ""}">failed<strong>${Number(batch.failed_count)}</strong></span>
          <span>returned<strong>${Number(batch.returned_count)}</strong></span>
          <span class="${Number(batch.packages_outstanding) ? "flag" : ""}">left<strong>${Number(batch.packages_outstanding)}</strong></span>
        </div>
        <div class="split-chips"><span class="source-chip">${escapeHtml(String(batch.counts_source).replaceAll("_", " "))}</span>
          <span>₦${Number(batch.delivered_value_allocated_ngn || 0).toLocaleString()} allocated value</span></div>

        <div class="card-list" style="margin-top:8px">
          ${assignments.map((assignment) => `
            <div class="assignment-row">
              <strong>${escapeHtml(personName(assignment.person_id))}</strong>
              <span class="pill ${escapeHtml(assignment.status)}">${escapeHtml(assignment.status.replaceAll("_", " "))}</span>
              ${assignment.counts_source === "operator_manual" ? `<span class="pill ${assignment.supervisor_confirmed_at ? "resolved" : "open"}">${assignment.supervisor_confirmed_at ? "rider-entered · confirmed" : "rider-entered"}</span>` : ""}
              <small>target ${Number(assignment.assigned_count)} · ₦${Number(assignment.earned_value_allocated_ngn).toLocaleString()} earned</small>
              ${assignment.counts_source === "operator_manual" && !assignment.supervisor_confirmed_at ? `<button type="button" class="linklike" data-confirm-assignment="${escapeHtml(assignment.assignment_id)}">Confirm figures</button>` : ""}
              ${closed ? `<small>${Number(assignment.delivered_count)} delivered · ${Number(assignment.failed_count)} failed · ${Number(assignment.returned_count)} returned</small>` : `
              <span class="progress-inputs" data-assignment-inputs="${escapeHtml(assignment.assignment_id)}">
                <label>del.<input type="number" min="0" value="${Number(assignment.delivered_count)}" data-field="delivered_count" /></label>
                <label>fail<input type="number" min="0" value="${Number(assignment.failed_count)}" data-field="failed_count" /></label>
                <label>ret.<input type="number" min="0" value="${Number(assignment.returned_count)}" data-field="returned_count" /></label>
                <button type="button" data-save-assignment="${escapeHtml(assignment.assignment_id)}">Save</button>
              </span>`}
            </div>`).join("")}
        </div>

        ${(() => {
          const stops = (state.deliveryStops || []).filter((stop) => stop.batch_id === batch.batch_id);
          if (!stops.length) return "";
          const done = stops.filter((stop) => stop.status === "delivered").length;
          const failedStops = stops.filter((stop) => stop.status === "failed").length;
          return `<div class="split-chips" style="margin-top:6px"><span>🗺 ${stops.length} stops · ${done} delivered · ${failedStops} failed</span></div>`;
        })()}
        ${closed || !assignments.length ? "" : `
        <details class="management-panel" style="margin-top:8px">
          <summary>Import stop manifest (paste rows)</summary>
          <p class="section-intro">One stop per line: <code>customer, address, phone, parcels</code>. Stops attach to the driver chosen here and appear in that rider's dispatch screen.</p>
          <div class="delivery-actions">
            <select data-manifest-driver="${escapeHtml(batch.batch_id)}">
              ${assignments.map((assignment) => `<option value="${escapeHtml(assignment.assignment_id)}">${escapeHtml(personName(assignment.person_id))}</option>`).join("")}
            </select>
          </div>
          <textarea rows="4" style="width:100%;margin:6px 0;padding:9px;border:1px solid var(--line);border-radius:9px;font:inherit" data-manifest-rows="${escapeHtml(batch.batch_id)}" placeholder="Mr Ade, 12 Adeola Odeku VI, 08012345678, 3"></textarea>
          <button type="button" data-import-manifest="${escapeHtml(batch.batch_id)}">Import stops</button>
        </details>`}
        ${closed ? "" : `
        <div class="assign-panel">
          <strong class="assign-title">➕ Assign a driver</strong>
          ${assignableOperators.length ? `
          <div class="delivery-actions">
            <label class="assign-field">Driver
              <select data-assign-operator-select="${escapeHtml(batch.batch_id)}">
                ${assignableOperators.map((operator) => `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))}</option>`).join("")}
              </select>
            </label>
            <label class="assign-field">Packages
              <input type="number" min="1" value="20" data-assign-count="${escapeHtml(batch.batch_id)}" />
            </label>
            <button type="button" data-assign-driver="${escapeHtml(batch.batch_id)}">Assign driver</button>
          </div>` : `<small>Every driver in this unit is already on the batch — adjust their targets on the rows above.</small>`}
        </div>`}

        ${exceptions.length ? `<div class="card-list" style="margin-top:8px">${exceptions.map((exception) => `
          <div class="assignment-row">
            <span class="pill ${exception.status === "open" ? "open" : "resolved"}">${escapeHtml(exception.category.replaceAll("_", " "))}</span>
            <small>${escapeHtml(exception.note || "No note")}</small>
            ${(exception.media_ids || []).length ? evidenceChips(exception.media_ids) : ""}
            ${exception.status === "open" ? `<button type="button" class="linklike" data-resolve-dexception="${escapeHtml(exception.exception_id)}">Resolve</button>` : ""}
          </div>`).join("")}</div>` : ""}

        ${closed ? "" : `
        <div class="delivery-actions">
          <select data-exception-category="${escapeHtml(batch.batch_id)}">
            ${["shortage", "damaged", "customer_dispute", "failed_delivery", "return_pending", "other"].map((category) => `<option value="${category}">${category.replaceAll("_", " ")}</option>`).join("")}
          </select>
          <input data-exception-note="${escapeHtml(batch.batch_id)}" placeholder="Exception note" />
          <label class="photo-field" style="margin:0"><input type="file" accept="image/*" capture="environment" data-photo-input="dexception" /><span class="photo-status" data-photo-status="dexception"></span></label>
          <button type="button" data-add-dexception="${escapeHtml(batch.batch_id)}">Record exception</button>
          <button type="button" data-close-batch="${escapeHtml(batch.batch_id)}">Close batch</button>
        </div>`}
      </div>
    </details>`;
  }).join("") : `<div class="empty">No delivery batches in this range. Create one when a customer drop-off arrives.</div>`;
}

let latestAnalysis = null;

/* ---------- double-submit guard ----------
   The moment any form submits, its save button goes inactive and reads
   "Saving…" so the user knows the click landed; buttons unlock on the
   next successful render or on an error notice. */
document.addEventListener("submit", (event) => {
  const button = event.target.querySelector('button[type="submit"], button:not([type])');
  if (!button || button.disabled) return;
  button.disabled = true;
  button.dataset.lockedLabel = button.textContent;
  button.textContent = "Saving…";
  setTimeout(() => {
    if (button.dataset.lockedLabel !== undefined) {
      button.disabled = false;
      button.textContent = button.dataset.lockedLabel;
      delete button.dataset.lockedLabel;
    }
  }, 15000);
}, true);
function unlockSubmitButtons() {
  for (const button of document.querySelectorAll("button[data-locked-label]")) {
    button.disabled = false;
    button.textContent = button.dataset.lockedLabel;
    delete button.dataset.lockedLabel;
  }
}

function render() {
  unlockSubmitButtons();
  latestAnalysis = analyseTeam();
  el.boardUpdated.textContent = `Updated ${timeOf(new Date())}`;
  renderCockpit(latestAnalysis);
  renderBoard(latestAnalysis);
  renderTopPerformer();
  renderAlerts();
  renderField();
  renderFuel();
  renderCloseout(latestAnalysis);
  renderDeliveries();
  renderCheckinApprovals();
  renderAttendance();
  renderImportControls();
  renderMapperControls();
  renderVehicleMap();
  if (openOperatorId) renderOperatorDialog(openOperatorId);
}

// Daily top-performer bonus + onboarding mode deviations for this supervisor's
// amoebas, shown above the board. Read-only: the bonus is awarded automatically
// and paid out by the manager/finance; the deviations are informational.
const MODE_LABEL = {
  on_demand_only: "on-demand only",
  scheduled_and_on_demand: "scheduled + on-demand",
  scheduled_only: "scheduled only",
  no_activity: "no activity"
};
function renderTopPerformer() {
  if (!el.topPerformerCard) return;
  const awards = state.topAwards || [];
  const deviations = state.modeDeviations || [];
  if (!awards.length && !deviations.length) { el.topPerformerCard.innerHTML = ""; return; }
  const awardHtml = awards.length
    ? `<div class="tp-awards"><p class="eyebrow">Today's top performer${awards.length > 1 ? "s" : ""}</p>${awards.map((a) => `
        <div class="tp-award"><strong>${escapeHtml(personName(a.person_id))}</strong>
          <span>${money(a.net_revenue_ngn)} net · <b>${money(a.amount_ngn)} bonus</b></span>
          <span class="pill ${a.status === "paid" ? "resolved" : "pending"}">${escapeHtml(String(a.status).replaceAll("_", " "))}</span>
        </div>`).join("")}</div>`
    : `<div class="tp-awards"><p class="eyebrow">Today's top performer</p><p class="subtle">No rider has cleared the bonus floor yet today.</p></div>`;
  const devHtml = deviations.length
    ? `<div class="tp-deviations"><p class="eyebrow">Off expected ramp mode</p>${deviations.map((d) => `
        <div class="tp-dev"><strong>${escapeHtml(personName(d.person_id))}</strong>
          <span>Day ${escapeHtml(d.day_n)}: expected ${escapeHtml(MODE_LABEL[d.expected_mode] || d.expected_mode)}, on ${escapeHtml(MODE_LABEL[d.actual_mode] || d.actual_mode)}</span>
        </div>`).join("")}<p class="subtle">Shared with your manager for visibility — no action needed.</p></div>`
    : "";
  el.topPerformerCard.innerHTML = awardHtml + devHtml;
}

/* ---------- operator check-in approvals ---------- */

function checkinFence(checkin) {
  if (checkin.geofence_ok === true) return `<span class="pill resolved">Inside ${escapeHtml(checkin.matched_site_name || "site")}${checkin.distance_m != null ? ` · ${Math.round(checkin.distance_m)}m` : ""}</span>`;
  if (checkin.geofence_ok === false) return `<span class="pill open">Outside${checkin.distance_m != null ? ` · ${(Number(checkin.distance_m) / 1000).toFixed(1)}km` : ""}</span>`;
  return `<span class="pill pending">No GPS</span>`;
}

// Attendance register across the selected range. Present = checked in that day;
// absent = no check-in on a past/today date (future days skipped).
const ATT_MARK = { present: "✓", pending: "•", rejected: "✕", offsite: "!", absent: "–", future: "·" };
function renderAttendance() {
  if (!el.attendanceRows) return;
  const from = state.dateFrom, to = state.dateTo || lagosToday();
  const dates = [];
  if (from && to) {
    const cursor = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`);
    let guard = 0;
    while (cursor <= end && guard++ < 400) { dates.push(cursor.toISOString().slice(0, 10)); cursor.setUTCDate(cursor.getUTCDate() + 1); }
  }
  const byKey = new Map();
  (state.attendanceCheckins || []).forEach((item) => byKey.set(`${item.operator_id}|${String(item.check_in_date).slice(0, 10)}`, item));
  const operators = (state.operators || [])
    .filter((operator) => operator.operator_status === "active")
    .sort((a, b) => personName(a.person_id).localeCompare(personName(b.person_id)));
  // On-time figures per rider (comp input), from the scoped attendance summary.
  const onTimeByOp = new Map(((state.attendanceSummary && state.attendanceSummary.operators) || []).map((o) => [o.operator_id, o]));
  const pctCell = (value) => (value === null || value === undefined ? `<span class="subtle">—</span>` : `${value}%`);
  let totalPresent = 0, totalAbsent = 0;
  const rows = operators.map((operator) => {
    const cells = dates.map((date) => {
      const checkin = byKey.get(`${operator.operator_id}|${date}`);
      let status;
      if (!checkin) status = date <= lagosToday() ? "absent" : "future";
      else if (checkin.status === "rejected") status = "rejected";
      else if (checkin.status === "pending") status = "pending";
      else status = checkin.geofence_ok === false ? "offsite" : "present";
      return { date, status };
    });
    const present = cells.filter((cell) => ["present", "pending", "offsite"].includes(cell.status)).length;
    const absent = cells.filter((cell) => cell.status === "absent").length;
    totalPresent += present; totalAbsent += absent;
    const ot = onTimeByOp.get(operator.operator_id);
    return `<tr>
      <td>${escapeHtml(personName(operator.person_id))}</td>
      <td>${ot ? pctCell(ot.on_time_pct) : `<span class="subtle">—</span>`}</td>
      <td>${ot ? pctCell(ot.excused_late_pct) : `<span class="subtle">—</span>`}</td>
      <td><strong>${present}</strong></td>
      <td>${absent ? `<strong class="att-absent">${absent}</strong>` : "0"}</td>
      <td><span class="att-strip">${cells.map((cell) => `<span class="att-dot ${cell.status}" title="${escapeHtml(`${cell.date}: ${cell.status}`)}">${ATT_MARK[cell.status]}</span>`).join("")}</span></td>
    </tr>`;
  });
  el.attendanceRows.innerHTML = rows.length ? rows.join("") : `<tr><td colspan="6" class="empty">No active riders in your scope.</td></tr>`;
  if (el.attendanceSummary) {
    // On-time signal for the selected range (comp input). The summary endpoint is
    // already scoped to this supervisor's operators, so supervisors[0] is "us".
    const sum = state.attendanceSummary;
    const mine = sum && sum.supervisors && sum.supervisors[0];
    let onTimeBit = "";
    if (mine && mine.on_time_pct !== null) {
      const cap = sum.soft_cap !== null && sum.soft_cap !== undefined ? ` (cap ${Math.round(sum.soft_cap * 100)}%)` : "";
      const flag = mine.over_soft_cap ? " ⚠" : "";
      onTimeBit = ` · on-time ${mine.on_time_pct}%`
        + (mine.excused_late_pct ? ` · excused-late ${mine.excused_late_pct}%` : "")
        + (mine.excuse_rate !== null ? ` · your excuse rate ${Math.round(mine.excuse_rate * 100)}%${cap}${flag}` : "");
    }
    el.attendanceSummary.textContent = `${operators.length} riders · ${dates.length} day${dates.length === 1 ? "" : "s"} · ${totalPresent} present · ${totalAbsent} absent${onTimeBit}`;
  }
}

const ATT_REASON_LABELS = {
  illness: "Illness",
  vehicle_breakdown: "Vehicle breakdown",
  sanctioned_errand: "Sanctioned errand",
  approved_leave: "Approved leave",
  gps_network_failure: "GPS / network failure",
  other: "Other (see note)"
};
function reasonLabel(code) { return ATT_REASON_LABELS[code] || code; }

function renderCheckinApprovals() {
  if (!el.checkinApprovals) return;
  const checkins = state.checkins || [];
  const pending = checkins.filter((checkin) => checkin.status === "pending");
  const approved = checkins.filter((checkin) => checkin.status === "approved").length;
  if (!checkins.length) { el.checkinApprovals.innerHTML = ""; return; }
  const reasonCodes = (state.attendancePolicy && state.attendancePolicy.reason_codes) || Object.keys(ATT_REASON_LABELS);
  el.checkinApprovals.innerHTML = `
    <div class="checkin-approvals-head">
      <strong>Check-ins</strong>
      <span class="subtle">${pending.length} awaiting you · ${approved} approved today</span>
    </div>
    ${pending.length ? pending.map((checkin) => {
      // on_time null = no cutoff in force for that date → no late/excuse UI.
      const late = checkin.on_time === false;
      const badge = late
        ? `<span class="att-late-badge">Late${checkin.lateness_minutes ? ` ${checkin.lateness_minutes}m` : ""}</span>`
        : (checkin.on_time === true ? `<span class="att-ontime-badge">On time</span>` : "");
      return `
      <div class="checkin-approval-row" data-checkin-row="${escapeHtml(checkin.checkin_id)}">
        <div class="checkin-approval-who">
          <strong>${escapeHtml(personName(checkin.person_id))}</strong>
          <small>${timeOf(checkin.requested_at)} · ${checkinFence(checkin)} ${badge}</small>
        </div>
        ${late ? `
        <div class="checkin-excuse">
          <select class="checkin-excuse-reason" aria-label="Excuse reason">
            <option value="">Record as late (no excuse)</option>
            ${reasonCodes.map((code) => `<option value="${escapeHtml(code)}">Excuse: ${escapeHtml(reasonLabel(code))}</option>`).join("")}
          </select>
          <input type="text" class="checkin-excuse-note" placeholder="Note (required to excuse)" />
        </div>` : ""}
        <div class="checkin-approval-actions">
          <button type="button" class="linklike" data-reject-checkin="${escapeHtml(checkin.checkin_id)}">Reject</button>
          <button type="button" class="primary" data-approve-checkin="${escapeHtml(checkin.checkin_id)}">Approve</button>
        </div>
      </div>`;
    }).join("") : `<div class="checkin-approval-clear">All check-ins handled ✓</div>`}`;
}

async function decideCheckin(checkinId, decision, excuse) {
  try {
    const payload = { decision };
    if (decision === "approve" && excuse && excuse.reason_code) payload.excuse = excuse;
    await ops(`/ops/v1/checkins/${checkinId}/decision`, {
      method: "POST",
      headers: { "Idempotency-Key": key("checkin-decision") },
      body: JSON.stringify(payload)
    });
    setNotice(
      decision !== "approve" ? "Check-in rejected."
        : payload.excuse ? "Late check-in approved and excused (counts on-time)."
        : "Check-in approved."
    );
    await refresh().catch(showError);
  } catch (error) {
    showError(error);
  }
}

// Read any excuse the supervisor filled on a late check-in's row.
function excuseFromRow(checkinId) {
  const row = document.querySelector(`[data-checkin-row="${CSS.escape(checkinId)}"]`);
  if (!row) return null;
  const reason = row.querySelector(".checkin-excuse-reason");
  const note = row.querySelector(".checkin-excuse-note");
  const reasonCode = reason && reason.value ? reason.value : "";
  if (!reasonCode) return null;
  const noteText = note && note.value ? note.value.trim() : "";
  if (!noteText) { setNotice("A note is required to excuse a late check-in."); return "INVALID"; }
  return { reason_code: reasonCode, note: noteText };
}

/* ---------- Speedaf import ---------- */

let lastImportResult = null;
let lastImportCouriers = [];

function renderImportControls() {
  if (!el.importCustomer) return;
  const customers = state.deliveryCustomers.filter((customer) => customer.status === "active");
  const current = el.importCustomer.value;
  el.importCustomer.innerHTML = customers.map((customer) =>
    `<option value="${escapeHtml(customer.delivery_customer_id)}">${escapeHtml(customer.name)}</option>`).join("");
  if (current) el.importCustomer.value = current;
  if (!el.importDate.value) el.importDate.value = state.dateTo || lagosToday();
  if (!el.importResult.dataset.rendered) renderImportResult();
}

function renderImportResult(result) {
  el.importResult.dataset.rendered = "1";
  const summary = result || lastImportResult;
  if (!summary && !lastImportCouriers.length) { el.importResult.innerHTML = ""; return; }
  // Read-only after import; mapping (site-aware, pool-aware, with phone/NIN) is
  // done in the dedicated "Map couriers to riders" panel below.
  const couriers = lastImportCouriers;
  const named = couriers.filter((c) => !c.is_pool);
  const mapped = named.filter((c) => c.operator_id).length;
  const unmappedNames = named.filter((c) => !c.operator_id);
  const poolDelivered = couriers.filter((c) => c.is_pool).reduce((sum, c) => sum + Number(c.delivered || 0), 0);
  el.importResult.innerHTML = `
    ${summary ? `<p class="import-summary">${Number(summary.row_count)} waybills stored · ${Number(summary.delivered_count)} delivered${Number(summary.pool_waybills) ? ` · ${Number(summary.pool_waybills)} pool` : ""}</p>` : ""}
    <p class="section-intro">${mapped}/${named.length} named couriers mapped${unmappedNames.length ? ` · <strong>${unmappedNames.length} unmapped</strong>` : ""}${poolDelivered ? ` · ${poolDelivered} pool deliveries (unassigned)` : ""}. Map couriers to riders in the <strong>“Map couriers to riders”</strong> panel below — it shows each rider's phone/NIN and credits their past deliveries.</p>
    ${unmappedNames.length ? `
      <div class="unmapped-list">
        ${unmappedNames.map((c) => `
          <div class="unmapped-row">
            <strong>${escapeHtml(c.courier_display || "(no courier)")}</strong>
            <small>${escapeHtml(c.delivery_site || "")} · ${Number(c.delivered)}/${Number(c.waybills)} delivered</small>
          </div>`).join("")}
      </div>` : ""}`;
}

async function loadImportCouriers(customerId, date) {
  const couriers = await ops(`/ops/v1/delivery-imports/couriers?date_from=${date}&date_to=${date}&customer_id=${encodeURIComponent(customerId)}`).catch(() => ({ data: [] }));
  lastImportCouriers = couriers.data || [];
}

async function runImport() {
  const file = el.importFile.files?.[0];
  const customerId = el.importCustomer.value;
  const batchDate = el.importDate.value;
  if (!file) { setNotice("Choose a Speedaf .xlsx export first.", true); return; }
  if (!customerId) { setNotice("Pick the delivery customer for this export.", true); return; }
  el.importRun.disabled = true;
  el.importRun.textContent = "Importing…";
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    });
    const result = await ops("/ops/v1/delivery-imports", {
      method: "POST",
      headers: { "Idempotency-Key": key("delivery-import") },
      body: JSON.stringify({ delivery_customer_id: customerId, batch_date: batchDate, file_name: file.name, file_base64: base64 })
    });
    lastImportResult = result;
    await loadImportCouriers(customerId, batchDate);
    setNotice(`Imported ${Number(result.row_count)} waybills (${Number(result.delivered_count)} delivered). Data is stored; mapping couriers to riders is optional.`);
    await refresh().catch(showError);
    renderImportResult(result);
  } catch (error) {
    showError(error);
  } finally {
    el.importRun.disabled = false;
    el.importRun.textContent = "Import export";
  }
}

async function mapCourier(courier, operatorId, customerId) {
  try {
    await ops("/ops/v1/delivery-courier-aliases", {
      method: "POST",
      headers: { "Idempotency-Key": key("courier-alias") },
      body: JSON.stringify({ courier_name: courier, operator_id: operatorId, delivery_customer_id: customerId })
    });
    setNotice(`Mapped "${courier}" to a rider — their stored deliveries now attribute to that rider.`);
    // The courier summary resolves the operator via the new alias immediately.
    await loadImportCouriers(customerId, el.importDate.value);
    renderImportResult(lastImportResult);
  } catch (error) {
    showError(error);
  }
}

/* ---------- Standalone courier → rider mapper ----------
   Used periodically as riders are onboarded onto a delivery platform. Unlike
   the import panel it is not tied to running an import: it lists every courier
   seen over a date range and lets you map (or re-point) each to a real rider,
   confirmed by phone + NIN. Mapping backfills all stored deliveries for that
   courier into the rider's pay/pace/points (handled server-side). */
let mapperCouriers = [];

// Rich operator options carrying the identity signals a human needs to pick the
// right rider deliberately — phone and NIN tail — never a name-only guess.
function operatorPickerOptions(selectedId) {
  return state.operators
    .map((operator) => {
      const person = state.people.find((candidate) => candidate.person_id === operator.person_id) || {};
      const phone = person.phone ? `☎ ${person.phone}` : "no phone";
      const ninTail = person.nin ? ` · NIN …${String(person.nin).slice(-4)}` : "";
      const amoeba = String(operator.amoeba_id || "").replace("amoeba_", "");
      const label = `${personName(operator.person_id)} · ${amoeba} · ${phone}${ninTail}`;
      return `<option value="${escapeHtml(operator.operator_id)}"${operator.operator_id === selectedId ? " selected" : ""}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

function renderMapperControls() {
  if (!el.mapperCustomer) return;
  const customers = state.deliveryCustomers.filter((customer) => customer.status === "active");
  const current = el.mapperCustomer.value;
  el.mapperCustomer.innerHTML = customers.map((customer) =>
    `<option value="${escapeHtml(customer.delivery_customer_id)}">${escapeHtml(customer.name)}</option>`).join("");
  if (current) el.mapperCustomer.value = current;
  if (!el.mapperTo.value) el.mapperTo.value = state.dateTo || lagosToday();
  if (!el.mapperFrom.value) {
    const anchor = new Date(`${el.mapperTo.value}T00:00:00`);
    anchor.setDate(anchor.getDate() - 13); // default to a two-week look-back
    el.mapperFrom.value = anchor.toISOString().slice(0, 10);
  }
}

function renderMapper() {
  if (!el.mapperResult) return;
  const couriers = mapperCouriers;
  if (!couriers.length) {
    el.mapperResult.innerHTML = `<p class="empty">No couriers seen in this range. Widen the dates and press "Show couriers".</p>`;
    return;
  }
  const named = couriers.filter((courier) => !courier.is_pool);
  const unmapped = named.filter((courier) => !courier.operator_id).length;
  const poolRows = couriers.filter((courier) => courier.is_pool);
  const poolDelivered = poolRows.reduce((sum, courier) => sum + Number(courier.delivered || 0), 0);
  // Couriers are grouped by site — a name is only unique within a site, so "Odeh"
  // at two sites is two different people to confirm separately.
  const sites = [...new Set(couriers.map((courier) => courier.delivery_site || "(no site)"))];
  const groups = sites.map((site) => `
    <div class="mapper-site">
      <h4>${escapeHtml(site)}</h4>
      ${couriers.filter((courier) => (courier.delivery_site || "(no site)") === site).map((courier) => {
        const index = couriers.indexOf(courier);
        const name = courier.courier_display || "(no courier)";
        const counts = `${Number(courier.delivered)}/${Number(courier.waybills)} delivered${Number(courier.out_for_delivery) ? ` · ${Number(courier.out_for_delivery)} out` : ""}`;
        if (courier.is_pool) {
          return `<div class="unmapped-row pool">
            <strong>${escapeHtml(name)}</strong>
            <small>${counts}</small>
            <span class="pill">pool · unassigned — counts for site/finance, never one rider</span>
          </div>`;
        }
        const mapped = Boolean(courier.operator_id);
        return `<div class="unmapped-row" data-row="${index}">
          <strong>${escapeHtml(name)}</strong>
          <small>${counts}</small>
          ${mapped ? `<span class="pill resolved">→ ${escapeHtml(personName(courier.person_id))}</span>` : ""}
          <select data-mapper-op="${index}">${mapped ? "" : `<option value="">— choose rider —</option>`}${operatorPickerOptions(courier.operator_id)}</select>
          <button type="button" class="linklike" data-mapper-map="${index}">${mapped ? "Change" : "Map"}</button>
        </div>`;
      }).join("")}
    </div>`).join("");
  el.mapperResult.innerHTML = `
    <p class="section-intro">${named.length} named courier${named.length === 1 ? "" : "s"} · <strong>${unmapped} unmapped</strong>${poolRows.length ? ` · pool = ${poolDelivered} delivered (unassigned)` : ""}. Confirm each rider by phone/NIN before mapping; mapping credits all their stored deliveries.</p>
    ${groups}`;
}

async function loadMapper() {
  const customerId = el.mapperCustomer.value;
  const from = el.mapperFrom.value;
  const to = el.mapperTo.value;
  if (!customerId) { setNotice("Pick the delivery customer.", true); return; }
  if (!from || !to) { setNotice("Pick a from and to date.", true); return; }
  el.mapperLoad.disabled = true;
  el.mapperLoad.textContent = "Loading…";
  try {
    const res = await ops(`/ops/v1/delivery-imports/couriers?date_from=${from}&date_to=${to}&customer_id=${encodeURIComponent(customerId)}`);
    mapperCouriers = res.data || [];
    renderMapper();
  } catch (error) {
    showError(error);
  } finally {
    el.mapperLoad.disabled = false;
    el.mapperLoad.textContent = "Show couriers";
  }
}

async function mapperMap(courierRow, operatorId) {
  const customerId = el.mapperCustomer.value;
  const riderName = personName(state.operators.find((operator) => operator.operator_id === operatorId)?.person_id);
  const name = courierRow.courier_display || "";
  try {
    const result = await ops("/ops/v1/delivery-courier-aliases", {
      method: "POST",
      headers: { "Idempotency-Key": key("courier-alias") },
      body: JSON.stringify({ courier_name: name, operator_id: operatorId, delivery_customer_id: customerId, delivery_site: courierRow.delivery_site || null })
    });
    const backfill = result.backfill || {};
    const credited = Number(backfill.delivered_credited || 0);
    const days = Number(backfill.days_reattributed || 0);
    const site = courierRow.delivery_site ? ` @ ${courierRow.delivery_site}` : "";
    setNotice(`Mapped "${name}"${site} → ${riderName}. Credited ${credited} delivery${credited === 1 ? "" : "ies"} across ${days} day${days === 1 ? "" : "s"} into their pay, pace and points.`);
    await loadMapper();
    await refresh().catch(showError);
  } catch (error) {
    showError(error);
  }
}

el.hospitalToggle?.addEventListener("change", async () => { await ensureHospitals(); renderHospitalLayer(); });
el.hospitalTypeFilter?.addEventListener("change", renderHospitalLayer);

if (el.importRun) el.importRun.addEventListener("click", runImport);
if (el.importResult) el.importResult.addEventListener("click", (event) => {
  const map = event.target.closest("[data-map-courier]");
  if (map) {
    const courier = map.dataset.mapCourier;
    const operatorId = el.importResult.querySelector(`[data-map-operator="${CSS.escape(courier)}"]`)?.value;
    if (operatorId) mapCourier(courier, operatorId, el.importCustomer.value);
  }
});
if (el.mapperLoad) el.mapperLoad.addEventListener("click", loadMapper);
if (el.mapperResult) el.mapperResult.addEventListener("click", (event) => {
  const map = event.target.closest("[data-mapper-map]");
  if (!map) return;
  const index = Number(map.dataset.mapperMap);
  const courierRow = mapperCouriers[index];
  if (!courierRow) return;
  const operatorId = el.mapperResult.querySelector(`[data-mapper-op="${index}"]`)?.value;
  if (!operatorId) { setNotice("Choose a rider first — confirm by phone/NIN.", true); return; }
  mapperMap(courierRow, operatorId);
});
if (el.checkinApprovals) el.checkinApprovals.addEventListener("click", (event) => {
  const approve = event.target.closest("[data-approve-checkin]");
  const reject = event.target.closest("[data-reject-checkin]");
  if (approve) {
    const excuse = excuseFromRow(approve.dataset.approveCheckin);
    if (excuse === "INVALID") return; // note missing — don't submit a half-excuse
    decideCheckin(approve.dataset.approveCheckin, "approve", excuse);
  }
  if (reject) decideCheckin(reject.dataset.rejectCheckin, "reject");
});

/* ---------- operator detail sheet ---------- */

function operatorTimeline(operatorId, vehicleId) {
  const events = [];
  for (const alert of state.alerts.filter((item) => item.operator_id === operatorId)) {
    events.push({ at: alert.fired_at, label: `${String(alert.alert_type).replaceAll("_", " ")} alert fired (tier ${alert.tier})`, tone: "red" });
    if (alert.acknowledged_at) events.push({ at: alert.acknowledged_at, label: "Alert acknowledged", tone: "yellow" });
    if (alert.resolved_at) events.push({ at: alert.resolved_at, label: "Alert resolved", tone: "green" });
  }
  for (const incident of state.incidents.filter((item) => item.operator_id === operatorId)) {
    events.push({ at: incident.occurred_at, label: `${String(incident.incident_type).replaceAll("_", " ")} incident reported`, tone: incident.severity === "high" ? "red" : "yellow" });
  }
  for (const issue of state.fuelIssues.filter((item) => item.operator_id === operatorId)) {
    events.push({ at: issue.issued_at, label: `Fuel/charge confirmed: ${Number(issue.quantity)} ${issue.unit}`, tone: "green" });
  }
  for (const inspection of state.inspections.filter((item) => item.vehicle_id === vehicleId)) {
    events.push({ at: inspection.inspected_at, label: `Vehicle inspected — ${String(inspection.condition).replaceAll("_", " ")}`, tone: inspection.condition === "ok" ? "green" : "yellow" });
  }
  for (const report of state.maintenance.filter((item) => item.vehicle_id === vehicleId)) {
    events.push({ at: report.created_at, label: `Maintenance: ${String(report.category).replaceAll("_", " ")} (${String(report.status).replaceAll("_", " ")})`, tone: report.status === "resolved" ? "green" : "yellow" });
  }
  return events
    .filter((event) => event.at)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 12);
}

function renderOperatorDialog(operatorId) {
  const row = latestAnalysis?.rows.find((item) => item.operator_id === operatorId);
  if (!row) { el.operatorDialog.close(); openOperatorId = null; return; }
  const operator = row.operator;
  const phone = personPhone(row.person_id);
  const performance = state.dailyPerformance.filter((record) => record.operator_id === operatorId);
  const acceptance = performance.length
    ? performance.reduce((sum, record) => sum + Number(record.acceptance_pct || 0), 0) / performance.length
    : null;
  const mileage = state.mileageReconciliations.filter((record) => record.operator_id === operatorId);
  const timeline = operatorTimeline(operatorId, operator?.vehicle_id);
  const target = Number(row.range_revenue_target_ngn ?? row.daily_revenue_target_ngn ?? 0);
  const revenue = Number(row.net_earnings_ngn || 0);
  const progress = target ? Math.min(100, Math.round(revenue / target * 100)) : 0;

  el.operatorDialogTitle.textContent = personName(row.person_id);
  el.operatorDialogBody.innerHTML = `
    <div class="sheet-status">
      <span class="status-dot ${escapeHtml(row.current_status)}"></span>${escapeHtml(String(row.current_status).replaceAll("_", " "))}
      <span class="pace-status ${escapeHtml(row.pace_status || "none")}">${escapeHtml(String(row.pace_status || "not available").replaceAll("_", " "))}</span>
      <small>${escapeHtml(row.vehicle_plate || "No vehicle")} · ${escapeHtml(row.vehicle_type || "unassigned")}</small>
    </div>
    <div class="progress-label"><span>${money(revenue)} of ${money(target)} target</span><strong>${progress}%</strong></div>
    <div class="progress-track"><span style="width:${progress}%"></span></div>
    <dl class="sheet-stats">
      <div><dt>Trips</dt><dd>${Number(row.trips_total)}</dd></div>
      <div><dt>Hours</dt><dd>${Number(row.hours_online).toFixed(1)}</dd></div>
      <div><dt>Acceptance</dt><dd>${acceptance === null ? "—" : `${acceptance.toFixed(0)}%`}</dd></div>
      <div><dt>Net Earnings</dt><dd>${money(row.net_earnings_ngn)}</dd></div>
    </dl>
    <div class="platform-line">${(row.platforms || []).map((platform) => `<span class="${platform.vehicle_type === "car" ? "car" : "bike"}">${escapeHtml(platform.display_name)}</span>`).join("") || "<span>No platform feed</span>"}</div>
    <div class="sheet-actions row-actions">
      ${phone ? `<a class="call-button" href="tel:${escapeHtml(phone)}">📞 Call</a>` : ""}
      <button type="button" class="ghost" data-reset-pin="${escapeHtml(row.operator_id)}">Reset PIN</button>
      ${row.alerts.filter((alert) => alert.resolution_status !== "resolved").length ? "" : `<span class="pill resolved">No open alerts</span>`}
    </div>
    ${row.alerts.length ? `<h3>Alerts</h3><div class="alert-list">${row.alerts.map((alert) => alertRow(alert)).join("")}</div>` : ""}
    ${row.openIncidents.length ? `<h3>Open incidents</h3><div class="alert-list">${row.openIncidents.map((incident) => `
      <article class="alert-row tier-2">
        <div><strong>${escapeHtml(String(incident.incident_type).replaceAll("_", " "))}</strong><small>${timeOf(incident.occurred_at)}</small></div>
        <div><span class="pill ${escapeHtml(incident.status)}">${escapeHtml(incident.status)}</span></div>
      </article>`).join("")}</div>` : ""}
    ${mileage.length ? `<h3>Fuel &amp; mileage</h3><div class="mileage-list">${mileage.map((record) => `
      <article class="mileage-row">
        <div><strong>${escapeHtml(record.operating_date || state.dateTo)}</strong></div>
        <dl>
          <div><dt>Issued</dt><dd>${record.fuel_quantity === null ? "Not confirmed" : `${Number(record.fuel_quantity)} ${escapeHtml(record.fuel_unit)}`}</dd></div>
          <div><dt>Expected</dt><dd>${record.expected_distance_km === null ? "—" : `${Number(record.expected_distance_km)} km`}</dd></div>
          <div><dt>Official</dt><dd>${record.official_distance_km === null ? "—" : `${Number(record.official_distance_km)} km`}</dd></div>
        </dl>
      </article>`).join("")}</div>` : ""}
    <h3>Today's timeline</h3>
    <ol class="timeline">
      ${timeline.length ? timeline.map((event) => `
        <li class="tone-${event.tone}"><span>${timeOf(event.at)}</span>${escapeHtml(event.label)}</li>`).join("")
        : `<li class="tone-green"><span>—</span>No recorded events in this range yet.</li>`}
    </ol>`;
  if (!el.operatorDialog.open) el.operatorDialog.showModal();
}

/* ---------- data refresh ---------- */

// allowClamp: on first load only, snap an empty date range to the most recent
//   day that has data, so the supervisor isn't greeted by a blank board.
//   An explicit date pick is always honoured (shown empty if empty).
// rangeBanner: label the notice with the ACTUAL queried range, computed after
//   any clamp, so the banner can never disagree with the data on screen.
async function refresh(message = "Connected to Fleximotion Ops.", { allowClamp = false, rangeBanner = false, quiet = false } = {}) {
  if (!quiet) setConnection("", "Connecting");
  if (!quiet) setNotice("Loading amoeba data...");
  const [people, operators, allPerformance, todayCheckins] = await Promise.all([
    foundation("/identity/v1/people"),
    ops("/ops/v1/operators"),
    ops("/ops/v1/daily-performance"),
    ops(`/ops/v1/checkins?check_in_date=${lagosToday()}`).catch(() => ({ data: [] }))
  ]);
  // Who is viewing: the logged-in user (deployed = a real per-user session). A
  // ?actorPersonId= query param still wins for testing. Local dev uses the shared
  // service token (no human session), so fall back to the demo shim there.
  let sessionPersonId = null;
  try {
    const me = await foundation("/identity/v1/me");
    if (me && me.actor_type === "human" && me.person_id) sessionPersonId = me.person_id;
  } catch { /* no session — local dev / service token */ }
  if (!query.get("actorPersonId")) {
    actorPersonId = sessionPersonId
      || people.data.find((person) => person.display_name.toLowerCase() === "tunde")?.person_id
      || operators.data.find((operator) => operator.supervisor_person_id)?.supervisor_person_id
      || actorPersonId;
  }
  const assigned = operators.data.filter((operator) => operator.supervisor_person_id === actorPersonId);
  const assignedIds = new Set(assigned.map((operator) => operator.operator_id));
  // A day with a check-in counts as a day "with data" even before any trips are
  // recorded, so opening the app on a fresh morning stays on today (where the
  // pending check-in lives) instead of clamping back to the last day with trips.
  const todayHasCheckin = (todayCheckins.data || []).some((row) => assignedIds.has(row.operator_id));
  const availableDates = [...new Set([
    ...(todayHasCheckin ? [lagosToday()] : []),
    ...allPerformance.data
      .filter((record) => assignedIds.has(record.operator_id))
      .map((record) => String(record.record_date).slice(0, 10))
  ])].sort().reverse();
  let dateFrom = el.dateFrom.value || el.dateTo.value || lagosToday();
  let dateTo = el.dateTo.value || dateFrom;
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom];
  const rangeHasData = availableDates.some((date) => date >= dateFrom && date <= dateTo);
  if (allowClamp && !rangeHasData && availableDates.length) {
    dateFrom = availableDates[0];
    dateTo = availableDates[0];
  }
  el.dateFrom.value = dateFrom;
  el.dateTo.value = dateTo;
  const range = `date_from=${dateFrom}&date_to=${dateTo}`;
  const operatingDate = dateTo;
  const [teamBoard, pacing, alerts, fuelIssues, mileageReconciliations, incidents, inspections, compliance, maintenance, vehicles, closeouts, deliveryBatches, deliveryAssignments, deliveryExceptions, deliveryCustomers, revenueSources, deliveryStops, deliverySummary, vehiclePositions, integrationStatus, attendanceCheckins, leaderboardPage, topAwards, modeDeviations, attendancePolicy, attendanceSummary, accidents, accidentConfig, sos, fleetPolicy] = await Promise.all([
    ops(`/ops/v1/team-board?${range}`),
    ops(`/ops/v1/pacing?record_date=${operatingDate}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/alerts?${range}`),
    ops(`/ops/v1/fuel-issues?${range}`),
    ops(`/ops/v1/mileage-reconciliations?${range}`),
    ops("/ops/v1/incidents"),
    ops("/ops/v1/inspections"),
    ops("/ops/v1/inspections/compliance"),
    ops("/ops/v1/maintenance-reports"),
    ops("/ops/v1/vehicles"),
    ops(`/ops/v1/daily-closeouts?record_date=${dateTo}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/delivery-batches?${range}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/delivery-assignments?${range}`).catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-exceptions").catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-customers").catch(() => ({ data: [] })),
    ops("/ops/v1/revenue-sources").catch(() => ({ data: [] })),
    ops(`/ops/v1/delivery-stops?${range}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/delivery-summary?${range}`).catch(() => null),
    ops("/ops/v1/vehicle-positions").catch(() => ({ positions: [], no_feed: [] })),
    ops("/ops/v1/integration-status").catch(() => ({ integrations: [] })),
    ops(`/ops/v1/checkins?${range}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/leaderboard?period_start=${operatingDate}&period_end=${operatingDate}`).catch(() => null),
    ops(`/ops/v1/top-performer/awards?record_date=${operatingDate}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/onboarding/mode-deviations?record_date=${operatingDate}`).catch(() => ({ data: [] })),
    ops("/ops/v1/attendance-policy").catch(() => null),
    ops(`/ops/v1/attendance-summary?${range}`).catch(() => null),
    ops("/ops/v1/accidents"),
    ops("/ops/v1/accidents/config"),
    ops("/ops/v1/sos"),
    ops("/ops/v1/fleet-policy").catch(() => null)
  ]);
  const assignedAmoebas = new Set(assigned.map((operator) => operator.amoeba_id));
  const scopedVehicles = vehicles.data.filter((vehicle) => vehicle.status === "active" && assignedAmoebas.has(vehicle.amoeba_id));
  const scopedVehicleIds = new Set(scopedVehicles.map((vehicle) => vehicle.vehicle_id));
  Object.assign(state, {
    people: people.data,
    operators: assigned,
    attendanceCheckins: (attendanceCheckins.data || []).filter((row) => assignedIds.has(row.operator_id)),
    dateFrom,
    dateTo,
    alerts: alerts.data.filter((alert) => assignedIds.has(alert.operator_id)),
    teamBoard: teamBoard.data.filter((item) => assignedIds.has(item.operator_id)),
    pacing: (pacing.data || []).filter((item) => assignedIds.has(item.operator_id)),
    topAwards: (topAwards.data || []).filter((a) => assignedAmoebas.has(a.amoeba_id)),
    modeDeviations: (modeDeviations.data || []).filter((d) => assignedIds.has(d.operator_id) || assignedAmoebas.has(d.amoeba_id)),
    dailyPerformance: allPerformance.data.filter((record) => {
      const recordDate = String(record.record_date).slice(0, 10);
      return assignedIds.has(record.operator_id) && recordDate >= dateFrom && recordDate <= dateTo;
    }),
    fuelIssues: fuelIssues.data.filter((record) => assignedIds.has(record.operator_id)),
    mileageReconciliations: mileageReconciliations.data.filter((record) => assignedIds.has(record.operator_id)),
    incidents: incidents.data.filter((incident) => assignedIds.has(incident.operator_id)),
    accidents: accidents.data.filter((accident) => assignedIds.has(accident.operator_id)),
    accidentConfig,
    fleetPolicy,
    sos: sos.data.filter((item) => assignedIds.has(item.operator_id)),
    inspections: inspections.data.filter((inspection) => scopedVehicleIds.has(inspection.vehicle_id)),
    compliance: {
      ...compliance,
      vehicles: compliance.vehicles.filter((vehicle) => scopedVehicleIds.has(vehicle.vehicle_id))
    },
    maintenance: maintenance.data.filter((report) => scopedVehicleIds.has(report.vehicle_id)),
    vehicles: scopedVehicles,
    closeouts: closeouts.data.filter((closeout) => closeout.supervisor_person_id === actorPersonId || assignedAmoebas.has(closeout.amoeba_id)),
    deliveryBatches: deliveryBatches.data.filter((batch) => assignedAmoebas.has(batch.amoeba_id)),
    deliveryAssignments: deliveryAssignments.data.filter((assignment) => assignedIds.has(assignment.operator_id)),
    deliveryExceptions: deliveryExceptions.data.filter((exception) => assignedAmoebas.has(exception.amoeba_id)),
    deliveryCustomers: deliveryCustomers.data,
    revenueSources: revenueSources.data || [],
    deliveryStops: deliveryStops.data,
    deliverySummary,
    // The cockpit check-in queue is today's check-ins — a "now" action, decoupled
    // from whatever historical day the board happens to be showing.
    checkins: (todayCheckins.data || []).filter((row) => assignedIds.has(row.operator_id) || assignedAmoebas.has(row.amoeba_id)),
    // Operators whose on-demand (ride-hailing) data didn't flow for the operating
    // day and who the supervisor hasn't yet confirmed as delivery-only. Scoped to
    // this supervisor's own operators.
    onDemandToConfirm: (leaderboardPage?.data_quality_summary?.unconfirmed_on_demand || [])
      .filter((row) => assignedIds.has(row.operator_id)),
    integrationStatus: (integrationStatus.integrations || []).filter((row) => row.category === "tracker"),
    vehiclePositions: {
      positions: (vehiclePositions.positions || []).filter((row) =>
        (row.supervisor_person_id && row.supervisor_person_id === actorPersonId)
        || assignedAmoebas.has(row.amoeba_id)),
      no_feed: (vehiclePositions.no_feed || []).filter((row) =>
        (row.supervisor_person_id && row.supervisor_person_id === actorPersonId)
        || assignedAmoebas.has(row.amoeba_id))
    },
    attendancePolicy,
    attendanceSummary,
    operatingDate,
    dateFrom,
    dateTo
  });
  render();
  setConnection("connected", "Amoeba data connected");
  if (!quiet) setNotice(rangeBanner ? describeRange() : message);
}

/* ---------- events ---------- */

for (const [kind, form] of [
  ["inspection", el.inspectionForm], ["maintenance", el.maintenanceForm],
  ["sincident", el.incidentForm], ["saccident", el.accidentForm]
]) {
  const input = form.querySelector('input[name="photo"]');
  document.querySelector(`[data-photo-for="${kind}"]`).addEventListener("click", () => input.click());
  input.addEventListener("change", () => { if (input.files[0]) stagePhoto(kind, input.files[0]); });
}

el.incidentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.incidentForm));
  try {
    const mediaIds = await uploadStagedPhoto("sincident", "incident_evidence");
    await ops("/ops/v1/incidents", {
      method: "POST",
      headers: { "Idempotency-Key": key("sincident") },
      body: JSON.stringify({
        operator_id: values.operator_id,
        incident_type: values.incident_type,
        description: values.description,
        required_action: values.required_action || null,
        cost_implication_ngn: values.cost_implication_ngn || null,
        media_ids: mediaIds
      })
    });
    el.incidentForm.reset();
    await refresh("Incident logged.");
  } catch (error) { showError(error); }
});

el.exportDriversCsv.addEventListener("click", () =>
  downloadCsv(`drivers-${state.dateFrom}-to-${state.dateTo}.csv`, DRIVER_COLUMNS, latestDriverMetrics));
el.exportVehiclesCsv.addEventListener("click", () =>
  downloadCsv(`vehicles-${state.dateFrom}-to-${state.dateTo}.csv`, VEHICLE_COLUMNS, latestVehicleMetrics));
el.exportWeeklyCsv.addEventListener("click", () => {
  if (!latestAnalysis) return;
  const columns = ["team", "drivers", "earnings", "target", "targetPct", "trips", "km", "fuelCost", "maintenanceCost", "incidentCost", "contribution", "absent", "incidents", "exceptions"]
    .map((key) => ({ key, label: key === "team" ? "amoeba" : key }));
  downloadCsv(`amoeba-summary-${state.dateFrom}-to-${state.dateTo}.csv`, columns, teamSummaries(latestAnalysis));
});


/* ---------- map toggle + remote power control ---------- */

function setBoardView(mode) {
  const isMap = mode === "map";
  const isPace = mode === "pace";
  const isList = !isMap && !isPace;
  el.boardMapView.hidden = !isMap;
  el.boardPaceView.hidden = !isPace;
  el.teamBoard.hidden = !isList;
  el.boardListExtras.hidden = !isList;
  el.boardListToggle.classList.toggle("active", isList);
  el.boardMapToggle.classList.toggle("active", isMap);
  el.boardPaceToggle.classList.toggle("active", isPace);
  if (isMap) renderVehicleMap();
  if (isPace) renderPaceBoard();
}
el.boardListToggle.addEventListener("click", () => setBoardView("list"));
el.boardMapToggle.addEventListener("click", () => setBoardView("map"));
el.boardPaceToggle.addEventListener("click", () => setBoardView("pace"));

let pendingControl = null;
document.addEventListener("click", (event) => {
  const controlButton = event.target.closest("[data-battery-control]");
  if (!controlButton) return;
  const command = Number(controlButton.dataset.batteryControl);
  pendingControl = {
    vehicleId: controlButton.dataset.controlVehicle,
    plate: controlButton.dataset.controlPlate,
    command
  };
  el.controlDialogTitle.textContent = command === 0 ? "Cut battery power" : "Restore battery power";
  el.controlDialogContext.textContent = `${pendingControl.plate} — ${command === 0
    ? "the bike will stop discharging and cannot be ridden until power is restored."
    : "the bike will be able to discharge and ride again."}`;
  el.controlReason.value = "";
  el.controlOverride.checked = false;
  // The override only appears when it might be needed: a power-off on a
  // bike whose last reading shows movement.
  el.controlOverrideField.hidden = !(command === 0 && controlButton.dataset.controlMoving === "1");
  el.controlDialog.showModal();
});

el.controlDialog.addEventListener("close", async () => {
  if (el.controlDialog.returnValue !== "default" || !pendingControl) return;
  const control = pendingControl;
  pendingControl = null;
  const reason = el.controlReason.value.trim();
  if (!reason) return showError(new Error("A reason is required for every remote power command."));
  try {
    const action = await ops(`/ops/v1/vehicles/${control.vehicleId}/battery-control`, {
      method: "POST",
      headers: { "Idempotency-Key": key("vctrl") },
      body: JSON.stringify({
        command: control.command,
        reason,
        stolen_override: !el.controlOverrideField.hidden && el.controlOverride.checked
      })
    });
    await refresh(action.succeeded
      ? `${control.plate}: ${control.command === 0 ? "power cut" : "power restored"} — ${action.result_detail}`
      : `${control.plate}: command sent but the tracker reported "${action.result_detail}" — check and retry.`);
  } catch (error) { showError(error); }
});

el.alertFilter.addEventListener("change", renderAlerts);
document.getElementById("refreshButton").addEventListener("click", () => refresh().catch(showError));
document.getElementById("closeoutGauge")?.addEventListener("click", () => {
  closeoutDetailOpen = !closeoutDetailOpen;
  const detail = document.getElementById("closeoutDetail");
  if (detail) detail.hidden = !closeoutDetailOpen;
  document.getElementById("closeoutGauge")?.setAttribute("aria-expanded", String(closeoutDetailOpen));
});
const describeRange = () => el.dateFrom.value === el.dateTo.value
  ? `Showing amoeba activity for ${el.dateTo.value}.`
  : `Showing amoeba activity from ${el.dateFrom.value} to ${el.dateTo.value}.`;
el.dateFrom.addEventListener("change", () => { markActiveQuickRange(); refresh(undefined, { rangeBanner: true }).catch(showError); });
el.dateTo.addEventListener("change", () => { markActiveQuickRange(); refresh(undefined, { rangeBanner: true }).catch(showError); });
markActiveQuickRange();

el.fuelIssueForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.fuelIssueForm));
  const operator = state.operators.find((item) => item.operator_id === values.operator_id);
  if (!operator?.vehicle_id) return showError(new Error("Select an operator with an assigned vehicle."));
  try {
    await ops("/ops/v1/fuel-issues", {
      method: "POST",
      headers: { "Idempotency-Key": key("fuel-issue") },
      body: JSON.stringify({
        operator_id: operator.operator_id,
        vehicle_id: operator.vehicle_id,
        operating_date: state.operatingDate,
        quantity: Number(values.quantity),
        unit: values.unit || "litres",
        total_cost_ngn: values.total_cost_ngn ? Number(values.total_cost_ngn) : null,
        notes: values.notes || null
      })
    });
    el.fuelIssueForm.reset();
    await refresh("Fuel issue confirmed.");
  } catch (error) { showError(error); }
});

// --- Recent fuel issues + receipt / actual-cost capture (Phase E) ---
function fuelComparisonPill(cmp) {
  if (!cmp || cmp.status === "unknown") return `<span class="pill">no policy price</span>`;
  const sign = cmp.variance_pct > 0 ? "+" : "";
  const tone = cmp.status === "over" ? "red" : cmp.status === "under" ? "yellow" : "green";
  return `<span class="pill ${tone}">${money(cmp.policy_price_per_unit_ngn)}/u policy · ${sign}${cmp.variance_pct}%${cmp.status === "over" ? " ⚠" : ""}</span>`;
}

function renderFuelIssueList() {
  const issues = state.fuelIssues || [];
  el.fuelIssueList.innerHTML = issues.length ? issues.map((issue) => {
    const cmp = issue.price_comparison;
    const ppu = issue.price_per_unit_ngn === null || issue.price_per_unit_ngn === undefined ? null : Number(issue.price_per_unit_ngn);
    const priced = ppu !== null
      ? `<span>${money(ppu)}/${escapeHtml(issue.unit)} · ${money(issue.total_cost_ngn)}</span> ${fuelComparisonPill(cmp)}`
      : `<span class="subtle">No receipt / price yet</span>`;
    return `<article class="fuel-issue-row">
      <div><strong>${escapeHtml(personName(issue.person_id))}</strong><small>${escapeHtml(issue.plate || "")} · ${escapeHtml(String(issue.operating_date).slice(0, 10))} · ${Number(issue.quantity)} ${escapeHtml(issue.unit)}</small></div>
      <div class="fuel-issue-cost">${priced}</div>
      <button type="button" class="secondary" data-fuel-receipt="${escapeHtml(issue.fuel_issue_id)}">${ppu !== null ? "Receipt / edit" : "Add receipt"}</button>
    </article>`;
  }).join("") : `<div class="empty">No fuel issues in this range.</div>`;
}

let fuelReceiptIssueId = null;
async function openFuelReceiptDialog(fuelIssueId) {
  const issue = (state.fuelIssues || []).find((i) => i.fuel_issue_id === fuelIssueId);
  if (!issue) return;
  fuelReceiptIssueId = fuelIssueId;
  el.fuelReceiptContext.textContent = `${personName(issue.person_id)} · ${issue.plate || ""} · ${String(issue.operating_date).slice(0, 10)} · ${Number(issue.quantity)} ${issue.unit}`;
  el.fuelReceiptPpu.value = issue.price_per_unit_ngn ?? "";
  el.fuelReceiptTotal.value = issue.total_cost_ngn ?? "";
  el.fuelReceiptFile.value = "";
  el.fuelReceiptResult.textContent = "";
  el.fuelReceiptExisting.innerHTML = `<span class="subtle">Loading receipts…</span>`;
  el.fuelReceiptDialog.showModal();
  try {
    const docs = (await ops(`/ops/v1/documents?owner_type=fuel_issue&owner_id=${encodeURIComponent(fuelIssueId)}`)).data || [];
    el.fuelReceiptExisting.innerHTML = docs.length
      ? `<p class="subtle">Attached:</p>` + docs.map((d) => `<div class="receipt-chip">📎 ${escapeHtml(d.label || d.doc_type)} · ${escapeHtml(String(d.created_at).slice(0, 10))}</div>`).join("")
      : `<span class="subtle">No receipt attached yet.</span>`;
  } catch { el.fuelReceiptExisting.innerHTML = ""; }
}

el.fuelReceiptDialog.addEventListener("close", async () => {
  if (el.fuelReceiptDialog.returnValue !== "default" || !fuelReceiptIssueId) return;
  const id = fuelReceiptIssueId;
  fuelReceiptIssueId = null;
  const file = el.fuelReceiptFile.files[0];
  const ppu = el.fuelReceiptPpu.value ? Number(el.fuelReceiptPpu.value) : null;
  const total = el.fuelReceiptTotal.value ? Number(el.fuelReceiptTotal.value) : null;
  try {
    if (file) {
      if (file.size > 10 * 1024 * 1024) throw new Error("Receipt file is larger than 10MB.");
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(new Error("Could not read the file."));
        reader.readAsDataURL(file);
      });
      await ops("/ops/v1/documents", {
        method: "POST",
        headers: { "Idempotency-Key": key("fuel-receipt-doc") },
        body: JSON.stringify({ owner_type: "fuel_issue", owner_id: id, doc_type: "fuel_receipt", label: "Fuel receipt", content_type: file.type || "application/octet-stream", content_base64: base64 })
      });
    }
    if (ppu !== null || total !== null) {
      await ops(`/ops/v1/fuel-issues/${id}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("fuel-receipt-cost") },
        body: JSON.stringify({ price_per_unit_ngn: ppu, total_cost_ngn: total })
      });
    }
    await refresh("Fuel receipt saved.");
  } catch (error) { showError(error); }
});

el.fuelIssueList.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-fuel-receipt]");
  if (btn) void openFuelReceiptDialog(btn.dataset.fuelReceipt);
});

el.deliveryBatchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.deliveryBatchForm));
  try {
    await ops("/ops/v1/delivery-batches", {
      method: "POST",
      headers: { "Idempotency-Key": key("dbatch") },
      body: JSON.stringify({
        delivery_customer_id: values.delivery_customer_id,
        amoeba_id: values.amoeba_id,
        batch_date: state.dateTo,
        manifest_ref: values.manifest_ref || null,
        expected_count: Number(values.expected_count || 0),
        received_count: Number(values.received_count || 0),
        sorted_count: Number(values.sorted_count || 0)
      })
    });
    el.deliveryBatchForm.reset();
    await refresh("Delivery batch created.");
  } catch (error) { showError(error); }
});

let pendingAction = null;
const dialogTitles = {
  acknowledge: "Acknowledge alert",
  resolve: "Resolve alert",
  escalate: "Escalate to manager"
};
document.addEventListener("click", async (event) => {
  const evidenceButton = event.target.closest("[data-open-evidence]");
  if (evidenceButton) {
    openEvidence(evidenceButton.dataset.openEvidence);
    return;
  }
  const tabButton = event.target.closest("[data-goto-tab]");
  if (tabButton) {
    if (el.operatorDialog.open) { el.operatorDialog.close(); openOperatorId = null; }
    location.hash = `#${tabButton.dataset.gotoTab}`;
    return;
  }
  const operatorButton = event.target.closest("[data-open-operator]");
  if (operatorButton) {
    openOperatorId = operatorButton.dataset.openOperator;
    renderOperatorDialog(openOperatorId);
    return;
  }
  const closeOperator = event.target.closest("[data-close-operator]");
  if (closeOperator) {
    el.operatorDialog.close();
    openOperatorId = null;
    return;
  }
  const resetPinButton = event.target.closest("[data-reset-pin]");
  if (resetPinButton) {
    const operatorId = resetPinButton.dataset.resetPin;
    if (!window.confirm("Reset this rider's sign-in PIN? A new 6-digit PIN is issued and shown once; their current PIN stops working immediately.")) return;
    resetPinButton.disabled = true;
    try {
      const result = await request(opsApiBase, `/ops/v1/operators/${operatorId}/reset-pin`, {
        method: "POST", headers: { "Idempotency-Key": key("pin-reset") }
      });
      revealPin("New PIN", result.pin);
    } catch (error) { setNotice(error.message, true); }
    finally { resetPinButton.disabled = false; }
    return;
  }
  const alertButton = event.target.closest("[data-alert-action]");
  if (alertButton) {
    const alert = state.alerts.find((item) => item.alert_id === alertButton.dataset.alertId);
    pendingAction = { kind: "alert", type: alertButton.dataset.alertAction, alert };
    el.dialogTitle.textContent = dialogTitles[pendingAction.type];
    el.dialogContext.textContent = `${alert.alert_type.replaceAll("_", " ")} · ${personName(alert.person_id)}`;
    el.dialogNotes.value = "";
    el.dialogCostField.hidden = true;
    el.actionDialog.showModal();
    return;
  }
  const incidentButton = event.target.closest("[data-incident-action]");
  if (incidentButton) {
    const incident = state.incidents.find((item) => item.incident_id === incidentButton.dataset.incidentId);
    pendingAction = { kind: "incident", type: incidentButton.dataset.incidentAction, incident };
    el.dialogTitle.textContent = pendingAction.type === "acknowledge" ? "Acknowledge incident" : "Resolve incident";
    el.dialogContext.textContent = `${incident.incident_type.replaceAll("_", " ")} · ${personName(incident.person_id)}`;
    el.dialogNotes.value = "";
    el.dialogCostField.hidden = pendingAction.type !== "resolve";
    el.dialogCost.value = incident.cost_implication_ngn ?? "";
    el.actionDialog.showModal();
    return;
  }
  const sortHeader = event.target.closest("th[data-sort-key]");
  if (sortHeader && sortHeader.dataset.sortKey) {
    const sort = tableSort[sortHeader.dataset.table];
    if (sort.key === sortHeader.dataset.sortKey) sort.dir = -sort.dir;
    else { sort.key = sortHeader.dataset.sortKey; sort.dir = -1; }
    if (latestAnalysis) renderBoard(latestAnalysis);
    return;
  }
  const quickRange = event.target.closest("[data-quick-range]");
  if (quickRange) {
    let from = lagosToday();
    if (quickRange.dataset.quickRange === "7d") {
      from = lagosDaysAgo(6);
    } else if (quickRange.dataset.quickRange === "month") {
      from = lagosMonthStart();
    }
    el.dateFrom.value = from;
    el.dateTo.value = lagosToday();
    markActiveQuickRange();
    refresh(undefined, { rangeBanner: true }).catch(showError);
    return;
  }
  const deviationButton = event.target.closest("[data-deviation-decision]");
  if (deviationButton) {
    try {
      await ops(`/ops/v1/alerts/${deviationButton.dataset.alertId}/deviation-reason/review`, {
        method: "POST",
        headers: { "Idempotency-Key": key("deviation-review") },
        body: JSON.stringify({ decision: deviationButton.dataset.deviationDecision })
      });
      await refresh(`Operator reason ${deviationButton.dataset.deviationDecision}.`);
    } catch (error) { showError(error); }
    return;
  }
  const maintenanceButton = event.target.closest("[data-maintenance-status]");
  if (maintenanceButton) {
    const status = maintenanceButton.dataset.maintenanceStatus;
    const costInput = status === "resolved" ? prompt("Repair cost in ₦ (leave blank if none):", "") : null;
    try {
      await ops(`/ops/v1/maintenance-reports/${maintenanceButton.dataset.maintenanceId}/status`, {
        method: "POST",
        headers: { "Idempotency-Key": key("maintenance-status") },
        body: JSON.stringify({
          status,
          cost_ngn: costInput ? Number(costInput) : null,
          resolution_notes: status === "resolved" ? "Resolved from supervisor console." : null
        })
      });
      await refresh(status === "resolved" ? "Maintenance resolved." : "Repair started.");
    } catch (error) { showError(error); }
    return;
  }
  const assignDriver = event.target.closest("[data-assign-driver]");
  if (assignDriver) {
    const batchId = assignDriver.dataset.assignDriver;
    const operatorId = document.querySelector(`[data-assign-operator-select="${batchId}"]`)?.value;
    const count = Number(document.querySelector(`[data-assign-count="${batchId}"]`)?.value || 0);
    try {
      await ops(`/ops/v1/delivery-batches/${batchId}/assignments`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dassign") },
        body: JSON.stringify({ operator_id: operatorId, assigned_count: count })
      });
      await refresh("Driver assigned.");
    } catch (error) { showError(error); }
    return;
  }
  const saveAssignment = event.target.closest("[data-save-assignment]");
  if (saveAssignment) {
    const assignmentId = saveAssignment.dataset.saveAssignment;
    const wrap = document.querySelector(`[data-assignment-inputs="${assignmentId}"]`);
    const payload = {};
    for (const input of wrap.querySelectorAll("input[data-field]")) payload[input.dataset.field] = Number(input.value || 0);
    try {
      await ops(`/ops/v1/delivery-assignments/${assignmentId}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("dprogress") },
        body: JSON.stringify({ ...payload, status: "out_for_delivery" })
      });
      await refresh("Delivery progress saved.");
    } catch (error) { showError(error); }
    return;
  }
  const addException = event.target.closest("[data-add-dexception]");
  if (addException) {
    const batchId = addException.dataset.addDexception;
    try {
      const mediaIds = await uploadStagedPhoto("dexception", "delivery_exception_evidence");
      await ops(`/ops/v1/delivery-batches/${batchId}/exceptions`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dexception") },
        body: JSON.stringify({
          category: document.querySelector(`[data-exception-category="${batchId}"]`)?.value,
          note: document.querySelector(`[data-exception-note="${batchId}"]`)?.value || null,
          media_ids: mediaIds
        })
      });
      await refresh("Delivery exception recorded.");
    } catch (error) { showError(error); }
    return;
  }
  const resolveDexception = event.target.closest("[data-resolve-dexception]");
  if (resolveDexception) {
    try {
      await ops(`/ops/v1/delivery-exceptions/${resolveDexception.dataset.resolveDexception}/resolve`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dresolve") },
        body: JSON.stringify({ resolution_notes: "Resolved from supervisor console." })
      });
      await refresh("Delivery exception resolved.");
    } catch (error) { showError(error); }
    return;
  }
  const confirmAssignment = event.target.closest("[data-confirm-assignment]");
  if (confirmAssignment) {
    try {
      await ops(`/ops/v1/delivery-assignments/${confirmAssignment.dataset.confirmAssignment}/confirm`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dconfirm") },
        body: JSON.stringify({})
      });
      await refresh("Rider figures confirmed.");
    } catch (error) { showError(error); }
    return;
  }
  const confirmNoOnDemand = event.target.closest("[data-confirm-no-on-demand]");
  if (confirmNoOnDemand) {
    try {
      await ops("/ops/v1/on-demand-confirmations", {
        method: "POST",
        headers: { "Idempotency-Key": key("odconfirm") },
        body: JSON.stringify({ operator_id: confirmNoOnDemand.dataset.confirmNoOnDemand, record_date: state.operatingDate })
      });
      await refresh("Confirmed: no on-demand work that day.");
    } catch (error) { showError(error); }
    return;
  }
  const importManifest = event.target.closest("[data-import-manifest]");
  if (importManifest) {
    const batchId = importManifest.dataset.importManifest;
    const assignmentId = document.querySelector(`[data-manifest-driver="${batchId}"]`)?.value;
    if (!assignmentId) return showError(new Error("Assign a driver first, then import their stops."));
    const lines = (document.querySelector(`[data-manifest-rows="${batchId}"]`)?.value || "")
      .split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return showError(new Error("Paste at least one stop line."));
    const stops = lines.map((line, index) => {
      const [customer, address, phone, parcels] = line.split(",").map((part) => part?.trim());
      return {
        sequence: index + 1, customer_name: customer, address: address || null,
        phone: phone || null, parcel_count: Number(parcels) || 1, assignment_id: assignmentId
      };
    });
    try {
      await ops(`/ops/v1/delivery-batches/${batchId}/stops`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dstops") },
        body: JSON.stringify({ stops })
      });
      await refresh(`${stops.length} stop${stops.length === 1 ? "" : "s"} imported.`);
    } catch (error) { showError(error); }
    return;
  }
  const closeBatch = event.target.closest("[data-close-batch]");
  if (closeBatch) {
    if (!window.confirm("Close this batch? Its counts will be locked.")) return;
    try {
      await ops(`/ops/v1/delivery-batches/${closeBatch.dataset.closeBatch}/close`, {
        method: "POST",
        headers: { "Idempotency-Key": key("dclose") },
        body: JSON.stringify({})
      });
      await refresh("Batch closed and locked.");
    } catch (error) { showError(error); }
    return;
  }
  const showCloseoutDay = event.target.closest("[data-show-closeout-day]");
  if (showCloseoutDay) {
    el.dateFrom.value = showCloseoutDay.dataset.showCloseoutDay;
    el.dateTo.value = showCloseoutDay.dataset.showCloseoutDay;
    await refresh(undefined, { rangeBanner: true }).catch(showError);
    return;
  }
  const closeoutButton = event.target.closest("[data-submit-closeout]");
  if (closeoutButton) {
    const amoebaId = closeoutButton.dataset.submitCloseout;
    closeoutMessage(amoebaId, "");
    // End-of-day closeout only opens in the evening window.
    const { start, end } = closeoutWindow();
    const hour = lagosHourNow();
    if (!(start <= end ? hour >= start && hour < end : hour >= start || hour < end)) {
      const clock = (h) => `${String(h).padStart(2, "0")}:00`;
      closeoutMessage(amoebaId, `Closeout opens at ${clock(start)} and closes at ${clock(end)} (Lagos). Come back this evening.`);
      return;
    }
    const note = document.querySelector(`[data-closeout-note="${amoebaId}"]`)?.value.trim() || null;
    // Critical issues can be submitted as exceptions but never silently:
    // the supervisor must say why the day is ending with them open.
    if (Number(closeoutButton.dataset.criticalCount || 0) > 0 && !note) {
      closeoutMessage(amoebaId, "Explain the critical issues in the note before submitting — they will appear in the manager's escalation view.");
      return;
    }
    closeoutButton.disabled = true;
    closeoutButton.textContent = "Submitting…";
    try {
      const openCount = state.alerts.filter((alert) =>
        ["open", "escalated"].includes(alert.resolution_status)).length;
      await ops("/ops/v1/daily-closeouts", {
        method: "POST",
        headers: { "Idempotency-Key": key("closeout") },
        body: JSON.stringify({
          record_date: state.dateTo,
          amoeba_id: amoebaId,
          unresolved_alert_count: openCount,
          notes: note
        })
      });
      await refresh("Closeout submitted.");
    } catch (error) {
      closeoutButton.disabled = false;
      closeoutButton.textContent = "Submit closeout";
      // A rejected closeout is a business outcome — keep it on the card and
      // leave the connection indicator alone.
      closeoutMessage(amoebaId, `Couldn't submit closeout: ${error.message}`);
    }
  }
});

el.actionDialog.addEventListener("close", async () => {
  if (el.actionDialog.returnValue !== "default" || !pendingAction) return;
  const notes = el.dialogNotes.value.trim();
  try {
    if (pendingAction.kind === "alert") {
      const { type, alert } = pendingAction;
      await ops(`/ops/v1/alerts/${alert.alert_id}/${type}`, {
        method: "POST",
        headers: { "Idempotency-Key": key(`alert-${type}`) },
        body: JSON.stringify(type === "resolve" ? { resolution_notes: notes || "Action completed." } : { note: notes })
      });
      await refresh(type === "resolve" ? "Alert resolved." : type === "escalate" ? "Alert escalated to manager." : "Alert acknowledged.");
    } else {
      const { type, incident } = pendingAction;
      await ops(`/ops/v1/incidents/${incident.incident_id}/${type}`, {
        method: "POST",
        headers: { "Idempotency-Key": key(`incident-${type}`) },
        body: JSON.stringify(type === "resolve"
          ? {
            resolution_notes: notes || "Handled in the field.",
            cost_implication_ngn: el.dialogCost.value === "" ? undefined : Number(el.dialogCost.value)
          }
          : {})
      });
      await refresh(type === "resolve" ? "Incident resolved." : "Incident acknowledged.");
    }
  } catch (error) { showError(error); }
  pendingAction = null;
});

el.inspectionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.inspectionForm));
  try {
    const mediaIds = await uploadStagedPhoto("inspection", "inspection_evidence");
    await ops("/ops/v1/inspections", {
      method: "POST",
      headers: { "Idempotency-Key": key("inspection") },
      body: JSON.stringify({
        vehicle_id: values.vehicle_id,
        odometer_km: values.odometer_km || null,
        fuel_level_pct: values.fuel_level_pct || null,
        condition: values.condition,
        notes: values.notes || null,
        media_ids: mediaIds
      })
    });
    el.inspectionForm.reset();
    await refresh("Inspection submitted.");
  } catch (error) { showError(error); }
});

el.maintenanceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.maintenanceForm));
  try {
    const mediaIds = await uploadStagedPhoto("maintenance", "maintenance_evidence");
    await ops("/ops/v1/maintenance-reports", {
      method: "POST",
      headers: { "Idempotency-Key": key("maintenance") },
      body: JSON.stringify({
        vehicle_id: values.vehicle_id,
        category: values.category,
        description: values.description || null,
        media_ids: mediaIds
      })
    });
    el.maintenanceForm.reset();
    await refresh("Maintenance issue reported.");
  } catch (error) { showError(error); }
});

function showError(error) {
  unlockSubmitButtons();
  setConnection("error", "Connection issue");
  setNotice(error.message, true);
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("./service-worker.js").catch(() => {});

/* ---------- SOS web-push opt-in (per device) ---------- */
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
      status.textContent = "This browser can't show alerts. On iPhone, add this app to your Home Screen first.";
      return;
    }
    if (push.permission() === "denied") {
      button.hidden = true;
      status.textContent = "Alerts are blocked — turn them on for this site in your browser settings.";
      return;
    }
    const on = await push.isSubscribed();
    button.hidden = false;
    button.textContent = on ? "Turn off" : "Turn on";
    button.dataset.on = on ? "1" : "";
    status.textContent = on ? "On — you'll get an SOS even when this app is closed." : "Off — turn on to get SOS pushes on this device.";
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    const wasOn = button.dataset.on === "1";
    status.textContent = wasOn ? "Turning off…" : "Turning on…";
    try {
      if (wasOn) await push.disable(opsApiBase, token);
      else await push.enable(opsApiBase, token);
    } catch (error) {
      status.textContent = error.message || "Could not change alert settings.";
    } finally {
      button.disabled = false;
      await paint();
    }
  });
  void paint();
}
setupSosPush();

refresh(undefined, { allowClamp: true }).catch(showError);

// Auto-refresh so operator check-ins and SOS surface without a manual tap.
// Quiet (no banner/connection flashing), and skipped while the supervisor is
// mid-input or has a dialog open so a full re-render can't wipe a typed note.
setInterval(() => {
  const busy = document.hidden
    || document.querySelector("dialog[open]")
    || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement && document.activeElement.tagName);
  if (!busy) refresh(undefined, { quiet: true }).catch(() => {});
}, 20000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh(undefined, { quiet: true }).catch(() => {});
});
