const state = {
  people: [], amoebas: [], operators: [], board: [], alerts: [], reports: [],
  escalations: null, pnl: null, expenses: [], leaderboard: null, leaderboardSort: "score",
  vehiclePositions: { positions: [], no_feed: [] }, controlActions: [], integrationStatus: [],
  checkins: [], dateFrom: null, dateTo: null,
  hospitals: null,
  accidents: [], sos: [],
  topAwards: [], bonusPayable: 0, deviations: [],
  approvals: [], canApprove: false,
  operatingDate: null
};
const ids = [
  "connectionText", "dateFrom", "dateTo", "activeCount", "liveCount", "checkedInCount", "liveContext", "revenueTotal", "expectedContext",
  "grossPnl", "pnlContext", "escalationCount", "escalationContext", "notice", "updatedLabel", "teamPortfolio",
  "escalationSummary", "escalationList", "incidentList", "fleetFollowups",
  "sosList", "accidentList", "overruleDialog", "overruleForm", "overruleContext", "overruleNotice",
  "pnlRangeLabel", "pnlTotals", "pnlCompleteness", "pnlList", "fuelOverspendList", "expenseForm", "expenseList",
  "leaderboardList", "leaderboardIntro", "dataQualityPanel", "reportList", "actionDialog", "dialogTitle", "dialogContext", "dialogNotes",
  "fleetMap", "fleetMapStatus", "fleetNoFeed", "controlActionList",
  "hospitalToggle", "hospitalTypeFilter", "hospitalMapStatus",
  "integrationList", "integrationSummary",
  "attendanceRows", "attendanceSummary",
  "bonusRows", "deviationRows", "bonusPayable", "bonusSummary",
  "approvalsList", "approvalsSummary",
  "teamDialog", "teamDialogTitle", "teamDialogSummary", "teamOperatorList"
];
// Amoeba drilldown: teams by id, so the "Open amoeba" button can reopen the
// live-sorted operator list (mirrors the ops-admin amoeba detail dialog).
const portfolioTeamsById = new Map();
const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const query = new URLSearchParams(location.search);
const opsBase = query.get("opsApiBase") || window.flexiServiceBase("ops", 4030);
const foundationBase = query.get("foundationApiBase") || window.flexiServiceBase("foundation", 4010);
const token = window.flexiServiceToken();
// Current date in Lagos (WAT). A function, not a load-time constant, so a tab
// left open across midnight still reads the real "today" on every use.
const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
el.dateFrom.value = lagosToday();
el.dateTo.value = lagosToday();

const escapeHtml = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const money = (value) => `₦${Math.round(Number(value || 0)).toLocaleString()}`;
const personName = (id) => state.people.find((item) => item.person_id === id)?.display_name || id || "Unassigned";
const amoebaName = (id) => state.amoebas.find((item) => item.amoeba_id === id)?.name || id || "Unassigned";
const operatorName = (id) => {
  const operator = state.operators.find((item) => item.operator_id === id);
  return operator ? personName(operator.person_id) : id;
};
const operatorVehicle = (id) => state.operators.find((item) => item.operator_id === id)?.vehicle_plate || "";
// The overspend flag's numbers live in its metadata (PGlite returns JSONB as an
// object; tolerate a string too). Returns the soft fuel_price_overspend alerts in
// the current range, worst variance first.
const fuelOverspends = () => (state.alerts || [])
  .filter((a) => a.alert_type === "fuel_price_overspend")
  .map((a) => {
    const meta = typeof a.metadata === "string" ? (() => { try { return JSON.parse(a.metadata); } catch { return {}; } })() : (a.metadata || {});
    return { ...a, meta, variance: Number(meta.variance_pct ?? 0) };
  })
  .sort((a, b) => b.variance - a.variance);
const key = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const label = (value) => String(value ?? "").replaceAll("_", " ");

async function request(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.error?.message || `Request failed: ${response.status}`);
  return body;
}
const ops = (path, options) => request(opsBase, path, options);
const foundation = (path) => request(foundationBase, path);

function connection(status, text) {
  const root = document.querySelector(".connection-status");
  root.classList.remove("connected", "error");
  if (status) root.classList.add(status);
  el.connectionText.textContent = text;
}

