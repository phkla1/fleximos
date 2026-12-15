const state = {
  people: [],
  users: [],
  roleAssignments: [],
  amoebas: [],
  sites: [],
  operators: [],
  vehicles: [],
  platformAccounts: [],
  alerts: [],
  teamBoard: [],
  dailyPerformance: [],
  ingestionRuns: [],
  paceProfiles: [],
  economicsPolicies: [],
  efficiencyPolicies: [],
  trackerInventory: null,
  integrationStatus: [],
  vehiclePositions: { positions: [], no_feed: [] },
  scheduledJobs: [],
  scheduledJobRuns: [],
  dailyReports: [],
  notificationDeliveries: [],
  teams: [],
  alertGroups: [],
  serviceHealth: null,
  deliveryCustomers: [],
  revenueSources: [],
  allocatedPrices: [],
  onboardingRampProfiles: [],
  cohorts: [],
  onboardingSettings: { cohort_anchor_dow: 3 },
  topPerformerSettings: { enabled: true, amount_ngn: 2000, threshold_ngn: 28000 },
  unmatchedDrivers: [],
  cohortBoard: [],
  supervisorOnboardings: [],
  accommodation: [],
  people: [],
  operatingDate: null,
  jobFilter: ""
};

// Row currently in inline-edit mode in the delivery-customer list.
let editingCustomerId = null;

const el = Object.fromEntries(
  [
    "notice", "connectionText", "activeOperatorCount", "openAlertCount",
    "activeVehicleCount", "activePlatformCount", "alertList", "operatorList",
    "vehicleList", "operatorForm", "operatorTypeDisplay", "vehicleForm", "alertFilter", "opsApiBase",
    "vehicleTrackerProvider", "vehicleTrackerFieldLabel", "vehicleTrackerDeviceId", "vehicleTrackerHint",
    "foundationApiBase", "apiToken", "actionDialog", "dialogTitle",
    "dialogContext", "dialogNotes", "confirmActionButton", "teamBoard",
    "boardUpdated", "ingestionForm", "performanceRows", "ingestionRuns",
    "paceProfileForm", "paceProfileList", "efficiencyPolicyForm", "efficiencyPolicyList",
    "economicsPolicyForm", "economicsPolicyList",
    "leaderboardConfigForm", "leaderboardConfigSummary",
    "deliveryCustomerList", "allocatedPriceList", "allocatedPriceForm",
    "revenueSourceList", "revenueSourceForm", "revenueSummary", "revenueFormHint",
    "jumiaSessionStatus", "jumiaSessionForm", "jumiaSessionMsg", "jumiaSnippetCopy", "jumiaSnippet",
    "fleetPolicyForm", "fleetPolicySummary",
    "inspectionComplianceSummary", "inspectionComplianceList",
    "jobHealthSummary", "jobHealthMetrics", "scheduledJobList", "scheduledJobRuns",
    "jobFilterSummary", "rosterGapList",
    "dateFrom", "dateTo",
    "teamDialog", "teamDialogTitle", "teamDialogSummary", "teamOperatorList",
    "operatorSummaryCount", "vehicleSummaryCount", "performanceAmoebaFilter",
    "performanceOperatorFilter", "performanceRangeLabel", "performanceMetric",
    "perfFrom", "perfTo",
    "perfRiderChart", "perfRiderTrend", "perfAmoebaChart", "perfAmoebaTrend",
    "attFrom", "attTo", "attAmoeba", "attendanceRows", "attendanceSummary",
    "alertGroupDialog", "alertGroupDialogTitle",
    "alertGroupDialogSummary", "alertGroupList",
    "vehicleAmoebaFilter", "vehicleSearch", "vehicleFilterSummary",
    "operatorAmoebaFilter", "operatorSearch",
    "operatorFilterSummary", "reportForm", "reportList", "reportDialog",
    "reportDialogTitle", "reportDialogSummary", "reportDialogRows",
    "onboardingRampList", "onboardingRampForm", "cohortList", "onboardingSettingsForm",
    "cohortMemberForm", "supervisorOnboardingList", "supervisorOnboardingForm",
    "topPerformerSettingsForm", "topPerformerSettingsSummary",
    "unmatchedDriverList", "unmatchedCount",
    "noMappingCount", "noVehicleCount", "vehicleMismatchCount", "vehicleMismatchList",
    "mappingCoverage", "mappingCoverageSummary", "mappingQueueCount",
    "mappingCourierList", "mappingCourierCount",
    "mappingRegistry", "mappingRegistrySearch", "mappingRegistryCount",
    "cohortBoard", "cohortBoardUpdated",
    "accommodationList", "accommodationBedsSummary",
    "platformDialog", "platformForm", "platformDialogContext", "platformDialogResult",
    "docDialog", "docForm", "docList", "docDialogTitle", "docDialogContext", "docDialogResult",
    "inventoryForm", "inventoryList", "inventoryVehicleSelect", "inventorySummaryCount",
    "inventoryCategoryFilter", "inventoryStatusFilter", "inventorySearch", "inventoryFilterSummary",
    "platformMapAccount", "platformMapFile", "platformMapPreview", "platformMapCommit",
    "platformMapResult", "platformMapReport"
  ].map((id) => [id, document.getElementById(id)])
);

const query = new URLSearchParams(location.search);
el.opsApiBase.value = query.get("opsApiBase") || window.flexiServiceBase("ops", 4030);
el.foundationApiBase.value = query.get("foundationApiBase") || window.flexiServiceBase("foundation", 4010);
el.apiToken.value = window.flexiServiceToken();

document.getElementById("todayLabel").textContent = new Intl.DateTimeFormat("en-NG", {
  dateStyle: "full",
  timeZone: "Africa/Lagos"
}).format(new Date());
// Current date in Lagos (WAT). A function, not a load-time constant, so a tab
// left open across midnight still reads the real "today" on every use.
const lagosToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit"
}).format(new Date());
el.ingestionForm.elements.record_date.value = lagosToday();
el.dateFrom.value = lagosToday();
el.dateTo.value = lagosToday();
// The performance panel defaults to the last 7 days (its own range).
el.perfTo.value = lagosToday();
(() => { const d = new Date(`${lagosToday()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 6); el.perfFrom.value = d.toISOString().slice(0, 10); })();
// Attendance register defaults to the last 7 days too.
el.attTo.value = lagosToday();
(() => { const d = new Date(`${lagosToday()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 6); el.attFrom.value = d.toISOString().slice(0, 10); })();
el.paceProfileForm.elements.effective_from.value = lagosToday();
el.efficiencyPolicyForm.elements.effective_from.value = lagosToday();
el.economicsPolicyForm.elements.effective_from.value = lagosToday();
el.allocatedPriceForm.elements.effective_from.value = lagosToday();
el.onboardingRampForm.elements.effective_from.value = lagosToday();
el.supervisorOnboardingForm.elements.start_date.value = lagosToday();

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function humanize(value) {
  const text = String(value || "").replaceAll("_", " ");
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : "";
}

function setNotice(message, error = false) {
  el.notice.textContent = message;
  el.notice.classList.toggle("error", error);
}

function setConnection(status, text) {
  // Connection status now lives in the sidebar rail foot (conn-dot + text).
  const state = status === "connected" ? "ok" : status === "error" ? "bad" : "";
  const dot = document.getElementById("connectionDot");
  if (window.AdminKit) AdminKit.setConnection(dot, el.connectionText, state, text);
  else { if (dot) dot.className = "conn-dot" + (state ? " " + state : ""); el.connectionText.textContent = text; }
}

function key(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function request(base, path, options = {}) {
  const response = await fetch(`${base.value.replace(/\/$/, "")}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${el.apiToken.value}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.error?.message || `Request failed: ${response.status}`);
  return body;
}

const ops = (path, options) => request(el.opsApiBase, path, options);
const foundation = (path, options) => request(el.foundationApiBase, path, options);

function nameForPerson(id) {
  if (id === "unassigned") return "Unassigned supervisor";
  return state.people.find((person) => person.person_id === id)?.display_name || id || "Unassigned";
}

function nameForAmoeba(id) {
  if (id === "unassigned") return "Unassigned operating unit";
  return state.amoebas.find((amoeba) => amoeba.amoeba_id === id)?.name || id;
}

function nameForSite(id) {
  return state.sites.find((site) => site.site_id === id)?.name || id;
}

// --- Performance graphs (hand-rolled, matching the analytics console idiom) ---
const PERF_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300"];

function perfMetricValue(record, metric) {
  if (metric === "trips_completed") return Number(record.trips_completed || 0);
  if (metric === "hours_online") return Number(record.hours_online || 0);
  if (metric === "ride_revenue_ngn") return Number(record.ride_revenue_ngn || 0);
  return Number(record.net_earnings_ngn || 0);
}

function perfFmt(value, metric) {
  if (metric === "trips_completed") return Math.round(value).toLocaleString();
  if (metric === "hours_online") return `${Number(value).toFixed(1)}h`;
  return `₦${Math.round(value).toLocaleString()}`;
}

function enumerateDates(from, to) {
  const out = [];
  if (!from || !to) return out;
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  let guard = 0;
  while (cursor <= end && guard++ < 400) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

// Sorted horizontal bars; items = [{ label, value }].
function perfBars(items, metric) {
  if (!items.length) return `<div class="empty">No data in the selected range.</div>`;
  const max = items.reduce((m, it) => Math.max(m, it.value), 0) || 1;
  return items.map((it) => {
    const width = Math.max(2, Math.round((it.value / max) * 100));
    return `<div class="perf-bar-row">
      <span class="perf-bar-name" title="${escapeHtml(it.label)}">${escapeHtml(it.label)}</span>
      <span class="perf-bar-track"><span class="perf-bar-fill" style="width:${width}%"></span></span>
      <span class="perf-bar-val">${escapeHtml(perfFmt(it.value, metric))}</span>
    </div>`;
  }).join("");
}

// One or more day-by-day trend lines; series = [{ label, color, points:[] }].
function perfTrend(series, dates, metric, multi) {
  if (!dates.length || !series.length) return "";
  const W = 320, H = 118, padL = 4, padR = 4, padT = 10, padB = 16;
  let max = 0;
  series.forEach((s) => s.points.forEach((v) => { if (v > max) max = v; }));
  if (max <= 0) max = 1;
  const n = dates.length;
  const xAt = (i) => padL + (n === 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (n - 1));
  const yAt = (v) => padT + (H - padT - padB) * (1 - v / max);
  const lines = series.map((s) => {
    const pts = s.points.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
    const last = s.points[n - 1] || 0;
    return `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
      + `<circle cx="${xAt(n - 1).toFixed(1)}" cy="${yAt(last).toFixed(1)}" r="3" fill="${s.color}" stroke="var(--surface-2)" stroke-width="1.5"/>`;
  }).join("");
  const axis = `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="var(--border-strong)" stroke-width="1"/>`;
  const peak = `<text x="${padL}" y="9" class="perf-axis">${escapeHtml(perfFmt(max, metric))}</text>`;
  const startLbl = `<text x="${padL}" y="${H - 4}" class="perf-axis">${escapeHtml(dates[0].slice(5))}</text>`;
  const endLbl = n > 1 ? `<text x="${W - padR}" y="${H - 4}" text-anchor="end" class="perf-axis">${escapeHtml(dates[n - 1].slice(5))}</text>` : "";
  const legend = multi
    ? `<div class="perf-legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${escapeHtml(s.label)}</span>`).join("")}</div>`
    : "";
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Daily ${multi ? "per-amoeba" : "total"} trend">${axis}${lines}${peak}${startLbl}${endLbl}</svg>${legend}`;
}

// The performance panel has its OWN date range and fetches its OWN data, so
// analysing history here never reloads the rest of the page. Per-rider detail
// is scoped to the selected amoeba server-side; the cross-amoeba comparison
// uses a small per-amoeba rollup — both scale without pulling the whole fleet.
const perf = { from: null, to: null, riderRows: [], amoebaRollup: [], overrides: [] };

function perfApplyPreset(preset) {
  const to = lagosToday();
  const d = new Date(`${to}T00:00:00Z`);
  if (preset === "today") { /* keep to */ }
  else if (preset === "7d") d.setUTCDate(d.getUTCDate() - 6);
  else if (preset === "30d") d.setUTCDate(d.getUTCDate() - 29);
  else if (preset === "month") d.setUTCDate(1);
  el.perfFrom.value = d.toISOString().slice(0, 10);
  el.perfTo.value = to;
  loadPerformancePanel();
}

async function loadPerformancePanel() {
  let from = el.perfFrom.value || el.perfTo.value || lagosToday();
  let to = el.perfTo.value || from;
  if (from > to) [from, to] = [to, from];
  el.perfFrom.value = from; el.perfTo.value = to;
  perf.from = from; perf.to = to;
  const range = `date_from=${from}&date_to=${to}`;
  const amoeba = el.performanceAmoebaFilter.value;
  try {
    const [rollup, riders, overrides] = await Promise.all([
      ops(`/ops/v1/daily-performance/by-amoeba?${range}`).catch(() => ({ data: [] })),
      amoeba ? ops(`/ops/v1/daily-performance?${range}&amoeba_id=${amoeba}`).catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
      amoeba ? ops(`/ops/v1/daily-records/overrides?${range}&amoeba_id=${amoeba}`).catch(() => ({ data: [] })) : Promise.resolve({ data: [] })
    ]);
    perf.amoebaRollup = rollup.data || [];
    perf.riderRows = riders.data || [];
    perf.overrides = overrides.data || [];
    renderPerformancePanel();
  } catch (error) { showError(error); }
}

function renderPerformancePanel() {
  if (!el.performanceRows) return;
  const metric = (el.performanceMetric && el.performanceMetric.value) || "net_earnings_ngn";
  const selectedAmoeba = el.performanceAmoebaFilter.value;
  const selectedOperator = el.performanceOperatorFilter.value;
  const from = perf.from, to = perf.to;
  const dates = enumerateDates(from, to);
  if (el.performanceRangeLabel) {
    el.performanceRangeLabel.textContent = !from ? "Pick a date range above."
      : from === to ? `Cumulative performance · ${to}`
      : `Cumulative performance · ${from} to ${to} (${dates.length} days)`;
  }

  // Cumulative per-rider table (respects the operator sub-filter).
  const correctedRiderIds = new Set((perf.overrides || []).map((item) => item.operator_id));
  const tableRows = perf.riderRows.filter((record) => !selectedOperator || record.operator_id === selectedOperator);
  const riderAgg = new Map();
  tableRows.forEach((record) => {
    let agg = riderAgg.get(record.operator_id);
    if (!agg) {
      agg = { operator_id: record.operator_id, person_id: record.person_id, platforms: new Set(),
        days: new Set(), offered: 0, completed: 0, revenue: 0, net: 0, hours: 0, qualities: new Set() };
      riderAgg.set(record.operator_id, agg);
    }
    if (record.platform_display_name) agg.platforms.add(record.platform_display_name);
    agg.days.add(String(record.record_date).slice(0, 10));
    agg.offered += Number(record.trips_total || 0);
    agg.completed += Number(record.trips_completed || 0);
    agg.revenue += Number(record.ride_revenue_ngn || 0);
    agg.net += Number(record.net_earnings_ngn || 0);
    agg.hours += Number(record.hours_online || 0);
    agg.qualities.add(record.data_quality);
  });
  const riders = [...riderAgg.values()].sort((a, b) => b.net - a.net);
  const recordRows = riders.map((agg) => {
    const completionPct = agg.offered ? Math.round((agg.completed / agg.offered) * 100) : 0;
    const perHour = agg.hours ? agg.net / agg.hours : 0;
    const qualityLabel = agg.qualities.size > 1 ? "mixed" : [...agg.qualities][0] || "—";
    const qualityClass = agg.qualities.size > 1 ? "" : [...agg.qualities][0] || "";
    const corrected = correctedRiderIds.has(agg.operator_id)
      ? ` <span class="corrected-tag" title="One or more days in this range were manually corrected.">corrected</span>` : "";
    return `
    <tr>
      <td>${escapeHtml(nameForPerson(agg.person_id))}</td>
      <td>${escapeHtml([...agg.platforms].join(", "))}</td>
      <td>${agg.days.size}</td>
      <td>${agg.completed.toLocaleString()} / ${agg.offered.toLocaleString()} <small>(${completionPct}%)</small></td>
      <td>₦${Math.round(agg.revenue).toLocaleString()}</td>
      <td>₦${Math.round(agg.net).toLocaleString()}</td>
      <td>${agg.hours.toFixed(1)}</td>
      <td>₦${Math.round(perHour).toLocaleString()}</td>
      <td><span class="quality ${escapeHtml(qualityClass)}">${escapeHtml(qualityLabel)}</span>${corrected}</td>
    </tr>`;
  });
  const coveredIds = new Set(riders.map((agg) => agg.operator_id));
  const missingRows = selectedAmoeba
    ? state.operators
        .filter((operator) => operator.amoeba_id === selectedAmoeba && operator.operator_status === "active")
        .filter((operator) => (!selectedOperator || operator.operator_id === selectedOperator) && !coveredIds.has(operator.operator_id))
        .map((operator) => `
          <tr class="missing-record">
            <td>${escapeHtml(nameForPerson(operator.person_id))}</td>
            <td colspan="8">No performance record ${from === to ? `for ${escapeHtml(to)}` : `between ${escapeHtml(from)} and ${escapeHtml(to)}`} — not reported by any platform feed or manual entry.</td>
          </tr>`)
    : [];
  el.performanceRows.innerHTML = recordRows.length || missingRows.length
    ? recordRows.join("") + missingRows.join("")
    : `<tr><td colspan="9" class="empty">${selectedAmoeba ? "No active operators in this amoeba." : "Choose an amoeba to view its riders, then an operator for detail."}</td></tr>`;

  // Per-rider graphs: all riders in the amoeba (operator sub-filter is table-only).
  const riderScopeEl = document.getElementById("perfRiderScope");
  if (!selectedAmoeba) {
    el.perfRiderChart.innerHTML = `<div class="empty">Choose an amoeba to compare its riders.</div>`;
    el.perfRiderTrend.innerHTML = "";
    if (riderScopeEl) riderScopeEl.textContent = "";
  } else {
    const graphRiders = new Map();
    perf.riderRows.forEach((record) => {
      graphRiders.set(record.operator_id, (graphRiders.get(record.operator_id) || 0) + perfMetricValue(record, metric));
    });
    const riderItems = [...graphRiders.entries()]
      .map(([operatorId, value]) => {
        const row = perf.riderRows.find((record) => record.operator_id === operatorId);
        return { label: nameForPerson(row && row.person_id), value };
      })
      .sort((a, b) => b.value - a.value);
    el.perfRiderChart.innerHTML = perfBars(riderItems, metric);
    const riderDaily = dates.map((date) =>
      perf.riderRows.filter((record) => String(record.record_date).slice(0, 10) === date)
        .reduce((sum, record) => sum + perfMetricValue(record, metric), 0));
    el.perfRiderTrend.innerHTML = riderItems.length
      ? perfTrend([{ label: "Amoeba total", color: PERF_COLORS[0], points: riderDaily }], dates, metric, false)
      : "";
    if (riderScopeEl) riderScopeEl.textContent = `${nameForAmoeba(selectedAmoeba)} · ${el.performanceMetric.selectedOptions[0].text.toLowerCase()}`;
  }

  // Per-amoeba graphs from the rollup: ranked bars for ALL amoebas; a multi-line
  // daily trend limited to the top few so it stays legible.
  const amoebaAgg = new Map();
  perf.amoebaRollup.forEach((record) => {
    const amoebaId = record.amoeba_id || "unassigned";
    let agg = amoebaAgg.get(amoebaId);
    if (!agg) { agg = { amoebaId, total: 0, perDate: new Map() }; amoebaAgg.set(amoebaId, agg); }
    const value = perfMetricValue(record, metric);
    agg.total += value;
    const date = String(record.record_date).slice(0, 10);
    agg.perDate.set(date, (agg.perDate.get(date) || 0) + value);
  });
  const amoebaList = [...amoebaAgg.values()].sort((a, b) => b.total - a.total);
  el.perfAmoebaChart.innerHTML = perfBars(
    amoebaList.map((agg) => ({ label: nameForAmoeba(agg.amoebaId), value: agg.total })), metric);
  const amoebaSeries = amoebaList.slice(0, 6).map((agg, index) => ({
    label: nameForAmoeba(agg.amoebaId), color: PERF_COLORS[index % PERF_COLORS.length],
    points: dates.map((date) => agg.perDate.get(date) || 0)
  }));
  el.perfAmoebaTrend.innerHTML = amoebaSeries.length ? perfTrend(amoebaSeries, dates, metric, true) : "";
}

// --- Attendance register (check-in based) ---
// Per operator over the range: a daily status, plus present/absent totals.
// Absent = no check-in on a past/today date; future days aren't counted.
function attendanceStatusFor(checkin, dateStr, todayStr) {
  if (!checkin) return dateStr <= todayStr ? "absent" : "future";
  if (checkin.status === "rejected") return "rejected";
  if (checkin.status === "pending") return "pending";
  return checkin.geofence_ok === false ? "offsite" : "present";
}
const ATT_MARK = { present: "✓", pending: "•", rejected: "✕", offsite: "!", absent: "–", future: "·" };
function buildAttendance(checkins, operators, dates, todayStr) {
  const byKey = new Map();
  (checkins || []).forEach((item) => byKey.set(`${item.operator_id}|${String(item.check_in_date).slice(0, 10)}`, item));
  return operators.map((operator) => {
    const cells = dates.map((date) => ({
      date,
      status: attendanceStatusFor(byKey.get(`${operator.operator_id}|${date}`), date, todayStr)
    }));
    return {
      operator,
      present: cells.filter((cell) => ["present", "pending", "offsite"].includes(cell.status)).length,
      absent: cells.filter((cell) => cell.status === "absent").length,
      cells
    };
  });
}
function renderAttendance(checkins, { fromEl, toEl, amoebaEl, rowsEl, summaryEl, summary }) {
  const from = fromEl.value, to = toEl.value;
  const dates = enumerateDates(from, to);
  const selectedAmoeba = amoebaEl.value;
  const operators = state.operators
    .filter((operator) => operator.operator_status === "active")
    .filter((operator) => !selectedAmoeba || operator.amoeba_id === selectedAmoeba)
    .sort((a, b) => nameForPerson(a.person_id).localeCompare(nameForPerson(b.person_id)));
  const rows = buildAttendance(checkins, operators, dates, lagosToday());
  rowsEl.innerHTML = rows.length ? rows.map((row) => `
    <tr>
      <td>${escapeHtml(nameForPerson(row.operator.person_id))}</td>
      <td>${escapeHtml(nameForAmoeba(row.operator.amoeba_id))}</td>
      <td><strong>${row.present}</strong></td>
      <td>${row.absent ? `<strong class="att-absent">${row.absent}</strong>` : "0"}</td>
      <td><span class="att-strip">${row.cells.map((cell) => `<span class="att-dot ${cell.status}" title="${escapeHtml(`${cell.date}: ${cell.status}`)}">${ATT_MARK[cell.status]}</span>`).join("")}</span></td>
    </tr>`).join("")
    : `<tr><td colspan="5" class="empty">No active operators in this scope.</td></tr>`;
  if (summaryEl) {
    const totalPresent = rows.reduce((sum, row) => sum + row.present, 0);
    const totalAbsent = rows.reduce((sum, row) => sum + row.absent, 0);
    let bit = `${operators.length} operators · ${dates.length} day${dates.length === 1 ? "" : "s"} · ${totalPresent} present · ${totalAbsent} absent`;
    if (summary && summary.supervisors && summary.supervisors.length) {
      const sups = summary.supervisors; // amoeba filter already applied server-side
      const flagged = sups.filter((s) => s.over_soft_cap);
      const names = flagged.map((s) => nameForPerson(s.supervisor_person_id) || "Unassigned").join(", ");
      const cap = summary.soft_cap !== null && summary.soft_cap !== undefined ? Math.round(summary.soft_cap * 100) : null;
      const tot = sups.reduce((a, s) => a + s.total, 0);
      const onT = sups.reduce((a, s) => a + (s.on_time_pct || 0) / 100 * s.total, 0);
      if (tot > 0) bit += ` · on-time ${Math.round(onT / tot * 1000) / 10}%`;
      bit += flagged.length
        ? ` · ⚠ ${flagged.length} supervisor${flagged.length === 1 ? "" : "s"} over excuse cap${cap !== null ? ` (${cap}%)` : ""}: ${names}`
        : (cap !== null ? ` · no supervisor over the ${cap}% excuse cap` : "");
    }
    summaryEl.textContent = bit;
  }
}
async function loadAttendance() {
  if (!el.attFrom) return;
  let from = el.attFrom.value || el.attTo.value || lagosToday();
  let to = el.attTo.value || from;
  if (from > to) [from, to] = [to, from];
  el.attFrom.value = from; el.attTo.value = to;
  const amoebaQ = el.attAmoeba && el.attAmoeba.value ? `&amoeba_id=${encodeURIComponent(el.attAmoeba.value)}` : "";
  try {
    const [result, summary] = await Promise.all([
      ops(`/ops/v1/checkins?date_from=${from}&date_to=${to}`).catch(() => ({ data: [] })),
      ops(`/ops/v1/attendance-summary?date_from=${from}&date_to=${to}${amoebaQ}`).catch(() => null)
    ]);
    renderAttendance(result.data || [], {
      fromEl: el.attFrom, toEl: el.attTo, amoebaEl: el.attAmoeba, rowsEl: el.attendanceRows, summaryEl: el.attendanceSummary, summary
    });
  } catch (error) { showError(error); }
}

/* -------------------------------- Inventory -------------------------------- */
const INV_CATEGORY_LABEL = { battery: "Battery", charger: "Charger", part: "Part", other: "Other" };
const INV_STATUSES = ["in_stock", "assigned", "faulty", "retired"];
const INV_STATUS_LABEL = { in_stock: "In stock", assigned: "Assigned", faulty: "Faulty", retired: "Retired" };