function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map((cell) => {
    const text = String(cell ?? "");
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(",")).join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function renderPortfolio() {
  // "Active today" = seen working on a platform feed today (not offline / not seen).
  const live = state.board.filter((item) => !["offline", "not_seen_today"].includes(item.current_status)).length;
  // "Checked in" = a supervisor approved their attendance check-in today — a
  // separate signal from platform activity (see team-board checked_in).
  const checkedIn = state.board.filter((item) => item.checked_in).length;
  const revenue = state.board.reduce((sum, item) => sum + Number(item.net_earnings_ngn || 0), 0);
  const expected = state.board.reduce((sum, item) => sum + Number(item.expected_revenue_ngn || 0), 0);
  el.activeCount.textContent = state.board.length;
  el.liveCount.textContent = live;
  el.checkedInCount.textContent = checkedIn;
  el.revenueTotal.textContent = money(revenue);
  el.expectedContext.textContent = expected ? `vs ${money(expected)} expected` : "";
  el.updatedLabel.textContent = `Updated ${new Date().toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}`;

  const teams = [...state.board.reduce((groups, row) => {
    const operator = state.operators.find((item) => item.operator_id === row.operator_id);
    const supervisor = operator?.supervisor_person_id || "unassigned";
    const amoeba = operator?.amoeba_id || row.amoeba_id || "unassigned";
    const id = `${supervisor}:${amoeba}`;
    if (!groups.has(id)) groups.set(id, { supervisor, amoeba, rows: [] });
    groups.get(id).rows.push(row);
    return groups;
  }, new Map()).values()].map((team) => team.rows.reduce((result, row) => {
    const type = row.vehicle_type || row.platforms?.find((item) => item.vehicle_type)?.vehicle_type;
    const rowRevenue = Number(row.net_earnings_ngn || 0);
    result.revenue += rowRevenue;
    result.expected += Number(row.expected_revenue_ngn || 0);
    result.alerts += Number(row.open_alerts || 0);
    result.live += ["offline", "not_seen_today"].includes(row.current_status) ? 0 : 1;
    result.atRisk += row.pace_status === "at_risk" || row.pace_status === "behind" || Number(row.open_alerts) ? 1 : 0;
    if (type === "car") result.cars += rowRevenue;
    if (type === "motorbike") result.bikes += rowRevenue;
    return result;
  }, { ...team, revenue: 0, expected: 0, alerts: 0, live: 0, atRisk: 0, cars: 0, bikes: 0 }))
    .sort((a, b) => b.atRisk - a.atRisk || b.alerts - a.alerts);

  portfolioTeamsById.clear();
  for (const team of teams) portfolioTeamsById.set(`${team.supervisor}:${team.amoeba}`, team);
  el.teamPortfolio.innerHTML = teams.length ? teams.map((team) => {
    const progress = team.expected ? Math.round(team.revenue / team.expected * 100) : 0;
    const teamId = `${team.supervisor}:${team.amoeba}`;
    return `<article class="summary-card ${team.atRisk ? "attention" : ""}">
      <div class="card-heading"><div><strong>${escapeHtml(personName(team.supervisor))}</strong><small>${escapeHtml(amoebaName(team.amoeba))}</small></div><span class="pill ${team.atRisk ? "pending" : ""}">${team.atRisk ? `${team.atRisk} at risk` : "On track"}</span></div>
      <div class="card-kpis"><span><strong class="live-strong">${team.live}/${team.rows.length}</strong> live</span><span><strong>${money(team.cars)}</strong> cars</span><span><strong>${money(team.bikes)}</strong> bikes</span><span><strong>${team.alerts}</strong> alerts</span></div>
      <div class="progress-label"><span>${money(team.revenue)} vs ${money(team.expected)} target</span><strong>${progress}%</strong></div>
      <div class="progress-track"><span style="width:${Math.min(100, progress)}%"></span></div>
      ${(() => {
        const batches = (state.deliveryBatches || []).filter((batch) => batch.amoeba_id === team.amoeba);
        if (!batches.length) return "";
        const delivered = batches.reduce((sum, batch) => sum + Number(batch.delivered_count), 0);
        const left = batches.reduce((sum, batch) => sum + Number(batch.packages_outstanding), 0);
        const exceptions = batches.reduce((sum, batch) => sum + Number(batch.open_exceptions), 0);
        return `<div class="progress-label"><span>📦 ${batches.length} batch${batches.length === 1 ? "" : "es"} · ${delivered} delivered · ${left} left</span><strong class="${exceptions ? "risk-text" : ""}">${exceptions ? `${exceptions} exception${exceptions === 1 ? "" : "s"}` : "No exceptions"}</strong></div>`;
      })()}
      <button type="button" class="secondary card-open" data-open-team="${escapeHtml(teamId)}">Open amoeba</button>
    </article>`;
  }).join("") : '<div class="empty">No amoebas are visible in this Manager scope.</div>';
}

// The amoeba drilldown: the live-sorted operator list for one team. Mirrors the
// ops-admin amoeba detail — live operators first, each with a clear LIVE / status
// chip, so who is actually out working is unmistakable.
function openTeamDialog(teamId) {
  const team = portfolioTeamsById.get(teamId);
  if (!team || !el.teamDialog) return;
  el.teamDialogTitle.textContent = `${personName(team.supervisor)} · ${amoebaName(team.amoeba)}`;
  const offline = team.rows.length - team.live;
  el.teamDialogSummary.innerHTML = `<span class="live-tally"><span class="live-dot"></span>${team.live} live</span> of ${team.rows.length} · ${offline} not live · ${money(team.revenue)} net · ${team.alerts} open alerts`;
  const isLive = (row) => !["offline", "not_seen_today"].includes(row.current_status);
  const ordered = team.rows.slice().sort((a, b) =>
    (isLive(b) ? 1 : 0) - (isLive(a) ? 1 : 0) || personName(a.person_id).localeCompare(personName(b.person_id)));
  el.teamOperatorList.innerHTML = ordered.map((row) => {
    const live = isLive(row);
    const statusText = (row.current_status || "unknown").replaceAll("_", " ");
    return `
      <article class="team-operator-row${live ? " op-live" : ""}">
        <div>
          <span class="live-chip ${live ? "on" : "off"}"><span class="live-dot"></span>${live ? "LIVE" : escapeHtml(statusText)}</span>
          <strong>${escapeHtml(personName(row.person_id))}</strong><small>${escapeHtml(row.vehicle_plate || "No vehicle")}</small>
        </div>
        <div><strong>${money(row.net_earnings_ngn || 0)}</strong><small>${escapeHtml(String(row.pace_status || "not available").replaceAll("_", " "))}</small></div>
        <div><strong>${Number(row.hours_online || 0).toFixed(1)}h</strong><small>${Number(row.open_alerts || 0)} alerts</small></div>
      </article>`;
  }).join("") || '<div class="empty">No operators in this amoeba.</div>';
  el.teamDialog.showModal();
}



/* ---------- integration status ---------- */

function renderIntegrations() {
  const rows = state.integrationStatus;
  const dot = { ok: "🟢", degraded: "🟡", down: "🔴", not_configured: "⚪" };
  const rank = { down: 0, degraded: 1, not_configured: 2, ok: 3 };
  const down = rows.filter((row) => row.status === "down").length;
  const degraded = rows.filter((row) => row.status === "degraded").length;
  el.integrationSummary.textContent = rows.length
    ? (down ? `${down} down` : degraded ? `${degraded} degraded` : "all systems reachable")
    : "";
  const sinceLabel = (row) => row.status !== "ok" && row.status !== "not_configured" && row.status_since
    ? ` · since ${new Date(row.status_since).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : (row.status === "ok" && row.last_ok_at ? " · OK" : "");
  el.integrationList.innerHTML = rows.length ? rows.slice().sort((a, b) => (rank[a.status] - rank[b.status]) || a.label.localeCompare(b.label)).map((row) => `
    <article class="data-row integration-row status-${escapeHtml(row.status)}">
      <div><strong>${dot[row.status] || "⚪"} ${escapeHtml(row.label)}</strong><small>${escapeHtml(label(row.category))}${escapeHtml(sinceLabel(row))}</small></div>
      <div><span class="row-label">Status</span><strong>${escapeHtml(label(row.status))}</strong><small>${row.latency_ms === null ? "" : `${row.latency_ms} ms`}</small></div>
      <div><span class="row-label">Detail</span><small>${escapeHtml(row.detail)}</small></div>
    </article>`).join("") : '<div class="empty">Integration status is unavailable.</div>';
}

/* ---------- fleet map ---------- */

let fleetMapInstance = null;

function renderFleetMap() {
  const { positions, no_feed: noFeed } = state.vehiclePositions;
  if (!window.flexiMap?.available()) window.flexiMap?.load().then((ok) => (ok ? renderFleetMap() : null));
  if (window.flexiMap?.available() && !fleetMapInstance) {
    fleetMapInstance = window.flexiMap.mount("fleetMap");
  }
  if (fleetMapInstance) {
    renderHospitalLayer(); // re-apply the HMO reference layer after each refresh
    fleetMapInstance.update(positions, (row) => `
      <strong>${escapeHtml(row.plate)}</strong> · ${row.person_id ? escapeHtml(personName(row.person_id)) : "Unassigned"}<br />
      ${escapeHtml(String(row.movement))} · ${row.speed_kmh === null ? "—" : `${row.speed_kmh} km/h`}${row.battery_state ? ` · battery ${escapeHtml(row.battery_state)}` : ""}<br />
      <small>${escapeHtml(row.provider)} · ${row.position_age_minutes === null ? "" : `${row.position_age_minutes} min ago`}</small>`);
    fleetMapInstance.invalidate();
  }
  el.fleetMapStatus.textContent = positions.length
    ? `${positions.length} of ${positions.length + noFeed.length} active vehicles reporting${window.flexiMap?.available() ? "" : window.flexiMap?.failed ? " — map unavailable" : " — loading map"}`
    : "No tracker connector is reporting positions yet.";
  el.fleetNoFeed.innerHTML = noFeed.length ? noFeed.map((row) => `
    <article class="data-row">
      <div><strong>${escapeHtml(row.plate)}</strong><small>${row.person_id ? escapeHtml(personName(row.person_id)) : "Unassigned"} · ${escapeHtml(amoebaName(row.amoeba_id))}</small></div>
      <span class="pill pending">${escapeHtml(row.reason)}</span>
    </article>`).join("") : '<div class="empty">Every active vehicle has a position feed.</div>';
  el.controlActionList.innerHTML = state.controlActions.length ? state.controlActions.slice(0, 12).map((action) => `
    <article class="data-row ${action.succeeded ? "" : "critical"}">
      <div><strong>${escapeHtml(action.plate)} · ${escapeHtml(label(action.command))}</strong><small>${escapeHtml(personName(action.requested_by_person_id))} · ${new Date(action.created_at).toLocaleString("en-NG")}${action.stolen_override ? " · STOLEN-VEHICLE OVERRIDE" : ""}</small></div>
      <div><span class="row-label">Reason</span><strong>${escapeHtml(action.reason)}</strong></div>
      <span class="pill ${action.succeeded ? "resolved" : "open"}">${action.succeeded ? "succeeded" : escapeHtml(action.result_detail || "failed")}</span>
    </article>`).join("") : '<div class="empty">No remote power commands have been issued.</div>';
}

// HMO (Flexicare) facility reference layer (Phase F) — mirrors the ops-console
// board map. Coloured by provider type; LGA-level pins drawn dimmed.
const HOSPITAL_COLORS = {
  "Hospital": "#c0392b", "Optical / Ophthalmology": "#8e44ad", "Pharmacy": "#16a085",
  "Dentist": "#2980b9", "Diagnostic Centres": "#d35400", "Mental Wellbeing": "#2c3e50",
  "Physiotherapist": "#7f8c8d", "Gym/Fitness Centres": "#27ae60"
};
const hospitalColor = (h) => HOSPITAL_COLORS[h.provider_type] || "#c0392b";
function hospitalPopup(h) {
  const approx = h.coords_quality && h.coords_quality !== "street" && h.coords_quality !== "authoritative"
    ? `<br /><small>⚠ approximate (${escapeHtml(h.coords_quality === "lga_centroid" ? "LGA area" : h.coords_quality)})</small>` : "";
  return `<strong>${escapeHtml(h.name)}</strong><br />
    <small>${escapeHtml(h.provider_type || "Facility")}${h.lga ? " · " + escapeHtml(h.lga) : ""}</small><br />
    ${h.address ? escapeHtml(h.address) + "<br />" : ""}${h.phone ? "☎ " + escapeHtml(h.phone) : ""}${approx}`;
}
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
  if (!fleetMapInstance) {
    el.hospitalMapStatus.textContent = on && window.flexiMap?.failed ? "Map unavailable." : "";
    return;
  }
  if (!on) { fleetMapInstance.showReference(false); el.hospitalMapStatus.textContent = ""; return; }
  const all = state.hospitals || [];
  const type = el.hospitalTypeFilter.value;
  const filtered = type ? all.filter((h) => h.provider_type === type) : all;
  const plotted = fleetMapInstance.setReference(filtered, hospitalPopup, { color: hospitalColor });
  fleetMapInstance.showReference(true);
  const approx = filtered.filter((h) => h.coords_quality !== "street" && h.coords_quality !== "authoritative").length;
  el.hospitalMapStatus.textContent = `${plotted} facilit${plotted === 1 ? "y" : "ies"} shown${approx ? ` · ${approx} at LGA level` : ""}.`;
}
el.hospitalToggle?.addEventListener("change", async () => { await ensureHospitals(); renderHospitalLayer(); });
el.hospitalTypeFilter?.addEventListener("change", renderHospitalLayer);

function renderApprovals() {
  if (!el.approvalsList) return;
  const rows = state.approvals || [];
  el.approvalsSummary.textContent = rows.length ? `${rows.length} awaiting approval` : "Nothing awaiting approval";
  if (!rows.length) {
    el.approvalsList.innerHTML = '<div class="empty">No operators have accepted their contract and are awaiting approval.</div>';
    return;
  }
  const daysSince = (iso) => {
    if (!iso) return "";
    const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    return d <= 0 ? "accepted today" : `accepted ${d}d ago`;
  };
  el.approvalsList.innerHTML = rows.map((r) => {
    const guarantor = r.guarantor_present
      ? '<span class="pill">Guarantor on file</span>'
      : '<span class="pill pending">Guarantor missing</span>';
    const canApproveThis = state.canApprove && r.guarantor_present;
    const approveTitle = r.guarantor_present ? "Approve and activate" : "Guarantor documentation is missing — HR must upload it first";
    const actions = state.canApprove
      ? `<div class="card-actions" style="display:flex;gap:8px;margin-top:10px">
           <button data-approve="${escapeHtml(r.person_id)}" ${canApproveThis ? "" : "disabled"} title="${escapeHtml(approveTitle)}">Approve &amp; activate</button>
           <button data-reject="${escapeHtml(r.person_id)}" class="danger">Reject</button>
         </div>`
      : '<p class="subtle" style="margin-top:10px">View only — you don’t hold approval permission.</p>';
    return `<div class="summary-card">
      <div class="card-heading"><div><strong>${escapeHtml(r.name)}</strong><small>${escapeHtml(r.operator_class || "")}</small></div><span class="pill">Awaiting approval</span></div>
      <div class="card-tags" style="display:flex;gap:8px;margin:8px 0;flex-wrap:wrap">${guarantor}<span class="pill">${daysSince(r.accepted_at)}</span></div>
      ${actions}
    </div>`;
  }).join("");
}

async function actOnApproval(personId, action, reason) {
  el.notice.classList.remove("error");
  el.notice.textContent = action === "approve" ? "Activating operator…" : "Rejecting operator…";
  try {
    await ops(`/ops/v1/operator-contracts/${personId}/${action}`, {
      method: "POST",
      headers: { "Idempotency-Key": key(`mgr-${action}`) },
      body: JSON.stringify(action === "reject" ? { reason } : {})
    });
    el.notice.textContent = action === "approve" ? "Operator approved and activated." : "Operator rejected.";
    await refresh();
  } catch (error) {
    el.notice.classList.add("error");
    el.notice.textContent = error.message || "Action failed.";
  }
}

el.approvalsList?.addEventListener("click", async (event) => {
  const approveBtn = event.target.closest("[data-approve]");
  const rejectBtn = event.target.closest("[data-reject]");
  if (approveBtn && !approveBtn.disabled) {
    if (!window.confirm("Approve and activate this operator? They become live immediately.")) return;
    await actOnApproval(approveBtn.dataset.approve, "approve");
  } else if (rejectBtn && !rejectBtn.disabled) {
    const reason = window.prompt("Reject this operator? This is PERMANENT — they cannot be re-onboarded. Reason (optional):");
    if (reason === null) return;
    await actOnApproval(rejectBtn.dataset.reject, "reject", reason);
  }
});

const faultText = { at_fault: "At fault", not_at_fault: "Not at fault", undetermined: "Can't be determined" };

function renderAccidents(undecided) {
  const settled = state.accidents.filter((item) => item.effective_fault);
  el.accidentList.innerHTML = state.accidents.length ? [...undecided, ...settled].slice(0, 20).map((accident) => `
    <article class="data-row alert ${!accident.effective_fault && accident.severity !== "minor" ? "critical" : ""}">
      <div><strong>${escapeHtml(personName(accident.person_id))} · ${escapeHtml(accident.severity)}</strong><small>${escapeHtml(amoebaName(accident.amoeba_id))} · ${new Date(accident.occurred_at).toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}</small></div>
      <div><strong>${escapeHtml(accident.description || "No description")}</strong><small>${escapeHtml(accident.location_desc || "")}</small>${evidenceChips(accident.media_ids)}</div>
      <div><strong>Supervisor: ${accident.fault ? faultText[accident.fault].toLowerCase() : "not decided yet"}</strong>${accident.fault_reason ? `<small>“${escapeHtml(accident.fault_reason)}”</small>` : ""}</div>
      <div>${accident.final_fault ? `<strong>Manager: ${faultText[accident.final_fault].toLowerCase()}</strong>` : ""}${accident.override_reason ? `<small>“${escapeHtml(accident.override_reason)}”</small>` : ""}</div>
      <div class="row-actions"><button class="secondary" data-overrule="${escapeHtml(accident.accident_id)}">${accident.final_fault ? "Change" : "Overrule"}</button></div>
    </article>`).join("") : '<div class="empty">No accidents reported in scope.</div>';
}

let overruling = null;
document.addEventListener("click", async (event) => {
  if (event.target.closest("[data-close-overrule]")) return el.overruleDialog.close();
  const overrule = event.target.closest("[data-overrule]");
  if (overrule) {
    overruling = state.accidents.find((item) => item.accident_id === overrule.dataset.overrule);
    el.overruleForm.reset();
    el.overruleNotice.textContent = "";
    el.overruleContext.textContent = `${personName(overruling.person_id)} · ${overruling.severity} · supervisor: ${overruling.fault ? faultText[overruling.fault].toLowerCase() : "not decided yet"}`;
    return el.overruleDialog.showModal();
  }
  const answer = event.target.closest("[data-answer-sos]");
  if (!answer) return;
  answer.disabled = true;
  try {
    await ops(`/ops/v1/sos/${answer.dataset.answerSos}/acknowledge`, { method: "POST", headers: { "Idempotency-Key": key("manager-sos") }, body: "{}" });
    await refresh();
  } catch (error) { answer.disabled = false; showError(error); }
});

el.overruleForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = el.overruleForm.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await ops(`/ops/v1/accidents/${overruling.accident_id}/override`, {
      method: "POST",
      headers: { "Idempotency-Key": key("manager-overrule") },
      body: JSON.stringify(Object.fromEntries(new FormData(el.overruleForm)))
    });
    el.overruleDialog.close();
    await refresh();
  } catch (error) { el.overruleNotice.textContent = error.message; }
  finally { unlockSubmitButtons(); button.disabled = false; }
});

function renderEscalations() {
  const queue = state.escalations;
  if (!queue) return;
  const unansweredSos = state.sos.filter((item) => !item.acknowledged_at);
  const undecided = state.accidents.filter((item) => !item.effective_fault);
  const totalActionable = unansweredSos.length + undecided.length + queue.counts.escalated_alerts + queue.counts.open_incidents
    + queue.counts.overdue_inspections + queue.counts.missing_closeouts_today + queue.counts.open_maintenance_reports;
  el.escalationCount.textContent = totalActionable;
  el.escalationContext.textContent = `${queue.counts.escalated_alerts} alerts · ${queue.counts.open_incidents} incidents`;

  const summaryTiles = [
    ["Unanswered SOS", unansweredSos.length, unansweredSos.length ? "metric-risk" : "metric-good"],
    ["Accidents undecided", undecided.length, undecided.length ? "metric-unconfigured" : "metric-good"],
    ["Escalated alerts", queue.counts.escalated_alerts, queue.counts.escalated_alerts ? "metric-risk" : "metric-good"],
    ["Open incidents", queue.counts.open_incidents, queue.counts.high_severity_incidents_unacknowledged ? "metric-risk" : queue.counts.open_incidents ? "metric-unconfigured" : "metric-good"],
    ["Overdue inspections", queue.counts.overdue_inspections, queue.counts.overdue_inspections ? "metric-unconfigured" : "metric-good"],
    ["Missing closeouts", queue.counts.missing_closeouts_today, queue.counts.missing_closeouts_today ? "metric-unconfigured" : "metric-good"],
    ["Open maintenance", queue.counts.open_maintenance_reports, queue.counts.open_maintenance_reports ? "metric-unconfigured" : "metric-good"],
    ["Delivery exceptions", (state.deliveryExceptions || []).length, (state.deliveryExceptions || []).length ? "metric-unconfigured" : "metric-good"]
  ];
  el.escalationSummary.innerHTML = summaryTiles.map(([name, value, cls]) =>
    `<article class="${cls}"><span>${name}</span><strong>${value}</strong></article>`).join("");

  el.sosList.innerHTML = unansweredSos.map((sos) => `
    <article class="data-row alert critical">
      <div><strong>🆘 SOS — ${escapeHtml(personName(sos.person_id))}</strong><small>${escapeHtml(amoebaName(sos.amoeba_id))}${sos.vehicle_plate ? ` · ${escapeHtml(sos.vehicle_plate)}` : ""}</small></div>
      <div><span class="row-label">Sent</span><strong>${new Date(sos.raised_at).toLocaleString("en-NG")}</strong></div>
      <div><span class="row-label">Location</span>${sos.gps_lat === null ? "<strong>Not shared</strong>" : `<a href="https://maps.google.com/?q=${Number(sos.gps_lat)},${Number(sos.gps_lng)}" target="_blank" rel="noopener">See on map</a>`}</div>
      <div><span class="pill open">Not answered</span></div>
      <div class="row-actions"><button data-answer-sos="${escapeHtml(sos.sos_id)}">Answer</button></div>
    </article>`).join("");
  renderAccidents(undecided);

  el.escalationList.innerHTML = queue.escalated_alerts.length ? queue.escalated_alerts.map((alert) => `
    <article class="data-row alert ${Number(alert.tier) >= 3 || alert.escalated_at ? "critical" : ""}">
      <div><strong>${escapeHtml(label(alert.alert_type))}</strong><small>${escapeHtml(personName(alert.person_id))} · ${escapeHtml(amoebaName(alert.amoeba_id))}</small></div>
      <div><span class="row-label">Tier</span><strong>Tier ${escapeHtml(alert.tier)}</strong><small>${alert.escalated_at ? "Escalated by supervisor" : "Auto tier escalation"}</small></div>
      <div><span class="row-label">Context</span><strong>${new Date(alert.fired_at).toLocaleString("en-NG")}</strong><small>${alert.deviation_reason_code ? `Reason: ${escapeHtml(label(alert.deviation_reason_code))} (${escapeHtml(alert.deviation_review_status || "pending")})` : "No operator reason yet"}</small></div>
      <div><span class="pill ${escapeHtml(alert.resolution_status)}">${escapeHtml(label(alert.resolution_status))}</span></div>
      <div class="row-actions">
        ${["open", "escalated"].includes(alert.resolution_status) ? `<button data-alert-action="acknowledge" data-alert-id="${escapeHtml(alert.alert_id)}">Acknowledge</button>` : ""}
        <button class="secondary" data-alert-action="resolve" data-alert-id="${escapeHtml(alert.alert_id)}">Resolve</button>
      </div>
    </article>`).join("") : '<div class="empty">No alerts currently require Manager attention.</div>';

  el.incidentList.innerHTML = queue.open_incidents.length ? queue.open_incidents.map((incident) => `
    <article class="data-row alert ${incident.severity === "high" ? "critical" : ""}">
      <div><strong>${escapeHtml(label(incident.incident_type))}</strong><small>${escapeHtml(personName(incident.person_id))} · ${escapeHtml(amoebaName(incident.amoeba_id))}</small></div>
      <div><span class="row-label">Severity</span><span class="pill ${incident.severity === "high" ? "pending" : ""}">${escapeHtml(incident.severity)}</span></div>
      <div><span class="row-label">Reported</span><strong>${new Date(incident.occurred_at).toLocaleString("en-NG")}</strong></div>
      <div><span class="pill ${escapeHtml(incident.status)}">${escapeHtml(label(incident.status))}</span></div>
      <div class="row-actions">
        <button data-incident-action="acknowledge" data-incident-id="${escapeHtml(incident.incident_id)}">Acknowledge</button>
        <button class="secondary" data-incident-action="resolve" data-incident-id="${escapeHtml(incident.incident_id)}">Resolve</button>
      </div>
    </article>`).join("") : '<div class="empty">No open incidents in scope.</div>';

  const followups = [
    ...(queue.pending_inspection_reviews || []).map((inspection) => ({
      title: `${inspection.vehicle_plate} inspection: ${label(inspection.condition)}`,
      context: `${amoebaName(inspection.amoeba_id)}${inspection.notes ? ` · “${inspection.notes}”` : ""}`,
      when: `Inspected ${new Date(inspection.inspected_at).toLocaleString("en-NG")}`,
      pill: "open", pillText: "Needs review",
      media: inspection.media_ids
    })),
    ...queue.overdue_inspections.map((vehicle) => ({
      title: `${vehicle.plate} inspection ${vehicle.inspection_status === "never_inspected" ? "never done" : "overdue"}`,
      context: `${amoebaName(vehicle.amoeba_id)} · ${vehicle.vehicle_type}`,
      when: vehicle.last_inspected_at ? `Last ${new Date(vehicle.last_inspected_at).toLocaleDateString("en-NG")}` : "No inspection on record",
      pill: "pending", pillText: "Inspection"
    })),
    ...queue.missing_closeouts_today.map((row) => ({
      title: `${amoebaName(row.amoeba_id)} closeout missing`,
      context: `${row.active_operators} active operators`,
      when: "Due 19:00 WAT",
      pill: "pending", pillText: "Closeout"
    })),
    ...(state.deliveryExceptions || []).map((exception) => ({
      title: `${exception.customer_name} delivery ${label(exception.category)}`,
      context: `${amoebaName(exception.amoeba_id)} · ${String(exception.batch_date).slice(0, 10)}`,
      when: exception.note || "No note",
      pill: "open", pillText: "Delivery",
      media: exception.media_ids
    })),
    ...queue.open_maintenance_reports.map((report) => ({
      title: `${report.vehicle_plate} · ${label(report.category)}`,
      context: amoebaName(report.amoeba_id),
      when: `Reported ${new Date(report.created_at).toLocaleDateString("en-NG")}`,
      pill: "open", pillText: "Maintenance",
      media: report.media_ids
    }))
  ];
  el.fleetFollowups.innerHTML = followups.length ? followups.map((item) => `
    <article class="data-row">
      <div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.context)}</small></div>
      <div><span class="row-label">Status</span><span class="pill ${item.pill}">${escapeHtml(item.pillText)}</span></div>
      <div><small>${escapeHtml(item.when)}</small></div>
      <div>${evidenceChips(item.media)}</div><div></div>
    </article>`).join("") : '<div class="empty">No fleet follow-ups outstanding.</div>';
}

async function openEvidence(mediaId) {
  try {
    const response = await fetch(`${opsBase}/ops/v1/media/${mediaId}/content`, {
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

function renderPnl() {
  const pnl = state.pnl;
  if (!pnl) return;
  const overspends = fuelOverspends();
  const overspendCount = overspends.length;
  el.grossPnl.textContent = money(pnl.totals.gross_pnl_ngn);
  const missingCosts = pnl.missing_costs || [];
  const leftOut = pnl.monthly_pay?.left_out_months || [];
  const incomplete = missingCosts.length > 0 || leftOut.length > 0;
  const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString("en-NG", { month: "long", year: "numeric" });
  el.pnlContext.textContent = `${pnl.period_start} → ${pnl.period_end}${incomplete ? " · incomplete" : ""}`;
  el.pnlCompleteness.innerHTML = [
    missingCosts.length ? `Not entered for some or all of this period: ${missingCosts.map((item) => escapeHtml(item.label.toLowerCase())).join(", ")}. Profit is overstated until finance enters ${missingCosts.length === 1 ? "it" : "them"} in the <a href="../finance-console/#costs">Finance console</a>.` : "",
    leftOut.length ? `Monthly pay for ${leftOut.map(monthName).join(", ")} is not included, because pay is charged by whole month. Choose the full month to see profit after pay.` : "",
    pnl.monthly_pay?.unfinished_month ? `${monthName(pnl.monthly_pay.unfinished_month)} is not finished: it carries the full month's expected pay against income so far.` : ""
  ].filter(Boolean).map((text) => `<p class="notice ${incomplete ? "error" : ""}">${text}</p>`).join("");
  const missing = (key) => missingCosts.some((item) => item.key === key);
  const cost = (value, key) => missing(key) && !Number(value) ? "Not entered" : money(value);
  const monthlyPay = (value) => pnl.monthly_pay?.included_months.length ? money(value) : "Not included";
  el.grossPnl.parentElement.classList.toggle("metric-risk", Number(pnl.totals.gross_pnl_ngn) < 0);
  el.grossPnl.parentElement.classList.toggle("metric-good", Number(pnl.totals.gross_pnl_ngn) >= 0);

  el.pnlTotals.innerHTML = [
    ["Net Earnings", money(pnl.totals.net_earnings_ngn), ""],
    ["Direct expenses", money(pnl.totals.direct_expenses_ngn), ""],
    ["Maintenance", money(pnl.totals.maintenance_costs_ngn), ""],
    ["Incidents", money(pnl.totals.incident_costs_ngn || 0), ""],
    ["Rider pay", monthlyPay(pnl.totals.rider_pay_ngn), ""],
    ["Driver pay", missing("driver_monthly_pay_ngn") ? cost(pnl.totals.driver_pay_ngn, "driver_monthly_pay_ngn") : monthlyPay(pnl.totals.driver_pay_ngn), missing("driver_monthly_pay_ngn") ? "metric-risk" : ""],
    ["Daily rider bonuses", money(pnl.totals.daily_bonuses_ngn), ""],
    ["Daily overhead", cost(pnl.totals.daily_overhead_ngn, "daily_overhead_ngn"), missing("daily_overhead_ngn") ? "metric-risk" : ""],
    ["Admin staff", cost(pnl.totals.admin_staff_ngn, "admin_staff_daily_cost_ngn"), missing("admin_staff_daily_cost_ngn") ? "metric-risk" : ""],
    ["Other central costs", money(pnl.central_expenses_ngn), ""],
    ["Delivery revenue", money(pnl.totals.delivery_contract_revenue_ngn || 0), ""],
    ["Delivery margin", money(pnl.totals.delivery_margin_ngn || 0), Number(pnl.totals.delivery_margin_ngn) > 0 ? "metric-good" : ""],
    ["Fuel / charge (mileage-estimated)", state.fleetFuel?.cost
      ? `${money(state.fleetFuel.cost)}${state.fleetFuel.actual && state.fleetFuel.km ? ` · ₦${(state.fleetFuel.actual / state.fleetFuel.km).toFixed(0)}/km actual` : ""}`
      : "No unit price set", ""],
    ["Fuel overspends", `${overspendCount}${overspendCount ? " flag" + (overspendCount === 1 ? "" : "s") : ""}`, overspendCount ? "metric-risk" : "metric-good"],
    ["Hourly P&L", pnl.totals.hourly_pnl_ngn === null ? "—" : `${money(pnl.totals.hourly_pnl_ngn)}/h`, Number(pnl.totals.hourly_pnl_ngn) < 0 ? "metric-risk" : "metric-good"]
  ].map(([name, value, cls]) => `<article class="${cls}"><span>${name}</span><strong>${value}</strong></article>`).join("");

  // People without an amoeba get a card only when something is charged or earned.
  const shownAmoebas = pnl.amoebas.filter((row) => row.amoeba_id || row.active_operators || Number(row.net_earnings_ngn) || Number(row.gross_pnl_ngn));
  el.pnlList.innerHTML = shownAmoebas.length ? shownAmoebas.map((row) => {
    const negative = Number(row.gross_pnl_ngn) < 0;
    return `<article class="summary-card ${negative ? "critical" : "strong"}">
      <div class="card-heading"><div><strong>${escapeHtml(amoebaName(row.amoeba_id))}</strong><small>${row.operators_with_activity}/${row.active_operators} operators active · ${row.trips_completed} trips</small></div>
      <span class="pill ${negative || incomplete ? "pending" : ""}">${negative ? "Loss-making" : incomplete ? "Incomplete" : "Profitable"}</span></div>
      <div class="card-kpis">
        <span><strong>${money(row.net_earnings_ngn)}</strong> Net Earnings</span>
        <span><strong>${money(row.direct_expenses_ngn + row.maintenance_costs_ngn + (row.incident_costs_ngn || 0))}</strong> direct costs</span>
        <span><strong>${money(row.rider_pay_ngn + row.driver_pay_ngn + row.daily_bonuses_ngn)}</strong> pay and bonuses</span>
        <span><strong>${money(row.central_allocation_ngn + row.daily_overhead_ngn + row.admin_staff_ngn)}</strong> share of company costs</span>
        ${Number(row.delivery_contract_revenue_ngn) ? `<span><strong>${money(row.delivery_contract_revenue_ngn)}</strong> delivery revenue (${row.packages_delivered} pkgs, ${money(row.delivery_margin_ngn)} margin)</span>` : ""}
        <span><strong>${money(row.gross_pnl_ngn)}</strong> gross P&L</span>
      </div>
      <div class="progress-label"><span>${row.hourly_pnl_ngn === null ? "No hours recorded" : `${money(row.hourly_pnl_ngn)}/hour over ${row.hours_online}h`}</span><strong>${row.target_attainment_pct === null ? "—" : `${row.target_attainment_pct}% of target`}</strong></div>
      <div class="progress-track"><span style="width:${Math.min(100, Math.max(0, Number(row.target_attainment_pct || 0)))}%"></span></div>
    </article>`;
  }).join("") : '<div class="empty">No P&L rows for the selected period.</div>';

  el.fuelOverspendList.innerHTML = overspends.length ? overspends.slice(0, 8).map((flag) => {
    const plate = operatorVehicle(flag.operator_id);
    const actual = Number(flag.meta.price_per_unit_ngn || 0);
    const policy = Number(flag.meta.policy_price_per_unit_ngn || 0);
    const variance = flag.variance;
    return `<article class="summary-card critical">
      <div class="card-heading">
        <div><strong>${plate ? escapeHtml(plate) : "No vehicle"}</strong><small>${escapeHtml(personName(flag.person_id))} · ${escapeHtml(amoebaName(flag.amoeba_id))}</small></div>
        <span class="pill pending">+${variance.toFixed(1)}%</span>
      </div>
      <div class="card-kpis">
        <span><strong>₦${actual.toLocaleString()}</strong> actual/unit</span>
        <span><strong>₦${policy.toLocaleString()}</strong> policy/unit</span>
        <span><strong>${Number(flag.meta.threshold_pct ?? 0)}%</strong> threshold</span>
        <span>${escapeHtml(String(flag.alert_date).slice(0, 10))}</span>
      </div>
    </article>`;
  }).join("") : '<div class="empty">No fuel overspends flagged in this period.</div>';

  el.expenseList.innerHTML = state.expenses.length ? state.expenses.slice(0, 12).map((expense) => `
    <article class="data-row">
      <div><strong>${escapeHtml(label(expense.category))}</strong><small>${escapeHtml(expense.description || "No description")}</small></div>
      <div><span class="row-label">Scope</span><strong>${expense.amoeba_id ? escapeHtml(amoebaName(expense.amoeba_id)) : "Central"}</strong></div>
      <div><span class="row-label">Date</span><strong>${escapeHtml(String(expense.expense_date).slice(0, 10))}</strong></div>
      <div><span class="row-label">Amount</span><strong>${money(expense.amount_ngn)}</strong></div>
      <div><span class="pill ${expense.allocation === "central" ? "acknowledged" : ""}">${escapeHtml(expense.allocation)}</span></div>
    </article>`).join("") : '<div class="empty">No expenses recorded for this period yet.</div>';
}

function renderLeaderboard() {
  const board = state.leaderboard;
  if (!board) return;
  el.leaderboardIntro.textContent = `Performance Score weights — acceptance ${Math.round(board.weights.acceptance_weight * 100)}%, time online ${Math.round(board.weights.online_weight * 100)}%, cash ${Math.round(board.weights.cash_weight * 100)}%, Net Earnings ${Math.round(board.weights.revenue_weight * 100)}%. Period ${board.period_start} → ${board.period_end}.`;
  renderDataQuality();
  const medals = { gold: "🥇", silver: "🥈", bronze: "🥉" };
  // A component carries a state, not just a score. Show the number when measured
  // or a real data gap (0); show a labelled marker — never a misleading 0/100 —
  // when it was held out of the blend (not applicable or unconfirmed).
  const comp = (value, state) => {
    if (state === "data_gap") return `${value ?? 0} ⚠`;
    if (state === "unconfirmed") return "unconfirmed";
    if (state === "not_applicable" || value === null || value === undefined) return "n/a";
    return value;
  };
  el.leaderboardList.innerHTML = board.entries.length ? board.entries.map((entry) => {
    const st = entry.component_states || {};
    const dq = entry.data_quality || { confidence: "ok", issues: [] };
    const flag = dq.confidence !== "ok"
      ? `<span class="dq-flag" title="${escapeHtml(dq.issues.map((i) => i.reason).join(" "))}">data incomplete</span>`
      : "";
    return `
    <article class="data-row ${entry.rank <= 3 ? "alert" : ""}" style="${entry.rank <= 3 ? "border-left-color: var(--green);" : ""}">
      <div><strong>${entry.badge ? `${medals[entry.badge]} ` : `${entry.rank}. `}${escapeHtml(operatorName(entry.operator_id))}</strong><small>${escapeHtml(amoebaName(entry.amoeba_id))}${entry.vehicle_plate ? ` · ${escapeHtml(entry.vehicle_plate)}` : ""} · ${entry.days_worked} day${entry.days_worked === 1 ? "" : "s"} worked</small></div>
      <div><span class="row-label">Score</span><strong>${entry.performance_score}</strong> ${flag}<small>acceptance ${comp(entry.components.acceptance_score, st.acceptance)} · online ${comp(entry.components.time_online_score, st.time_online)} (${(Number(entry.hours_online) / Math.max(1, entry.days_worked)).toFixed(1)}h/day vs ${Number(board.expected_hours_per_operator || 10)}h expected) · cash ${comp(entry.components.cash_receipt_score, st.cash_receipt)}</small></div>
      <div><span class="row-label">Net Earnings</span><strong>${money(entry.net_earnings_ngn)}</strong><small>${entry.trips_completed} trips · ${entry.hours_online}h online</small></div>
      <div><span class="row-label">Cash</span><strong>${money(entry.remitted_ngn)}</strong><small>${Number(entry.cash_shortfall_ngn) > 0 ? `${money(entry.cash_shortfall_ngn)} short` : "No shortfall"}</small></div>
      <div></div>
    </article>`;
  }).join("") : '<div class="empty">No operators had activity in the selected period.</div>';
}