async function loadInventory() {
  if (!el.inventoryList) return;
  // The add-form's bike picker is drawn from the loaded fleet (VIN first, plate fallback).
  if (el.inventoryVehicleSelect) {
    const opts = (state.vehicles || [])
      .filter((v) => v.tracker_device_id || v.plate)
      .map((v) => `<option value="${escapeHtml(v.vehicle_id)}">${escapeHtml(v.tracker_device_id || v.plate)}${v.plate && v.tracker_device_id ? " · " + escapeHtml(v.plate) : ""}</option>`)
      .join("");
    el.inventoryVehicleSelect.innerHTML = `<option value="">— not fitted —</option>` + opts;
  }
  const params = new URLSearchParams();
  if (el.inventoryCategoryFilter?.value) params.set("category", el.inventoryCategoryFilter.value);
  if (el.inventoryStatusFilter?.value) params.set("status", el.inventoryStatusFilter.value);
  if (el.inventorySearch?.value.trim()) params.set("q", el.inventorySearch.value.trim());
  try {
    const result = await ops(`/ops/v1/inventory?${params.toString()}`);
    renderInventory(result.data || [], result.summary || []);
  } catch (error) { showError(error); }
}

function renderInventory(items, summary) {
  if (el.inventorySummaryCount) el.inventorySummaryCount.textContent = summary.reduce((n, s) => n + Number(s.n || 0), 0);
  if (el.inventoryFilterSummary) {
    el.inventoryFilterSummary.textContent = summary.length
      ? summary.map((s) => `${INV_CATEGORY_LABEL[s.category] || s.category} · ${INV_STATUS_LABEL[s.status] || s.status}: ${s.n}`).join("   ·   ")
      : "No inventory yet.";
  }
  if (!items.length) { el.inventoryList.innerHTML = `<p class="empty">No items match.</p>`; return; }
  const rows = items.map((i) => {
    const bike = i.vehicle_vin
      ? `${escapeHtml(i.vehicle_vin)}${i.vehicle_plate ? " · " + escapeHtml(i.vehicle_plate) : ""}`
      : `<span class="muted">—</span>`;
    const statusSel = `<select data-inv-status="${escapeHtml(i.item_id)}">`
      + INV_STATUSES.map((s) => `<option value="${s}" ${s === i.status ? "selected" : ""}>${INV_STATUS_LABEL[s]}</option>`).join("")
      + `</select>`;
    return `<tr>
      <td>${escapeHtml(INV_CATEGORY_LABEL[i.category] || i.category)}</td>
      <td>${escapeHtml(i.identifier || "—")}</td>
      <td>${escapeHtml(i.make_model || "—")}</td>
      <td>${statusSel}</td>
      <td>${bike}</td>
      <td>${escapeHtml(i.notes || "")}</td>
    </tr>`;
  }).join("");
  el.inventoryList.innerHTML = `<table class="import-table"><thead><tr><th>Category</th><th>Identifier</th><th>Make / model</th><th>Status</th><th>On bike (VIN)</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/* --------------------- Batch platform mapping --------------------- */
let mappingPreview = null;
const MAP_TIER = {
  auto:        { label: "auto",         cls: "ok" },
  confirm:     { label: "confirm",      cls: "warn" },
  no_operator: { label: "no operator",  cls: "warn" },
  no_match:    { label: "no match",     cls: "err" },
  already:     { label: "mapped",       cls: "skip" },
  error:       { label: "error",        cls: "err" }
};

function populatePlatformMapAccounts() {
  if (!el.platformMapAccount) return;
  const prev = el.platformMapAccount.value;
  // List every account — you can map operators to a platform whether or not its
  // auto-ingest connector is currently active. Inactive ones are just flagged.
  const accounts = state.platformAccounts || [];
  el.platformMapAccount.innerHTML = accounts.length
    ? accounts.map((a) => `<option value="${escapeHtml(a.platform_account_id)}">${escapeHtml(a.display_name || a.platform)}${a.is_active === false ? " · inactive" : ""}</option>`).join("")
    : `<option value="">No platform accounts</option>`;
  if (prev && accounts.some((a) => a.platform_account_id === prev)) el.platformMapAccount.value = prev;
}

function activeOperatorOptions(selectedId) {
  const ops = state.operators.filter((o) => o.operator_status === "active")
    .map((o) => ({ id: o.operator_id, name: nameForPerson(o.person_id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return `<option value="">— skip —</option>` + ops.map((o) =>
    `<option value="${escapeHtml(o.id)}" ${o.id === selectedId ? "selected" : ""}>${escapeHtml(o.name)}</option>`).join("");
}

function renderMappingPreview(preview) {
  mappingPreview = preview;
  const s = preview.summary;
  el.platformMapResult.className = "import-summary ok";
  const parts = [`${s.auto} auto`, `${s.confirm} to confirm`];
  if (s.no_operator) parts.push(`${s.no_operator} need an operator record`);
  parts.push(`${s.no_match} no match`, `${s.already} already mapped`);
  if (s.error) parts.push(`${s.error} error`);
  el.platformMapResult.textContent = `${s.total} rows — ${parts.join(", ")}.`;
  const body = preview.rows.map((r, i) => {
    const t = MAP_TIER[r.tier] || MAP_TIER.error;
    const actionable = r.tier === "auto" || r.tier === "confirm" || r.tier === "no_match";
    const opCell = actionable
      ? `<select data-map-op="${i}">${activeOperatorOptions(r.suggested_operator_id || "")}</select>`
      : `<span class="muted">${escapeHtml(r.suggested_operator || r.person_match || "—")}</span>`;
    const tick = actionable ? `<input type="checkbox" data-map-tick="${i}" ${r.tier === "auto" ? "checked" : ""} />` : "";
    const keys = (r.matched_keys && r.matched_keys.length) ? ` <small>[${escapeHtml(r.matched_keys.join("+"))}]</small>` : "";
    return `<tr class="${t.cls}">
      <td>${tick}</td>
      <td><span class="map-tier ${t.cls}">${t.label}</span></td>
      <td>${escapeHtml(r.name || "")}</td>
      <td>${escapeHtml(r.phone || "")}</td>
      <td>${escapeHtml(r.plate || "")}</td>
      <td>${opCell}</td>
      <td>${escapeHtml(r.reason || "")}${keys}</td>
    </tr>`;
  }).join("");
  el.platformMapReport.innerHTML = `<table class="import-table"><thead><tr><th>Map</th><th>Match</th><th>Driver</th><th>Phone</th><th>Plate</th><th>Operator</th><th>Why</th></tr></thead><tbody>${body}</tbody></table>`;
  el.platformMapCommit.disabled = !(s.auto + s.confirm + s.no_match);
}

async function runMappingPreview() {
  const account = el.platformMapAccount.value;
  const file = el.platformMapFile.files[0];
  const resultEl = el.platformMapResult;
  if (!account) { resultEl.className = "import-summary err"; resultEl.textContent = "Pick a platform account."; return; }
  if (!file) { resultEl.className = "import-summary err"; resultEl.textContent = "Choose a report file."; return; }
  if (file.size > 8 * 1024 * 1024) { resultEl.className = "import-summary err"; resultEl.textContent = "File is larger than 8MB."; return; }
  resultEl.className = "import-summary"; resultEl.textContent = "Matching…";
  el.platformMapCommit.disabled = true;
  try {
    const base64 = await new Promise((res, rej) => {
      const reader = new FileReader();
      reader.onload = () => res(String(reader.result).split(",")[1]);
      reader.onerror = () => rej(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    });
    const preview = await ops("/ops/v1/platform-mapping/preview", { method: "POST", body: JSON.stringify({ platform_account_id: account, file_base64: base64 }) });
    renderMappingPreview(preview);
  } catch (error) { resultEl.className = "import-summary err"; resultEl.textContent = `✕ ${error.message}`; }
}

async function runMappingCommit() {
  if (!mappingPreview) return;
  const mappings = [];
  mappingPreview.rows.forEach((r, i) => {
    const tick = document.querySelector(`[data-map-tick="${i}"]`);
    const sel = document.querySelector(`[data-map-op="${i}"]`);
    if (tick && tick.checked && sel && sel.value) mappings.push({ platform_operator_id: r.platform_operator_id, operator_id: sel.value });
  });
  if (!mappings.length) { el.platformMapResult.className = "import-summary err"; el.platformMapResult.textContent = "Tick at least one row and choose its operator."; return; }
  el.platformMapCommit.disabled = true;
  el.platformMapResult.className = "import-summary"; el.platformMapResult.textContent = `Mapping ${mappings.length}…`;
  try {
    const res = await ops("/ops/v1/platform-mapping/commit", { method: "POST", body: JSON.stringify({ platform_account_id: mappingPreview.platform_account_id, mappings }) });
    await refresh(`Mapped ${res.mapped} platform driver${res.mapped === 1 ? "" : "s"}.`);
    await runMappingPreview(); // re-match so mapped rows now show as "mapped"
    el.platformMapResult.className = "import-summary ok";
    el.platformMapResult.textContent = `Mapped ${res.mapped} driver${res.mapped === 1 ? "" : "s"}${res.errors ? `, ${res.errors} error${res.errors === 1 ? "" : "s"}` : ""}.`;
  } catch (error) { el.platformMapResult.className = "import-summary err"; el.platformMapResult.textContent = `✕ ${error.message}`; el.platformMapCommit.disabled = false; }
}

// ---- Mapping surface ------------------------------------------------------
// Attribute platform activity to operators. The ride side (Bolt/inDrive) reuses
// the quarantine queue + registrations; suggestions are confirm-only (we never
// auto-apply a name-similarity match — exact phone/NIN may, names may not).
let mappingView = { registrations: [], wrongPlatformByOp: new Map(), unmappedActive: [] };

// Order-insensitive, punctuation-insensitive name key, so "Oluwaseun Job" and the
// feed's "JOB OLUWASEUN" collapse to the same token set.
function mapNameKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}
function mapPhoneKey(s) { return String(s || "").replace(/\D/g, "").slice(-10); }

function renderMapping() {
  if (!el.unmatchedDriverList) return;
  const operators = state.operators || [];
  const activeOps = operators.filter((o) => o.operator_status === "active");
  const registrations = state.platformRegistrations || [];
  const unmatched = state.unmatchedDrivers || [];
  const peopleById = new Map((state.people || []).map((p) => [p.person_id, p]));

  // Suggestion indexes (confirm-only): phone is a strong key, name a weaker one.
  const opByPhone = new Map();
  const opByName = new Map();
  for (const o of activeOps) {
    const person = peopleById.get(o.person_id);
    const ph = mapPhoneKey(person && person.phone);
    if (ph.length >= 10 && !opByPhone.has(ph)) opByPhone.set(ph, o);
    const nk = mapNameKey(nameForPerson(o.person_id));
    if (nk && !opByName.has(nk)) opByName.set(nk, o);
  }
  const suggestFor = (d) => {
    const byPhone = d.driver_phone && opByPhone.get(mapPhoneKey(d.driver_phone));
    if (byPhone) return { op: byPhone, how: "phone" };
    const byName = d.driver_name && opByName.get(mapNameKey(d.driver_name));
    if (byName) return { op: byName, how: "name" };
    return null;
  };

  // Coverage: which active operators have any ride registration, and who's earning
  // on a platform they aren't registered on (wrong-platform), inferred from the
  // quarantine via the same suggestion match.
  const regByOp = new Map();
  for (const r of registrations) {
    if (!regByOp.has(r.operator_id)) regByOp.set(r.operator_id, new Set());
    regByOp.get(r.operator_id).add(r.platform);
  }
  // "Has a mapping" means ANY platform link — a ride registration OR a Speedaf
  // courier alias. An operator mapped only as a courier (common: delivery-only
  // riders) must not be counted as "no mapping at all" or shown as an unmapped
  // duplicate alongside their own alias row.
  const mappedOpIds = new Set(regByOp.keys());
  for (const a of (state.courierAliases || [])) if (a.operator_id) mappedOpIds.add(a.operator_id);
  const mappedActive = activeOps.filter((o) => mappedOpIds.has(o.operator_id));
  const unmappedActive = activeOps.filter((o) => !mappedOpIds.has(o.operator_id));
  const wrongPlatformByOp = new Map();
  for (const d of unmatched) {
    const s = suggestFor(d);
    if (!s) continue;
    const regPlatforms = regByOp.get(s.op.operator_id);
    if (regPlatforms && !regPlatforms.has(d.platform)) {
      if (!wrongPlatformByOp.has(s.op.operator_id)) wrongPlatformByOp.set(s.op.operator_id, new Set());
      wrongPlatformByOp.get(s.op.operator_id).add(d.platform);
    }
  }
  mappingView = { registrations, wrongPlatformByOp, unmappedActive, courierAliases: state.courierAliases || [] };

  const coverPct = activeOps.length ? Math.round((mappedActive.length / activeOps.length) * 100) : 0;
  const queueNet = unmatched.reduce((n, d) => n + Number(d.net_ngn || 0), 0);
  if (el.mappingCoverageSummary) el.mappingCoverageSummary.textContent =
    `${mappedActive.length}/${activeOps.length} active operators mapped · ${unmatched.length} in queue`;
  if (el.mappingCoverage) el.mappingCoverage.innerHTML = `
    <button type="button" data-map-jump="mappingRegistryPanel"><span>Operators mapped</span><strong>${mappedActive.length}/${activeOps.length}</strong><small>${coverPct}% of active</small></button>
    <button type="button" class="${unmappedActive.length ? "attention" : ""}" data-map-jump="mappingRegistryPanel"><span>No mapping at all</span><strong>${unmappedActive.length}</strong><small>active, can't earn</small></button>
    <button type="button" class="${unmatched.length ? "attention" : ""}" data-map-jump="mappingQueuePanel"><span>In the queue</span><strong>${unmatched.length}</strong><small>₦${Math.round(queueNet).toLocaleString()} retained</small></button>
    <button type="button" class="${wrongPlatformByOp.size ? "attention" : ""}" data-map-jump="mappingRegistryPanel"><span>Wrong platform</span><strong>${wrongPlatformByOp.size}</strong><small>earning off-registration</small></button>`;

  // ---- Two standing indicators (constantly visible to ops-admin) -----------
  // #2 Mapping backlog — assigned operators on no platform. GATES the target
  // (an operator we can't find earns nothing and carries no target). Mirrored to
  // the Overview tile so it's visible without opening this surface.
  if (el.noMappingCount) {
    el.noMappingCount.textContent = String(unmappedActive.length);
    const tile = el.noMappingCount.closest("a"); if (tile) tile.classList.toggle("attention", unmappedActive.length > 0);
  }
  // #1 Vehicle-registration mismatch — per amoeba, active operators with no
  // vehicle registered in FlexiMOS, and (the other direction) registered
  // vehicles with no active operator. Does NOT gate the target: the rate falls
  // back to operator_class, so these still count. A persistent paperwork nag.
  const activeVehicles = (state.vehicles || []).filter((v) => v.status === "active");
  const assignedVehicleIds = new Set(activeOps.filter((o) => o.vehicle_id).map((o) => o.vehicle_id));
  const noVehicleOps = activeOps.filter((o) => !o.vehicle_id);
  if (el.noVehicleCount) {
    el.noVehicleCount.textContent = String(noVehicleOps.length);
    const tile = el.noVehicleCount.closest("a"); if (tile) tile.classList.toggle("attention", noVehicleOps.length > 0);
  }
  const mismatch = new Map(); // amoeba_id -> { ops, noVeh, veh, idleVeh }
  const bucket = (aid) => { if (!mismatch.has(aid)) mismatch.set(aid, { ops: 0, noVeh: 0, veh: 0, idleVeh: 0 }); return mismatch.get(aid); };
  for (const o of activeOps) { const m = bucket(o.amoeba_id || "unassigned"); m.ops += 1; if (!o.vehicle_id) m.noVeh += 1; }
  for (const v of activeVehicles) { const m = bucket(v.amoeba_id || "unassigned"); m.veh += 1; if (!assignedVehicleIds.has(v.vehicle_id)) m.idleVeh += 1; }
  const mismatchRows = [...mismatch.entries()]
    .map(([aid, m]) => ({ aid, ...m }))
    .filter((r) => r.noVeh > 0 || r.idleVeh > 0)
    .sort((a, b) => (b.noVeh + b.idleVeh) - (a.noVeh + a.idleVeh));
  if (el.vehicleMismatchCount) el.vehicleMismatchCount.textContent =
    noVehicleOps.length ? `· ${noVehicleOps.length} operator${noVehicleOps.length === 1 ? "" : "s"} without a registered vehicle` : "· clear";
  if (el.vehicleMismatchList) el.vehicleMismatchList.innerHTML = mismatchRows.length ? mismatchRows.map((r) => `
    <article class="data-row run-row">
      <div><strong>${escapeHtml(nameForAmoeba(r.aid))}</strong><small>${r.ops} active operator${r.ops === 1 ? "" : "s"} · ${r.veh} vehicle${r.veh === 1 ? "" : "s"} registered</small></div>
      <div><span class="row-label">No registered vehicle</span><strong class="${r.noVeh ? "attention" : ""}">${r.noVeh}</strong><small>rate falls back to class — still counted</small></div>
      <div><span class="row-label">Idle vehicles</span><strong>${r.idleVeh}</strong><small>registered, no active operator</small></div>
    </article>`).join("") : `<div class="empty">Every active operator has a registered vehicle, and no registered vehicle is idle.</div>`;

  // Pending queue — ride drivers earning with no link, newest first.
  if (el.mappingQueueCount) el.mappingQueueCount.textContent = unmatched.length ? `· ${unmatched.length} pending` : "";
  if (el.unmatchedCount) el.unmatchedCount.textContent = unmatched.length ? `· ${unmatched.length} pending` : "";
  // Every Bolt/Speedaf driver in our feeds is ours — current or former — so a
  // departed rider must be selectable, otherwise his quarantined revenue could only
  // be dropped. Former operators are offered in their own group; once picked, backfill
  // credits their last-known amoeba (see last_amoeba_id).
  const sortedOps = activeOps.map((o) => ({ id: o.operator_id, name: nameForPerson(o.person_id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sortedFormer = operators.filter((o) => o.operator_status !== "active")
    .map((o) => ({ id: o.operator_id, name: nameForPerson(o.person_id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const opOptions = (selId) => `<option value="">Select operator…</option>`
    + sortedOps.map((o) => `<option value="${escapeHtml(o.id)}" ${o.id === selId ? "selected" : ""}>${escapeHtml(o.name)}</option>`).join("")
    + (sortedFormer.length ? `<optgroup label="Former operators">`
        + sortedFormer.map((o) => `<option value="${escapeHtml(o.id)}" ${o.id === selId ? "selected" : ""}>${escapeHtml(o.name)} · former</option>`).join("")
        + `</optgroup>` : "");
  el.unmatchedDriverList.innerHTML = unmatched.length ? unmatched.map((d) => {
    const s = suggestFor(d);
    const chip = s ? `<span class="map-suggest-chip" title="matched by ${s.how}">suggested: ${escapeHtml(nameForPerson(s.op.person_id))} <small>(${s.how})</small></span>` : "";
    return `
      <article class="data-row run-row">
        <div><strong>${escapeHtml(d.driver_name || d.platform_operator_id)}</strong><small>${escapeHtml(d.platform || "platform")}${d.driver_phone ? " · " + escapeHtml(d.driver_phone) : ""}${d.vehicle_plate ? " · " + escapeHtml(d.vehicle_plate) : ""}</small></div>
        <div><span class="row-label">Retained revenue</span><strong>₦${Math.round(Number(d.net_ngn || 0)).toLocaleString()}</strong><small>${escapeHtml(d.days)} day${Number(d.days) === 1 ? "" : "s"} · ${escapeHtml(d.first_date)} → ${escapeHtml(d.last_date)}</small></div>
        <div class="unmatched-map">
          ${chip}
          <select data-unmatched-operator>${opOptions(s ? s.op.operator_id : "")}</select>
          <button type="button" data-resolve-unmatched data-account="${escapeHtml(d.platform_account_id)}" data-driver="${escapeHtml(d.platform_operator_id)}">Map &amp; backfill</button>
          <button type="button" class="ghost" data-dismiss-unmatched data-account="${escapeHtml(d.platform_account_id)}" data-driver="${escapeHtml(d.platform_operator_id)}" data-name="${escapeHtml(d.driver_name || d.platform_operator_id)}" title="Keeps the revenue retained and queryable; does not delete it. Use when it can't be attributed to an operator.">Park</button>
        </div>
      </article>`;
  }).join("") : `<div class="empty">No drivers in the queue — every earning driver is linked to an operator.</div>`;

  // Delivery couriers (Speedaf): unmapped courier names seen in recent imports.
  if (el.mappingCourierList) {
    const unassigned = (state.courierSummary || []).filter((c) => !c.operator_id);
    // Pool/catch-all names (e.g. FLEXI QUTES) can't be pinned to one rider. Split them
    // out of the mappable queue into a reference-only line: the waybills stay retained
    // in raw and are queryable, they're just not attributed to a person. (The pool
    // practice is being retired.)
    const couriers = unassigned.filter((c) => !c.is_pool);
    const pool = unassigned.filter((c) => c.is_pool);
    if (el.mappingCourierCount) el.mappingCourierCount.textContent = couriers.length ? `· ${couriers.length} unmapped` : "";
    const rowsHtml = couriers.length ? couriers.map((c) => {
      const s = c.courier_display ? opByName.get(mapNameKey(c.courier_display)) : null;
      const chip = s ? `<span class="map-suggest-chip" title="matched by name">suggested: ${escapeHtml(nameForPerson(s.person_id))} <small>(name)</small></span>` : "";
      return `
        <article class="data-row run-row">
          <div><strong>${escapeHtml(c.courier_display || c.courier_norm)}</strong><small>${escapeHtml(c.delivery_site || "no site")} · ${escapeHtml(c.waybills)} waybill${Number(c.waybills) === 1 ? "" : "s"}</small></div>
          <div><span class="row-label">Delivered</span><strong>${escapeHtml(c.delivered || 0)}</strong><small>${escapeHtml(c.exceptions || 0)} exc · ${escapeHtml(c.returned || 0)} ret</small></div>
          <div class="unmatched-map">
            ${chip}
            <select data-courier-operator>${opOptions(s ? s.operator_id : "")}</select>
            <button type="button" data-map-courier data-courier="${escapeHtml(c.courier_display || c.courier_norm)}" data-site="${escapeHtml(c.delivery_site || "")}">Map courier</button>
          </div>
        </article>`;
    }).join("") : `<div class="empty">No unmapped Speedaf couriers in the last 30 days.</div>`;
    const poolWb = pool.reduce((n, c) => n + Number(c.waybills || 0), 0);
    const poolHtml = pool.length ? `
      <article class="data-row map-pool">
        <div><strong>Pool / catch-all${pool.length > 1 ? ` · ${pool.length} names` : ""}</strong><small>${pool.map((c) => escapeHtml(c.courier_display || c.courier_norm)).join(", ")}</small></div>
        <div><span class="row-label">Reference only</span><strong>${poolWb} waybill${poolWb === 1 ? "" : "s"}</strong><small>retained in raw, not attributed</small></div>
        <div class="map-none"><strong>Shared pool — not mapped to one rider (being retired)</strong></div>
      </article>` : "";
    el.mappingCourierList.innerHTML = rowsHtml + poolHtml;
  }

  renderMappingRegistry();
}

function renderMappingRegistry() {
  if (!el.mappingRegistry) return;
  const q = (el.mappingRegistrySearch && el.mappingRegistrySearch.value || "").trim().toLowerCase();
  const { registrations, wrongPlatformByOp, unmappedActive, courierAliases } = mappingView;
  // Rows: every ride registration + every delivery courier alias, plus a synthetic
  // "no mapping" row per active operator that has none — so gaps are visible here too.
  const rows = registrations.map((r) => ({
    operator_id: r.operator_id, name: nameForPerson(r.person_id), amoeba: nameForAmoeba(r.amoeba_id),
    platform: r.platform_name || r.platform, ext: r.platform_operator_id, status: r.registration_status,
    last: r.last_activity, none: false
  })).concat((courierAliases || []).map((a) => ({
    operator_id: a.operator_id, name: nameForPerson(a.person_id), amoeba: nameForAmoeba(a.amoeba_id),
    platform: "Speedaf · courier", ext: `${a.display_seen || a.courier_norm}${a.delivery_site ? " @ " + a.delivery_site : ""}`,
    status: "alias", last: a.updated_at ? String(a.updated_at).slice(0, 10) : null, none: false
  }))).concat(unmappedActive.map((o) => ({
    operator_id: o.operator_id, name: nameForPerson(o.person_id), amoeba: nameForAmoeba(o.amoeba_id),
    platform: "— no mapping —", ext: "", status: "", last: null, none: true
  })));
  rows.sort((a, b) => a.name.localeCompare(b.name) || String(a.platform).localeCompare(String(b.platform)));
  const shown = q ? rows.filter((r) => `${r.name} ${r.amoeba} ${r.platform} ${r.ext} ${r.status}`.toLowerCase().includes(q)) : rows;
  if (el.mappingRegistryCount) el.mappingRegistryCount.textContent = `· ${rows.length} link${rows.length === 1 ? "" : "s"}`;
  el.mappingRegistry.innerHTML = shown.length ? shown.map((r) => {
    const wrong = wrongPlatformByOp.get(r.operator_id);
    const wrongChip = wrong && wrong.size ? `<span class="map-flag">earning on ${escapeHtml([...wrong].join(", "))}, not registered</span>` : "";
    return `
      <article class="data-row run-row ${r.none ? "map-none" : ""}">
        <div><strong>${escapeHtml(r.name)}</strong><small>${escapeHtml(r.amoeba || "No amoeba")}</small></div>
        <div><span class="row-label">Platform</span><strong>${escapeHtml(r.platform)}</strong><small>${escapeHtml(r.ext || "—")}${r.status ? " · " + escapeHtml(r.status) : ""}</small></div>
        <div><span class="row-label">Last activity</span><strong>${r.last ? escapeHtml(r.last) : (r.none ? "—" : "never")}</strong>${wrongChip}</div>
      </article>`;
  }).join("") : `<div class="empty">No links match “${escapeHtml(q)}”.</div>`;
}

// The active operator currently holding a vehicle (the one-holder guard keeps this to one).
function operatorForVehicle(vehicleId) {
  return state.operators.find((operator) => operator.vehicle_id === vehicleId && operator.operator_status === "active") || null;
}

function optionHtml(items, valueKey, labelKey, selected = "", empty = "") {
  const blank = empty ? `<option value="">${empty}</option>` : "";
  return blank + items.map((item) =>
    `<option value="${escapeHtml(item[valueKey])}" ${item[valueKey] === selected ? "selected" : ""}>${escapeHtml(item[labelKey])}</option>`
  ).join("");
}

// Roles a person holds in Identity = their user's system roles + any active
// scoped role-assignment. Used to gate the roster dropdowns.
function rolesByPerson() {
  const map = new Map();
  const add = (pid, role) => {
    if (!pid || !role) return;
    if (!map.has(pid)) map.set(pid, new Set());
    map.get(pid).add(role);
  };
  for (const u of state.users || []) for (const r of (u.roles || [])) add(u.person_id, r);
  for (const a of state.roleAssignments || []) if (!a.status || a.status === "active") add(a.person_id, a.role);
  return map;
}

function renderOptions() {
  const amoebas = optionHtml(state.amoebas, "amoeba_id", "name");
  const roles = rolesByPerson();
  const hasRole = (pid, role) => roles.get(pid)?.has(role);
  const alreadyOperator = new Set(state.operators.map((o) => o.person_id));

  // Person: only people who hold the Operator role in Identity, aren't already on
  // the roster (a person can only be one operator), and are still active — a person
  // HR has deactivated/suspended/archived must be reactivated before being added.
  const operatorPeople = state.people.filter((p) => hasRole(p.person_id, "operator")
    && !alreadyOperator.has(p.person_id)
    && !["inactive", "suspended", "archived"].includes(p.global_status));
  el.operatorForm.elements.person_id.innerHTML = operatorPeople.length
    ? optionHtml(operatorPeople, "person_id", "display_name")
    : `<option value="" disabled selected>No eligible people — grant the Operator role in the Identity console</option>`;
  updateOperatorTypeDisplay();

  el.operatorForm.elements.amoeba_id.innerHTML = amoebas;
  // A vehicle may be registered into the warehouse first and allocated later.
  el.vehicleForm.elements.amoeba_id.innerHTML = `<option value="">Unassigned (warehouse)</option>${amoebas}`;
  el.reportForm.elements.amoeba_id.innerHTML = `<option value="">Whole company</option>${amoebas}`;
  el.ingestionForm.elements.operator_id.innerHTML = operatorOptions(state.operators);
  updateSiteOptions();
  updateRegistrationOptions();
}

function operatorOptions(operators, empty = "") {
  const blank = empty ? `<option value="">${empty}</option>` : "";
  return blank + operators.map((operator) => {
    const platforms = operator.platform_registrations?.map((item) => item.platform_display_name).join(", ") || "No platform";
    return `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(nameForPerson(operator.person_id))} · ${escapeHtml(platforms)}</option>`;
  }).join("");
}

function updateSiteOptions() {
  const amoebaId = el.operatorForm.elements.amoeba_id.value;
  // Include sites shared with this amoeba (M:N), not just its primary site.
  const sites = state.sites.filter((site) =>
    ((site.amoeba_ids && site.amoeba_ids.length) ? site.amoeba_ids.includes(amoebaId) : site.amoeba_id === amoebaId)
    && site.status === "active");
  // Site is optional — blank means "use the amoeba's site" (the operator inherits it).
  el.operatorForm.elements.site_id.innerHTML = `<option value="">— Use amoeba's site —</option>` + optionHtml(sites, "site_id", "name");
  // Show who supervises the chosen amoeba — the new operator inherits this supervisor.
  const supNote = el.operatorForm.querySelector("[data-operator-form-supervisor]");
  if (supNote) {
    const amoeba = state.amoebas.find((a) => a.amoeba_id === amoebaId);
    supNote.textContent = amoeba
      ? (amoeba.supervisor_person_id ? `Supervisor: ${nameForPerson(amoeba.supervisor_person_id)}` : "No supervisor set for this amoeba")
      : "";
  }
}