// Fleet-wide data-quality consolidation: how much of the board to trust, and
// the two actionable buckets — pipeline gaps (chase the feed) and unconfirmed
// on-demand (supervisor confirms delivery-only or enters the figures).
function renderDataQuality() {
  const summary = state.leaderboard?.data_quality_summary;
  if (!el.dataQualityPanel) return;
  if (!summary || !summary.total_operators) { el.dataQualityPanel.innerHTML = ""; return; }
  const complete = summary.completeness_pct >= 100;
  const bucket = (rows, title, hint) => rows.length ? `
    <div class="dq-bucket">
      <h4>${escapeHtml(title)} <span class="dq-count">${rows.length}</span></h4>
      <p class="dq-hint">${escapeHtml(hint)}</p>
      <ul>${rows.map((row) => `<li><strong>${escapeHtml(operatorName(row.operator_id))}</strong> <span class="subtle">${escapeHtml(amoebaName(row.amoeba_id))}</span> — ${escapeHtml(row.issues.map((i) => i.reason).join(" "))}</li>`).join("")}</ul>
    </div>` : "";
  el.dataQualityPanel.innerHTML = `
    <div class="dq-head ${complete ? "ok" : "warn"}">
      <strong>Leaderboard ${summary.completeness_pct}% complete</strong>
      <span class="subtle">${summary.complete_operators} of ${summary.total_operators} operators scored on full data${complete ? "" : ` · ${summary.total_operators - summary.complete_operators} need attention`}</span>
    </div>
    ${bucket(summary.pipeline_gaps, "Pipeline gaps", "Ride activity happened but a figure never imported — chase the feed, or have the supervisor enter it. Counts as 0 in the score until fixed.")}
    ${bucket(summary.unconfirmed_on_demand, "Unconfirmed on-demand", "No on-demand data flowed. The supervisor must confirm it was delivery-only (then it's excluded) or enter the figures. Held out of the score meanwhile.")}`;
}