// Rider vs driver is HR's determination (users.operator_class, set at
// onboarding). Ops only SEES it: reflect the selected person's HR class in the
// read-only Type field and block Add when HR hasn't classified them yet (the
// server rejects it too — this is just immediate feedback).
function updateOperatorTypeDisplay() {
  const field = el.operatorTypeDisplay;
  if (!field) return;
  const personId = el.operatorForm.elements.person_id?.value || "";
  const user = (state.users || []).find((u) => u.person_id === personId);
  const cls = user && String(user.operator_class || "").toLowerCase();
  const submit = el.operatorForm.querySelector('button[type="submit"]');
  if (cls === "rider" || cls === "driver") {
    field.value = cls === "driver" ? "Driver" : "Rider";
    field.removeAttribute("aria-invalid");
    if (submit) submit.disabled = false;
  } else {
    field.value = personId ? "Not set in HR — classify in the Identity console first" : "—";
    field.setAttribute("aria-invalid", "true");
    if (submit) submit.disabled = !!personId;
  }
}

// Inline roster-row reassignment: the site option list for a given amoeba. Keeps
// the operator's current value selectable even if it is no longer active, so
// saving the row never silently drops an assignment. (Supervisor is derived from
// the amoeba and shown read-only; it is not chosen per operator.)
function rowSiteOptions(amoebaId, selectedId) {
  const sites = amoebaId ? state.sites.filter((s) =>
    ((s.amoeba_ids && s.amoeba_ids.length) ? s.amoeba_ids.includes(amoebaId) : s.amoeba_id === amoebaId) && s.status === "active") : [];
  if (selectedId && !sites.some((s) => s.site_id === selectedId)) {
    sites.unshift({ site_id: selectedId, name: nameForSite(selectedId) });
  }
  return `<option value="" ${selectedId ? "" : "selected"}>— None —</option>` + optionHtml(sites, "site_id", "name", selectedId);
}

// Active vehicles in the amoeba that aren't already held by another active
// operator. The operator's own current vehicle is always kept selectable (even
// if it sits in another amoeba or is inactive) so a save never silently drops it.
function rowVehicleOptions(amoebaId, selectedId) {
  const takenByOthers = new Set(
    state.operators
      .filter((o) => o.operator_status === "active" && o.vehicle_id && o.vehicle_id !== selectedId)
      .map((o) => o.vehicle_id)
  );
  const vehicles = state.vehicles.filter((v) =>
    v.amoeba_id === amoebaId && v.status === "active" && !takenByOthers.has(v.vehicle_id)
  );
  if (selectedId && !vehicles.some((v) => v.vehicle_id === selectedId)) {
    const own = state.vehicles.find((v) => v.vehicle_id === selectedId);
    vehicles.unshift({ vehicle_id: selectedId, plate: own?.plate || selectedId });
  }
  return optionHtml(vehicles, "vehicle_id", "plate", selectedId, "No vehicle");
}

function updateRegistrationOptions() {
  const operator = state.operators.find((item) => item.operator_id === el.ingestionForm.elements.operator_id.value);
  const registrations = operator?.platform_registrations || [];
  el.ingestionForm.elements.registration_id.innerHTML = registrations.map((item) =>
    `<option value="${escapeHtml(item.registration_id)}">${escapeHtml(item.platform_display_name)} · ${escapeHtml(item.platform_operator_id)}</option>`
  ).join("");
}

function updatePerformanceFilters() {
  const previousAmoeba = el.performanceAmoebaFilter.value;
  const previousOperator = el.performanceOperatorFilter.value;
  el.performanceAmoebaFilter.innerHTML = `<option value="">Select an amoeba</option>` + state.amoebas.map((amoeba) =>
    `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`
  ).join("");
  if (state.amoebas.some((amoeba) => amoeba.amoeba_id === previousAmoeba)) el.performanceAmoebaFilter.value = previousAmoeba;

  const selectedAmoeba = el.performanceAmoebaFilter.value;
  const operators = selectedAmoeba
    ? state.operators.filter((operator) => operator.amoeba_id === selectedAmoeba && operator.operator_status === "active")
    : [];
  el.performanceOperatorFilter.innerHTML = operatorOptions(operators, selectedAmoeba ? "All operators in amoeba" : "Select an amoeba first");
  if (operators.some((operator) => operator.operator_id === previousOperator)) el.performanceOperatorFilter.value = previousOperator;

  // Attendance amoeba filter (all amoebas by default).
  if (el.attAmoeba) {
    const prevAtt = el.attAmoeba.value;
    el.attAmoeba.innerHTML = `<option value="">All amoebas</option>` + state.amoebas.map((amoeba) =>
      `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`).join("");
    if (state.amoebas.some((amoeba) => amoeba.amoeba_id === prevAtt)) el.attAmoeba.value = prevAtt;
  }
}

function updateVehicleFilters() {
  const previousAmoeba = el.vehicleAmoebaFilter.value;
  el.vehicleAmoebaFilter.innerHTML = `<option value="">Select an amoeba</option>` + state.amoebas.map((amoeba) =>
    `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`
  ).join("") + `<option value="__unassigned">Unassigned (warehouse)</option><option value="__all">All operating units</option>`;
  if (["__all", "__unassigned"].includes(previousAmoeba) || state.amoebas.some((amoeba) => amoeba.amoeba_id === previousAmoeba)) el.vehicleAmoebaFilter.value = previousAmoeba;
}

function updateOperatorFilters() {
  const previousAmoeba = el.operatorAmoebaFilter.value;
  const unassignedCount = state.operators.filter((o) => !o.amoeba_id && !["inactive", "suspended"].includes(o.operator_status)).length;
  el.operatorAmoebaFilter.innerHTML = `<option value="">Select an amoeba</option>` + state.amoebas.map((amoeba) =>
    `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`
  ).join("") + `<option value="__unassigned">⚠ Unassigned (no amoeba)${unassignedCount ? ` · ${unassignedCount}` : ""}</option><option value="__all">All operating units</option>`;
  if (["__all", "__unassigned"].includes(previousAmoeba) || state.amoebas.some((amoeba) => amoeba.amoeba_id === previousAmoeba)) el.operatorAmoebaFilter.value = previousAmoeba;
}

// Versioned-policy forms (pace, efficiency, economics) share one behaviour:
// the form always targets one effective date. If that date already exists it
// CORRECTS that version; a new date creates a NEW version. This makes that
// explicit via the mode line + the submit-button label, so you always know
// whether you are editing or adding.
function versionedFormUi(form, modeId, submitId, existingDates) {
  const date = form.elements.effective_from.value;
  const known = Boolean(date) && existingDates.has(date);
  const submit = document.getElementById(submitId);
  const mode = document.getElementById(modeId);
  if (submit) submit.textContent = known ? "Save correction" : "Save as new version";
  if (mode) {
    mode.textContent = !date ? ""
      : known ? `Correcting the version effective ${date} — overwrites it.`
      : `New version effective ${date} — supersedes the current one.`;
    mode.className = `form-mode${date && !known ? " is-new" : ""}`;
  }
}

function paceVersions(type) {
  return state.paceProfiles.filter((item) => item.vehicle_type === type && item.day_type === "all");
}
function currentPaceProfile(type) {
  return paceVersions(type).slice().sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0];
}
function refreshPaceFormUi() {
  const type = el.paceProfileForm.elements.vehicle_type.value;
  versionedFormUi(el.paceProfileForm, "paceFormMode", "paceSubmit",
    new Set(paceVersions(type).map((p) => String(p.effective_from).slice(0, 10))));
}
function fillPaceForm(profile) {
  if (!profile) return;
  const f = el.paceProfileForm.elements;
  const checkpoints = Object.fromEntries(profile.checkpoints.map((point) => [point.time, point.expected_pct]));
  f.vehicle_type.value = profile.vehicle_type;
  f.daily_target_ngn.value = Number(profile.daily_target_ngn);
  if (f.daily_target_accommodated_ngn) {
    f.daily_target_accommodated_ngn.value = profile.daily_target_accommodated_ngn != null ? Number(profile.daily_target_accommodated_ngn) : "";
  }
  f.noon_pct.value = Number(checkpoints["12:00"] ?? 0);
  f.afternoon_pct.value = Number(checkpoints["16:00"] ?? 0);
  f.evening_pct.value = Number(checkpoints["19:00"] ?? 0);
  f.warning_tolerance_pct.value = Number(profile.warning_tolerance_pct);
  f.critical_tolerance_pct.value = Number(profile.critical_tolerance_pct);
  if (f.delivery_parcels_per_hour) {
    f.delivery_parcels_per_hour.value = Number(profile.delivery_parcels_per_hour ?? 5);
    f.delivery_journey_buffer_hours.value = Number(profile.delivery_journey_buffer_hours ?? 1);
  }
  f.effective_from.value = String(profile.effective_from).slice(0, 10);
  refreshPaceFormUi();
}
function syncPaceProfileForm() { fillPaceForm(currentPaceProfile(el.paceProfileForm.elements.vehicle_type.value)); }

function policyStatus(policy, peers) {
  // Judge against the real calendar day — the data-snapped operating
  // date can lag a day behind and mislabel today's policy "scheduled".
  const today = lagosToday();
  const from = String(policy.effective_from).slice(0, 10);
  const to = policy.effective_to ? String(policy.effective_to).slice(0, 10) : null;
  if (from > today) return "scheduled";
  if (to && to < today) return "superseded";
  const newer = peers.some((peer) => peer !== policy &&
    String(peer.effective_from).slice(0, 10) > from &&
    String(peer.effective_from).slice(0, 10) <= today);
  return newer ? "superseded" : "active";
}

function effectiveWindow(policy) {
  const from = String(policy.effective_from).slice(0, 10);
  return policy.effective_to ? `${from} → ${String(policy.effective_to).slice(0, 10)}` : `from ${from}`;
}

function currentEfficiencyPolicy(vehicleType) {
  return state.efficiencyPolicies
    .filter((policy) => policy.vehicle_type === vehicleType && String(policy.effective_from).slice(0, 10) <= (state.operatingDate || lagosToday()))
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0];
}

function refreshEfficiencyFormUi() {
  const type = el.efficiencyPolicyForm.elements.vehicle_type.value;
  versionedFormUi(el.efficiencyPolicyForm, "efficiencyFormMode", "efficiencySubmit",
    new Set(state.efficiencyPolicies.filter((p) => p.vehicle_type === type).map((p) => String(p.effective_from).slice(0, 10))));
}
function fillEfficiencyForm(policy) {
  if (!policy) return;
  const form = el.efficiencyPolicyForm.elements;
  form.vehicle_type.value = policy.vehicle_type;
  form.make_model.value = policy.make_model || "";
  form.standard_daily_fuel_quantity.value = Number(policy.standard_daily_fuel_quantity);
  form.expected_distance_km.value = Number(policy.expected_distance_km);
  form.allowed_variance_pct.value = Number(policy.allowed_variance_pct);
  form.price_per_unit_ngn.value = policy.price_per_unit_ngn === null || policy.price_per_unit_ngn === undefined
    ? "" : Number(policy.price_per_unit_ngn);
  form.effective_from.value = String(policy.effective_from).slice(0, 10);
  refreshEfficiencyFormUi();
}
function syncEfficiencyPolicyForm() { fillEfficiencyForm(currentEfficiencyPolicy(el.efficiencyPolicyForm.elements.vehicle_type.value)); }

function currentEconomicsPolicy() {
  return state.economicsPolicies
    .filter((item) => String(item.effective_from).slice(0, 10) <= (state.operatingDate || lagosToday()))
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0];
}
function refreshEconomicsFormUi() {
  versionedFormUi(el.economicsPolicyForm, "economicsFormMode", "economicsSubmit",
    new Set(state.economicsPolicies.map((p) => String(p.effective_from).slice(0, 10))));
}
function fillEconomicsForm(policy) {
  if (!policy) return;
  const form = el.economicsPolicyForm.elements;
  form.policy_name.value = policy.policy_name;
  form.admin_staff_daily_cost_ngn.value = Number(policy.admin_staff_daily_cost_ngn);
  form.operator_labour_share_pct.value = Number(policy.operator_labour_share_pct);
  form.daily_overhead_ngn.value = Number(policy.daily_overhead_ngn);
  form.expected_hours_per_operator.value = Number(policy.expected_hours_per_operator);
  form.effective_from.value = String(policy.effective_from).slice(0, 10);
  refreshEconomicsFormUi();
}
function syncEconomicsPolicyForm() { fillEconomicsForm(currentEconomicsPolicy()); }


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
  el.activeOperatorCount.textContent = state.operators.filter((item) => item.operator_status === "active").length;
  el.openAlertCount.textContent = state.alerts.filter((item) => item.resolution_status === "open").length;
  el.activeVehicleCount.textContent = state.vehicles.filter((item) => item.status === "active").length;
  el.activePlatformCount.textContent = state.platformAccounts.filter((item) => item.is_active).length;
  el.operatorSummaryCount.textContent = state.operators.filter((item) => item.operator_status === "active").length;
  el.vehicleSummaryCount.textContent = state.vehicles.filter((item) => item.status === "active").length;
  renderOptions();
  populateBackfillSources();
  el.boardUpdated.textContent = `Updated ${new Date().toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}`;

  const teams = [...state.teamBoard.reduce((groups, item) => {
    const assignment = state.operators.find((operator) => operator.operator_id === item.operator_id);
    const supervisorId = assignment?.supervisor_person_id || "unassigned";
    const amoebaId = assignment?.amoeba_id || item.amoeba_id || "unassigned";
    const teamKey = `${supervisorId}:${amoebaId}`;
    if (!groups.has(teamKey)) groups.set(teamKey, { teamKey, supervisorId, amoebaId, operators: [] });
    groups.get(teamKey).operators.push(item);
    return groups;
  }, new Map()).values()].map((team) => {
    const totals = team.operators.reduce((sum, operator) => {
      const type = operator.vehicle_type || operator.platforms.find((platform) => platform.vehicle_type)?.vehicle_type;
      // Operators/supervisors are measured on NET take-home, not gross ride price
      // (GMV). The amoeba card's pace must match the supervisor cockpit, which
      // divides net earnings by the (net) daily target — so use net here too.
      // Gross (ride_revenue_ngn) is a GMV view only and must be labelled Gross/GMV.
      const revenue = Number(operator.net_earnings_ngn || 0);
      sum.revenue += revenue;
      sum.target += Number(operator.daily_revenue_target_ngn || 0);
      sum.expected += Number(operator.expected_revenue_ngn || 0);
      sum.alerts += Number(operator.open_alerts || 0);
      sum.live += ["offline", "not_seen_today"].includes(operator.current_status) ? 0 : 1;
      sum.atRisk += ["behind", "at_risk"].includes(operator.pace_status) || Number(operator.open_alerts) > 0 ? 1 : 0;
      if (type === "car") sum.carRevenue += revenue;
      if (type === "motorbike") sum.bikeRevenue += revenue;
      return sum;
    }, { revenue: 0, carRevenue: 0, bikeRevenue: 0, target: 0, expected: 0, alerts: 0, live: 0, atRisk: 0 });
    return { ...team, ...totals };
  }).sort((a, b) => b.atRisk - a.atRisk || b.alerts - a.alerts || a.supervisorId.localeCompare(b.supervisorId));

  el.teamBoard.innerHTML = teams.length ? teams.map((team) => {
    const progress = team.expected ? Math.min(130, Math.round(team.revenue / team.expected * 100)) : 0;
    const status = team.alerts || team.atRisk ? "attention" : "on-track";
    return `
      <article class="team-summary status-${status}">
        <div class="team-heading">
          <div><strong>${escapeHtml(nameForPerson(team.supervisorId))}</strong><small>${escapeHtml(nameForAmoeba(team.amoebaId))}</small></div>
          <span class="risk-badge">${team.atRisk ? `${team.atRisk} at risk` : "on track"}</span>
        </div>
        <div class="team-kpis">
          <span><strong>${team.live}/${team.operators.length}</strong> live</span>
          <span><strong>₦${team.carRevenue.toLocaleString()}</strong> cars</span>
          <span><strong>₦${team.bikeRevenue.toLocaleString()}</strong> bikes</span>
          <span><strong>${team.alerts}</strong> alerts</span>
        </div>
        <div class="progress-label"><span>Net ₦${team.revenue.toLocaleString()} · Expected ₦${team.expected.toLocaleString()}</span><strong>${progress}%</strong></div>
        <div class="progress-track"><span style="width:${Math.min(100, progress)}%"></span></div>
        <button type="button" class="secondary team-open" data-open-team="${escapeHtml(team.teamKey)}">Open amoeba</button>
      </article>`;
  }).join("") : `<div class="empty">No active amoebas match this view.</div>`;
  state.teams = teams;
  updatePerformanceFilters();
  updateVehicleFilters();
  updateOperatorFilters();

  const filter = el.alertFilter.value;
  const alerts = filter ? state.alerts.filter((alert) => alert.resolution_status === filter) : state.alerts;
  const activeOperatorTotal = state.operators.filter((operator) => operator.operator_status === "active").length;
  const alertGroups = [...alerts.reduce((groups, alert) => {
    const key = alert.alert_type;
    if (!groups.has(key)) groups.set(key, { key, alerts: [], people: new Set(), teams: new Set(), highestTier: 0 });
    const group = groups.get(key);
    const assignment = state.operators.find((operator) => operator.operator_id === alert.operator_id);
    group.alerts.push(alert);
    group.people.add(alert.person_id);
    group.teams.add(`${assignment?.supervisor_person_id || "unassigned"}:${assignment?.amoeba_id || alert.amoeba_id || "unassigned"}`);
    group.highestTier = Math.max(group.highestTier, Number(alert.tier || 0));
    return groups;
  }, new Map()).values()].sort((a, b) => b.highestTier - a.highestTier || b.people.size - a.people.size);
  state.alertGroups = alertGroups;
  el.alertList.innerHTML = alertGroups.length ? alertGroups.map((group) => `
    <article class="alert-group tier-${escapeHtml(group.highestTier)}">
      <div><strong>${escapeHtml(humanize(group.key))}</strong><small>${group.teams.size} affected ${group.teams.size === 1 ? "amoeba" : "amoebas"} · highest tier ${group.highestTier}</small></div>
      <div class="alert-group-count"><strong>${group.people.size}/${activeOperatorTotal}</strong><small>active operators affected</small></div>
      <div><strong>${group.alerts.length}</strong><small>${filter || "matching"} alerts</small></div>
      <button type="button" class="secondary" data-open-alert-group="${escapeHtml(group.key)}">View affected operators</button>
    </article>
  `).join("") : `<div class="empty">No alerts match this view.</div>`;

  const selectedOperatorAmoeba = el.operatorAmoebaFilter.value;
  const operatorQuery = el.operatorSearch.value.trim().toLowerCase();
  const hasOperatorScope = Boolean(selectedOperatorAmoeba || operatorQuery);
  const currentOperators = hasOperatorScope ? state.operators.filter((operator) => {
    if (["inactive", "suspended"].includes(operator.operator_status)) return false;
    if (selectedOperatorAmoeba === "__unassigned") { if (operator.amoeba_id) return false; }
    else if (selectedOperatorAmoeba && selectedOperatorAmoeba !== "__all" && operator.amoeba_id !== selectedOperatorAmoeba) return false;
    const platforms = operator.platform_registrations?.map((item) => item.platform_display_name).join(" ") || "";
    const searchable = `${nameForPerson(operator.person_id)} ${operator.vehicle_plate || ""} ${platforms}`.toLowerCase();
    if (operatorQuery && !searchable.includes(operatorQuery)) return false;
    return true;
  }) : [];
  const unassignedActive = state.operators.filter((o) => !o.amoeba_id && !["inactive", "suspended"].includes(o.operator_status)).length;
  // Break the roster count down by what each operator actually is, so it reconciles
  // with the Amoeba board: the board's "/N live" denominator is ACTIVE, non-test
  // operators only — pending-activation riders show on the roster (you activate them
  // here) but not on the board. "active" below therefore equals the board denominator.
  // Categories are mutually exclusive (inactive/suspended are already filtered out).
  let activeN = 0, pendingN = 0, testN = 0, otherN = 0;
  for (const o of currentOperators) {
    if (o.is_test) testN++;
    else if (o.operator_status === "active") activeN++;
    else if (o.operator_status === "pending_activation") pendingN++;
    else otherN++;
  }
  const parts = [`${activeN} active`];
  if (pendingN) parts.push(`${pendingN} pending activation`);
  if (testN) parts.push(`${testN} test`);
  if (otherN) parts.push(`${otherN} other`);
  let scopedSummary = `${currentOperators.length} operator${currentOperators.length === 1 ? "" : "s"} · ${parts.join(" · ")}`;
  // When a specific amoeba is the scope, name its supervisor so you see at a glance
  // who runs the team you're looking at (supervisor follows the amoeba).
  const scopedAmoeba = (selectedOperatorAmoeba && !["__all", "__unassigned"].includes(selectedOperatorAmoeba))
    ? state.amoebas.find((a) => a.amoeba_id === selectedOperatorAmoeba) : null;
  if (scopedAmoeba) {
    scopedSummary += ` · Supervisor: ${scopedAmoeba.supervisor_person_id ? nameForPerson(scopedAmoeba.supervisor_person_id) : "none set (set it on the amoeba in the HR console)"}`;
  }
  el.operatorFilterSummary.textContent = hasOperatorScope
    ? scopedSummary
    : unassignedActive
      ? `${unassignedActive} operator${unassignedActive === 1 ? "" : "s"} not yet in an amoeba — pick “⚠ Unassigned (no amoeba)” to place them. Or select an amoeba / search.`
      : "Select an amoeba, or search by name or vehicle.";
  el.operatorList.innerHTML = currentOperators.length ? currentOperators.map((operator) => `
    <article class="roster-card" data-operator-id="${escapeHtml(operator.operator_id)}">
      <div class="rc-head">
        <div class="rc-ident">
          <strong>${escapeHtml(nameForPerson(operator.person_id))}</strong>
          <small>${escapeHtml(operator.operator_id)}</small>
        </div>
        <div class="rc-head-right">
          ${operator.accommodated ? `<span class="pill ${operator.operator_status === "active" ? "" : "open"}" title="${operator.operator_status === "active" ? "Housed — holding a bed" : "Bed reserved until activation"}">🏠 ${operator.operator_status === "active" ? "Housed" : "Reserved"}</span>` : ""}
          <select aria-label="Operator status" data-operator-status>
            ${["pending_activation", "active", "inactive", "suspended"].map((value) => `<option value="${value}" ${value === operator.operator_status ? "selected" : ""}>${value}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="rc-grid">
        <div class="rc-field">
          <div class="rc-field-head"><label>Amoeba</label>${operator.amoeba_id ? `<button type="button" class="rc-unassign" data-operator-unassign="${escapeHtml(operator.operator_id)}" title="Remove from this amoeba — the operator moves to Unassigned">Unassign</button>` : ""}</div>
          <select aria-label="Amoeba" data-operator-amoeba><option value="" ${operator.amoeba_id ? "" : "selected"}>— Unassigned —</option>${optionHtml(state.amoebas, "amoeba_id", "name", operator.amoeba_id)}</select>
          <small class="rc-note" data-operator-supervisor-note>Supervisor: ${operator.supervisor_person_id ? escapeHtml(nameForPerson(operator.supervisor_person_id)) : "set on the amoeba (HR console)"}</small>
        </div>
        <div class="rc-field"><label>Site</label>
          <select aria-label="Site" data-operator-site>${rowSiteOptions(operator.amoeba_id, operator.site_id || "")}</select>
        </div>
        <div class="rc-field"><label>Vehicle</label>
          <select aria-label="Vehicle" data-operator-vehicle>${rowVehicleOptions(operator.amoeba_id, operator.vehicle_id || "")}</select>
        </div>
        <div class="rc-field"><label>Daily target (₦)</label>
          <input type="number" min="0" step="any" aria-label="Daily target override (NGN)" title="Blank = company default for this rider's housing status" placeholder="default" data-operator-target value="${operator.daily_revenue_target_ngn != null ? Number(operator.daily_revenue_target_ngn) : ""}" />
        </div>
      </div>
      <div class="rc-meta">
        <span class="rc-field-label">Platforms</span>
        <strong>${operator.platform_registrations.length}</strong>
        <small>${operator.platform_registrations.map((item) => item.platform_display_name).join(", ") || "Not registered"}</small>
        <button type="button" class="secondary" data-register-operator="${escapeHtml(operator.operator_id)}">Add platform</button>
        <label class="row-check" title="${escapeHtml(accommodationHint(operator))}"><input type="checkbox" data-operator-accommodated ${operator.accommodated ? "checked" : ""} ${accommodationDisabled(operator) ? "disabled" : ""} /> Accommodated</label>
      </div>
      <div class="rc-actions">
        <button type="button" class="secondary" data-operator-docs="${escapeHtml(operator.operator_id)}">Documents</button>
        <button type="button" data-save-operator="${escapeHtml(operator.operator_id)}">Save changes</button>
      </div>
    </article>
  `).join("") : `<div class="empty">${hasOperatorScope ? "No operators match this scope." : "Choose a roster scope to view operators."}</div>`;

  const selectedVehicleAmoeba = el.vehicleAmoebaFilter.value;
  const vehicleQuery = el.vehicleSearch.value.trim().toLowerCase();
  const hasVehicleScope = Boolean(selectedVehicleAmoeba || vehicleQuery);
  const currentVehicles = hasVehicleScope ? state.vehicles.filter((vehicle) => {
    if (vehicle.status !== "active") return false;
    if (selectedVehicleAmoeba === "__unassigned") { if (vehicle.amoeba_id) return false; }
    else if (selectedVehicleAmoeba && selectedVehicleAmoeba !== "__all" && vehicle.amoeba_id !== selectedVehicleAmoeba) return false;
    if (vehicleQuery && !`${vehicle.plate || ""} ${vehicle.make_model || ""} ${vehicle.tracker_device_id || ""}`.toLowerCase().includes(vehicleQuery)) return false;
    return true;
  }) : [];
  el.vehicleFilterSummary.textContent = hasVehicleScope
    ? `${currentVehicles.length} matching active ${currentVehicles.length === 1 ? "vehicle" : "vehicles"}`
    : "Select an amoeba, or search by plate or model.";
  el.vehicleList.innerHTML = currentVehicles.length ? currentVehicles.map((vehicle) => `
    <article class="roster-card" data-vehicle-id="${escapeHtml(vehicle.vehicle_id)}">
      <div class="rc-head">
        <div class="rc-ident">
          <strong>${escapeHtml(vehicle.plate || (vehicle.tracker_device_id ? "VIN " + vehicle.tracker_device_id : "(no plate)"))}</strong>
          <small>${escapeHtml(vehicle.vehicle_type)}${vehicle.powertrain ? ` · ${vehicle.powertrain === "ev" ? "EV" : "ICE"}` : ""}${vehicle.make_model ? " · " + escapeHtml(vehicle.make_model) : ""}</small>
        </div>
        <div class="rc-head-right"><span class="pill">${escapeHtml(vehicle.status)}</span></div>
      </div>
      <div class="rc-grid">
        <div class="rc-field"><label>Reg. plate</label>
          <input aria-label="Registration plate" data-vehicle-plate value="${escapeHtml(vehicle.plate || "")}" placeholder="not set yet" autocapitalize="characters" />
        </div>
        <div class="rc-field">
          <div class="rc-field-head"><label>Amoeba</label>${vehicle.amoeba_id ? `<button type="button" class="rc-unassign" data-vehicle-unassign="${escapeHtml(vehicle.vehicle_id)}" title="Return to the warehouse — unassign from this amoeba">To warehouse</button>` : ""}</div>
          <select aria-label="Amoeba" data-vehicle-amoeba><option value="" ${vehicle.amoeba_id ? "" : "selected"}>Unassigned (warehouse)</option>${optionHtml(state.amoebas, "amoeba_id", "name", vehicle.amoeba_id || "")}</select>
        </div>
        <div class="rc-field rc-ro"><span class="rc-field-label">Operator</span>${(() => {
          const holder = operatorForVehicle(vehicle.vehicle_id);
          return holder
            ? `<strong>${escapeHtml(nameForPerson(holder.person_id))}</strong><small>${escapeHtml(nameForSite(holder.site_id) || nameForAmoeba(holder.amoeba_id))}</small>`
            : `<strong class="muted">Unassigned</strong>`;
        })()}</div>
        <div class="rc-field rc-ro"><span class="rc-field-label">Tracker</span>${(() => {
          const t = vehicleTracking(vehicle);
          const head = vehicle.tracker_provider || vehicle.tracker_device_id
            ? `<strong>${escapeHtml(TRACKER_LABEL[vehicle.tracker_provider] || vehicle.tracker_provider || "tracker")}</strong><small>${escapeHtml(vehicle.tracker_device_id || "auto by plate")}</small>`
            : "";
          return `${head}<span class="pill ${t.cls}">${escapeHtml(t.text)}</span>`;
        })()}</div>
      </div>
      <div class="rc-actions">
        <button type="button" class="secondary" data-vehicle-docs="${escapeHtml(vehicle.vehicle_id)}">Documents</button>
        <button type="button" data-save-vehicle="${escapeHtml(vehicle.vehicle_id)}">Save changes</button>
      </div>
    </article>
  `).join("") : `<div class="empty">${hasVehicleScope ? "No vehicles match this scope." : "Choose a fleet scope to view vehicles."}</div>`;

  renderPerformancePanel();

  el.ingestionRuns.innerHTML = state.ingestionRuns.length ? state.ingestionRuns.slice(0, 6).map((run) => `
    <article class="data-row run-row">
      <div><strong>${escapeHtml(run.platform_display_name)}</strong><small>${escapeHtml(run.ingestion_run_id)}</small></div>
      <div><span class="row-label">Date</span><strong>${escapeHtml(run.record_date)}</strong><small>${escapeHtml(run.source)}</small></div>
      <div><span class="row-label">Records</span><strong>${escapeHtml(run.records_upserted)} accepted</strong><small>${escapeHtml(run.records_rejected)} rejected</small></div>
      <div><span class="pill ${escapeHtml(run.status)}">${escapeHtml(run.status)}</span></div>
    </article>
  `).join("") : `<div class="empty">No ingestion runs yet.</div>`;

  el.paceProfileList.innerHTML = state.paceProfiles.map((profile) => {
    const status = policyStatus(profile, paceVersions(profile.vehicle_type));
    const accommodated = profile.daily_target_accommodated_ngn != null
      ? ` · accommodated ₦${Number(profile.daily_target_accommodated_ngn).toLocaleString()}`
      : " · accommodated = same";
    return `
    <article class="policy-row ${status}">
      <div><strong>${escapeHtml(profile.vehicle_type)}</strong><small>Target ₦${Number(profile.daily_target_ngn).toLocaleString()}${accommodated}</small><span class="pill ${status === "active" ? "" : status}">${status}</span></div>
      <div><strong>${profile.checkpoints.map((point) => `${point.time} ${point.expected_pct}%`).join(" · ")}</strong><small>Warn ${profile.warning_tolerance_pct}% · Critical ${profile.critical_tolerance_pct}% · Effective ${escapeHtml(effectiveWindow(profile))}</small>
        <span class="row-actions"><button type="button" class="linklike" data-edit-pace="${escapeHtml(profile.pace_profile_id)}">Edit</button></span></div>
    </article>`;
  }).join("") || `<div class="empty">No pace profiles configured.</div>`;

  const inventory = state.trackerInventory;
  const trackerSummary = document.getElementById("trackerSummary");
  const trackerList = document.getElementById("trackerDeviceList");
  if (trackerSummary && trackerList) {
    const devices = (inventory && inventory.devices) || [];
    const connected = (inventory && inventory.connected_providers) || [];
    if (!inventory || (!connected.length && devices.length === 0)) {
      trackerSummary.textContent = "No tracker connector configured and no tracked vehicles registered. Set CARTRACKER_* / TANKVOLT_* on the server, or register vehicles with their device id / VIN.";
      trackerList.innerHTML = `<div class="empty">Distances fall back to platform-reported KM until a tracker connects.</div>`;
    } else {
      // Live pull needs a configured connector; registered-only mappings show
      // from the roster regardless, so only offer the pull when one is connected.
      const pullAffordance = connected.length
        ? `distances stored daily (hourly capture + 23:30 final). <button type="button" class="linklike" data-tracker-pull>Pull today now</button>`
        : `no live connector configured — mappings are shown from the roster, but no GPS can be pulled until a tracker key is set on the server.`;
      // Make the active credential environment unmistakable.
      const env = inventory.environment === "production" ? "PRODUCTION" : "TEST";
      const envBadge = `<span class="pill ${inventory.environment === "production" ? "" : "open"}" title="Integration credentials in use (FLEXI_INTEGRATIONS_ENV)">${env} credentials</span> `;
      trackerSummary.innerHTML = `${envBadge}${inventory.device_count} device${inventory.device_count === 1 ? "" : "s"} across ${escapeHtml((inventory.providers || []).map((p) => TRACKER_LABEL[p] || p).join(", ") || "—")} · ${inventory.mapped_count} mapped to vehicles · ${pullAffordance}`;
      // Group the inventory by provider so Car Tracker vs Tankvolt is obvious.
      // Every provider that is either configured OR has registered vehicles gets a
      // heading (even with zero devices) so an empty list explains itself.
      const deviceRow = (device) => `
        <article class="policy-row">
          <div><strong>${escapeHtml(device.name)}</strong><small>Device ${escapeHtml(device.device_id)}${device.group ? ` · folder: ${escapeHtml(device.group)}` : ""}</small></div>
          <div>${device.vehicle_id
            ? `<strong>${escapeHtml(device.vehicle_plate)}</strong><small>mapped by ${escapeHtml(String(device.matched_by).replaceAll("_", " "))}</small>`
            : `<strong>Unmapped</strong><small>Set the device ID on a vehicle, or rename the device to include the plate</small>`}
          <span class="pill ${device.vehicle_id ? "" : "open"}">${device.vehicle_id ? "mapped" : "unmapped"}</span>${device.connector_configured === false ? `<span class="pill open" title="This vehicle is registered, but its tracker provider has no live connector configured on the server, so no GPS can be pulled yet.">live pull pending</span>` : ""}</div>
        </article>`;
      const emptyFor = (provider) => provider === "tankvolt"
        ? `<div class="empty">No Tankvolt bikes registered yet. Add each bike under Vehicles with its VIN — Tankvolt has no device directory, so the roster is the only source.</div>`
        : `<div class="empty">The ${escapeHtml(TRACKER_LABEL[provider] || provider)} account returned no devices.</div>`;
      // Connector health per provider, so "did the pull work?" is answerable here.
      const HEALTH = { ok: "🟢", degraded: "🟡", down: "🔴", not_configured: "⚪" };
      const healthFor = (provider) => {
        const row = (state.integrationStatus || []).find((item) => item.key === `tracker:${provider}`);
        if (!row) return "";
        const when = row.last_checked_at ? ` · checked ${new Date(row.last_checked_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}` : "";
        const lastOk = row.status !== "ok" && row.last_ok_at
          ? ` · last ok ${new Date(row.last_ok_at).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
        return `<p class="tracker-health status-${escapeHtml(row.status)}">${HEALTH[row.status] || "⚪"} ${escapeHtml(String(row.status).replace("_", " "))} — ${escapeHtml(row.detail || "")}${when}${lastOk}</p>`;
      };
      const headingProviders = [...new Set([...connected, ...devices.map((device) => device.provider)])];
      trackerList.innerHTML = headingProviders.map((provider) => {
        const rows = devices.filter((device) => device.provider === provider);
        return `<p class="tracker-provider">${escapeHtml(TRACKER_LABEL[provider] || provider)}</p>`
          + healthFor(provider)
          + (rows.length ? rows.map(deviceRow).join("") : emptyFor(provider));
      }).join("") || `<div class="empty">No tracker providers are configured.</div>`;
    }
  }

  el.efficiencyPolicyList.innerHTML = state.efficiencyPolicies.map((policy) => {
    const peers = state.efficiencyPolicies.filter((peer) => peer.vehicle_type === policy.vehicle_type);
    const status = policyStatus(policy, peers);
    return `
    <article class="policy-row ${status}">
      <div><strong>${escapeHtml(policy.vehicle_type)}</strong><small>${escapeHtml(policy.make_model || "All models")}</small><span class="pill ${status === "active" ? "" : status}">${status}</span></div>
      <div><strong>${Number(policy.standard_daily_fuel_quantity)} ${escapeHtml(policy.fuel_unit)} → ${Number(policy.expected_distance_km)} km</strong><small>Allowed variance ±${Number(policy.allowed_variance_pct)}%${policy.price_per_unit_ngn ? ` · ₦${Number(policy.price_per_unit_ngn).toLocaleString()}/${policy.fuel_unit === "kWh" ? "kWh" : "litre"}` : " · No unit price set"} · Effective ${escapeHtml(effectiveWindow(policy))}</small>
        <span class="row-actions"><button type="button" class="linklike" data-edit-efficiency="${escapeHtml(policy.efficiency_policy_id)}">Edit</button></span></div>
    </article>`;
  }).join("") || `<div class="empty">No efficiency policies configured.</div>`;

  el.economicsPolicyList.innerHTML = state.economicsPolicies.map((policy) => {
    const status = policyStatus(policy, state.economicsPolicies);
    return `
    <article class="policy-row ${status}">
      <div><strong>${escapeHtml(policy.policy_name)}</strong><small>Effective ${escapeHtml(effectiveWindow(policy))}</small><span class="pill ${status === "active" ? "" : status}">${status}</span></div>
      <div><strong>₦${Number(policy.admin_staff_daily_cost_ngn).toLocaleString()} fixed + ${Number(policy.operator_labour_share_pct)}% operators</strong><small>Overhead ₦${Number(policy.daily_overhead_ngn).toLocaleString()} · ${Number(policy.expected_hours_per_operator)}h/operator</small>
        <span class="row-actions"><button type="button" class="linklike" data-edit-economics="${escapeHtml(policy.economics_policy_id)}">Edit</button></span></div>
    </article>`;
  }).join("") || `<div class="empty">No economics policies configured.</div>`;

  // Unified revenue-sources board: ride platforms + delivery customers, each
  // with its integration mode and connector state. Connector health is overlaid
  // from the integration-status feed (secrets are never surfaced — only whether
  // the named env vars resolve, and the live probe result).
  const rsModeLabel = { api: "API", headless: "Headless portal", file: "File upload", manual: "Manual only" };
  const rsHealthFor = (src) => (state.integrationStatus || []).find((row) => row.label === src.name || (src.connector && row.key === src.connector.provider));
  const rsCard = (src) => {
    const health = src.connector ? rsHealthFor(src) : null;
    const connectorBlock = src.connector
      ? `<div><span class="row-label">Connector</span><strong>${escapeHtml(src.connector.label)}</strong>
          <span class="pill ${src.connector.configured ? "" : "open"}">${src.connector.configured ? "configured" : "needs config"}</span>
          <span class="pill">${escapeHtml(src.connector.env_mode)}</span>
          ${health ? `<span class="pill ${health.status === "ok" ? "" : health.status === "not_configured" ? "open" : "superseded"}">${escapeHtml(String(health.status).replaceAll("_", " "))}</span>` : ""}
          <small>${src.connector.required_env.length ? `Set on the server: ${src.connector.required_env.map((v) => `<code>${escapeHtml(v)}</code>`).join(", ")}${src.connector.configured ? " ✓" : " — not yet set"}` : "No credentials needed."}${health?.detail ? ` · ${escapeHtml(health.detail)}` : ""}</small></div>`
      : `<div><span class="row-label">Daily feed</span><small>${src.integration_mode === "file" ? "Supervisor uploads the partner's Excel/CSV on the Deliver tab." : "Supervisor enters the daily numbers by hand."}</small></div>`;
    const pricing = src.pricing
      ? `<div><span class="row-label">Pricing</span><strong>${src.pricing.contract_price_ngn != null ? `₦${Number(src.pricing.contract_price_ngn).toLocaleString()}/pkg contract` : "contract hidden"}</strong><small>₦${Number(src.pricing.allocated_price_ngn || 0).toLocaleString()}/pkg allocated · operator-facing</small></div>`
      : "";
    return `
    <article class="policy-row ${src.status === "active" ? "" : "superseded"}">
      <div><strong>${escapeHtml(src.name)}</strong>
        <span class="pill">${src.kind === "ride_platform" ? "Ride platform" : "Delivery customer"}</span>
        <span class="pill ${src.status === "active" ? "" : "superseded"}">${escapeHtml(src.status)}</span>
        <span class="pill open">${escapeHtml(rsModeLabel[src.integration_mode] || src.integration_mode)}</span></div>
      ${connectorBlock}
      ${pricing}
      <div><small>Manual entry always available${src.kind === "delivery_customer" ? " on the supervisor Deliver tab" : " via Manual entry"} as a fallback.</small></div>
    </article>`;
  };
  const rsPlatforms = state.revenueSources.filter((source) => source.kind === "ride_platform");
  const rsCustomers = state.revenueSources.filter((source) => source.kind === "delivery_customer");
  el.revenueSourceList.innerHTML = state.revenueSources.length ? `
    <h3 class="sub-section-heading">Delivery customers</h3>
    ${rsCustomers.map(rsCard).join("") || `<div class="empty">No delivery customers yet.</div>`}
    <h3 class="sub-section-heading">Ride platforms</h3>
    ${rsPlatforms.map(rsCard).join("") || `<div class="empty">No ride platforms yet.</div>`}`
    : `<div class="empty">No revenue sources defined yet.</div>`;
  if (el.revenueSummary) el.revenueSummary.textContent = `${rsCustomers.length} customer${rsCustomers.length === 1 ? "" : "s"} · ${rsPlatforms.length} platform${rsPlatforms.length === 1 ? "" : "s"}`;

  el.deliveryCustomerList.innerHTML = state.deliveryCustomers.length ? state.deliveryCustomers.map((customer) => {
    if (editingCustomerId === customer.delivery_customer_id) {
      return `
    <article class="policy-row" data-customer-row="${escapeHtml(customer.delivery_customer_id)}">
      <div><strong>${escapeHtml(customer.name)}</strong></div>
      <div class="inline-edit">
        <label>Contract ₦/pkg<input type="number" min="1" step="any" value="${Number(customer.contract_price_ngn)}" data-field="contract_price_ngn" /></label>
        <label>Contact<input value="${escapeHtml(customer.contact || "")}" data-field="contact" placeholder="Optional" /></label>
        <label>Status<select data-field="status"><option value="active"${customer.status === "active" ? " selected" : ""}>active</option><option value="inactive"${customer.status !== "active" ? " selected" : ""}>inactive</option></select></label>
        <button type="button" class="primary" data-save-customer="${escapeHtml(customer.delivery_customer_id)}">Save</button>
        <button type="button" class="linklike" data-cancel-customer>Cancel</button>
      </div>
    </article>`;
    }
    return `
    <article class="policy-row ${customer.status === "active" ? "" : "superseded"}">
      <div><strong>${escapeHtml(customer.name)}</strong><small>${escapeHtml(customer.contact || "No contact")}</small><span class="pill ${customer.status === "active" ? "" : "superseded"}">${escapeHtml(customer.status)}</span></div>
      <div><strong>₦${Number(customer.contract_price_ngn).toLocaleString()}/package contract</strong><small>Finance-facing; operators see the allocated price only</small>
        <span class="row-actions"><button type="button" class="linklike" data-edit-customer="${escapeHtml(customer.delivery_customer_id)}">Edit</button>
        <button type="button" class="linklike danger" data-delete-customer="${escapeHtml(customer.delivery_customer_id)}" data-customer-name="${escapeHtml(customer.name)}">Delete</button></span></div>
    </article>`;
  }).join("") : `<div class="empty">No delivery customers defined yet.</div>`;

  // Keep the allocated-price form's customer selector in sync with the roster.
  const customerName = new Map(state.deliveryCustomers.map((c) => [c.delivery_customer_id, c.name]));
  const customerSelect = el.allocatedPriceForm.elements.delivery_customer_id;
  if (customerSelect) {
    const current = customerSelect.value;
    customerSelect.innerHTML = `<option value="">Any customer (default)</option>`
      + state.deliveryCustomers.map((c) =>
        `<option value="${escapeHtml(c.delivery_customer_id)}">${escapeHtml(c.name)}</option>`).join("");
    customerSelect.value = current;
  }

  const hasClassRate = { rider: false, driver: false };
  for (const row of state.allocatedPrices) {
    if ((row.operator_class || "all") === "rider") hasClassRate.rider = true;
    if ((row.operator_class || "all") === "driver") hasClassRate.driver = true;
  }
  el.allocatedPriceList.innerHTML = state.allocatedPrices.map((price) => {
    const operatorClass = price.operator_class || "all";
    const sameClass = state.allocatedPrices.filter((row) => (row.operator_class || "all") === operatorClass);
    const status = policyStatus({ effective_from: price.effective_from, effective_to: price.effective_to }, sameClass);
    const classLabel = operatorClass === "all" ? "All" : operatorClass === "driver" ? "Drivers" : "Riders";
    const customerLabel = price.delivery_customer_id ? (customerName.get(price.delivery_customer_id) || "customer") : null;
    const basic = Number(price.daily_basic_ngn || 0);
    // Make the override relationship explicit so "All" + "Riders" doesn't look
    // like a conflict: All is the fallback for classes without their own rate.
    const covered = ["rider", "driver"].filter((cls) => !hasClassRate[cls]);
    const scopeNote = operatorClass === "all"
      ? (covered.length ? `Fallback for ${covered.map((c) => c === "rider" ? "riders" : "drivers").join(" & ")} (no own rate)` : "Fallback (overridden for every class)")
      : `Overrides the global rate for ${classLabel.toLowerCase()}`;
    return `
    <article class="policy-row ${status}">
      <div><strong>₦${Number(price.price_ngn).toLocaleString()}/package allocated</strong><span class="pill ${operatorClass === "driver" ? "open" : ""}">${classLabel}</span>${customerLabel ? `<span class="pill">${escapeHtml(customerLabel)}</span>` : ""}<span class="pill ${status === "active" ? "" : status}">${status}</span></div>
      <div><small>${escapeHtml(scopeNote)} · effective ${escapeHtml(effectiveWindow(price))}${basic ? ` · ₦${basic.toLocaleString()} daily basic` : ""}</small>
        <button type="button" class="linklike danger" data-delete-allocated="${escapeHtml(price.allocated_price_id)}" data-price-label="${escapeHtml(classLabel)} ₦${Number(price.price_ngn).toLocaleString()}">Delete</button></div>
    </article>`;
  }).join("") || `<div class="empty">No allocated price configured.</div>`;

  const config = state.leaderboardConfig;
  el.leaderboardConfigSummary.innerHTML = config ? `
    <article class="policy-row">
      <div><strong>Performance Score weights</strong><small>Default timeline: ${escapeHtml(String(config.default_timeline).replaceAll("_", " "))}</small></div>
      <div><strong>Acceptance ${Math.round(config.acceptance_weight * 100)}% · Online ${Math.round(config.online_weight * 100)}% · Cash ${Math.round(config.cash_weight * 100)}% · Earnings ${Math.round(config.revenue_weight * 100)}%</strong><small>${config.company_wide_visible ? "Company-wide board visible to operators" : "Operators see within-amoeba board only"}</small></div>
    </article>` : `<div class="empty">Leaderboard configuration unavailable.</div>`;

  const compliance = state.inspectionCompliance;
  if (compliance) {
    el.inspectionComplianceSummary.textContent = compliance.compliance_pct === null
      ? "No active vehicles registered."
      : `${compliance.compliance_pct}% compliant on the ${Number(compliance.inspection_interval_hours || 48)}h cadence · ${compliance.current} current · ${compliance.overdue} overdue of ${compliance.total_active_vehicles} active vehicles.`;
    el.inspectionComplianceList.innerHTML = compliance.vehicles.length ? compliance.vehicles.map((vehicle) => `
      <article class="data-row run-row">
        <div><strong>${escapeHtml(vehicle.plate)}</strong><small>${escapeHtml(nameForAmoeba(vehicle.amoeba_id))} · ${escapeHtml(vehicle.vehicle_type)}</small></div>
        <div><span class="row-label">Last inspected</span><strong>${vehicle.last_inspected_at ? new Date(vehicle.last_inspected_at).toLocaleString("en-NG") : "Never"}</strong></div>
        <div><span class="pill ${vehicle.inspection_status === "current" ? "" : "open"}">${escapeHtml(vehicle.inspection_status.replaceAll("_", " "))}</span></div>
        <div></div>
      </article>
    `).join("") : `<div class="empty">No active vehicles registered.</div>`;
  }

  const attention = state.scheduledJobs.filter((job) => ["failed", "stale"].includes(job.freshness_status)).length;
  const pending = state.scheduledJobs.filter((job) => job.freshness_status === "pending_source").length;
  const queued = state.scheduledJobRuns.filter((run) => ["queued", "running", "retrying"].includes(run.status)).length;
  const operatorsWithoutVehicle = state.operators.filter((operator) =>
    operator.operator_status === "active" && !operator.vehicle_id && !operator.vehicle_plate);
  el.jobHealthSummary.textContent = `${state.scheduledJobs.length} registered jobs`;
  el.jobHealthMetrics.innerHTML = `
    <button type="button" data-job-filter="healthy" title="Show these jobs"><span>Healthy / provisional</span><strong>${state.scheduledJobs.length - attention - pending}</strong></button>
    <button type="button" data-job-filter="attention" title="Show these jobs"><span>Attention required</span><strong>${attention}</strong></button>
    <button type="button" data-job-filter="pending" title="Show these jobs"><span>Pending source</span><strong>${pending}</strong></button>
    <button type="button" data-job-filter="__runs" title="Show recent runs"><span>Queued or running</span><strong>${queued}</strong></button>
    <button type="button" data-job-filter="__gaps" title="Show operators without a vehicle" class="${operatorsWithoutVehicle.length ? "attention" : ""}"><span>Ops without vehicle</span><strong>${operatorsWithoutVehicle.length}</strong></button>`;

  renderMapping();

  el.rosterGapList.innerHTML = operatorsWithoutVehicle.length ? operatorsWithoutVehicle.map((operator) => `
    <article class="data-row run-row">
      <div><strong>${escapeHtml(nameForPerson(operator.person_id))}</strong><small>${escapeHtml(operator.operator_type)}</small></div>
      <div><span class="row-label">Assignment</span><strong>${escapeHtml(nameForAmoeba(operator.amoeba_id))}</strong><small>${escapeHtml(nameForSite(operator.site_id))}</small></div>
      <div><span class="row-label">Supervisor</span><strong>${escapeHtml(nameForPerson(operator.supervisor_person_id))}</strong></div>
      <div><span class="pill open">No vehicle</span></div>
    </article>
  `).join("") : `<div class="empty">Every active operator has an assigned vehicle.</div>`;

  const jobMatchesFilter = (job) => {
    if (state.jobFilter === "attention") return ["failed", "stale"].includes(job.freshness_status);
    if (state.jobFilter === "pending") return job.freshness_status === "pending_source";
    if (state.jobFilter === "healthy") return !["failed", "stale", "pending_source"].includes(job.freshness_status);
    return true;
  };
  const visibleJobs = state.scheduledJobs.filter(jobMatchesFilter);
  el.jobFilterSummary.innerHTML = state.jobFilter && !state.jobFilter.startsWith("__")
    ? `Showing ${visibleJobs.length} of ${state.scheduledJobs.length} jobs (${escapeHtml(state.jobFilter)}). <button type="button" class="linklike" data-job-filter="">Show all</button>`
    : "";
  el.scheduledJobList.innerHTML = visibleJobs.map((job) => `
    <article class="job-row">
      <div><strong>${escapeHtml(job.job_name)}</strong><small>${escapeHtml(job.owning_module)} · ${escapeHtml(job.queue_name)}</small></div>
      <div><span class="row-label">Schedule</span><strong>${escapeHtml(job.schedule_wat)}</strong><small>SLA ${escapeHtml(job.freshness_sla_minutes)} min</small></div>
      <div><span class="row-label">Last success</span><strong>${job.last_success_at ? new Date(job.last_success_at).toLocaleString("en-NG") : "No successful run"}</strong><small>${job.current_lag_minutes === null ? "Lag unavailable" : `${escapeHtml(job.current_lag_minutes)} min lag`}</small></div>
      <div><span class="pill ${escapeHtml(job.freshness_status)}">${escapeHtml(job.freshness_status.replaceAll("_", " "))}</span><small>${escapeHtml(job.source_finality.replaceAll("_", " "))} source</small></div>
      <div class="row-actions"><button type="button" data-replay-job="${escapeHtml(job.job_name)}">Replay</button></div>
    </article>
  `).join("") || `<div class="empty">${state.jobFilter ? "No jobs match this state." : "No jobs registered."}</div>`;
  el.scheduledJobRuns.innerHTML = state.scheduledJobRuns.slice(0, 12).map((run) => `
    <article class="data-row run-row">
      <div><strong>${escapeHtml(run.job_name)}</strong><small>${escapeHtml(run.scheduled_job_run_id)}</small></div>
      <div><span class="row-label">Requested</span><strong>${new Date(run.created_at).toLocaleString("en-NG")}</strong><small>${escapeHtml(run.scheduler_trigger_id || "No trigger ID")}</small></div>
      <div><span class="row-label">Records</span><strong>${escapeHtml(run.records_upserted)} upserted</strong><small>${escapeHtml(run.records_rejected)} rejected</small></div>
      <div><span class="pill ${escapeHtml(run.status)}">${escapeHtml(run.status)}</span></div>
    </article>
  `).join("") || `<div class="empty">No scheduled job runs recorded.</div>`;

  el.reportList.innerHTML = state.dailyReports.length ? state.dailyReports.map((report) => {
    const summary = report.summary || {};
    return `
      <article class="report-row">
        <div><strong>${escapeHtml(String(report.record_date).slice(0, 10))}</strong><small>${escapeHtml(report.amoeba_id ? nameForAmoeba(report.amoeba_id) : "Whole company")} · revision ${escapeHtml(report.revision)}</small></div>
        <div><span class="row-label">Operators</span><strong>${escapeHtml(summary.live_operators || 0)} / ${escapeHtml(summary.active_operators || 0)} live</strong><small>${escapeHtml(summary.open_alerts || 0)} open alerts</small></div>
        <div><span class="row-label">Net</span><strong>₦${Number(summary.net_earnings_total_ngn ?? summary.revenue_total_ngn ?? 0).toLocaleString()}</strong><small>Cars ₦${Number(summary.car_net_earnings_ngn ?? summary.car_revenue_ngn ?? 0).toLocaleString()} · Bikes ₦${Number(summary.motorbike_net_earnings_ngn ?? summary.motorbike_revenue_ngn ?? 0).toLocaleString()}</small></div>
        <div><span class="pill">${escapeHtml(report.status)}</span><small>${new Date(report.generated_at).toLocaleString("en-NG")}</small></div>
        <div class="row-actions">
          <button type="button" class="secondary" data-open-report="${escapeHtml(report.report_id)}">Open report</button>
          <button type="button" class="secondary danger" data-delete-report="${escapeHtml(report.report_id)}">Delete</button>
        </div>
      </article>`;
  }).join("") : `<div class="empty">No report snapshot exists ${state.dateFrom === state.dateTo ? `for ${escapeHtml(state.dateTo)}` : `between ${escapeHtml(state.dateFrom)} and ${escapeHtml(state.dateTo)}`}.</div>`;

  renderOnboarding();
  renderAccommodation();
  // Keep the live/active version front and centre; fold superseded history away.
  ["efficiencyPolicyList", "economicsPolicyList", "allocatedPriceList", "paceProfileList", "onboardingRampList", "accommodationList"]
    .forEach((id) => collapseHistory(el[id]));
}