function setupReportForm() {
  const form = document.getElementById("reportForm");
  form.querySelector('select[name="amoeba_id"]').innerHTML =
    `<option value="">Whole company</option>` + state.amoebas.map((amoeba) =>
      `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`).join("");
}

document.getElementById("reportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = form.querySelector("button[type=submit]");
  submitButton.disabled = true;
  submitButton.textContent = "Generating…";
  try {
    await ops("/ops/v1/daily-reports", {
      method: "POST",
      headers: { "Idempotency-Key": `mgr-report-${Date.now()}` },
      body: JSON.stringify({
        record_date: state.dateTo || state.operatingDate,
        ...(form.elements.amoeba_id.value ? { amoeba_id: form.elements.amoeba_id.value } : {})
      })
    });
    await refresh();
    el.notice.textContent = `Daily report generated for ${state.dateTo || state.operatingDate}.`;
  } catch (error) {
    showError(error);
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Generate report";
  }
});

function renderReports() {
  el.reportList.innerHTML = state.reports.length ? state.reports.map((report) => `
    <article class="data-row">
      <div><strong>${escapeHtml(String(report.record_date).slice(0, 10))}</strong><small>${escapeHtml(report.amoeba_id ? amoebaName(report.amoeba_id) : "Whole company")} · revision ${escapeHtml(report.revision)}</small></div>
      <div><span class="row-label">Operators</span><strong>${escapeHtml(report.summary?.live_operators || 0)} / ${escapeHtml(report.summary?.active_operators || 0)} live</strong></div>
      <div><span class="row-label">Net Earnings</span><strong>${money(report.summary?.net_earnings_total_ngn ?? report.summary?.revenue_total_ngn)}</strong><small>Cars ${money(report.summary?.car_net_earnings_ngn ?? report.summary?.car_revenue_ngn)} · Bikes ${money(report.summary?.motorbike_net_earnings_ngn ?? report.summary?.motorbike_revenue_ngn)}</small></div>
      <div><span class="row-label">Gross / GMV</span><strong>${money(report.summary?.gross_revenue_total_ngn ?? report.summary?.revenue_total_ngn)}</strong><small>ride price before commission</small></div>
      <div><span class="pill">${escapeHtml(report.status)}</span></div><div></div>
    </article>`).join("") : '<div class="empty">No scoped report snapshots exist for this date.</div>';
}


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
  renderPortfolio();
  renderApprovals();
  renderEscalations();
  renderFleetMap();
  renderIntegrations();
  renderPnl();
  renderLeaderboard();
  renderReports();
  renderAttendance();
  renderBonus();
}