// Move superseded policy versions into a collapsed "N earlier versions" details,
// so a config list shows the active value first, not a wall of history.
function collapseHistory(container) {
  if (!container) return;
  const superseded = [...container.querySelectorAll(":scope > .policy-row.superseded, :scope > .superseded")];
  if (!superseded.length) return;
  const details = document.createElement("details");
  details.className = "config-history";
  const summary = document.createElement("summary");
  summary.textContent = `${superseded.length} earlier version${superseded.length === 1 ? "" : "s"}`;
  details.appendChild(summary);
  superseded.forEach((row) => details.appendChild(row));
  container.appendChild(details);
}

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TRACKER_LABEL = { cartracker: "Car Tracker", tankvolt: "Tankvolt", orbit: "Orbit" };
// Which providers suit which vehicle types. Tankvolt is electric-bike only, so it
// must not be selectable for a car or van (the provider list filters by type).
const TRACKER_PROVIDERS = [
  { value: "", label: "Auto — Car Tracker (match by plate)", types: ["car", "motorbike", "van"] },
  { value: "cartracker", label: "Car Tracker Nigeria", types: ["car", "motorbike", "van"] },
  { value: "tankvolt", label: "Tankvolt EV (bike)", types: ["motorbike"] },
  { value: "orbit", label: "Orbit Fleet", types: ["car", "motorbike", "van"] }
];

// Keep the tracker fields honest: filter providers by vehicle type, and make the
// device-id/VIN field explain itself for the chosen provider.
function updateVehicleTrackerUi() {
  if (!el.vehicleTrackerProvider) return;
  const type = el.vehicleForm.elements.vehicle_type.value;
  const sel = el.vehicleTrackerProvider;
  const current = sel.value;
  const opts = TRACKER_PROVIDERS.filter((p) => p.types.includes(type));
  sel.innerHTML = opts.map((p) => `<option value="${p.value}">${escapeHtml(p.label)}</option>`).join("");
  sel.value = opts.some((p) => p.value === current) ? current : "";
  const provider = sel.value;
  const input = el.vehicleTrackerDeviceId;
  const label = el.vehicleTrackerFieldLabel;
  const hint = el.vehicleTrackerHint;
  if (provider === "tankvolt") {
    label.textContent = "Bike VIN";
    input.disabled = false; input.required = true;
    input.placeholder = "e.g. LB7FP210XSF000155";
    hint.textContent = "Electric bike — Tankvolt tracks by VIN. Enter the exact VIN; tracking starts on the next pull.";
  } else if (provider === "cartracker") {
    label.textContent = "Tracker device ID (optional)";
    input.disabled = false; input.required = false;
    input.placeholder = "Leave blank to auto-map by plate";
    hint.textContent = "Car Tracker lists its own devices — leave blank to auto-map to this plate, or enter a specific device id to pin it.";
  } else if (provider === "orbit") {
    label.textContent = "Tracker device ID";
    input.disabled = false; input.required = false;
    input.placeholder = "Orbit device id";
    hint.textContent = "Orbit Fleet device id.";
  } else {
    label.textContent = "Tracker device ID";
    input.disabled = true; input.required = false; input.value = "";
    input.placeholder = "Not needed — auto-maps by plate";
    hint.textContent = "Auto: a Car Tracker device is matched to this vehicle by its plate. Nothing to enter.";
  }
}

// Live tracking status for a vehicle row (built from vehicle-positions + the
// device inventory), so you confirm tracking in place rather than elsewhere.
function vehicleTracking(vehicle) {
  const feed = state.vehiclePositions || { positions: [], no_feed: [] };
  const pos = (feed.positions || []).find((p) => p.vehicle_id === vehicle.vehicle_id);
  if (pos) {
    const age = pos.position_age_minutes === null || pos.position_age_minutes === undefined
      ? "" : pos.position_age_minutes === 0 ? " · just now" : ` · ${pos.position_age_minutes} min ago`;
    const unverified = pos.fix_valid === false ? " · unverified" : "";
    return { cls: "ok", text: `✓ tracked${age}${unverified}` };
  }
  const nf = (feed.no_feed || []).find((p) => p.vehicle_id === vehicle.vehicle_id);
  if (!vehicle.tracker_provider && !vehicle.tracker_device_id) return { cls: "muted", text: "No tracker fitted" };
  if (nf && /feed error/i.test(nf.reason || "")) return { cls: "bad", text: "⚠ feed error" };
  return { cls: "warn", text: "registered · awaiting fix" };
}