const MODE_LABEL = {
  on_demand_only: "On-demand only",
  scheduled_and_on_demand: "Scheduled + on-demand",
  scheduled_only: "Scheduled only",
  no_activity: "No activity"
};

// Daily top-performer awards (a tracked payable the manager can mark paid) and the
// onboarding mode-deviation flags — both informational to the manager.
function renderBonus() {
  if (el.bonusRows) {
    const awards = state.topAwards || [];
    el.bonusRows.innerHTML = awards.length
      ? awards.map((a) => `
        <tr>
          <td>${escapeHtml(a.record_date)}</td>
          <td>${escapeHtml(amoebaName(a.amoeba_id))}</td>
          <td>${escapeHtml(personName(a.person_id))}</td>
          <td>${money(a.net_revenue_ngn)}</td>
          <td>${money(a.amount_ngn)}</td>
          <td><span class="pill ${a.status === "paid" ? "" : "pending"}">${escapeHtml(label(a.status))}</span></td>
          <td>${a.status === "awarded" ? `<button type="button" class="secondary" data-pay-award="${escapeHtml(a.award_id)}">Mark paid</button>` : ""}</td>
        </tr>`).join("")
      : `<tr><td colspan="7" class="subtle">No amoeba cleared the bonus floor in this range.</td></tr>`;
    if (el.bonusPayable) el.bonusPayable.textContent = awards.length ? `· ${money(state.bonusPayable)} payable` : "";
    if (el.bonusSummary) el.bonusSummary.textContent = awards.length ? `${awards.length} award${awards.length === 1 ? "" : "s"}` : "";
  }
  if (el.deviationRows) {
    const rows = state.deviations || [];
    el.deviationRows.innerHTML = rows.length
      ? rows.map((d) => `
        <tr>
          <td>${escapeHtml(amoebaName(d.amoeba_id))}</td>
          <td>${escapeHtml(personName(d.person_id))}</td>
          <td>Day ${escapeHtml(d.day_n)}</td>
          <td>${escapeHtml(MODE_LABEL[d.expected_mode] || label(d.expected_mode))}</td>
          <td>${escapeHtml(MODE_LABEL[d.actual_mode] || label(d.actual_mode))}</td>
          <td class="subtle">${escapeHtml(d.note)}</td>
        </tr>`).join("")
      : `<tr><td colspan="6" class="subtle">No onboarding riders are off their expected mode today.</td></tr>`;
  }
}

// Attendance register from check-ins over the selected range. Present = checked
// in that day; absent = no check-in on a past/today date (future days skipped).
function attendanceDates(from, to) {
  const out = [];
  if (!from || !to) return out;
  const cursor = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`);
  let guard = 0;
  while (cursor <= end && guard++ < 400) { out.push(cursor.toISOString().slice(0, 10)); cursor.setUTCDate(cursor.getUTCDate() + 1); }
  return out;
}
const ATT_MARK = { present: "✓", pending: "•", rejected: "✕", offsite: "!", absent: "–", future: "·" };
function renderAttendance() {
  if (!el.attendanceRows) return;
  const dates = attendanceDates(state.dateFrom, state.dateTo);
  const todayStr = lagosToday();
  const byKey = new Map();
  (state.checkins || []).forEach((item) => byKey.set(`${item.operator_id}|${String(item.check_in_date).slice(0, 10)}`, item));
  const operators = (state.operators || [])
    .filter((operator) => operator.operator_status === "active")
    .sort((a, b) => personName(a.person_id).localeCompare(personName(b.person_id)));
  let totalPresent = 0, totalAbsent = 0;
  const rows = operators.map((operator) => {
    const cells = dates.map((date) => {
      const checkin = byKey.get(`${operator.operator_id}|${date}`);
      let status;
      if (!checkin) status = date <= todayStr ? "absent" : "future";
      else if (checkin.status === "rejected") status = "rejected";
      else if (checkin.status === "pending") status = "pending";
      else status = checkin.geofence_ok === false ? "offsite" : "present";
      return { date, status };
    });
    const present = cells.filter((cell) => ["present", "pending", "offsite"].includes(cell.status)).length;
    const absent = cells.filter((cell) => cell.status === "absent").length;
    totalPresent += present; totalAbsent += absent;
    return `<tr>
      <td>${escapeHtml(personName(operator.person_id))}</td>
      <td>${escapeHtml(amoebaName(operator.amoeba_id))}</td>
      <td><strong>${present}</strong></td>
      <td>${absent ? `<strong class="att-absent">${absent}</strong>` : "0"}</td>
      <td><span class="att-strip">${cells.map((cell) => `<span class="att-dot ${cell.status}" title="${escapeHtml(`${cell.date}: ${cell.status}`)}">${ATT_MARK[cell.status]}</span>`).join("")}</span></td>
    </tr>`;
  });
  el.attendanceRows.innerHTML = rows.length ? rows.join("") : `<tr><td colspan="5" class="empty">No active operators in scope.</td></tr>`;
  if (el.attendanceSummary) {
    let bit = `${operators.length} operators · ${dates.length} day${dates.length === 1 ? "" : "s"} · ${totalPresent} present · ${totalAbsent} absent`;
    const sum = state.attendanceSummary;
    if (sum && sum.supervisors && sum.supervisors.length) {
      const flagged = sum.supervisors.filter((s) => s.over_soft_cap);
      const names = flagged.map((s) => personName(s.supervisor_person_id) || "Unassigned").join(", ");
      const cap = sum.soft_cap !== null && sum.soft_cap !== undefined ? Math.round(sum.soft_cap * 100) : null;
      // Scope-wide on-time %: weight each supervisor roll-up by its check-ins.
      const tot = sum.supervisors.reduce((a, s) => a + s.total, 0);
      const onT = sum.supervisors.reduce((a, s) => a + (s.on_time_pct || 0) / 100 * s.total, 0);
      if (tot > 0) bit += ` · on-time ${Math.round(onT / tot * 1000) / 10}%`;
      bit += flagged.length
        ? ` · ⚠ ${flagged.length} supervisor${flagged.length === 1 ? "" : "s"} over excuse cap${cap !== null ? ` (${cap}%)` : ""}: ${names}`
        : (cap !== null ? ` · no supervisor over the ${cap}% excuse cap` : "");
    }
    el.attendanceSummary.textContent = bit;
  }
}

async function loadPnlAndLeaderboard() {
  const start = state.dateFrom || state.operatingDate;
  const end = state.dateTo || state.operatingDate;
  el.pnlRangeLabel.textContent = start === end ? `Period: ${end}` : `Period: ${start} → ${end}`;
  const [pnl, expenses, leaderboard, mileage] = await Promise.all([
    ops(`/ops/v1/pnl?period_start=${start}&period_end=${end}`),
    ops(`/ops/v1/expenses?period_start=${start}&period_end=${end}`),
    ops(`/ops/v1/leaderboard?period_start=${start}&period_end=${end}&sort=${state.leaderboardSort}`),
    ops(`/ops/v1/mileage-reconciliations?date_from=${start}&date_to=${end}`).catch(() => ({ data: [] }))
  ]);
  state.pnl = pnl;
  state.expenses = expenses.data;
  state.leaderboard = leaderboard;
  // Fleet fuel/charge: the mileage-derived estimate (fuel_cost_ngn — tracker
  // distance preferred, platform fallback, priced at the policy rate), with the
  // actual dispensed spend kept alongside for the real ₦/km signal.
  const fuelCost = mileage.data.reduce((sum, row) => sum + Number(row.fuel_cost_ngn || 0), 0);
  const fuelActual = mileage.data.reduce((sum, row) => sum + Number(row.actual_fuel_cost_ngn || 0), 0);
  const fuelKm = mileage.data.reduce((sum, row) => sum + Number(row.tracker_distance_km ?? row.official_distance_km ?? 0), 0);
  state.fleetFuel = { cost: Math.round(fuelCost), actual: Math.round(fuelActual), km: Math.round(fuelKm) };
}

// allowClamp (first load only): snap an empty date range to the most recent day
// that has data, so the manager isn't greeted by a blank board. An explicit date
// pick is always honoured (shown empty if empty).
async function refresh({ allowClamp = false } = {}) {
  connection("", "Connecting");
  el.notice.classList.remove("error");
  el.notice.textContent = "Loading scoped Manager data...";
  const [people, amoebas, operators, allPerformance, me, pipeline] = await Promise.all([
    foundation("/identity/v1/people"), foundation("/amoeba/v1/amoebas"), ops("/ops/v1/operators"), ops("/ops/v1/daily-performance"),
    foundation("/identity/v1/me").catch(() => ({})),
    ops("/ops/v1/contract-approvals").catch(() => ({ data: [] }))
  ]);
  const meRoles = Array.isArray(me?.roles) ? me.roles : [];
  const meAssignments = Array.isArray(me?.role_assignments) ? me.role_assignments : [];
  state.canApprove = meRoles.includes("owner") || meRoles.includes("admin")
    || meAssignments.some((a) => a.role === "operator:approve" && a.status === "active");
  state.approvals = pipeline.data || [];
  const dates = [...new Set(allPerformance.data.map((item) => String(item.record_date).slice(0, 10)))].sort().reverse();
  let dateFrom = el.dateFrom.value || el.dateTo.value || lagosToday();
  let dateTo = el.dateTo.value || dateFrom;
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom];
  const rangeHasData = dates.some((date) => date >= dateFrom && date <= dateTo);
  if (allowClamp && !rangeHasData && dates.length) {
    dateFrom = dates[0];
    dateTo = dates[0];
  }
  el.dateFrom.value = dateFrom;
  el.dateTo.value = dateTo;
  state.dateFrom = dateFrom;
  state.dateTo = dateTo;
  state.operatingDate = dateTo;
  const expenseDate = el.expenseForm.querySelector('input[name="expense_date"]');
  if (!expenseDate.value) expenseDate.value = lagosToday();
  Object.assign(state, { people: people.data, amoebas: amoebas.data, operators: operators.data });
  setupReportForm();
  el.expenseForm.querySelector('select[name="amoeba_id"]').innerHTML =
    state.amoebas.map((amoeba) => `<option value="${escapeHtml(amoeba.amoeba_id)}">${escapeHtml(amoeba.name)}</option>`).join("");

  const range = `date_from=${dateFrom}&date_to=${dateTo}`;
  const [board, alerts, reports, escalations, vehiclePositions, controlActions, integrationStatus, deliveryBatches, deliveryExceptions, checkins, awardsRes, deviationsRes, attendanceSummaryRes, accidents, sos] = await Promise.all([
    ops(`/ops/v1/team-board?${range}`), ops(`/ops/v1/alerts?${range}`),
    ops(`/ops/v1/daily-reports?${range}`), ops("/ops/v1/escalations"),
    ops("/ops/v1/vehicle-positions").catch(() => ({ positions: [], no_feed: [] })),
    ops("/ops/v1/vehicle-control-actions").catch(() => ({ data: [] })),
    ops("/ops/v1/integration-status").catch(() => ({ integrations: [] })),
    ops(`/ops/v1/delivery-batches?${range}`).catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-exceptions?status=open").catch(() => ({ data: [] })),
    ops(`/ops/v1/checkins?${range}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/top-performer/awards?${range}`).catch(() => ({ data: [], total_payable_ngn: 0 })),
    ops(`/ops/v1/onboarding/mode-deviations?record_date=${dateTo}`).catch(() => ({ data: [] })),
    ops(`/ops/v1/attendance-summary?${range}`).catch(() => null),
    ops("/ops/v1/accidents"),
    ops("/ops/v1/sos")
  ]);
  Object.assign(state, {
    board: board.data, alerts: alerts.data, reports: reports.data, escalations,
    deliveryBatches: deliveryBatches.data, deliveryExceptions: deliveryExceptions.data,
    vehiclePositions, controlActions: controlActions.data,
    checkins: checkins.data || [],
    integrationStatus: integrationStatus.integrations || [],
    topAwards: awardsRes.data || [], bonusPayable: Number(awardsRes.total_payable_ngn || 0),
    deviations: deviationsRes.data || [],
    attendanceSummary: attendanceSummaryRes,
    accidents: accidents.data, sos: sos.data
  });
  await loadPnlAndLeaderboard();
  render();
  connection("connected", "Scoped APIs connected");
  el.notice.textContent = "Manager view is limited to active role assignments.";
}

let pendingAction = null;
document.addEventListener("click", (event) => {
  const openTeam = event.target.closest("[data-open-team]");
  if (openTeam) {
    openTeamDialog(openTeam.dataset.openTeam);
    return;
  }
  if (event.target.closest("[data-close-team]")) {
    el.teamDialog?.close();
    return;
  }
  const evidenceButton = event.target.closest("[data-open-evidence]");
  if (evidenceButton) {
    openEvidence(evidenceButton.dataset.openEvidence);
    return;
  }
  const payButton = event.target.closest("[data-pay-award]");
  if (payButton) {
    const awardId = payButton.dataset.payAward;
    payButton.disabled = true;
    ops(`/ops/v1/top-performer/awards/${awardId}/pay`, { method: "POST", headers: { "Idempotency-Key": key("manager-pay-award") } })
      .then(() => refresh())
      .catch((error) => { payButton.disabled = false; showError(error); });
    return;
  }
  const alertButton = event.target.closest("[data-alert-action]");
  if (alertButton) {
    const alert = state.escalations?.escalated_alerts.find((item) => item.alert_id === alertButton.dataset.alertId)
      || state.alerts.find((item) => item.alert_id === alertButton.dataset.alertId);
    pendingAction = { kind: "alert", type: alertButton.dataset.alertAction, id: alert.alert_id };
    el.dialogTitle.textContent = pendingAction.type === "acknowledge" ? "Acknowledge escalation" : "Resolve escalation";
    el.dialogContext.textContent = `${label(alert.alert_type)} · ${personName(alert.person_id)}`;
    el.dialogNotes.value = "";
    el.actionDialog.showModal();
    return;
  }
  const incidentButton = event.target.closest("[data-incident-action]");
  if (incidentButton) {
    const incident = state.escalations?.open_incidents.find((item) => item.incident_id === incidentButton.dataset.incidentId);
    pendingAction = { kind: "incident", type: incidentButton.dataset.incidentAction, id: incident.incident_id };
    el.dialogTitle.textContent = pendingAction.type === "acknowledge" ? "Acknowledge incident" : "Resolve incident";
    el.dialogContext.textContent = `${label(incident.incident_type)} · ${personName(incident.person_id)}`;
    el.dialogNotes.value = "";
    el.actionDialog.showModal();
  }
});

el.actionDialog.addEventListener("close", async () => {
  if (el.actionDialog.returnValue !== "default" || !pendingAction) return;
  try {
    const notes = el.dialogNotes.value.trim();
    const path = pendingAction.kind === "alert"
      ? `/ops/v1/alerts/${pendingAction.id}/${pendingAction.type}`
      : `/ops/v1/incidents/${pendingAction.id}/${pendingAction.type}`;
    const payload = pendingAction.type === "resolve"
      ? { resolution_notes: notes || "Resolved by Manager." }
      : { note: notes };
    await ops(path, { method: "POST", headers: { "Idempotency-Key": key(`manager-${pendingAction.kind}-${pendingAction.type}`) }, body: JSON.stringify(payload) });
    await refresh();
  } catch (error) {
    showError(error);
  }
  pendingAction = null;
});

el.expenseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(el.expenseForm).entries());
  try {
    await ops("/ops/v1/expenses", {
      method: "POST",
      headers: { "Idempotency-Key": key("manager-expense") },
      body: JSON.stringify({
        expense_date: data.expense_date,
        allocation: data.allocation,
        amoeba_id: data.allocation === "central" ? null : data.amoeba_id,
        category: data.category,
        amount_ngn: Number(data.amount_ngn),
        description: data.description || null,
        evidence_reference: data.evidence_reference || null
      })
    });
    el.expenseForm.querySelector('input[name="amount_ngn"]').value = "";
    el.expenseForm.querySelector('input[name="description"]').value = "";
    await loadPnlAndLeaderboard();
    render();
    el.notice.textContent = "Expense saved and P&L recalculated.";
  } catch (error) {
    showError(error);
  }
});

document.getElementById("leaderboardSort").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-sort]");
  if (!button) return;
  state.leaderboardSort = button.dataset.sort;
  document.querySelectorAll("#leaderboardSort button").forEach((item) => item.classList.toggle("active", item === button));
  try {
    await loadPnlAndLeaderboard();
    renderLeaderboard();
  } catch (error) {
    showError(error);
  }
});

// Sticky date-range bar (manager console only): presets + custom range.
// el.dateFrom / el.dateTo remain the single source of truth read by refresh().
const rangeBar = document.getElementById("rangeBar");
const rangeCustom = document.getElementById("rangeCustom");
const rangeLabelEl = document.getElementById("rangeLabel");
const isoAddDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monthStartIso = (iso) => `${iso.slice(0, 8)}01`;

function updateRangeLabel() {
  if (!rangeLabelEl) return;
  const fmt = (iso) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "—";
  const from = el.dateFrom.value, to = el.dateTo.value;
  rangeLabelEl.textContent = from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
}

function highlightPreset(name) {
  rangeBar?.querySelectorAll(".range-presets button").forEach((b) => b.classList.toggle("active", b.dataset.range === name));
  if (rangeCustom) rangeCustom.hidden = name !== "custom";
}

// Which preset (if any) the current From/To matches — used after a load that may snap the range.
function detectPreset() {
  const today = lagosToday(), from = el.dateFrom.value, to = el.dateTo.value;
  if (from === today && to === today) return "today";
  if (from === isoAddDays(today, -6) && to === today) return "7d";
  if (from === monthStartIso(today) && to === today) return "month";
  return "custom";
}

function syncRangeUI() { highlightPreset(detectPreset()); updateRangeLabel(); }

rangeBar?.addEventListener("click", async (event) => {
  const btn = event.target.closest(".range-presets button");
  if (!btn) return;
  const name = btn.dataset.range;
  if (name === "custom") { highlightPreset("custom"); return; }
  const today = lagosToday();
  if (name === "today") { el.dateFrom.value = today; el.dateTo.value = today; }
  else if (name === "7d") { el.dateFrom.value = isoAddDays(today, -6); el.dateTo.value = today; }
  else if (name === "month") { el.dateFrom.value = monthStartIso(today); el.dateTo.value = today; }
  highlightPreset(name);
  try { await refresh(); updateRangeLabel(); } catch (error) { showError(error); }
});

const rangeChanged = async () => {
  highlightPreset("custom");
  try { await refresh(); updateRangeLabel(); } catch (error) { showError(error); }
};
el.dateFrom.addEventListener("change", rangeChanged);
el.dateTo.addEventListener("change", rangeChanged);

document.getElementById("loadPnlRemoved")?.addEventListener("click", async () => {
  try {
    await loadPnlAndLeaderboard();
    render();
    el.notice.textContent = "P&L recalculated for the selected period.";
  } catch (error) {
    showError(error);
  }
});

document.getElementById("exportPnlCsv").addEventListener("click", () => {
  if (!state.pnl) return;
  downloadCsv(`fleximotion-pnl-${state.pnl.period_start}-to-${state.pnl.period_end}.csv`, [
    ["amoeba", "active_operators", "trips_completed", "hours_online", "net_earnings_ngn", "direct_expenses_ngn",
      "maintenance_costs_ngn", "incident_costs_ngn", "central_allocation_ngn", "transfer_credits_ngn", "transfer_charges_ngn",
      "rider_pay_ngn", "driver_pay_ngn", "daily_bonuses_ngn", "daily_overhead_ngn", "admin_staff_ngn",
      "gross_pnl_ngn", "hourly_pnl_ngn", "target_attainment_pct", "costs_not_entered", "months_without_pay"],
    ...state.pnl.amoebas.map((row) => [
      amoebaName(row.amoeba_id), row.active_operators, row.trips_completed, row.hours_online,
      row.net_earnings_ngn, row.direct_expenses_ngn, row.maintenance_costs_ngn, row.incident_costs_ngn ?? 0, row.central_allocation_ngn,
      row.transfer_price_credits_ngn, row.transfer_price_charges_ngn,
      row.rider_pay_ngn, row.driver_pay_ngn, row.daily_bonuses_ngn, row.daily_overhead_ngn, row.admin_staff_ngn, row.gross_pnl_ngn,
      row.hourly_pnl_ngn ?? "", row.target_attainment_pct ?? "",
      state.pnl.missing_costs.map((item) => item.label).join("; "), state.pnl.monthly_pay.left_out_months.join("; ")
    ])
  ]);
});

document.getElementById("exportLeaderboardCsv").addEventListener("click", () => {
  if (!state.leaderboard) return;
  downloadCsv(`fleximotion-leaderboard-${state.leaderboard.period_start}-to-${state.leaderboard.period_end}.csv`, [
    ["rank", "operator", "amoeba", "vehicle_plate", "days_worked", "performance_score", "data_confidence",
      "data_issues", "acceptance_score", "time_online_score", "cash_receipt_score", "revenue_score", "net_earnings_ngn",
      "trips_completed", "hours_online", "remitted_ngn", "cash_shortfall_ngn"],
    ...state.leaderboard.entries.map((entry) => [
      entry.rank, operatorName(entry.operator_id), amoebaName(entry.amoeba_id), entry.vehicle_plate || "",
      entry.days_worked, entry.performance_score, entry.data_quality?.confidence ?? "ok",
      (entry.data_quality?.issues || []).map((i) => i.component).join("; "),
      entry.components.acceptance_score, entry.components.time_online_score,
      entry.components.cash_receipt_score, entry.components.revenue_score ?? "", entry.net_earnings_ngn,
      entry.trips_completed, entry.hours_online, entry.remitted_ngn, entry.cash_shortfall_ngn
    ])
  ]);
});

document.getElementById("refreshButton").addEventListener("click", () => refresh().then(updateRangeLabel).catch(showError));
function showError(error) { unlockSubmitButtons(); connection("error", "API error"); el.notice.textContent = error.message; el.notice.classList.add("error"); }
refresh({ allowClamp: true }).then(syncRangeUI).catch(showError);