function renderOnboarding() {
  // Ramp profiles.
  el.onboardingRampList.innerHTML = state.onboardingRampProfiles.length
    ? state.onboardingRampProfiles.map((profile) => {
        const targets = Array.isArray(profile.daily_targets_ngn)
          ? profile.daily_targets_ngn
          : JSON.parse(profile.daily_targets_ngn || "[]");
        const grad = targets[targets.length - 1] || 0;
        const active = !profile.effective_to;
        return `
      <article class="policy-row ${active ? "" : "superseded"}">
        <div><strong>${escapeHtml(profile.operator_class === "driver" ? "Drivers" : "Riders")} · ${targets.length}-day ramp</strong>
          <small>Scheduled from day ${profile.scheduled_from_day} · rest ${DOW[Number(profile.rest_day_of_week) || 0]} · graduates to ₦${Number(grad).toLocaleString()}</small>
          <span class="pill ${active ? "" : "superseded"}">${active ? "active" : "superseded"}</span></div>
        <div><small>Targets ₦: ${targets.map((t) => Number(t).toLocaleString()).join(" · ")}</small>
          <small>Completion bonus ₦${Number(profile.completion_bonus_ngn || 0).toLocaleString()} · −${Number(profile.missed_day_reduction_pct || 0)}%/missed day · effective ${escapeHtml(effectiveWindow(profile))}</small></div>
      </article>`;
      }).join("")
    : `<div class="empty">No ramp profile configured.</div>`;

  // Cohorts (auto-created per week). Keep the Day-1 weekday selector in sync.
  if (el.onboardingSettingsForm && state.onboardingSettings) {
    el.onboardingSettingsForm.elements.cohort_anchor_dow.value = String(state.onboardingSettings.cohort_anchor_dow ?? 3);
  }
  // Daily top-performer bonus settings: prefill the form and show the live values.
  if (el.topPerformerSettingsForm && state.topPerformerSettings) {
    const tp = state.topPerformerSettings;
    el.topPerformerSettingsForm.elements.enabled.checked = tp.enabled !== false;
    el.topPerformerSettingsForm.elements.amount_ngn.value = Number(tp.amount_ngn ?? 2000);
    el.topPerformerSettingsForm.elements.threshold_ngn.value = Number(tp.threshold_ngn ?? 28000);
    if (el.topPerformerSettingsSummary) {
      el.topPerformerSettingsSummary.innerHTML = `
        <article class="policy-row">
          <div><strong>${tp.enabled !== false ? `₦${Number(tp.amount_ngn ?? 0).toLocaleString()} to the day's amoeba top earner` : "Programme disabled"}</strong>
          <small>${tp.enabled !== false ? `when net revenue exceeds ₦${Number(tp.threshold_ngn ?? 0).toLocaleString()}` : "no awards are computed while disabled"}</small></div>
        </article>`;
    }
  }
  el.cohortList.innerHTML = state.cohorts.length
    ? state.cohorts.map((c) => `
      <article class="policy-row ${c.status === "active" ? "" : "superseded"}">
        <div><strong>${escapeHtml(c.name)}</strong><small>${escapeHtml(c.operator_class === "driver" ? "Drivers" : "Riders")}${c.amoeba_id ? ` · ${escapeHtml(nameForAmoeba(c.amoeba_id))}` : ""} · Day 1 = ${escapeHtml(String(c.start_date).slice(0, 10))}</small>
          <span class="pill">${Number(c.member_count || 0)} member${Number(c.member_count) === 1 ? "" : "s"}</span></div>
      </article>`).join("")
    : `<div class="empty">No cohorts yet — they appear automatically as riders go active with a vehicle.</div>`;

  // Supervisor onboarding.
  el.supervisorOnboardingList.innerHTML = state.supervisorOnboardings.length
    ? state.supervisorOnboardings.map((s) => {
        const graduated = s.status === "graduated";
        return `
      <article class="policy-row ${graduated ? "superseded" : ""}">
        <div><strong>${escapeHtml(nameForPerson(s.supervisor_person_id))}</strong>
          <small>Host ${escapeHtml(nameForAmoeba(s.host_amoeba_id))}${s.mentor_person_id ? ` · mentor ${escapeHtml(nameForPerson(s.mentor_person_id))}` : ""} · from ${escapeHtml(String(s.start_date).slice(0, 10))}</small>
          <span class="pill ${graduated ? "" : "open"}">${escapeHtml(String(s.phase).replaceAll("_", " "))}</span></div>
        <div class="row-actions">
          ${graduated
            ? `<small>Graduated${s.target_amoeba_id ? ` → ${escapeHtml(nameForAmoeba(s.target_amoeba_id))}` : ""} (${escapeHtml(s.graduation_route || "reassign")})</small>`
            : `<button type="button" class="linklike" data-advance-supervisor="${escapeHtml(s.supervisor_onboarding_id)}" data-phase="${s.phase === "scheduled_assist" ? "on_demand_assist" : "scheduled_assist"}">${s.phase === "scheduled_assist" ? "→ On-demand phase" : "→ Scheduled phase"}</button>
               <button type="button" class="linklike" data-graduate-supervisor="${escapeHtml(s.supervisor_onboarding_id)}" data-supervisor-name="${escapeHtml(nameForPerson(s.supervisor_person_id))}">Graduate</button>`}
        </div>
      </article>`;
      }).join("")
    : `<div class="empty">No supervisor onboarding in progress.</div>`;

  // Populate selects.
  const riders = state.operators.filter((o) => o.operator_status === "active");
  el.cohortMemberForm.elements.cohort_id.innerHTML = optionHtml(state.cohorts.filter((c) => c.status === "active"), "cohort_id", "name");
  el.cohortMemberForm.elements.operator_id.innerHTML = operatorOptions(riders);
  el.supervisorOnboardingForm.elements.supervisor_person_id.innerHTML = optionHtml(state.people, "person_id", "display_name");
  el.supervisorOnboardingForm.elements.mentor_person_id.innerHTML = optionHtml(state.people, "person_id", "display_name", "", "No mentor");
  el.supervisorOnboardingForm.elements.host_amoeba_id.innerHTML = optionHtml(state.amoebas, "amoeba_id", "name");

  renderCohortBoard();
}

const RAMP_PHASE_LABEL = { on_demand_only: "on-demand", scheduled_and_on_demand: "scheduled + on-demand" };

function renderCohortBoard() {
  if (!el.cohortBoard) return;
  const all = (state.cohortBoard || []).filter((c) => (c.members || []).length);
  el.cohortBoardUpdated.textContent = state.operatingDate ? `As at ${state.operatingDate}` : "";
  if (!all.length) {
    el.cohortBoard.innerHTML = `<div class="empty">No cohorts on this date. Cohorts appear automatically as riders go active with a vehicle.</div>`;
    return;
  }
  // Filter + sort (weekly cohorts accumulate, so the page stays navigable).
  const filterBy = document.getElementById("cohortFilter")?.value || "all";
  const sortBy = document.getElementById("cohortSort")?.value || "date_desc";
  let cohorts = all.filter((c) => filterBy === "all" || c.cohort_status === filterBy);
  const sorters = {
    date_desc: (a, b) => String(b.start_date).localeCompare(String(a.start_date)),
    date_asc: (a, b) => String(a.start_date).localeCompare(String(b.start_date)),
    revenue_today_desc: (a, b) => Number(b.revenue_total_ngn || 0) - Number(a.revenue_total_ngn || 0),
    revenue_total_desc: (a, b) => Number(b.revenue_cumulative_ngn || 0) - Number(a.revenue_cumulative_ngn || 0)
  };
  cohorts = cohorts.slice().sort(sorters[sortBy] || sorters.date_desc);
  if (!cohorts.length) {
    el.cohortBoard.innerHTML = `<div class="empty">No cohorts match this filter.</div>`;
    return;
  }

  // Top-of-page rollup across the cohorts in view.
  const sum = (key) => cohorts.reduce((total, c) => total + Number(c[key] || 0), 0);
  const totalOps = sum("operator_count");
  const totalRev = sum("revenue_total_ngn");
  const totalCum = sum("revenue_cumulative_ngn");
  const totalTarget = sum("target_total_ngn");
  const overview = `
    <div class="cohort-summary">
      <div><span>Cohorts</span><strong>${cohorts.length}</strong><small>${sum("ramping_count")} ramping · ${sum("graduated_count")} graduated</small></div>
      <div><span>Riders</span><strong>${totalOps}</strong></div>
      <div><span>Revenue today</span><strong>₦${totalRev.toLocaleString()}</strong><small>${totalTarget > 0 ? `${Math.round((totalRev / totalTarget) * 100)}% of target` : ""}</small></div>
      <div><span>Cumulative revenue</span><strong>₦${totalCum.toLocaleString()}</strong><small>avg ₦${totalOps ? Math.round(totalCum / totalOps).toLocaleString() : 0}/op</small></div>
    </div>`;

  // Each cohort is a collapsible summary row; expand to drill into its riders.
  const memberRow = (m) => {
    const earned = `Earned today ₦${Number(m.earned_today_ngn || 0).toLocaleString()} · cumulative ₦${Number(m.earned_total_ngn || 0).toLocaleString()}`;
    const target = Number(m.effective_target_ngn || 0);
    if (m.in_ramp) {
      const hitPct = m.scoreable_days ? Math.round((m.targets_hit / m.scoreable_days) * 100) : 0;
      return `
      <div class="policy-row">
        <div><strong>${escapeHtml(nameForPerson(m.person_id))}</strong>
          <small>Day ${m.day_n}/${m.total_days} · ${escapeHtml(RAMP_PHASE_LABEL[m.phase] || m.phase)}</small>
          <span class="pill">₦${target.toLocaleString()} target</span></div>
        <div><small>${earned} · targets hit ${m.targets_hit}/${m.scoreable_days} (${hitPct}%) · projected bonus ₦${Number(m.projected_bonus_ngn || 0).toLocaleString()}</small></div>
      </div>`;
    }
    const label = m.graduated ? `Graduated · steady target` : `Starts ${escapeHtml(String(m.anchor || "").slice(0, 10))} (Day 1)`;
    return `
      <div class="policy-row">
        <div><strong>${escapeHtml(nameForPerson(m.person_id))}</strong><small>${label}</small>
          ${target > 0 ? `<span class="pill">₦${target.toLocaleString()} target</span>` : ""}</div>
        <div><small>${earned}</small></div>
      </div>`;
  };
  const cards = cohorts.map((cohort) => {
    const rows = (cohort.members || []).map(memberRow).join("");
    const revenue = Number(cohort.revenue_total_ngn || 0);
    const cumulative = Number(cohort.revenue_cumulative_ngn || 0);
    const target = Number(cohort.target_total_ngn || 0);
    const attainmentPct = target > 0 ? Math.round((revenue / target) * 100) : 0;
    const graduated = cohort.cohort_status === "graduated";
    return `
      <details class="cohort-card">
        <summary>
          <div class="cohort-head">
            <div><strong>${escapeHtml(cohort.name)}</strong><small>Day 1 ${escapeHtml(String(cohort.start_date).slice(0, 10))} · ${Number(cohort.operator_count || 0)} operator${Number(cohort.operator_count) === 1 ? "" : "s"}</small></div>
            <div class="cohort-metrics">
              <span class="pill ${graduated ? "" : "open"}">${graduated ? "graduated" : "ramping"}</span>
              <span><strong>₦${revenue.toLocaleString()}</strong> today</span>
              <span><strong>₦${cumulative.toLocaleString()}</strong> cumulative</span>
              <span><strong>₦${Number(cohort.avg_revenue_ngn || 0).toLocaleString()}</strong> avg/op</span>
              ${target > 0 ? `<span><strong>${attainmentPct}%</strong> of target</span>` : ""}
            </div>
          </div>
        </summary>
        <div class="data-list compact-list">${rows}</div>
      </details>`;
  }).join("");

  el.cohortBoard.innerHTML = overview + cards;
}

// Beds at a site (capacity + live occupancy), from the site-based monitor feed.
function siteBeds(siteId) {
  return state.accommodation.find((s) => s.site_id === siteId) || null;
}
function accommodationHint(operator) {
  const beds = siteBeds(operator.site_id);
  if (!beds) return operator.site_id ? "This site has no beds configured (set them in the HR console)." : "Assign a site first.";
  const held = `${beds.occupied}/${beds.capacity} beds held`;
  const split = `${Number(beds.used || 0)} in use, ${Number(beds.reserved || 0)} reserved`;
  const note = operator.operator_status === "active" ? "" : " · reserves a bed until this rider is activated";
  return `${beds.name}: ${held} (${split})${note}`;
}
// Only block the toggle when the site is full and this operator isn't already housed.
function accommodationDisabled(operator) {
  if (operator.accommodated) return false;
  const beds = siteBeds(operator.site_id);
  return !beds || Number(beds.available) <= 0;
}

// Read-only housing monitor: beds per site vs who's housed there. Capacity is set
// on the site in the HR console; this view shows live occupancy.
function renderAccommodation() {
  const sites = state.accommodation;
  el.accommodationBedsSummary.textContent = sites.reduce((sum, s) => sum + Number(s.capacity || 0), 0);
  el.accommodationList.innerHTML = sites.length ? sites.map((s) => {
    const full = Number(s.available) <= 0;
    const reserved = Number(s.reserved || 0);
    return `
    <article class="policy-row ${s.over_capacity ? "superseded" : ""}">
      <div><strong>${escapeHtml(s.name)}</strong><small>${escapeHtml(nameForAmoeba(s.amoeba_id))}</small>
        <span class="pill ${full ? "open" : ""}">${Number(s.occupied)}/${Number(s.capacity)} beds</span>${s.over_capacity ? `<span class="pill superseded">over capacity</span>` : ""}</div>
      <div><small>${Number(s.used || 0)} in use${reserved ? ` · ${reserved} reserved (pending)` : ""} · ${Number(s.available)} free</small></div>
    </article>`;
  }).join("") : `<div class="empty">No site has beds yet. Set accommodation beds on a site in the HR console.</div>`;
}

// allowClamp: on first load only, snap an empty date range to the most recent
//   day that has data, so the admin isn't greeted by a blank board. An explicit
//   date pick is always honoured (shown empty if empty).
// rangeBanner: label the notice with the ACTUAL queried range, computed after
//   any clamp, so the banner can never disagree with the data on screen.
async function refresh(message = "Connected to Fleximotion Ops.", { allowClamp = false, rangeBanner = false } = {}) {
  setConnection("", "Connecting");
  setNotice("Loading operational data...");
  const [people, amoebas, sites, users, roleAssignments, operators, vehicles, platformAccounts, alerts, allDailyPerformance, paceProfiles, economicsPolicies, efficiencyPolicies, scheduledJobs, scheduledJobRuns, notificationDeliveries, serviceHealth, trackerInventory, vehiclePositions] = await Promise.all([
    foundation("/identity/v1/people"),
    foundation("/amoeba/v1/amoebas"),
    foundation("/amoeba/v1/sites"),
    foundation("/identity/v1/users").catch(() => ({ data: [] })),
    foundation("/identity/v1/role-assignments").catch(() => ({ data: [] })),
    ops("/ops/v1/operators"),
    ops("/ops/v1/vehicles"),
    ops("/ops/v1/platform-accounts"),
    ops("/ops/v1/alerts"),
    ops("/ops/v1/daily-performance"),
    ops("/ops/v1/revenue-pace-profiles"),
    ops("/ops/v1/economics-policies"),
    ops("/ops/v1/vehicle-efficiency-policies"),
    ops("/ops/v1/scheduled-jobs"),
    ops("/ops/v1/scheduled-job-runs"),
    ops("/ops/v1/notification-deliveries"),
    fetch(`${el.opsApiBase.value.replace(/\/$/, "")}/health`).then((response) => response.json())
  ,
    ops("/ops/v1/tracker/devices").catch(() => ({ configured: false, provider: null, device_count: 0, mapped_count: 0, devices: [] })),
    ops("/ops/v1/vehicle-positions").catch(() => ({ positions: [], no_feed: [] }))]);
  const mapCourierTo = lagosToday();
  const mapCourierFrom = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const [leaderboardConfig, inspectionCompliance, fleetPolicy, deliveryCustomers, revenueSources, allocatedPrices, rampProfiles, cohorts, supervisorOnboardings, accommodation, integrationStatus, onboardingSettings, topPerformerSettings, unmatchedDrivers, platformRegistrations, courierAliases, courierSummary] = await Promise.all([
    ops("/ops/v1/leaderboard-config").catch(() => null),
    ops("/ops/v1/inspections/compliance").catch(() => null),
    ops("/ops/v1/fleet-policy").catch(() => null),
    ops("/ops/v1/delivery-customers").catch(() => ({ data: [] })),
    ops("/ops/v1/revenue-sources").catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-allocated-prices").catch(() => ({ data: [] })),
    ops("/ops/v1/onboarding/ramp-profiles").catch(() => ({ data: [] })),
    ops("/ops/v1/onboarding/cohorts").catch(() => ({ data: [] })),
    ops("/ops/v1/supervisor-onboardings").catch(() => ({ data: [] })),
    ops("/ops/v1/accommodation").catch(() => ({ data: [] })),
    ops("/ops/v1/integration-status").catch(() => ({ integrations: [] })),
    ops("/ops/v1/onboarding/settings").catch(() => ({ cohort_anchor_dow: 3 })),
    ops("/ops/v1/top-performer/settings").catch(() => ({ enabled: true, amount_ngn: 2000, threshold_ngn: 28000 })),
    ops("/ops/v1/unmatched-drivers").catch(() => ({ data: [] })),
    ops("/ops/v1/platform-registrations").catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-courier-aliases").catch(() => ({ data: [] })),
    ops(`/ops/v1/delivery-imports/couriers?date_from=${mapCourierFrom}&date_to=${mapCourierTo}`).catch(() => ({ data: [] }))
  ]);
  const availableDates = [...new Set(allDailyPerformance.data.map((record) => String(record.record_date).slice(0, 10)))].sort().reverse();
  let dateFrom = el.dateFrom.value || el.dateTo.value || lagosToday();
  let dateTo = el.dateTo.value || dateFrom;
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom];
  // If the chosen range has no performance data at all, snap to the most
  // recent day that does, so a fresh console never opens onto emptiness.
  const rangeHasData = availableDates.some((date) => date >= dateFrom && date <= dateTo);
  if (allowClamp && !rangeHasData && availableDates.length) {
    dateFrom = availableDates[0];
    dateTo = availableDates[0];
  }
  el.dateFrom.value = dateFrom;
  el.dateTo.value = dateTo;
  const range = `date_from=${dateFrom}&date_to=${dateTo}`;
  const operatingDate = dateTo;
  el.ingestionForm.elements.record_date.value = operatingDate;
  // The performance panel fetches its own range-scoped data, so it is not part
  // of this page-wide load.
  const [teamBoard, ingestionRuns, dailyReports, rangedAlerts, cohortBoard] = await Promise.all([
    ops(`/ops/v1/team-board?${range}`),
    ops(`/ops/v1/ingestion-runs?${range}`),
    ops(`/ops/v1/daily-reports?${range}`),
    ops(`/ops/v1/alerts?${range}`),
    ops(`/ops/v1/onboarding/cohort-board?record_date=${operatingDate}`).catch(() => ({ data: [] }))
  ]);
  Object.assign(state, {
    people: people.data,
    users: users.data || [],
    roleAssignments: roleAssignments.data || [],
    amoebas: amoebas.data,
    sites: sites.data,
    operators: operators.data,
    vehicles: vehicles.data,
    platformAccounts: platformAccounts.data,
    alerts: rangedAlerts.data,
    teamBoard: teamBoard.data,
    cohortBoard: cohortBoard.data,
    ingestionRuns: ingestionRuns.data,
    paceProfiles: paceProfiles.data,
    economicsPolicies: economicsPolicies.data,
    efficiencyPolicies: efficiencyPolicies.data,
    trackerInventory,
    // Keep every integration row (not just trackers): the Trackers screen finds
    // its rows by key, and the Revenue sources screen overlays platform/delivery
    // health from the same list.
    integrationStatus: integrationStatus?.integrations || [],
    revenueSources: revenueSources.data || [],
    vehiclePositions: vehiclePositions || { positions: [], no_feed: [] },
    scheduledJobs: scheduledJobs.data,
    scheduledJobRuns: scheduledJobRuns.data,
    notificationDeliveries: notificationDeliveries.data,
    dailyReports: dailyReports.data,
    serviceHealth,
    leaderboardConfig,
    inspectionCompliance,
    deliveryCustomers: deliveryCustomers.data,
    allocatedPrices: allocatedPrices.data,
    onboardingRampProfiles: rampProfiles.data,
    cohorts: cohorts.data,
    onboardingSettings: onboardingSettings || { cohort_anchor_dow: 3 },
    topPerformerSettings: topPerformerSettings || { enabled: true, amount_ngn: 2000, threshold_ngn: 28000 },
    unmatchedDrivers: (unmatchedDrivers && unmatchedDrivers.data) || [],
    platformRegistrations: (platformRegistrations && platformRegistrations.data) || [],
    courierAliases: (courierAliases && courierAliases.data) || [],
    courierSummary: (courierSummary && courierSummary.data) || [],
    supervisorOnboardings: supervisorOnboardings.data,
    accommodation: accommodation.data,
    fleetPolicy,
    operatingDate,
    dateFrom,
    dateTo
  });
  if (fleetPolicy) {
    el.fleetPolicySummary.innerHTML = `
      <article class="policy-row">
        <div><strong>Inspection cadence</strong><small>Drives compliance and overdue flags</small></div>
        <div><strong>Every ${Number(fleetPolicy.inspection_interval_hours)}h</strong><small>Preventive service every ${Number(fleetPolicy.service_interval_days)} days</small></div>
      </article>`;
    el.fleetPolicyForm.elements.inspection_interval_hours.value = Number(fleetPolicy.inspection_interval_hours);
    el.fleetPolicyForm.elements.service_interval_days.value = Number(fleetPolicy.service_interval_days);
  }
  if (leaderboardConfig) {
    for (const field of ["acceptance_weight", "online_weight", "cash_weight", "revenue_weight"]) {
      el.leaderboardConfigForm.elements[field].value = Number(leaderboardConfig[field]);
    }
    el.leaderboardConfigForm.elements.default_timeline.value = leaderboardConfig.default_timeline;
    el.leaderboardConfigForm.elements.company_wide_visible.value = String(Boolean(leaderboardConfig.company_wide_visible));
  }
  syncPaceProfileForm();
  syncEfficiencyPolicyForm();
  syncEconomicsPolicyForm();
  render();
  // The performance panel fetches its own range-scoped data after the page load
  // so it reflects any new records without being part of the page-wide fetch.
  loadPerformancePanel().catch(showError);
  loadAttendance().catch(showError);
  loadInventory().catch(showError);
  loadJumiaSession().catch(() => {});
  populatePlatformMapAccounts();
  setConnection("connected", "Live APIs connected");
  setNotice(rangeBanner ? describeRange() : message);
}

el.vehicleForm.elements.vehicle_type.addEventListener("change", updateVehicleTrackerUi);
el.vehicleTrackerProvider.addEventListener("change", updateVehicleTrackerUi);
updateVehicleTrackerUi();
el.operatorForm.elements.amoeba_id.addEventListener("change", updateSiteOptions);
el.operatorForm.elements.person_id.addEventListener("change", updateOperatorTypeDisplay);
// Reassignment: changing a roster row's amoeba re-scopes its site and vehicle, and
// updates the derived supervisor note (supervisor follows the amoeba).
el.operatorList.addEventListener("change", (event) => {
  const amoebaSelect = event.target.closest("[data-operator-amoeba]");
  if (!amoebaSelect) return;
  const row = amoebaSelect.closest("[data-operator-id]");
  const amoebaId = amoebaSelect.value;
  row.querySelector("[data-operator-site]").innerHTML = rowSiteOptions(amoebaId, "");
  row.querySelector("[data-operator-vehicle]").innerHTML = rowVehicleOptions(amoebaId, "");
  const note = row.querySelector("[data-operator-supervisor-note]");
  if (note) {
    const amoeba = state.amoebas.find((a) => a.amoeba_id === amoebaId);
    note.textContent = `Supervisor: ${amoeba?.supervisor_person_id ? nameForPerson(amoeba.supervisor_person_id) : "set on the amoeba (HR console)"}`;
  }
});
el.ingestionForm.elements.operator_id.addEventListener("change", updateRegistrationOptions);
el.alertFilter.addEventListener("change", render);
el.performanceAmoebaFilter.addEventListener("change", () => {
  el.performanceOperatorFilter.value = "";
  updatePerformanceFilters();
  loadPerformancePanel();
});
el.performanceOperatorFilter.addEventListener("change", renderPerformancePanel);
el.performanceMetric.addEventListener("change", renderPerformancePanel);
el.perfFrom.addEventListener("change", loadPerformancePanel);
el.perfTo.addEventListener("change", loadPerformancePanel);
el.attFrom.addEventListener("change", loadAttendance);
el.attTo.addEventListener("change", loadAttendance);
el.attAmoeba.addEventListener("change", loadAttendance);
document.querySelectorAll("[data-perf-preset]").forEach((button) =>
  button.addEventListener("click", () => perfApplyPreset(button.dataset.perfPreset)));
el.vehicleAmoebaFilter.addEventListener("change", render);
el.vehicleSearch.addEventListener("input", render);
el.inventoryCategoryFilter?.addEventListener("change", loadInventory);
el.inventoryStatusFilter?.addEventListener("change", loadInventory);
el.inventorySearch?.addEventListener("input", loadInventory);
el.inventoryForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries([...new FormData(el.inventoryForm).entries()].map(([k, v]) => [k, String(v).trim()]));
  if (!body.identifier && !body.make_model) { showError(new Error("Give the item an identifier or a make/model.")); return; }
  try {
    await ops("/ops/v1/inventory", { method: "POST", headers: { "Idempotency-Key": key("inventory") }, body: JSON.stringify(body) });
    el.inventoryForm.reset();
    setNotice("Inventory item added.");
    await loadInventory();
  } catch (error) { showError(error); }
});
el.platformMapPreview?.addEventListener("click", () => void runMappingPreview());
el.platformMapCommit?.addEventListener("click", () => void runMappingCommit());
el.platformMapFile?.addEventListener("change", () => {
  // A fresh file invalidates a prior preview.
  mappingPreview = null;
  if (el.platformMapReport) el.platformMapReport.innerHTML = "";
  if (el.platformMapResult) el.platformMapResult.textContent = "";
  if (el.platformMapCommit) el.platformMapCommit.disabled = true;
});

el.inventoryList?.addEventListener("change", async (event) => {
  const sel = event.target.closest("[data-inv-status]");
  if (!sel) return;
  try {
    await ops(`/ops/v1/inventory/${sel.dataset.invStatus}`, { method: "PATCH", headers: { "Idempotency-Key": key("inv-status") }, body: JSON.stringify({ status: sel.value }) });
    setNotice("Inventory status updated.");
    await loadInventory();
  } catch (error) { showError(error); }
});
el.operatorAmoebaFilter.addEventListener("change", render);
el.operatorSearch.addEventListener("input", render);
el.paceProfileForm.elements.vehicle_type.addEventListener("change", syncPaceProfileForm);
el.efficiencyPolicyForm.elements.vehicle_type.addEventListener("change", syncEfficiencyPolicyForm);
// Changing the effective date flips the form between "correct this version" and
// "new version", so keep the mode line + submit label in step as it is typed.
el.paceProfileForm.elements.effective_from.addEventListener("input", refreshPaceFormUi);
el.efficiencyPolicyForm.elements.effective_from.addEventListener("input", refreshEfficiencyFormUi);
el.economicsPolicyForm.elements.effective_from.addEventListener("input", refreshEconomicsFormUi);
document.getElementById("cohortFilter")?.addEventListener("change", renderCohortBoard);
document.getElementById("cohortSort")?.addEventListener("change", renderCohortBoard);
document.getElementById("refreshButton").addEventListener("click", () => refresh().catch(showError));

document.addEventListener("click", (event) => {
  const jobTile = event.target.closest("[data-job-filter]");
  if (!jobTile) return;
  const filter = jobTile.dataset.jobFilter;
  if (filter === "__runs") {
    document.getElementById("runsPanel").open = true;
    document.getElementById("runsPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  if (filter === "__gaps") {
    document.getElementById("rosterGapsPanel").open = true;
    document.getElementById("rosterGapsPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  state.jobFilter = filter;
  document.getElementById("jobsPanel").open = true;
  render();
  document.getElementById("jobsPanel").scrollIntoView({ behavior: "smooth", block: "start" });
});

for (const tile of document.querySelectorAll(".metrics a[data-jump]")) {
  tile.addEventListener("click", () => {
    const target = tile.dataset.jump;
    if (target === "operators") {
      document.getElementById("rosterPanel").open = true;
      if (!el.operatorAmoebaFilter.value) el.operatorAmoebaFilter.value = "__all";
    }
    if (target === "vehicles") {
      document.getElementById("vehiclePanel").open = true;
      if (!el.vehicleAmoebaFilter.value) el.vehicleAmoebaFilter.value = "__all";
    }
    render();
  });
}
const describeRange = () => el.dateFrom.value === el.dateTo.value
  ? `Showing operations for ${el.dateTo.value}.`
  : `Showing operations from ${el.dateFrom.value} to ${el.dateTo.value}.`;
el.dateFrom.addEventListener("change", () => refresh(undefined, { rangeBanner: true }).catch(showError));
el.dateTo.addEventListener("change", () => refresh(undefined, { rangeBanner: true }).catch(showError));

el.operatorForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(el.operatorForm));
  body.daily_revenue_target_ngn = body.daily_revenue_target_ngn ? Number(body.daily_revenue_target_ngn) : null;
  try {
    await ops("/ops/v1/operators", {
      method: "POST",
      headers: { "Idempotency-Key": key("operator") },
      body: JSON.stringify(body)
    });
    el.operatorForm.reset();
    await refresh("Operator added to the Ops roster.");
  } catch (error) { showError(error); }
});

el.vehicleForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(el.vehicleForm));
  // Tankvolt has no device list — the VIN must be entered to track/control it.
  if (body.tracker_provider === "tankvolt" && !String(body.tracker_device_id || "").trim()) {
    showError(new Error("Electric (Tankvolt) bikes need the bike VIN entered."));
    return;
  }
  if (!body.tracker_provider) delete body.tracker_provider;
  if (!String(body.tracker_device_id || "").trim()) delete body.tracker_device_id;
  try {
    await ops("/ops/v1/vehicles", {
      method: "POST",
      headers: { "Idempotency-Key": key("vehicle") },
      body: JSON.stringify(body)
    });
    el.vehicleForm.reset();
    updateVehicleTrackerUi();
    await refresh("Vehicle added — check the Tracker column for its tracking status.");
  } catch (error) { showError(error); }
});

el.paceProfileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.paceProfileForm));
  try {
    await ops("/ops/v1/revenue-pace-profiles", {
      method: "POST",
      headers: { "Idempotency-Key": key("pace-profile") },
      body: JSON.stringify({
        vehicle_type: values.vehicle_type,
        day_type: "all",
        daily_target_ngn: Number(values.daily_target_ngn),
        daily_target_accommodated_ngn: values.daily_target_accommodated_ngn === "" ? null : Number(values.daily_target_accommodated_ngn),
        checkpoints: [
          { time: "12:00", expected_pct: Number(values.noon_pct) },
          { time: "16:00", expected_pct: Number(values.afternoon_pct) },
          { time: "19:00", expected_pct: Number(values.evening_pct) },
          { time: "21:00", expected_pct: 100 }
        ],
        warning_tolerance_pct: Number(values.warning_tolerance_pct),
        critical_tolerance_pct: Number(values.critical_tolerance_pct),
        delivery_parcels_per_hour: Number(values.delivery_parcels_per_hour),
        delivery_journey_buffer_hours: Number(values.delivery_journey_buffer_hours),
        effective_from: values.effective_from
      })
    });
    el.paceProfileForm.closest("details").open = false;
    await refresh("Revenue pace profile saved — the list shows the current version per vehicle type.");
  } catch (error) { showError(error); }
});

el.efficiencyPolicyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.efficiencyPolicyForm));
  try {
    await ops("/ops/v1/vehicle-efficiency-policies", {
      method: "POST",
      headers: { "Idempotency-Key": key("efficiency-policy") },
      body: JSON.stringify({
        vehicle_type: values.vehicle_type,
        make_model: values.make_model || null,
        fuel_type: "petrol",
        fuel_unit: "litres",
        standard_daily_fuel_quantity: Number(values.standard_daily_fuel_quantity),
        expected_distance_km: Number(values.expected_distance_km),
        allowed_variance_pct: Number(values.allowed_variance_pct),
        price_per_unit_ngn: values.price_per_unit_ngn === "" ? null : Number(values.price_per_unit_ngn),
        effective_from: values.effective_from
      })
    });
    el.efficiencyPolicyForm.closest("details").open = false;
    await refresh("Vehicle efficiency policy saved — same effective date updates that version in place.");
  } catch (error) { showError(error); }
});

el.economicsPolicyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.economicsPolicyForm));
  try {
    await ops("/ops/v1/economics-policies", {
      method: "POST",
      headers: { "Idempotency-Key": key("economics-policy") },
      body: JSON.stringify({
        policy_name: values.policy_name,
        admin_staff_daily_cost_ngn: Number(values.admin_staff_daily_cost_ngn),
        operator_labour_share_pct: Number(values.operator_labour_share_pct),
        daily_overhead_ngn: Number(values.daily_overhead_ngn),
        expected_hours_per_operator: Number(values.expected_hours_per_operator),
        effective_from: values.effective_from
      })
    });
    await refresh("Finance economics policy added.");
  } catch (error) { showError(error); }
});

el.fleetPolicyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.fleetPolicyForm));
  try {
    await ops("/ops/v1/fleet-policy", {
      method: "POST",
      headers: { "Idempotency-Key": key("fleet-policy") },
      body: JSON.stringify({
        inspection_interval_hours: Number(values.inspection_interval_hours),
        service_interval_days: Number(values.service_interval_days)
      })
    });
    await refresh("Fleet policy saved.");
  } catch (error) { showError(error); }
});

el.leaderboardConfigForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.leaderboardConfigForm));
  // The four weights define shares of one score, so they must add up to 1.
  const weightSum = ["acceptance_weight", "online_weight", "cash_weight", "revenue_weight"]
    .reduce((total, field) => total + Number(values[field] || 0), 0);
  if (Math.abs(weightSum - 1) > 0.001) {
    showError(new Error(`The four weights must add up to 1.00 — they currently total ${weightSum.toFixed(2)}.`));
    return;
  }
  try {
    await ops("/ops/v1/leaderboard-config", {
      method: "POST",
      headers: { "Idempotency-Key": key("leaderboard-config") },
      body: JSON.stringify({
        acceptance_weight: Number(values.acceptance_weight),
        online_weight: Number(values.online_weight),
        cash_weight: Number(values.cash_weight),
        revenue_weight: Number(values.revenue_weight),
        default_timeline: values.default_timeline,
        company_wide_visible: values.company_wide_visible === "true"
      })
    });
    await refresh("Leaderboard weights saved.");
  } catch (error) { showError(error); }
});

// The add-a-revenue-source wizard: one form that defines either a delivery
// customer or a ride platform, with its integration mode and (for automated
// modes) its connector. Fields show/hide by kind + mode so the flow stays clear.
function syncRevenueForm() {
  const form = el.revenueSourceForm;
  const kind = form.elements.kind.value;
  const mode = form.elements.integration_mode.value;
  const automated = mode === "api" || mode === "headless";
  const show = (name, on) => {
    const field = form.querySelector(`[data-rs-field="${name}"]`);
    if (field) field.hidden = !on;
  };
  show("connector", automated);
  show("platform", kind === "ride_platform");
  show("vehicle_type", kind === "ride_platform");
  show("subtype", kind === "ride_platform");
  show("pricing", kind === "delivery_customer");
  const hints = {
    api: "The connector pulls daily data automatically. Set its credentials as env vars on the server (shown on the card once added). Manual entry stays available if a pull fails.",
    headless: "The connector drives the partner's web portal automatically. Set its credentials as env vars on the server. Manual entry stays available if a pull fails.",
    file: "No automated feed: the supervisor uploads the partner's Excel/CSV. A parser is needed per file format.",
    manual: "No feed at all: the supervisor types the daily numbers."
  };
  el.revenueFormHint.textContent = hints[mode] || "";
}

el.revenueSourceForm.addEventListener("change", syncRevenueForm);
syncRevenueForm();

el.revenueSourceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.revenueSourceForm));
  const mode = values.integration_mode;
  const automated = mode === "api" || mode === "headless";
  try {
    if (values.kind === "delivery_customer") {
      if (!(Number(values.contract_price_ngn) > 0)) { showError(new Error("A delivery customer needs a contract price.")); return; }
      await ops("/ops/v1/delivery-customers", {
        method: "POST",
        headers: { "Idempotency-Key": key("dcustomer") },
        body: JSON.stringify({
          name: values.name,
          contract_price_ngn: Number(values.contract_price_ngn),
          integration_mode: mode,
          connector_provider: automated && values.connector_provider ? values.connector_provider.trim() : null,
          status: values.status
        })
      });
    } else {
      const platform = (values.platform || values.connector_provider || values.name || "").toString().trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
      await ops("/ops/v1/platform-accounts", {
        method: "POST",
        headers: { "Idempotency-Key": key("platform") },
        body: JSON.stringify({
          platform,
          display_name: values.name,
          vehicle_type: values.vehicle_type || "motorbike",
          account_subtype: values.account_subtype || "ride_hailing",
          credentials_key: automated && values.connector_provider ? values.connector_provider.trim().toUpperCase() : platform.toUpperCase(),
          integration_mode: mode,
          is_active: values.status !== "inactive"
        })
      });
    }
    el.revenueSourceForm.reset();
    syncRevenueForm();
    await refresh("Revenue source added.");
  } catch (error) { showError(error); }
});

// Delete an allocated-price version (e.g. clearing the stale seed).
el.allocatedPriceList.addEventListener("click", async (event) => {
  const del = event.target.closest("[data-delete-allocated]");
  if (!del) return;
  if (!window.confirm(`Delete the ${del.dataset.priceLabel} allocated price? (You can't delete the last remaining price.)`)) return;
  try {
    await ops(`/ops/v1/delivery-allocated-prices/${del.dataset.deleteAllocated}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": key("allocated-del") }
    });
    await refresh("Allocated price deleted.");
  } catch (error) { showError(error); }
});

el.unmatchedDriverList.addEventListener("click", async (event) => {
  const dismiss = event.target.closest("[data-dismiss-unmatched]");
  if (dismiss) {
    const reason = window.prompt(`Park "${dismiss.dataset.name}" — the revenue stays stored and queryable (it keeps the driver's name, dates and amount) and counts as unattributed "other revenue". It is NOT deleted. Only park when it can't be mapped to any operator, current or former. Reason:`);
    if (reason === null) return;
    if (!reason.trim()) { showError(new Error("A reason is required to park this record.")); return; }
    dismiss.disabled = true;
    try {
      const res = await ops("/ops/v1/unmatched-drivers/dismiss", {
        method: "POST",
        headers: { "Idempotency-Key": key("dismiss-unmatched") },
        body: JSON.stringify({ platform_account_id: dismiss.dataset.account, platform_operator_id: dismiss.dataset.driver, reason: reason.trim() })
      });
      await refresh(`Dismissed ${res.dismissed || 0} retained record${(res.dismissed || 0) === 1 ? "" : "s"}.`);
    } catch (error) { dismiss.disabled = false; showError(error); }
    return;
  }
  const btn = event.target.closest("[data-resolve-unmatched]");
  if (!btn) return;
  const select = btn.closest("article").querySelector("[data-unmatched-operator]");
  const operatorId = select && select.value;
  if (!operatorId) { showError(new Error("Pick an operator to map this driver to.")); return; }
  btn.disabled = true;
  try {
    const res = await ops("/ops/v1/unmatched-drivers/resolve", {
      method: "POST",
      headers: { "Idempotency-Key": key("resolve-unmatched") },
      body: JSON.stringify({ platform_account_id: btn.dataset.account, platform_operator_id: btn.dataset.driver, operator_id: operatorId })
    });
    await refresh(`Mapped — backfilled ${res.replayed || 0} day${(res.replayed || 0) === 1 ? "" : "s"} of revenue.`);
  } catch (error) { btn.disabled = false; showError(error); }
});

// Map a Speedaf courier name to an operator (site-scoped).
el.mappingCourierList?.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-map-courier]");
  if (!btn) return;
  const select = btn.closest("article").querySelector("[data-courier-operator]");
  const operatorId = select && select.value;
  if (!operatorId) { showError(new Error("Pick an operator to map this courier to.")); return; }
  btn.disabled = true;
  try {
    const res = await ops("/ops/v1/delivery-courier-aliases", {
      method: "POST",
      headers: { "Idempotency-Key": key("map-courier") },
      body: JSON.stringify({ courier_name: btn.dataset.courier, delivery_site: btn.dataset.site || null, operator_id: operatorId })
    });
    const moved = res && res.backfill && res.backfill.days ? ` — recomputed ${res.backfill.days} day${res.backfill.days === 1 ? "" : "s"}` : "";
    await refresh(`Courier mapped${moved}.`);
  } catch (error) { btn.disabled = false; showError(error); }
});

// Mapping registry: live filter + coverage-tile jumps.
el.mappingRegistrySearch?.addEventListener("input", () => renderMappingRegistry());
el.mappingCoverage?.addEventListener("click", (event) => {
  const tile = event.target.closest("[data-map-jump]");
  if (!tile) return;
  const panel = document.getElementById(tile.dataset.mapJump);
  if (panel) { panel.open = true; panel.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
});

// Edit a specific policy version: load that exact row into its form, open the
// panel, and let the mode line / submit label show "correct" vs "new version".
function openPolicyPanel(id) {
  const panel = document.getElementById(id);
  if (!panel) return;
  panel.open = true;
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
document.addEventListener("click", (event) => {
  const editPace = event.target.closest("[data-edit-pace]");
  const editEff = event.target.closest("[data-edit-efficiency]");
  const editEcon = event.target.closest("[data-edit-economics]");
  if (editPace) {
    const profile = state.paceProfiles.find((x) => x.pace_profile_id === editPace.dataset.editPace);
    if (profile) { fillPaceForm(profile); openPolicyPanel("paceProfilePanel"); }
  } else if (editEff) {
    const policy = state.efficiencyPolicies.find((x) => x.efficiency_policy_id === editEff.dataset.editEfficiency);
    if (policy) { fillEfficiencyForm(policy); openPolicyPanel("efficiencyPolicyPanel"); }
  } else if (editEcon) {
    const policy = state.economicsPolicies.find((x) => x.economics_policy_id === editEcon.dataset.editEconomics);
    if (policy) { fillEconomicsForm(policy); openPolicyPanel("economicsPolicyPanel"); }
  }
});

// Inline edit for delivery customers (contract price / contact / status).
el.deliveryCustomerList.addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-edit-customer]");
  const cancel = event.target.closest("[data-cancel-customer]");
  const save = event.target.closest("[data-save-customer]");
  const del = event.target.closest("[data-delete-customer]");
  if (edit) { editingCustomerId = edit.dataset.editCustomer; render(); return; }
  if (cancel) { editingCustomerId = null; render(); return; }
  if (del) {
    const name = del.dataset.customerName || "this customer";
    if (!window.confirm(`Delete "${name}"? This cannot be undone. (Customers with delivery batches or import history can't be deleted — set them inactive instead.)`)) return;
    try {
      await ops(`/ops/v1/delivery-customers/${del.dataset.deleteCustomer}`, {
        method: "DELETE",
        headers: { "Idempotency-Key": key("dcustomer-del") }
      });
      await refresh(`Deleted "${name}".`);
    } catch (error) { showError(error); }
    return;
  }
  if (save) {
    const row = save.closest("[data-customer-row]");
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    const body = {
      contract_price_ngn: Number(field("contract_price_ngn").value),
      contact: field("contact").value.trim() || null,
      status: field("status").value
    };
    try {
      await ops(`/ops/v1/delivery-customers/${save.dataset.saveCustomer}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("dcustomer-edit") },
        body: JSON.stringify(body)
      });
      editingCustomerId = null;
      await refresh("Delivery customer updated.");
    } catch (error) { showError(error); }
  }
});

el.allocatedPriceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.allocatedPriceForm));
  try {
    await ops("/ops/v1/delivery-allocated-prices", {
      method: "POST",
      headers: { "Idempotency-Key": key("allocated") },
      body: JSON.stringify({
        price_ngn: Number(values.price_ngn),
        operator_class: values.operator_class || "all",
        daily_basic_ngn: Number(values.daily_basic_ngn || 0),
        delivery_customer_id: values.delivery_customer_id || null,
        effective_from: values.effective_from
      })
    });
    el.allocatedPriceForm.reset();
    el.allocatedPriceForm.elements.effective_from.value = lagosToday();
    await refresh("Allocated price saved.");
  } catch (error) { showError(error); }
});

el.onboardingRampForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.onboardingRampForm));
  const targets = String(values.daily_targets_ngn).split(",").map((v) => Number(v.trim())).filter((v) => Number.isFinite(v));
  try {
    await ops("/ops/v1/onboarding/ramp-profiles", {
      method: "POST",
      headers: { "Idempotency-Key": key("ramp") },
      body: JSON.stringify({
        operator_class: values.operator_class,
        daily_targets_ngn: targets,
        scheduled_from_day: Number(values.scheduled_from_day),
        rest_day_of_week: Number(values.rest_day_of_week),
        completion_bonus_ngn: Number(values.completion_bonus_ngn || 0),
        missed_day_reduction_pct: Number(values.missed_day_reduction_pct || 0),
        effective_from: values.effective_from
      })
    });
    el.onboardingRampForm.closest("details").open = false;
    await refresh("Onboarding ramp profile saved.");
  } catch (error) { showError(error); }
});

el.onboardingSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.onboardingSettingsForm));
  try {
    await ops("/ops/v1/onboarding/settings", {
      method: "POST",
      headers: { "Idempotency-Key": key("onboarding-settings") },
      body: JSON.stringify({ cohort_anchor_dow: Number(values.cohort_anchor_dow) })
    });
    await refresh("Cohort Day-1 weekday saved — applies to cohorts created from now on.");
  } catch (error) { showError(error); }
});

el.topPerformerSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.topPerformerSettingsForm));
  try {
    await ops("/ops/v1/top-performer/settings", {
      method: "POST",
      headers: { "Idempotency-Key": key("top-performer-settings") },
      body: JSON.stringify({
        enabled: el.topPerformerSettingsForm.elements.enabled.checked,
        amount_ngn: Number(values.amount_ngn || 0),
        threshold_ngn: Number(values.threshold_ngn || 0)
      })
    });
    el.topPerformerSettingsForm.closest("details").open = false;
    await refresh("Top-performer bonus settings saved.");
  } catch (error) { showError(error); }
});

el.cohortMemberForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.cohortMemberForm));
  try {
    await ops(`/ops/v1/onboarding/cohorts/${values.cohort_id}/members`, {
      method: "POST",
      headers: { "Idempotency-Key": key("cohortmember") },
      body: JSON.stringify({ operator_ids: [values.operator_id] })
    });
    await refresh("Rider added to cohort.");
  } catch (error) { showError(error); }
});

el.supervisorOnboardingForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.supervisorOnboardingForm));
  try {
    await ops("/ops/v1/supervisor-onboardings", {
      method: "POST",
      headers: { "Idempotency-Key": key("supon") },
      body: JSON.stringify({
        supervisor_person_id: values.supervisor_person_id,
        host_amoeba_id: values.host_amoeba_id,
        mentor_person_id: values.mentor_person_id || null,
        start_date: values.start_date
      })
    });
    el.supervisorOnboardingForm.closest("details").open = false;
    await refresh("Supervisor onboarding started.");
  } catch (error) { showError(error); }
});

el.supervisorOnboardingList.addEventListener("click", async (event) => {
  const advance = event.target.closest("[data-advance-supervisor]");
  const graduate = event.target.closest("[data-graduate-supervisor]");
  try {
    if (advance) {
      await ops(`/ops/v1/supervisor-onboardings/${advance.dataset.advanceSupervisor}/phase`, {
        method: "POST",
        headers: { "Idempotency-Key": key("supphase") },
        body: JSON.stringify({ phase: advance.dataset.phase })
      });
      await refresh("Supervisor phase updated.");
    } else if (graduate) {
      const route = window.prompt(`Graduate ${graduate.dataset.supervisorName}. Type the target amoeba_id they will run (leave blank to record without one):`, "");
      if (route === null) return;
      await ops(`/ops/v1/supervisor-onboardings/${graduate.dataset.graduateSupervisor}/graduate`, {
        method: "POST",
        headers: { "Idempotency-Key": key("supgrad") },
        body: JSON.stringify({ graduation_route: "reassign", target_amoeba_id: route.trim() || null })
      });
      await refresh("Supervisor graduated. Reassign their team from the Roster.");
    }
  } catch (error) { showError(error); }
});

el.reportForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.reportForm));
  const submitButton = el.reportForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  submitButton.textContent = "Generating…";
  try {
    await ops("/ops/v1/daily-reports", {
      method: "POST",
      headers: { "Idempotency-Key": key("daily-report") },
      body: JSON.stringify({
        record_date: state.operatingDate,
        ...(values.amoeba_id ? { amoeba_id: values.amoeba_id } : {})
      })
    });
    await refresh(`Daily report generated for ${state.operatingDate}.`);
  } catch (error) { showError(error); } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Generate report";
  }
});

el.ingestionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(el.ingestionForm));
  const operator = state.operators.find((item) => item.operator_id === body.operator_id);
  const registration = operator?.platform_registrations.find((item) => item.registration_id === body.registration_id);
  if (!registration) return showError(new Error("Select an operator with a platform registration."));
  // Only the fields the supervisor actually enters are sent. Everything else
  // (fees, cash/card split, distance, derived rates…) is preserved server-side
  // on a correction instead of being reset — see the field-level merge in the
  // ops API. For a brand-new record those simply default.
  const record = {
    platform_operator_id: registration.platform_operator_id,
    trips_total: Number(body.trips_total),
    trips_completed: Number(body.trips_completed),
    ride_revenue_ngn: Number(body.ride_revenue_ngn),
    net_earnings_ngn: Number(body.net_earnings_ngn),
    hours_online: Number(body.hours_online),
    current_status: body.current_status,
    data_quality: body.data_quality,
    provenance: { submitted_via: "ops_admin_manual_entry" }
  };
  const typedReason = (body.override_reason || "").trim();
  const submitRun = (extra) => ops("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": key("ingestion") },
    body: JSON.stringify({
      platform_account_id: registration.platform_account_id,
      record_date: body.record_date,
      source: "manual_correction",
      records: [record],
      ...extra
    })
  });
  try {
    let run = await submitRun({});
    const blockedAuthoritative = run.status !== "completed"
      && (run.errors || []).some((item) => /authoritative/i.test(item.message || ""));
    if (blockedAuthoritative) {
      const proceed = confirm(
        `${nameForPerson(operator.person_id)} already has an AUTHORITATIVE record from the automated feed for ${body.record_date}.\n\n`
        + `Overwriting it replaces the feed's figures with your manual values and downgrades the record to "derived". The original is kept in override history.\n\nContinue?`
      );
      if (!proceed) return showError(new Error("Override cancelled — the authoritative record was left unchanged."));
      let reason = typedReason || (prompt("Reason for overriding the authoritative record:") || "").trim();
      if (!reason) return showError(new Error("A reason is required to override an authoritative record."));
      run = await submitRun({ override: true, override_reason: reason });
    }
    if (run.status === "failed" || !run.records_upserted) {
      throw new Error((run.errors && run.errors[0] && run.errors[0].message) || "Record rejected.");
    }
    await refresh(`Performance record saved: ${run.records_upserted} record accepted.`);
  } catch (error) { showError(error); }
});

let pendingAction = null;
document.addEventListener("click", async (event) => {
  const alertButton = event.target.closest("[data-alert-action]");
  const saveOperator = event.target.closest("[data-save-operator]");
  const unassignOperator = event.target.closest("[data-operator-unassign]");
  const registerOperator = event.target.closest("[data-register-operator]");
  const operatorDocs = event.target.closest("[data-operator-docs]");
  const vehicleDocs = event.target.closest("[data-vehicle-docs]");
  const saveVehicle = event.target.closest("[data-save-vehicle]");
  const unassignVehicle = event.target.closest("[data-vehicle-unassign]");
  if (unassignOperator) {
    // One-click remove from amoeba: clears amoeba + site (status/target untouched),
    // and frees any bed — leaving the site means they're no longer accommodated.
    // The operator drops to the Unassigned scope.
    try {
      await ops(`/ops/v1/operators/${unassignOperator.dataset.operatorUnassign}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("operator-unassign") },
        body: JSON.stringify({ amoeba_id: null, site_id: null, accommodated: false })
      });
      await refresh("Operator removed from the amoeba — now unassigned.");
    } catch (error) { showError(error); }
    return;
  }
  if (unassignVehicle) {
    // One-click return to warehouse: clears the amoeba (plate kept).
    try {
      await ops(`/ops/v1/vehicles/${unassignVehicle.dataset.vehicleUnassign}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("vehicle-unassign") },
        body: JSON.stringify({ amoeba_id: null })
      });
      await refresh("Vehicle returned to the warehouse — now unassigned.");
    } catch (error) { showError(error); }
    return;
  }
  const replayJob = event.target.closest("[data-replay-job]");
  const openTeam = event.target.closest("[data-open-team]");
  const closeTeam = event.target.closest("[data-close-team]");
  const openAlertGroup = event.target.closest("[data-open-alert-group]");
  const closeAlertGroup = event.target.closest("[data-close-alert-group]");
  const openReport = event.target.closest("[data-open-report]");
  const closeReport = event.target.closest("[data-close-report]");
  const downloadReport = event.target.closest("[data-download-report]");
  const trackerPull = event.target.closest("[data-tracker-pull]");
  if (trackerPull) {
    trackerPull.disabled = true;
    trackerPull.textContent = "Pulling…";
    try {
      const result = await ops("/ops/v1/tracker/ingest", {
        method: "POST",
        headers: { "Idempotency-Key": key("tracker-pull") },
        body: JSON.stringify({})
      });
      await refresh(`Tracker pull complete — ${result.upserted} distance${result.upserted === 1 ? "" : "s"} stored, ${result.rejected} skipped.`);
    } catch (error) { showError(error); }
    return;
  }

  const deleteReport = event.target.closest("[data-delete-report]");

  if (deleteReport) {
    if (!window.confirm("Delete this report snapshot? The deletion is recorded in the audit log.")) return;
    try {
      await ops(`/ops/v1/daily-reports/${encodeURIComponent(deleteReport.dataset.deleteReport)}`, {
        method: "DELETE",
        headers: { "Idempotency-Key": key("report-delete") }
      });
      await refresh("Report snapshot deleted.");
    } catch (error) { showError(error); }
    return;
  }

  if (closeReport) {
    el.reportDialog.close();
    return;
  }

  if (downloadReport) {
    const report = el.reportDialog.currentReport;
    if (report) downloadReportFile(report, downloadReport.dataset.downloadReport);
    return;
  }

  if (openReport) {
    try {
      const report = await ops(`/ops/v1/daily-reports/${encodeURIComponent(openReport.dataset.openReport)}`);
      el.reportDialog.currentReport = report;
      el.reportDialogTitle.textContent = `${String(report.record_date).slice(0, 10)} · revision ${report.revision}`;
      const summary = report.summary || {};
      el.reportDialogSummary.innerHTML = `
        <span><strong>${escapeHtml(summary.live_operators || 0)} / ${escapeHtml(summary.active_operators || 0)}</strong> live operators</span>
        <span><strong>₦${Number(summary.net_earnings_total_ngn ?? summary.revenue_total_ngn ?? 0).toLocaleString()}</strong> net earnings</span>
        <span><strong>${escapeHtml(summary.trips_total || 0)}</strong> trips</span>
        <span><strong>${escapeHtml(summary.open_alerts || 0)}</strong> open alerts</span>`;
      el.reportDialogRows.innerHTML = (report.rows || []).map((row) => `
        <tr>
          <td>${escapeHtml(nameForPerson(row.person_id))}${row.accommodated ? ` <span class="pill" title="${escapeHtml(row.accommodation_name || "Company accommodation")}">🏠</span>` : ` <span class="pill superseded" title="Not accommodated">no acc.</span>`}</td>
          <td>${escapeHtml(row.platform_display_name)}</td>
          <td>${escapeHtml(row.trips_completed)} / ${escapeHtml(row.trips_total)}</td>
          <td>₦${Number(row.net_earnings_ngn ?? row.ride_revenue_ngn ?? 0).toLocaleString()}</td>
          <td>${Number(row.hours_online || 0).toFixed(1)}</td>
          <td><span class="pill">${escapeHtml(row.current_status)}</span></td>
        </tr>`).join("") || `<tr><td colspan="6" class="empty">No operator rows in this report.</td></tr>`;
      el.reportDialog.showModal();
    } catch (error) { showError(error); }
    return;
  }

  if (closeAlertGroup) {
    el.alertGroupDialog.close();
    return;
  }

  if (openAlertGroup) {
    const group = state.alertGroups.find((item) => item.key === openAlertGroup.dataset.openAlertGroup);
    if (!group) return;
    el.alertGroupDialogTitle.textContent = humanize(group.key);
    el.alertGroupDialogSummary.textContent = `${group.people.size} of ${state.operators.filter((operator) => operator.operator_status === "active").length} active operators affected across ${group.teams.size} ${group.teams.size === 1 ? "team" : "teams"}. Supervisors acknowledge and resolve these from their console; escalations go to managers.`;
    el.alertGroupList.innerHTML = group.alerts.map((alert) => `
      <article class="alert-detail-row">
        <div><strong>${escapeHtml(nameForPerson(alert.person_id))}</strong><small>${escapeHtml(nameForAmoeba(alert.amoeba_id))} · ${escapeHtml(alert.platform_display_name || "General")}</small></div>
        <div><strong>Tier ${escapeHtml(alert.tier)}</strong><small>${new Date(alert.fired_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</small></div>
        <div><span class="pill ${escapeHtml(alert.resolution_status)}">${escapeHtml(alert.resolution_status)}</span></div>
        <div></div>
      </article>
    `).join("");
    el.alertGroupDialog.showModal();
    return;
  }

  if (closeTeam) {
    el.teamDialog.close();
    return;
  }

  if (openTeam) {
    const team = state.teams.find((item) => item.teamKey === openTeam.dataset.openTeam);
    if (!team) return;
    el.teamDialogTitle.textContent = `${nameForPerson(team.supervisorId)} · ${nameForAmoeba(team.amoebaId)}`;
    const offline = team.operators.length - team.live;
    el.teamDialogSummary.innerHTML = `<span class="live-tally"><span class="live-dot"></span>${team.live} live</span> of ${team.operators.length} · ${offline} not live · ₦${team.revenue.toLocaleString()} net · ${team.alerts} open alerts`;
    // Live operators first (the whole point of this view is to surface who is
    // actually out working), then by name — so the "N live" are never buried.
    const isLive = (item) => !["offline", "not_seen_today"].includes(item.current_status);
    const ordered = team.operators.slice().sort((a, b) =>
      (isLive(b) ? 1 : 0) - (isLive(a) ? 1 : 0) || nameForPerson(a.person_id).localeCompare(nameForPerson(b.person_id)));
    el.teamOperatorList.innerHTML = ordered.map((item) => {
      const live = isLive(item);
      const statusText = (item.current_status || "unknown").replaceAll("_", " ");
      return `
      <article class="team-operator-row${live ? " op-live" : ""}">
        <div>
          <span class="live-chip ${live ? "on" : "off"}"><span class="live-dot"></span>${live ? "LIVE" : escapeHtml(statusText)}</span>
          <strong>${escapeHtml(nameForPerson(item.person_id))}</strong><small>${escapeHtml(item.vehicle_plate || "No vehicle")}</small>${item.accommodated ? `<span class="pill" title="${escapeHtml(item.accommodation_name || "Company accommodation")}">🏠 accommodated</span>` : `<span class="pill superseded">not accommodated</span>`}
        </div>
        <div><strong>₦${Number(item.net_earnings_ngn || 0).toLocaleString()}</strong><small>${escapeHtml(String(item.pace_status || "not available").replaceAll("_", " "))}</small></div>
        <div><strong>${Number(item.hours_online || 0).toFixed(1)}h</strong><small>${Number(item.open_alerts || 0)} alerts</small></div>
      </article>`;
    }).join("");
    el.teamDialog.showModal();
    return;
  }

  if (replayJob) {
    try {
      await ops(`/ops/v1/scheduled-jobs/${encodeURIComponent(replayJob.dataset.replayJob)}/runs`, {
        method: "POST",
        headers: { "Idempotency-Key": key(`job-replay-${replayJob.dataset.replayJob}`) },
        body: JSON.stringify({
          requested_window_start: `${state.operatingDate}T00:00:00+01:00`,
          requested_window_end: `${state.operatingDate}T23:59:59+01:00`
        })
      });
      await refresh(`${replayJob.dataset.replayJob} queued for ${state.operatingDate}.`);
    } catch (error) { showError(error); }
    return;
  }

  if (alertButton) {
    const alert = state.alerts.find((item) => item.alert_id === alertButton.dataset.alertId);
    if (el.alertGroupDialog.open) el.alertGroupDialog.close();
    pendingAction = { type: alertButton.dataset.alertAction, alert };
    el.dialogTitle.textContent = pendingAction.type === "acknowledge" ? "Acknowledge alert" : "Resolve alert";
    el.dialogContext.textContent = `${alert.alert_type.replaceAll("_", " ")} · ${nameForPerson(alert.person_id)}`;
    el.dialogNotes.value = "";
    el.actionDialog.showModal();
    return;
  }

  if (saveOperator) {
    const row = saveOperator.closest("[data-operator-id]");
    const accommodatedBox = row.querySelector("[data-operator-accommodated]");
    const amoebaId = row.querySelector("[data-operator-amoeba]").value;
    const siteId = row.querySelector("[data-operator-site]").value;
    const target = row.querySelector("[data-operator-target]").value;
    // amoeba and site are both optional (an operator may stay unassigned); a site
    // can't be set without its amoeba.
    if (siteId && !amoebaId) { showError("Pick the amoeba before choosing a site."); return; }
    try {
      await ops(`/ops/v1/operators/${saveOperator.dataset.saveOperator}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("operator-update") },
        body: JSON.stringify({
          operator_status: row.querySelector("[data-operator-status]").value,
          accommodated: accommodatedBox ? accommodatedBox.checked : undefined,
          amoeba_id: amoebaId || null,
          site_id: siteId || null,
          vehicle_id: row.querySelector("[data-operator-vehicle]").value || null,
          daily_revenue_target_ngn: target === "" ? null : Number(target)
        })
      });
      await refresh("Operator updated.");
    } catch (error) { showError(error); }
    return;
  }

  if (registerOperator) {
    openPlatformDialog(registerOperator.dataset.registerOperator);
    return;
  }

  if (operatorDocs) {
    const operator = state.operators.find((o) => o.operator_id === operatorDocs.dataset.operatorDocs);
    openDocuments("operator", operatorDocs.dataset.operatorDocs, operator ? nameForPerson(operator.person_id) : operatorDocs.dataset.operatorDocs);
    return;
  }

  if (saveVehicle) {
    const row = saveVehicle.closest("[data-vehicle-id]");
    const plate = row.querySelector("[data-vehicle-plate]").value.trim().toUpperCase();
    const amoebaId = row.querySelector("[data-vehicle-amoeba]").value;
    try {
      await ops(`/ops/v1/vehicles/${saveVehicle.dataset.saveVehicle}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": key("vehicle-update") },
        body: JSON.stringify({ plate: plate || null, amoeba_id: amoebaId || null })
      });
      await refresh("Vehicle updated.");
    } catch (error) { showError(error); }
    return;
  }

  if (vehicleDocs) {
    const vehicle = state.vehicles.find((v) => v.vehicle_id === vehicleDocs.dataset.vehicleDocs);
    openDocuments("vehicle", vehicleDocs.dataset.vehicleDocs, vehicle ? vehicle.plate : vehicleDocs.dataset.vehicleDocs);
    return;
  }
});

// Platform registration: a proper dialog (dropdown of platform accounts + the
// operator's ID on that platform), with inline feedback, replacing the old
// browser prompts. Stays open after a successful add so a rider on several
// platforms can be registered in one sitting.
function openPlatformDialog(operatorId) {
  if (!state.platformAccounts.length) { showError(new Error("No platform accounts are configured yet.")); return; }
  el.platformDialog.dataset.operatorId = operatorId;
  el.platformDialogContext.textContent = `Registering ${nameForPerson(state.operators.find((o) => o.operator_id === operatorId)?.person_id)} — add one entry per platform the rider works on.`;
  el.platformForm.elements.platform_account_id.innerHTML = state.platformAccounts
    .map((item) => `<option value="${escapeHtml(item.platform_account_id)}">${escapeHtml(item.display_name)}</option>`).join("");
  el.platformForm.elements.platform_operator_id.value = "";
  el.platformDialogResult.textContent = "";
  el.platformDialogResult.className = "dialog-note";
  el.platformDialog.showModal();
  el.platformForm.elements.platform_operator_id.focus();
}

el.platformForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const operatorId = el.platformDialog.dataset.operatorId;
  const accountId = el.platformForm.elements.platform_account_id.value;
  const externalId = el.platformForm.elements.platform_operator_id.value.trim();
  if (!externalId) return;
  const accountName = state.platformAccounts.find((item) => item.platform_account_id === accountId)?.display_name || accountId;
  const submitButton = el.platformForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    await ops(`/ops/v1/operators/${operatorId}/platform-registrations`, {
      method: "POST",
      headers: { "Idempotency-Key": key("platform-registration") },
      body: JSON.stringify({ platform_account_id: accountId, platform_operator_id: externalId, registration_status: "active" })
    });
    el.platformDialogResult.textContent = `✓ Added on ${accountName}.`;
    el.platformDialogResult.className = "dialog-note ok";
    el.platformForm.elements.platform_operator_id.value = "";
    el.platformForm.elements.platform_operator_id.focus();
    await refresh("Platform registration added.");
  } catch (error) {
    el.platformDialogResult.textContent = `✕ ${error.message}`;
    el.platformDialogResult.className = "dialog-note err";
  } finally {
    submitButton.disabled = false;
  }
});

el.platformDialog.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-platform]")) el.platformDialog.close();
});

// ------------------------------------------------------------- documents
// Attach/list/view/remove an operator's or vehicle's documents (employment
// files, vehicle papers) through the scoped /ops/v1/documents routes.
const DOC_TYPES = {
  operator: ["drivers_license", "employment_contract", "guarantor_form", "id_card", "medical", "other"],
  vehicle: ["registration", "insurance", "proof_of_purchase", "roadworthiness", "inspection_report", "other"]
};

function openDocuments(ownerType, ownerId, name) {
  el.docDialog.dataset.ownerType = ownerType;
  el.docDialog.dataset.ownerId = ownerId;
  el.docDialogTitle.textContent = ownerType === "vehicle" ? "Vehicle papers" : "Operator documents";
  el.docDialogContext.textContent = `${name} — ${ownerId}`;
  el.docForm.elements.doc_type.innerHTML = DOC_TYPES[ownerType]
    .map((type) => `<option value="${type}">${escapeHtml(humanize(type))}</option>`).join("");
  el.docForm.elements.label.value = "";
  el.docForm.elements.file.value = "";
  el.docDialogResult.textContent = "";
  el.docDialogResult.className = "dialog-note";
  el.docList.innerHTML = `<div class="empty">Loading…</div>`;
  el.docDialog.showModal();
  void loadDocList();
}

async function loadDocList() {
  const { ownerType, ownerId } = el.docDialog.dataset;
  try {
    const result = await ops(`/ops/v1/documents?owner_type=${encodeURIComponent(ownerType)}&owner_id=${encodeURIComponent(ownerId)}`);
    const rows = result.data || [];
    el.docForm.hidden = !result.can_edit;
    el.docList.innerHTML = rows.length ? rows.map((row) => `
      <article class="data-row doc-row">
        <div><strong>${escapeHtml(humanize(row.doc_type))}</strong><small>${escapeHtml(row.label || "")}</small></div>
        <div><span class="row-label">File</span><small>${escapeHtml(row.content_type)} · ${(Number(row.byte_size) / 1024).toFixed(0)} KB</small></div>
        <div class="row-actions">
          <button type="button" class="secondary" data-view-doc="${escapeHtml(row.link_id)}">View</button>
          ${result.can_edit ? `<button type="button" class="secondary" data-del-doc="${escapeHtml(row.link_id)}">Remove</button>` : ""}
        </div>
      </article>
    `).join("") : `<div class="empty">No documents yet.</div>`;
  } catch (error) {
    el.docList.innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}

async function viewDocument(linkId) {
  try {
    const response = await fetch(`${el.opsApiBase.value.replace(/\/$/, "")}/ops/v1/documents/${linkId}/content`, {
      headers: { Authorization: `Bearer ${el.apiToken.value}` }
    });
    if (!response.ok) throw new Error("Could not load the document.");
    const objectUrl = URL.createObjectURL(await response.blob());
    window.open(objectUrl, "_blank");
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (error) { showError(error); }
}

el.docForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { ownerType, ownerId } = el.docDialog.dataset;
  const file = el.docForm.elements.file.files[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    el.docDialogResult.textContent = "✕ File is larger than 10MB.";
    el.docDialogResult.className = "dialog-note err";
    return;
  }
  const submitButton = el.docForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    });
    await ops("/ops/v1/documents", {
      method: "POST",
      headers: { "Idempotency-Key": key("document") },
      body: JSON.stringify({
        owner_type: ownerType,
        owner_id: ownerId,
        doc_type: el.docForm.elements.doc_type.value,
        label: el.docForm.elements.label.value.trim() || undefined,
        content_type: file.type,
        content_base64: base64
      })
    });
    el.docDialogResult.textContent = "✓ Uploaded.";
    el.docDialogResult.className = "dialog-note ok";
    el.docForm.elements.label.value = "";
    el.docForm.elements.file.value = "";
    await loadDocList();
  } catch (error) {
    el.docDialogResult.textContent = `✕ ${error.message}`;
    el.docDialogResult.className = "dialog-note err";
  } finally {
    submitButton.disabled = false;
  }
});

el.docDialog.addEventListener("click", async (event) => {
  if (event.target.closest("[data-close-doc]")) { el.docDialog.close(); return; }
  const view = event.target.closest("[data-view-doc]");
  if (view) { void viewDocument(view.dataset.viewDoc); return; }
  const del = event.target.closest("[data-del-doc]");
  if (del) {
    if (!window.confirm("Remove this document? The file is kept but it will no longer be listed.")) return;
    try {
      await ops(`/ops/v1/documents/${del.dataset.delDoc}`, { method: "DELETE", headers: { "Idempotency-Key": key("document-del") } });
      await loadDocList();
    } catch (error) { showError(error); }
  }
});

/* ---------------- Bulk import (operators + vehicles) ---------------- */

// CSV templates: the exact headers the importer maps, plus one illustrative row.
// Kept in step with batch-import.service.ts OPERATOR_SPEC / VEHICLE_SPEC.
const IMPORT_TEMPLATES = {
  personnel: {
    headers: ["full_name", "phone", "nin", "email"],
    example: ["Nike Omese", "08030000001", "12345678901", "nike@fleximotion.online"]
  },
  operators: {
    headers: ["full_name", "phone", "nin", "email", "operator_type", "amoeba", "site", "operator_class", "start_date", "daily_revenue_target_ngn", "vehicle_plate", "status"],
    example: ["Ada Obi", "08030000001", "12345678901", "ada@example.com", "rider", "Island", "Lekki Awudu Ekpegha", "rider", "2026-10-20", "", "", "active"]
  },
  vehicles: {
    headers: ["plate", "vehicle_type", "make_model", "color", "powertrain", "tracker_provider", "vin", "amoeba", "assigned_operator", "status"],
    example: ["ABC-123-XY", "motorbike", "TankVolt T1", "Black", "ev", "tankvolt", "VIN0000000000001", "Island", "08030000001", "active"]
  },
  inventory: {
    headers: ["category", "identifier", "make_model", "status", "vin", "site", "notes"],
    example: ["battery", "BAT-000123", "3.5kWh pack", "assigned", "LB7KP2100TF000813", "Island hub", ""]
  }
};

const IMPORT_EL = {
  personnel: { file: "personnelImportFile", result: "personnelImportResult", report: "personnelImportReport" },
  operators: { file: "operatorImportFile", result: "operatorImportResult", report: "operatorImportReport" },
  vehicles: { file: "vehicleImportFile", result: "vehicleImportResult", report: "vehicleImportReport" },
  inventory: { file: "inventoryImportFile", result: "inventoryImportResult", report: "inventoryImportReport" }
};

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadImportTemplate(kind) {
  const t = IMPORT_TEMPLATES[kind];
  const csv = [t.headers.map(csvCell).join(","), t.example.map(csvCell).join(",")].join("\r\n") + "\r\n";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `fleximos-${kind}-import-template.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderImportReport(report, resultEl, reportEl) {
  const s = report.summary;
  resultEl.className = "import-summary " + (s.error ? "warn" : "ok");
  resultEl.textContent = `${report.dry_run ? "Dry-run" : "Committed"}: ${s.create} to ${report.dry_run ? "create" : "created"}, ${s.skip} skipped, ${s.error} error${s.error === 1 ? "" : "s"} — of ${s.total} row${s.total === 1 ? "" : "s"}.`;
  if (!report.rows.length) { reportEl.innerHTML = ""; return; }
  const showsPin = report.rows.some((r) => r.initial_pin);
  const body = report.rows.map((r) => {
    const cls = r.status === "error" ? "err" : r.status === "skip" ? "skip" : "ok";
    const mark = r.status === "error" ? "✕" : r.status === "skip" ? "–" : "✓";
    const pinCell = showsPin ? `<td class="pin">${escapeHtml(r.initial_pin || "")}</td>` : "";
    return `<tr class="${cls}"><td>${r.row}</td><td>${escapeHtml(r.label || "")}</td><td>${mark} ${r.status}</td><td>${escapeHtml(r.reason || "")}</td>${pinCell}</tr>`;
  }).join("");
  reportEl.innerHTML = `<table class="import-table"><thead><tr><th>Row</th><th>Item</th><th>Result</th><th>Detail</th>${showsPin ? "<th>Sign-in PIN</th>" : ""}</tr></thead><tbody>${body}</tbody></table>`
    + (showsPin ? `<p class="form-hint">Sign-in PINs are shown once — copy them now to hand out. They can be reset later from the roster.</p>` : "");
}

async function runImport(kind, mode) {
  const ids = IMPORT_EL[kind];
  const fileInput = document.getElementById(ids.file);
  const resultEl = document.getElementById(ids.result);
  const reportEl = document.getElementById(ids.report);
  const panel = fileInput.closest("details");
  const commitBtn = panel.querySelector('[data-mode="commit"]');
  const file = fileInput.files[0];
  if (!file) {
    resultEl.className = "import-summary err";
    resultEl.textContent = "Choose a sheet first.";
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    resultEl.className = "import-summary err";
    resultEl.textContent = "File is larger than 8MB.";
    return;
  }
  const buttons = [...panel.querySelectorAll("button")];
  buttons.forEach((b) => (b.disabled = true));
  resultEl.className = "import-summary";
  resultEl.textContent = mode === "commit" ? "Committing…" : "Previewing…";
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    });
    const report = await ops(`/ops/v1/imports/${kind}`, {
      method: "POST",
      body: JSON.stringify({ file_base64: base64, dry_run: mode !== "commit" })
    });
    renderImportReport(report, resultEl, reportEl);
    if (!report.dry_run) await refresh(`Imported ${report.summary.create} ${kind}.`);
    // Commit is allowed only straight after a dry-run that found rows to create;
    // after a commit it is re-locked until the next preview.
    commitBtn.disabled = !(report.dry_run && report.summary.create > 0);
  } catch (error) {
    resultEl.className = "import-summary err";
    resultEl.textContent = `✕ ${error.message}`;
  } finally {
    buttons.forEach((b) => {
      if (b !== commitBtn) b.disabled = false;
    });
  }
}

document.getElementById("imports").addEventListener("click", (event) => {
  const tpl = event.target.closest("[data-template]");
  if (tpl) { downloadImportTemplate(tpl.dataset.template); return; }
  const run = event.target.closest("[data-import]");
  if (run) { void runImport(run.dataset.import, run.dataset.mode); }
});

// A fresh file selection invalidates a prior dry-run, so re-lock Commit.
["personnel", "operators", "vehicles", "inventory"].forEach((kind) => {
  document.getElementById(IMPORT_EL[kind].file).addEventListener("change", (event) => {
    const panel = event.target.closest("details");
    panel.querySelector('[data-mode="commit"]').disabled = true;
    document.getElementById(IMPORT_EL[kind].result).textContent = "";
    document.getElementById(IMPORT_EL[kind].report).innerHTML = "";
  });
});

/* ----------------------------- Revenue backfill ---------------------------- */
// Phase D — load past daily records for a ride platform. Bolt pulls a date range
// from its API; inDrive reads its weekly workbook and splits each week into days.
// Discover lists the platform ids and lets an admin map the unmapped ones (so
// their rows land), then Preview/Commit runs the backfill (migration source).
const bf = {
  source: () => document.getElementById("backfillSource"),
  discoverDate: () => document.getElementById("backfillDiscoverDate"),
  from: () => document.getElementById("backfillFrom"),
  to: () => document.getElementById("backfillTo"),
  apiInputs: () => document.getElementById("backfillApiInputs"),
  commit: () => document.querySelector('#backfillPanel [data-backfill="commit"]'),
  result: () => document.getElementById("backfillResult"),
  ids: () => document.getElementById("backfillIds"),
  report: () => document.getElementById("backfillReport")
};

// API-backed ride platforms only (Bolt). inDrive history arrives via its daily
// sheet pull and Speedaf via the Deliver tab, so neither is backfilled here.
function populateBackfillSources() {
  const select = bf.source();
  if (!select) return;
  const sources = state.platformAccounts.filter((a) => a.is_active && (a.integration_mode || "api") === "api");
  const prev = select.value;
  select.innerHTML = sources.length
    ? sources.map((a) => `<option value="${escapeHtml(a.platform_account_id)}" data-mode="${escapeHtml(a.integration_mode || "api")}">${escapeHtml(a.display_name)} · ${escapeHtml(a.platform)} · ${escapeHtml(a.integration_mode || "api")}</option>`).join("")
    : `<option value="">No ride-platform sources configured</option>`;
  if (prev && sources.some((a) => a.platform_account_id === prev)) select.value = prev;
  syncBackfillInputs();
}

function syncBackfillInputs() {
  bf.apiInputs().style.display = "";
  if (!bf.discoverDate().value) bf.discoverDate().value = lagosToday();
  if (!bf.to().value) bf.to().value = lagosToday();
  if (!bf.from().value) { const d = new Date(`${lagosToday()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 6); bf.from().value = d.toISOString().slice(0, 10); }
  resetBackfillRun();
}

function resetBackfillRun() {
  bf.commit().disabled = true;
  bf.result().textContent = "";
  bf.report().innerHTML = "";
}

function operatorPerson(operatorId) {
  return state.operators.find((o) => o.operator_id === operatorId)?.person_id || operatorId;
}

// A descriptive list of schema-guard findings (format drift / missing columns).
function schemaFindingsHtml(schema) {
  if (!schema || !schema.findings || !schema.findings.length) return "";
  const icon = (sev) => (sev === "block" ? "⛔" : sev === "warn" ? "⚠️" : "ℹ️");
  const items = schema.findings.map((f) =>
    `<li class="${escapeHtml(f.severity)}"><strong>${icon(f.severity)} ${escapeHtml(f.message)}</strong><br><span class="subtle">${escapeHtml([f.consequence, f.action].filter(Boolean).join(" "))}</span></li>`
  ).join("");
  const versions = schema.last_good_version ? ` (last good v${schema.last_good_version} → received v${schema.received_version})` : "";
  return `<div class="schema-findings"><p class="import-summary ${schema.blocked ? "err" : "warn"}">${escapeHtml(schema.banner)}${versions}</p><ul>${items}</ul></div>`;
}

async function discoverBackfill() {
  const platformAccountId = bf.source().value;
  if (!platformAccountId) return;
  const result = bf.result();
  result.className = "import-summary";
  result.textContent = "Discovering…";
  bf.ids().innerHTML = "";
  bf.report().innerHTML = "";
  try {
    const body = { platform_account_id: platformAccountId, record_date: bf.discoverDate().value };
    const data = await ops("/ops/v1/backfill/discover", { method: "POST", body: JSON.stringify(body) });
    renderBackfillIds(data, platformAccountId);
    bf.report().innerHTML = schemaFindingsHtml(data.schema);
    if (data.schema && data.schema.blocked) {
      result.className = "import-summary err";
      result.textContent = data.schema.banner;
    } else {
      result.className = "import-summary " + (data.unmapped_count || (data.schema && data.schema.findings.length) ? "warn" : "ok");
      result.textContent = `${data.ids.length} id${data.ids.length === 1 ? "" : "s"} found · ${data.unmapped_count} unmapped${data.record_date ? ` (for ${data.record_date})` : ""}.`;
    }
  } catch (error) {
    result.className = "import-summary err";
    result.textContent = `✕ ${error.message}`;
  }
}

function renderBackfillIds(data, platformAccountId) {
  if (!data.ids.length) { bf.ids().innerHTML = `<p class="form-hint">No platform ids were returned.</p>`; return; }
  const riders = state.operators.filter((o) => o.operator_status === "active");
  const rows = data.ids.map((r) => {
    if (r.mapped) {
      return `<tr class="ok"><td>✓</td><td>${escapeHtml(r.platform_operator_id)}</td><td>${escapeHtml(r.activity)}</td><td>${escapeHtml(nameForPerson(operatorPerson(r.operator_id)))}</td></tr>`;
    }
    const options = `<option value="">— map to rider —</option>` + riders.map((o) => `<option value="${escapeHtml(o.operator_id)}">${escapeHtml(nameForPerson(o.person_id))}</option>`).join("");
    return `<tr class="skip"><td>–</td><td>${escapeHtml(r.platform_operator_id)}</td><td>${escapeHtml(r.activity)}</td><td><select data-map-id="${escapeHtml(r.platform_operator_id)}">${options}</select> <button type="button" class="ghost" data-map-btn="${escapeHtml(r.platform_operator_id)}" data-account="${escapeHtml(platformAccountId)}">Map</button></td></tr>`;
  }).join("");
  bf.ids().innerHTML = `<table class="import-table"><thead><tr><th></th><th>Platform id</th><th>Activity</th><th>Mapped rider</th></tr></thead><tbody>${rows}</tbody></table>`;
}

async function mapBackfillId(platformOperatorId, platformAccountId, selectEl, buttonEl) {
  if (!selectEl || !selectEl.value) return;
  const operatorId = selectEl.value;
  buttonEl.disabled = true;
  try {
    await ops(`/ops/v1/operators/${operatorId}/platform-registrations`, {
      method: "POST",
      headers: { "Idempotency-Key": key("backfill-map") },
      body: JSON.stringify({ platform_account_id: platformAccountId, platform_operator_id: platformOperatorId })
    });
    const row = buttonEl.closest("tr");
    row.className = "ok";
    row.innerHTML = `<td>✓</td><td>${escapeHtml(platformOperatorId)}</td><td>mapped</td><td>${escapeHtml(nameForPerson(operatorPerson(operatorId)))}</td>`;
  } catch (error) {
    buttonEl.disabled = false;
    bf.result().className = "import-summary err";
    bf.result().textContent = `✕ ${error.message}`;
  }
}

async function runBackfill(mode) {
  const platformAccountId = bf.source().value;
  if (!platformAccountId) return;
  const result = bf.result();
  const panel = document.getElementById("backfillPanel");
  const buttons = [...panel.querySelectorAll(".import-actions button")];
  buttons.forEach((b) => (b.disabled = true));
  result.className = "import-summary";
  result.textContent = mode === "commit" ? "Committing…" : "Previewing…";
  try {
    const report = await ops("/ops/v1/backfill/platform", { method: "POST", body: JSON.stringify({ platform_account_id: platformAccountId, date_from: bf.from().value, date_to: bf.to().value, dry_run: mode !== "commit" }) });
    renderBackfillReport(report);
    if (!report.dry_run && !report.blocked) await refresh(`Backfilled ${report.summary.upserted} daily record${report.summary.upserted === 1 ? "" : "s"}.`);
    // Dry-run never upserts; enable Commit only after a dry-run that found mapped
    // rows to land AND the schema guard did not block. Re-lock after commit.
    bf.commit().disabled = !(report.dry_run && report.summary.mapped > 0 && !report.blocked);
  } catch (error) {
    result.className = "import-summary err";
    result.textContent = `✕ ${error.message}`;
  } finally {
    buttons.forEach((b) => { if (b !== bf.commit()) b.disabled = false; });
  }
}

function renderBackfillReport(report) {
  const s = report.summary;
  const result = bf.result();
  // A blocked import wrote nothing — show the guard's findings, no per-date table.
  if (report.blocked) {
    result.className = "import-summary err";
    result.textContent = (report.schema && report.schema.banner) || "Import held — the source format changed.";
    bf.report().innerHTML = schemaFindingsHtml(report.schema);
    return;
  }
  result.className = "import-summary " + (s.rejected || s.unmapped ? "warn" : "ok");
  const head = report.dry_run ? "Dry-run" : "Committed";
  const landed = report.dry_run ? `would land ${s.mapped}` : `${s.upserted} landed, ${s.rejected} rejected`;
  result.textContent = `${head}: ${s.received} row${s.received === 1 ? "" : "s"} across ${s.days} day${s.days === 1 ? "" : "s"} · ${s.unmapped} unmapped · ${landed}.`;
  const rows = report.days.map((d) => `<tr class="${d.error ? "err" : d.unmapped ? "skip" : "ok"}"><td>${escapeHtml(d.record_date)}</td><td>${d.received}</td><td>${d.mapped}</td><td>${d.unmapped}</td><td>${report.dry_run ? "—" : d.upserted}</td><td>${escapeHtml(d.error || "")}</td></tr>`).join("");
  bf.report().innerHTML = `<table class="import-table"><thead><tr><th>Date</th><th>Received</th><th>Mapped</th><th>Unmapped</th><th>Landed</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>`;
}

if (bf.source()) {
  bf.source().addEventListener("change", syncBackfillInputs);
  document.getElementById("backfillDiscoverBtn").addEventListener("click", () => void discoverBackfill());
  document.getElementById("backfillPanel").addEventListener("click", (event) => {
    const run = event.target.closest("[data-backfill]");
    if (run) { void runBackfill(run.dataset.backfill); return; }
    const mapBtn = event.target.closest("[data-map-btn]");
    if (mapBtn) {
      const sel = bf.ids().querySelector(`[data-map-id="${CSS.escape(mapBtn.dataset.mapBtn)}"]`);
      void mapBackfillId(mapBtn.dataset.mapBtn, mapBtn.dataset.account, sel, mapBtn);
    }
  });
  [bf.from(), bf.to(), bf.discoverDate()].forEach((input) => input && input.addEventListener("change", resetBackfillRun));
}

el.actionDialog.addEventListener("close", async () => {
  if (el.actionDialog.returnValue !== "default" || !pendingAction) return;
  const { type, alert } = pendingAction;
  const notes = el.dialogNotes.value.trim();
  try {
    await ops(`/ops/v1/alerts/${alert.alert_id}/${type}`, {
      method: "POST",
      headers: { "Idempotency-Key": key(`alert-${type}`) },
      body: JSON.stringify(type === "resolve" ? { resolution_notes: notes || "Action completed." } : { note: notes })
    });
    await refresh(type === "resolve" ? "Alert resolved." : "Alert acknowledged.");
  } catch (error) { showError(error); }
  pendingAction = null;
});

function showError(error) {
  unlockSubmitButtons();
  setConnection("error", "Connection issue");
  setNotice(error.message, true);
}

function downloadReportFile(report, format) {
  let content;
  let type;
  if (format === "csv") {
    const fields = ["person_id", "platform_display_name", "trips_total", "trips_completed", "net_earnings_ngn", "ride_revenue_ngn", "hours_online", "current_status", "data_quality"];
    const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    content = [fields.join(","), ...(report.rows || []).map((row) => fields.map((field) => quote(row[field])).join(","))].join("\n");
    type = "text/csv";
  } else {
    content = JSON.stringify(report, null, 2);
    type = "application/json";
  }
  const blob = new Blob([content], { type });
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = `fleximotion-ops-${String(report.record_date).slice(0, 10)}-r${report.revision}.${format}`;
  anchor.click();
  URL.revokeObjectURL(anchor.href);
}

// ---- Jumia portal session (refresh panel) ----------------------------------
function jumiaWhen(iso) {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}
function jumiaDuration(mins) {
  if (mins == null || mins < 0) return "0m";
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
function renderJumiaSession(s) {
  const target = el.jumiaSessionStatus;
  if (!target) return;
  let level = "down", head, note;
  if (!s || s.configured === false) {
    level = "degraded"; head = "Not configured on this server";
    note = "Set JUMIA_SESSION_FILE in the server environment to enable the Jumia revenue pull.";
  } else if (!s.present || !s.jwt_present) {
    level = "down"; head = "No login captured yet";
    note = "Refresh below to start the Jumia revenue pull.";
  } else if (s.expired) {
    level = "down"; head = "Login session expired";
    note = `Expired ${s.valid_until ? jumiaWhen(s.valid_until) : ""} — the hourly pull is stopped until you refresh.`;
  } else {
    const soon = s.minutes_left != null && s.minutes_left < 90;
    level = soon ? "degraded" : "ok";
    head = soon ? "Login session expiring soon" : "Login session active";
    note = `Valid until ${s.valid_until ? jumiaWhen(s.valid_until) : "?"}${s.minutes_left != null ? ` · ${jumiaDuration(s.minutes_left)} left` : ""}.`;
  }
  target.innerHTML = `<article class="data-row"><span class="status-dot status-${level}"></span><div><strong>${escapeHtml(head)}</strong><small>${escapeHtml(note)}</small></div></article>`;
}
async function loadJumiaSession() {
  if (!el.jumiaSessionStatus) return;
  try {
    renderJumiaSession(await ops("/ops/v1/integrations/jumia/session"));
  } catch (error) {
    el.jumiaSessionStatus.innerHTML = `<div class="empty">Session status unavailable (${escapeHtml(error.message || "error")}).</div>`;
  }
}
function setJumiaMsg(text) {
  if (el.jumiaSessionMsg) el.jumiaSessionMsg.textContent = text;
}
el.jumiaSnippetCopy?.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(el.jumiaSnippet?.textContent || ""); setJumiaMsg("Snippet copied — paste it into the Jumia portal console."); }
  catch { setJumiaMsg("Could not copy automatically — select the snippet text above and copy it manually."); }
});
el.jumiaSessionForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  let capture;
  try { capture = JSON.parse(String(new FormData(event.target).get("capture"))); }
  catch { setJumiaMsg("That doesn't look like the copied session JSON — re-run the console snippet and paste the whole result."); return; }
  setJumiaMsg("Saving…");
  try {
    const res = await ops("/ops/v1/integrations/jumia/session", { method: "POST", body: JSON.stringify({ capture }) });
    if (res.ok === false) { setJumiaMsg(res.error || "Could not save the session."); return; }
    event.target.reset();
    const until = res.valid_until ? jumiaWhen(res.valid_until) : "?";
    setJumiaMsg(res.ingest_triggered
      ? `Saved — a revenue pull has started now. Session valid until ${until}.`
      : `Saved. Session valid until ${until}.`);
    renderJumiaSession(res);
  } catch (error) {
    setJumiaMsg(error.message || "Could not save the session.");
  }
});

if (window.AdminKit) {
  AdminKit.mountViews({ defaultView: "overview" });
  AdminKit.wireNavSearch(document.getElementById("navSearch"));
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./service-worker.js").catch(() => {});
refresh(undefined, { allowClamp: true }).catch(showError);
