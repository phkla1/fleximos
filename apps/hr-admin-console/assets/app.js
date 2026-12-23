const KNOWN_ROLES = ["owner", "admin", "manager", "finance", "supervisor", "operator"];

const state = {
  people: [], users: [], roleAssignments: [], amoebas: [], sites: [], serviceAccounts: [], hospitals: [], me: {},
  contractStatuses: [], guarantors: new Map(), operators: []
};
// Only an owner may assign/remove the owner role (enforced server-side too); the
// UI hides the Owner affordance from everyone else so there's no false option.
const isOwner = () => (state.me?.roles || []).includes("owner");
// Client-side view state for the HMO facilities directory.
const hospitalView = { q: "", type: "", showInactive: false };
// Which row (by id) is currently in edit mode, per section.
const editing = { people: null, users: null, access: null, amoebas: null, sites: null };
const expandedAmoebas = new Set();
// Staged, unsaved edits for the row being edited (roles for users).
let roleDraft = null;
// Search + status filters per section.
const filters = {
  people: { q: "", status: "" }, users: { q: "", status: "" }, access: { q: "", status: "" },
  amoebas: { q: "", status: "" }, sites: { q: "", status: "" }
};

const els = Object.fromEntries([
  "apiBase", "apiToken", "notice", "connDot", "connText",
  "peopleCount", "usersCount", "roleAssignmentsCount", "amoebasCount", "sitesCount", "serviceAccountsCount",
  "peopleRows", "userRows", "roleAssignmentRows", "amoebaRows", "siteRows", "serviceAccountRows",
  "personForm", "userForm", "roleAssignmentForm", "amoebaForm", "siteForm", "serviceAccountForm",
  "confirmDialog", "confirmTitle", "confirmBody", "confirmButton",
  "pinDialog", "pinDialogTitle", "pinValue", "pinCopyButton",
  "flexiPointsConfigForm", "flexiPointsConfigSummary", "flexiPointsConn",
  "accidentKpiForm", "accidentKpiSummary", "accidentKpiConn",
  "attendancePolicyForm", "attendancePolicySummary", "attendanceConn", "attendancePolicyEditBtn",
  "attendanceFrom", "attendanceTo", "attendanceReportBtn", "attendanceSupervisorRows", "attendanceReportRows",
  "hospitalConn", "hospitalImportFile", "hospitalImportResult", "hospitalImportReport",
  "hospitalSearch", "hospitalTypeFilter", "hospitalInactiveToggle", "hospitalCount", "hospitalRows",
  "hospitalGeocodeBtn",
  "templatesConn", "templateForm", "templateRows",
  "trainingConn", "trainingForm", "trainingRows", "trainingFormPreview",
  "trainingPreviewWrap", "trainingPreviewTitle", "trainingPreviewClose", "trainingPreviewFrame",
  "trainingReportConn", "trainingReportRows",
  "guarantorFileInput", "operatorClassField", "operatorClassHint"
].map((id) => [id, document.querySelector(`#${id}`)]));

const params = new URLSearchParams(window.location.search);
els.apiBase.value = params.get("apiBase") || window.flexiServiceBase("foundation", 4010);
els.apiToken.value = window.flexiServiceToken();

const apiBase = () => els.apiBase.value.replace(/\/$/, "");
// The Flexi Points programme config lives in the Ops API (it scores operations
// revenue), so this console reaches a second base for that one panel. The same
// bearer token authorises both services.
const opsApiBase = () => (params.get("opsApiBase") || window.flexiServiceBase("ops", 4030)).replace(/\/$/, "");
const token = () => els.apiToken.value;
const escapeHtml = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const idempotencyKey = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const cleanOptional = (value) => (value === "" ? null : value);
// Normalise a pasted coordinate to ~6 decimal places (≈0.11 m) — plenty, and
// keeps a 16-digit Google Maps paste tidy. Blank stays blank.
const round6 = (value) => (value == null || value === "" ? value : Math.round(Number(value) * 1e6) / 1e6);

function setNotice(message, isError = false) {
  els.notice.textContent = message;
  els.notice.classList.toggle("error", isError);
}
function setConnection(ok, text) {
  els.connDot.classList.toggle("ok", ok === true);
  els.connDot.classList.toggle("bad", ok === false);
  els.connText.textContent = text;
}

async function api(path, options = {}) {
  const response = await fetch(`${apiBase()}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message || body.message || `Request failed: ${response.status}`);
  return body;
}
async function opsApi(path, options = {}) {
  const response = await fetch(`${opsApiBase()}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message || body.message || `Request failed: ${response.status}`);
  return body;
}
const formData = (form) => Object.fromEntries(new FormData(form).entries());

/* ---------- lookups ---------- */
const personName = (id) => state.people.find((p) => p.person_id === id)?.display_name || id || "";
const amoebaName = (id) => state.amoebas.find((a) => a.amoeba_id === id)?.name || id || "";
const siteName = (id) => state.sites.find((s) => s.site_id === id)?.name || id || "";
// An amoeba belongs to at most one site — the set already assigned to some site.
const assignedAmoebaIdSet = () => new Set(state.sites.flatMap((s) => (s.amoeba_ids && s.amoeba_ids.length) ? s.amoeba_ids : [s.amoeba_id].filter(Boolean)));
function scopeName(a) {
  if (a.scope_type === "company") return "Whole company";
  if (a.scope_type === "amoeba") return amoebaName(a.scope_id);
  if (a.scope_type === "site") return siteName(a.scope_id);
  if (a.scope_type === "team") return `${personName(a.scope_id)}'s team`;
  return a.scope_id || "";
}
const dateTimeInput = (v) => (v ? new Date(v).toISOString().slice(0, 16) : "");
const fmtDate = (v) => (v ? new Date(v).toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

function statusPill(status) {
  const tone = { active: "ok", inactive: "muted", suspended: "bad", archived: "muted" }[status] || "muted";
  return `<span class="pill ${tone}">${escapeHtml(status)}</span>`;
}
function idChip(id) {
  return `<button type="button" class="id-chip" data-copy-id="${escapeHtml(id)}" title="Copy ${escapeHtml(id)}">⧉ ID</button>`;
}
function statusOptions(kind, current) {
  const values = { person: ["active", "inactive", "suspended"], user: ["active", "inactive", "suspended"], amoeba: ["active", "archived"], site: ["active", "inactive"] }[kind];
  return values.map((v) => `<option value="${v}" ${v === current ? "selected" : ""}>${v}</option>`).join("");
}
function optionList(items, getValue, getLabel, selected = "", emptyLabel = "") {
  const empty = emptyLabel ? `<option value="">${emptyLabel}</option>` : "";
  return empty + items.map((item) => {
    const value = getValue(item);
    return `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(getLabel(item))}</option>`;
  }).join("");
}

/* ---------- supervisor eligibility ---------- */
// People who may supervise an amoeba = those with an active user holding the
// Supervisor or Manager role. (Managers oversee amoebas too.)
function supervisorPeople() {
  const eligible = new Set();
  for (const u of state.users) {
    if (u.status && u.status !== "active") continue;
    const roles = u.roles || [];
    if (roles.includes("supervisor") || roles.includes("manager")) eligible.add(u.person_id);
  }
  return state.people.filter((p) => eligible.has(p.person_id));
}
// Options for an amoeba's Supervisor; keeps the current holder selectable even if
// they no longer qualify, so saving a row never silently drops the assignment.
function supervisorOptions(selectedId = "") {
  const eligible = supervisorPeople();
  if (selectedId && !eligible.some((p) => p.person_id === selectedId)) {
    const current = state.people.find((p) => p.person_id === selectedId);
    if (current) eligible.unshift(current);
  }
  return optionList(eligible, (p) => p.person_id, (p) => p.display_name, selectedId, "Unassigned");
}

/* ---------- create-form option population ---------- */
// Who can hold operator:approve — someone with the Manager SYSTEM role (that's what
// opens the Manager console where approvals happen), excluding owner/admin who already
// approve inherently. Server enforces the same rule.
function approverEligiblePersonIds() {
  return new Set(
    state.users
      .filter((u) => {
        const roles = u.roles || [];
        return roles.includes("manager") && !roles.includes("owner") && !roles.includes("admin");
      })
      .map((u) => u.person_id)
  );
}

// Refill a picker without losing the choice already made: silently falling back to
// the first name on the list would act on the wrong person.
function refill(control, html) {
  const chosen = control.value;
  control.innerHTML = html;
  control.value = [...control.options].some((option) => option.value === chosen && !option.disabled) ? chosen : "";
}

// The Access person picker is filtered to eligible managers when the approver permission
// is chosen, and the scope is locked to company-wide (it's a capability, not a scope).
function renderAssignmentPersonOptions() {
  const form = els.roleAssignmentForm;
  const isApprove = form.elements.role.value === "operator:approve";
  const people = isApprove
    ? state.people.filter((p) => approverEligiblePersonIds().has(p.person_id))
    : state.people;
  refill(form.elements.person_id, people.length
    ? optionList(people, (p) => p.person_id, (p) => p.display_name, "", "Choose…")
    : '<option value="">No eligible managers — grant the Manager role in Users &amp; roles first</option>');
  const scopeType = form.elements.scope_type;
  if (isApprove) { scopeType.value = "company"; scopeType.disabled = true; }
  else { scopeType.disabled = false; }
  renderAssignmentScopeOptions();
}

function renderOptions() {
  els.amoebaForm.elements.supervisor_person_id.innerHTML = supervisorOptions("");
  // A person can have only one active login, so disable (and flag) anyone who
  // already has one in the new-user picker — it's clearer than the 409 on submit.
  const loggedInPersonIds = new Set(state.users.filter((u) => u.status === "active").map((u) => u.person_id));
  refill(els.userForm.elements.person_id, `<option value="">Choose…</option>` + state.people.map((p) => {
    const taken = loggedInPersonIds.has(p.person_id);
    return `<option value="${escapeHtml(p.person_id)}"${taken ? " disabled" : ""}>${escapeHtml(p.display_name)}${taken ? " — already has a login" : ""}</option>`;
  }).join(""));
  renderAssignmentPersonOptions();
  els.siteForm.elements.amoeba_id.innerHTML = optionList(state.amoebas.filter((a) => !assignedAmoebaIdSet().has(a.amoeba_id) && a.status !== "archived"), (a) => a.amoeba_id, (a) => a.name);
  renderAssignmentScopeOptions();
}
function renderAssignmentScopeOptions() {
  const type = els.roleAssignmentForm.elements.scope_type.value;
  const control = els.roleAssignmentForm.elements.scope_id;
  if (type === "company") { control.innerHTML = '<option value="">Whole company</option>'; control.disabled = true; control.required = false; return; }
  control.disabled = false; control.required = true;
  if (type === "amoeba") refill(control, optionList(state.amoebas, (i) => i.amoeba_id, (i) => i.name, "", "Choose…"));
  else if (type === "site") refill(control, optionList(state.sites, (i) => i.site_id, (i) => `${i.name} (${amoebaName(i.amoeba_id)})`, "", "Choose…"));
  else refill(control, optionList(state.people, (i) => i.person_id, (i) => `${i.display_name}'s team`, "", "Choose…"));
}

/* ---------- filtering ---------- */
function applyFilter(section, rows, textOf) {
  const { q, status } = filters[section];
  const needle = q.trim().toLowerCase();
  return rows.filter((row) => {
    if (status && row.__status !== status) return false;
    if (needle && !textOf(row).toLowerCase().includes(needle)) return false;
    return true;
  });
}
function setCount(section, shown, total) {
  const el = document.querySelector(`[data-count="${section}"]`);
  if (el) el.textContent = shown === total ? `${total}` : `${shown} of ${total}`;
}

/* ---------- row renderers (view vs edit) ---------- */
function actionsCell(section, id, status, { archive = false } = {}) {
  const isEditing = editing[section] === id;
  if (isEditing) {
    return `<td class="actions"><button type="button" class="primary" data-save="${section}" data-id="${escapeHtml(id)}">Save</button>
      <button type="button" class="ghost" data-cancel="${section}">Cancel</button></td>`;
  }
  const dead = status === "inactive" || status === "suspended" || status === "archived";
  const verb = archive ? (dead ? "Restore" : "Archive") : (dead ? "Reactivate" : "Deactivate");
  const danger = dead ? "" : "danger-text";
  const resetPin = section === "users" && !dead
    ? `<button type="button" class="linklike" data-reset-pin data-id="${escapeHtml(id)}">Reset PIN</button>` : "";
  return `<td class="actions"><button type="button" class="ghost" data-edit="${section}" data-id="${escapeHtml(id)}">Edit</button>
    ${resetPin}
    <button type="button" class="linklike ${danger}" data-lifecycle="${section}" data-id="${escapeHtml(id)}" data-next="${dead ? "active" : (archive ? "archived" : "inactive")}">${verb}</button>
    ${idChip(id)}</td>`;
}

// A person needs a guarantor on file only if they're an operator (rider/driver).
function operatorPersonIds() {
  return new Set(state.users.filter((u) => (u.roles || []).includes("operator") || u.operator_class).map((u) => u.person_id));
}

// The Guarantor cell: "—" for non-operators; a green "On file" + View/Replace when a
// PDF is attached to the person; a red "Missing" + Upload when it isn't.
function guarantorCell(personId, isOperator) {
  if (!isOperator) return '<td><small class="subtle">—</small></td>';
  const g = state.guarantors.get(personId);
  if (g) {
    const when = g.uploaded_at ? new Date(g.uploaded_at).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "";
    return `<td><span class="pill ok">✓ On file</span>
      <a href="#" class="linklike" data-view-guarantor="${escapeHtml(g.link_id)}">View PDF</a>
      <button type="button" class="linklike" data-guarantor="${escapeHtml(personId)}">Replace</button>
      ${when ? `<small>Uploaded ${escapeHtml(when)}</small>` : ""}</td>`;
  }
  return `<td><span class="pill bad">Missing</span>
    <button type="button" class="linklike" data-guarantor="${escapeHtml(personId)}">Upload</button></td>`;
}

function renderPeople() {
  const rows = state.people.map((p) => ({ ...p, __status: p.global_status }));
  const operators = operatorPersonIds();
  let shown = applyFilter("people", rows, (p) => `${p.display_name} ${p.phone || ""} ${p.email || ""}`);
  const gFilter = document.querySelector("[data-guarantor-filter]")?.value || "";
  if (gFilter === "missing") shown = shown.filter((p) => operators.has(p.person_id) && !state.guarantors.has(p.person_id));
  else if (gFilter === "on_file") shown = shown.filter((p) => operators.has(p.person_id) && state.guarantors.has(p.person_id));
  setCount("people", shown.length, rows.length);
  const missingCount = rows.filter((p) => operators.has(p.person_id) && !state.guarantors.has(p.person_id)).length;
  const gCountEl = document.querySelector("[data-guarantor-count]");
  if (gCountEl) gCountEl.textContent = missingCount ? `${missingCount} operator${missingCount === 1 ? "" : "s"} missing a guarantor` : "All operators have a guarantor on file";
  els.peopleRows.innerHTML = shown.length ? shown.map((p) => {
    const id = p.person_id;
    if (editing.people === id) {
      return `<tr data-row="people:${escapeHtml(id)}">
        <td><input data-field="display_name" value="${escapeHtml(p.display_name)}" /></td>
        <td><input data-field="phone" value="${escapeHtml(p.phone || "")}" /></td>
        <td><input data-field="email" type="email" value="${escapeHtml(p.email || "")}" /></td>
        <td><input data-field="nin" maxlength="11" inputmode="numeric" value="${escapeHtml(p.nin || "")}" placeholder="Not set" /></td>
        <td><label style="display:block;font-size:11px;color:#6b7280">Address (required)<input data-field="residential_address" value="${escapeHtml(p.residential_address || "")}" placeholder="Street, area, city" style="display:block;width:100%" /></label>
          <label style="display:block;font-size:11px;color:#6b7280;margin-top:6px">Licence (drivers)<input data-field="drivers_licence_no" value="${escapeHtml(p.drivers_licence_no || "")}" placeholder="Optional" style="display:block;width:100%" /></label></td>
        <td><select data-field="status">${statusOptions("person", p.global_status)}</select></td>
        ${guarantorCell(id, operators.has(id))}
        ${actionsCell("people", id, p.global_status)}</tr>`;
    }
    return `<tr data-row="people:${escapeHtml(id)}">
      <td><strong>${escapeHtml(p.display_name)}</strong>${p.legal_name && p.legal_name !== p.display_name ? `<small>${escapeHtml(p.legal_name)}</small>` : ""}</td>
      <td>${escapeHtml(p.phone || "—")}</td>
      <td>${escapeHtml(p.email || "—")}</td>
      <td>${escapeHtml(p.nin || "—")}</td>
      <td>${p.residential_address ? escapeHtml(p.residential_address) : '<small style="color:#b4432b">No address</small>'}${p.drivers_licence_no ? `<small>Licence: ${escapeHtml(p.drivers_licence_no)}</small>` : ""}</td>
      <td>${statusPill(p.global_status)}</td>
      ${guarantorCell(id, operators.has(id))}
      ${actionsCell("people", id, p.global_status)}</tr>`;
  }).join("") : `<tr><td colspan="8" class="empty">No people match this view.</td></tr>`;
}

function renderUsers() {
  const rows = state.users.map((u) => ({ ...u, __status: u.status }));
  const shown = applyFilter("users", rows, (u) => `${personName(u.person_id)} ${(u.roles || []).join(" ")}`);
  setCount("users", shown.length, rows.length);
  els.userRows.innerHTML = shown.length ? shown.map((u) => {
    const id = u.user_id;
    if (editing.users === id) {
      const roles = roleDraft || u.roles || [];
      const remaining = KNOWN_ROLES.filter((r) => !roles.includes(r) && (r !== "owner" || isOwner()));
      return `<tr data-row="users:${escapeHtml(id)}">
        <td><strong>${escapeHtml(personName(u.person_id))}</strong>${idChip(id)}</td>
        <td><div class="role-chip-list">
          ${roles.map((r) => { const removable = r !== "owner" || isOwner(); return `<span class="role-chip">${escapeHtml(r)}${removable ? `<button type="button" data-remove-role="${escapeHtml(r)}" aria-label="Remove ${escapeHtml(r)}">×</button>` : ""}</span>`; }).join("") || '<span class="role-chip empty-chip">no roles</span>'}
          </div>${remaining.length ? `<div class="role-add-row"><select data-role-pick>${remaining.map((r) => `<option value="${r}">${r}</option>`).join("")}</select><button type="button" class="ghost" data-add-role>Add</button></div>` : ""}</td>
        <td><select data-field="status">${statusOptions("user", u.status)}</select></td>
        <td>${contractStatusLabel(u)}</td>
        ${actionsCell("users", id, u.status)}</tr>`;
    }
    return `<tr data-row="users:${escapeHtml(id)}">
      <td><strong>${escapeHtml(personName(u.person_id))}</strong></td>
      <td>${(u.roles || []).map((r) => `<span class="role-chip static">${escapeHtml(r)}</span>`).join(" ") || "<small>no roles</small>"}</td>
      <td>${statusPill(u.status)}</td>
      <td>${contractStatusLabel(u)}</td>
      ${actionsCell("users", id, u.status)}</tr>`;
  }).join("") : `<tr><td colspan="5" class="empty">No users match this view.</td></tr>`;
}

// Contract status shown inline on the Users list for operator-users (person+user anchored).
function contractStatusLabel(u) {
  const isOperator = (u.roles || []).includes("operator");
  if (!isOperator && !u.operator_class) return "—";
  const row = (state.contractStatuses || []).find((c) => c.person_id === u.person_id);
  if (!row) return u.operator_class ? '<span class="role-chip pending">Awaiting acceptance</span>' : "—";
  const map = {
    awaiting_approval: '<span class="role-chip pending">Awaiting approval</span>',
    accepted: '<span class="role-chip ok">Active</span>',
    rejected: '<span class="role-chip danger-text">Rejected</span>'
  };
  return map[row.status] || escapeHtml(row.status);
}

function renderAccess() {
  const rows = state.roleAssignments.map((a) => ({ ...a, __status: a.status }));
  const shown = applyFilter("access", rows, (a) => `${a.display_name || personName(a.person_id)} ${a.role} ${scopeName(a)}`);
  setCount("access", shown.length, rows.length);
  els.roleAssignmentRows.innerHTML = shown.length ? shown.map((a) => {
    const id = a.role_assignment_id;
    if (editing.access === id) {
      return `<tr data-row="access:${escapeHtml(id)}">
        <td>${escapeHtml(a.display_name || personName(a.person_id))}</td>
        <td>${escapeHtml(a.role)}</td>
        <td>${escapeHtml(scopeName(a))}</td>
        <td>${fmtDate(a.valid_from)}</td>
        <td><input data-field="valid_to" type="datetime-local" value="${escapeHtml(dateTimeInput(a.valid_to))}" /></td>
        <td><select data-field="status"><option value="active" ${a.status === "active" ? "selected" : ""}>active</option><option value="inactive" ${a.status === "inactive" ? "selected" : ""}>inactive</option></select></td>
        ${actionsCell("access", id, a.status)}</tr>`;
    }
    return `<tr data-row="access:${escapeHtml(id)}">
      <td><strong>${escapeHtml(a.display_name || personName(a.person_id))}</strong></td>
      <td>${escapeHtml(a.role)}</td>
      <td>${escapeHtml(scopeName(a))}</td>
      <td>${fmtDate(a.valid_from)}</td>
      <td>${a.valid_to ? fmtDate(a.valid_to) : "—"}</td>
      <td>${statusPill(a.status)}</td>
      ${actionsCell("access", id, a.status)}</tr>`;
  }).join("") : `<tr><td colspan="7" class="empty">No access grants match this view.</td></tr>`;
}

// The site an amoeba is based at (M:N based-at links; many amoebas can share a
// site, an amoeba is based at exactly one). Falls back to the legacy single
// amoeba_id if the join isn't attached.
function siteForAmoeba(amoebaId) {
  return state.sites.find((s) => {
    const based = (s.amoeba_ids && s.amoeba_ids.length) ? s.amoeba_ids : [s.amoeba_id].filter(Boolean);
    return based.includes(amoebaId);
  }) || null;
}

// The "Based at <site>" cell plus a compact move control: pick another active
// site and Move. No "primary" concept — a move just rebases the amoeba.
function basedAtCell(amoebaId) {
  const current = siteForAmoeba(amoebaId);
  const others = state.sites.filter((s) => s.status !== "archived" && s.site_id !== (current && current.site_id));
  const label = current ? `<strong>${escapeHtml(current.name)}</strong>` : `<span class="muted">not based anywhere</span>`;
  const mover = others.length
    ? `<div class="amoeba-move-row"><select data-move-pick="${escapeHtml(amoebaId)}"><option value="">move to…</option>${optionList(others, (s) => s.site_id, (s) => s.name)}</select><button type="button" class="ghost tiny" data-move-amoeba="${escapeHtml(amoebaId)}">Move</button></div>`
    : "";
  return `<td class="amoeba-based-at">${label}${mover}</td>`;
}

// Operators belonging to an amoeba (ops-api data), active ones first, then by status.
function amoebaMembers(amoebaId) {
  const rank = { active: 0, pending_activation: 1, inactive: 2, suspended: 3, archived: 4 };
  return state.operators
    .filter((o) => o.amoeba_id === amoebaId)
    .sort((a, b) => (rank[a.operator_status] ?? 9) - (rank[b.operator_status] ?? 9) || personName(a.person_id).localeCompare(personName(b.person_id)));
}

function renderAmoebas() {
  const rows = state.amoebas.map((a) => ({ ...a, __status: a.status }));
  const shown = applyFilter("amoebas", rows, (a) => `${a.name} ${a.classification}`);
  setCount("amoebas", shown.length, rows.length);
  els.amoebaRows.innerHTML = shown.length ? shown.map((a) => {
    const id = a.amoeba_id;
    if (editing.amoebas === id) {
      return `<tr data-row="amoebas:${escapeHtml(id)}">
        <td><input data-field="name" value="${escapeHtml(a.name)}" /></td>
        <td><select data-field="classification">${["operating", "shared_services", "investment"].map((v) => `<option value="${v}" ${v === a.classification ? "selected" : ""}>${v}</option>`).join("")}</select></td>
        <td><select data-field="supervisor_person_id">${supervisorOptions(a.supervisor_person_id || "")}</select></td>
        <td class="muted">—</td>
        <td class="muted">—</td>
        <td><select data-field="status">${statusOptions("amoeba", a.status)}</select></td>
        ${actionsCell("amoebas", id, a.status, { archive: true })}</tr>`;
    }
    const members = amoebaMembers(id);
    const activeN = members.filter((o) => o.operator_status === "active").length;
    const expanded = expandedAmoebas.has(id);
    const opsCell = members.length
      ? `<td><button type="button" class="link-toggle" data-amoeba-members="${escapeHtml(id)}" aria-expanded="${expanded}">${members.length} operator${members.length === 1 ? "" : "s"}${activeN !== members.length ? ` <span class="muted">(${activeN} active)</span>` : ""} <span class="chevron">${expanded ? "▾" : "▸"}</span></button></td>`
      : `<td><span class="muted">none</span></td>`;
    const mainRow = `<tr data-row="amoebas:${escapeHtml(id)}">
      <td><strong>${escapeHtml(a.name)}</strong></td>
      <td>${escapeHtml(String(a.classification).replaceAll("_", " "))}</td>
      <td>${escapeHtml(a.supervisor_person_id ? personName(a.supervisor_person_id) : "Unassigned")}</td>
      ${basedAtCell(id)}
      ${opsCell}
      <td>${statusPill(a.status)}</td>
      ${actionsCell("amoebas", id, a.status, { archive: true })}</tr>`;
    if (!expanded || !members.length) return mainRow;
    const chips = members.map((o) => `<span class="member-chip member-${escapeHtml(o.operator_status)}"><span class="member-dot"></span>${escapeHtml(personName(o.person_id))}<small>${escapeHtml(String(o.operator_status).replaceAll("_", " "))}</small></span>`).join("");
    const memberRow = `<tr class="member-row"><td></td><td colspan="6"><div class="member-list">${chips}</div></td></tr>`;
    return mainRow + memberRow;
  }).join("") : `<tr><td colspan="7" class="empty">No amoebas match this view.</td></tr>`;
}

function renderSites() {
  const assigned = assignedAmoebaIdSet();
  const rows = state.sites.map((s) => ({ ...s, __status: s.status }));
  const shown = applyFilter("sites", rows, (s) => `${s.name} ${amoebaName(s.amoeba_id)}`);
  setCount("sites", shown.length, rows.length);
  els.siteRows.innerHTML = shown.length ? shown.map((s) => {
    const id = s.site_id;
    if (editing.sites === id) {
      return `<tr data-row="sites:${escapeHtml(id)}">
        <td><input data-field="name" value="${escapeHtml(s.name)}" /><input data-field="address" value="${escapeHtml(s.address ?? "")}" placeholder="address" /></td>
        <td><select data-field="amoeba_id">${optionList(state.amoebas.filter((a) => a.amoeba_id === s.amoeba_id || (!assigned.has(a.amoeba_id) && a.status !== "archived")), (a) => a.amoeba_id, (a) => a.name, s.amoeba_id)}</select></td>
        <td class="gps-edit"><input data-field="gps_lat" type="number" step="any" value="${escapeHtml(s.gps_lat ?? "")}" placeholder="lat" /><input data-field="gps_lng" type="number" step="any" value="${escapeHtml(s.gps_lng ?? "")}" placeholder="lng" /></td>
        <td><input data-field="alert_radius_m" type="number" min="1" value="${escapeHtml(s.alert_radius_m)}" /></td>
        <td><input data-field="accommodation_capacity" type="number" min="0" value="${escapeHtml(s.accommodation_capacity ?? 0)}" /></td>
        <td><select data-field="status">${statusOptions("site", s.status)}</select></td>
        ${actionsCell("sites", id, s.status)}</tr>`;
    }
    // A site hosts 0..N amoebas, each based here via its single based-at link.
    // Placement is managed on the amoeba side (Based at + Move); this view is read-only.
    const linked = (s.amoeba_ids && s.amoeba_ids.length) ? s.amoeba_ids : [s.amoeba_id].filter(Boolean);
    const chips = linked.length
      ? linked.map((aid) => `<span class="amoeba-chip">${escapeHtml(amoebaName(aid))}</span>`).join(" ")
      : `<span class="muted">unoccupied</span>`;
    return `<tr data-row="sites:${escapeHtml(id)}">
      <td><strong>${escapeHtml(s.name)}</strong>${s.address ? `<small>${escapeHtml(s.address)}</small>` : ""}</td>
      <td class="site-amoebas">${chips}</td>
      <td>${s.gps_lat != null && s.gps_lng != null ? `${Number(s.gps_lat).toFixed(4)}, ${Number(s.gps_lng).toFixed(4)}` : "—"}</td>
      <td>${escapeHtml(s.alert_radius_m)} m</td>
      <td>${Number(s.accommodation_capacity ?? 0)}${Number(s.accommodation_capacity ?? 0) ? " 🛏" : ""}</td>
      <td>${statusPill(s.status)}</td>
      ${actionsCell("sites", id, s.status)}</tr>`;
  }).join("") : `<tr><td colspan="7" class="empty">No sites match this view.</td></tr>`;
}

function renderServiceAccounts() {
  els.serviceAccountRows.innerHTML = state.serviceAccounts.length ? state.serviceAccounts.map((account) => `
    <tr>
      <td><strong>${escapeHtml(account.name)}</strong></td>
      <td><small>${escapeHtml((account.scopes || []).join(", "))}</small></td>
      <td>${statusPill(account.status)}</td>
      <td class="actions"><button type="button" class="ghost" data-issue-token="${escapeHtml(account.service_account_id)}">Issue token</button>
        <div class="token-output" data-token-output="${escapeHtml(account.service_account_id)}"></div></td>
    </tr>`).join("") : `<tr><td colspan="4" class="empty">No service accounts yet.</td></tr>`;
}

function render() {
  els.peopleCount.textContent = state.people.length;
  els.usersCount.textContent = state.users.length;
  els.roleAssignmentsCount.textContent = state.roleAssignments.filter((a) => a.status === "active").length;
  els.amoebasCount.textContent = state.amoebas.length;
  els.sitesCount.textContent = state.sites.length;
  els.serviceAccountsCount.textContent = state.serviceAccounts.length;
  renderOptions();
  renderPeople();
  renderUsers();
  renderAccess();
  renderAmoebas();
  renderSites();
  renderServiceAccounts();
  renderTemplates();
  applyOwnerGate();
}

// Hide the Owner checkbox on the create-user form from non-owners so the form
// matches the rule (the server rejects it regardless). Owners see it as before.
function applyOwnerGate() {
  const ownerBox = els.userForm?.querySelector('input[name="roles"][value="owner"]');
  const label = ownerBox?.closest("label");
  if (!label) return;
  if (isOwner()) {
    label.style.display = "";
  } else {
    if (ownerBox.checked) ownerBox.checked = false;
    label.style.display = "none";
  }
}

// Note: "Operator approver" (operator:approve) is a static option in the Access
// role dropdown. Granting it is owner-only, enforced server-side (a non-owner gets
// a 403 on submit), so no client-side gating is needed.

function renderTemplates() {
  if (!els.templateRows) return;
  const rows = state.templates || [];
  const active = rows.filter((t) => t.status === "active").length;
  els.templatesConn.textContent = `${active} active`;
  els.templateRows.innerHTML = rows.length
    ? rows.map((t) => `<tr>
        <td>${escapeHtml(t.operator_class)}</td>
        <td>v${escapeHtml(String(t.version))}</td>
        <td>${escapeHtml(t.title || "—")}</td>
        <td><span class="pill ${t.status === "active" ? "ok" : ""}">${escapeHtml(t.status)}</span></td>
        <td>${t.effective_from ? escapeHtml(String(t.effective_from).slice(0, 10)) : "—"}</td>
        <td class="actions-col">${t.status === "active" ? "" : `<button class="ghost" data-activate-template="${escapeHtml(t.template_id)}">Make active</button>`}</td>
      </tr>`).join("")
    : '<tr><td colspan="6" class="subtle">No templates yet. Publish one above.</td></tr>';
}

async function refresh() {
  setConnection(null, "Connecting…");
  setNotice("Loading…");
  try {
    const [people, users, roleAssignments, amoebas, sites, serviceAccounts, contractStatuses, templates, guarantors, operators, me] = await Promise.all([
      api("/identity/v1/people"), api("/identity/v1/users"), api("/identity/v1/role-assignments"),
      api("/amoeba/v1/amoebas"), api("/amoeba/v1/sites"), api("/identity/v1/service-accounts"),
      opsApi("/ops/v1/contract-statuses").catch(() => ({ data: [] })),
      opsApi("/ops/v1/contract-templates").catch(() => ({ data: [] })),
      opsApi("/ops/v1/guarantor-status").catch(() => ({ data: [] })),
      opsApi("/ops/v1/operators").catch(() => ({ data: [] })),
      api("/identity/v1/me").catch(() => ({}))
    ]);
    state.people = people.data; state.users = users.data; state.roleAssignments = roleAssignments.data;
    state.amoebas = amoebas.data; state.sites = sites.data; state.serviceAccounts = serviceAccounts.data;
    state.contractStatuses = contractStatuses.data || []; state.templates = templates.data || [];
    state.guarantors = new Map((guarantors.data || []).map((g) => [g.person_id, g]));
    state.operators = operators.data || [];
    state.me = me || {};
    render();
    setConnection(true, "Connected");
    setNotice("Connected to Identity / Organisation API.");
  } catch (error) {
    setConnection(false, "Connection issue");
    setNotice(error.message, true);
  }
  // The Flexi Points panel and the HMO directory both talk to the Ops API; load
  // them independently so an Ops API hiccup never blocks the identity screens.
  void loadFlexiPoints();
  void loadAccidentKpi();
  void loadHospitals();
  void loadAttendance();
  void loadTraining();
  void loadTrainingReport();
}

/* ---------- Flexi Points programme (Ops API) ---------- */
let flexiPointsConfig = null;

function renderFlexiPoints() {
  const c = flexiPointsConfig;
  const naira = (v) => `₦${Number(v || 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
  els.flexiPointsConfigSummary.innerHTML = c ? `
    <article class="fp-card"><span>Earn a point</span><strong>${naira(c.standard_threshold_ngn)} standard · ${naira(c.accommodated_threshold_ngn)} accommodated</strong><small>+1 per ${naira(c.accelerator_step_ngn)} above · cap ${c.daily_cap == null ? "none" : c.daily_cap}</small></article>
    <article class="fp-card"><span>Earn a bike</span><strong>${Number(c.points_target)} points</strong><small>Take home ${Number(c.take_home_points)} · final check ${Number(c.audit_points)} · keep ${Number(c.cadence_points)}/${Number(c.cadence_days)}d · transfer ${Number(c.transfer_window_days)}d</small></article>`
    : `<p class="subtle">Flexi Points configuration is unavailable.</p>`;
  if (c) {
    const form = els.flexiPointsConfigForm;
    for (const field of [
      "standard_threshold_ngn", "accommodated_threshold_ngn", "accelerator_step_ngn",
      "points_target", "take_home_points", "cadence_points", "cadence_days",
      "audit_points", "transfer_window_days"
    ]) {
      if (form.elements[field]) form.elements[field].value = Number(c[field]);
    }
    form.elements.daily_cap.value = c.daily_cap == null ? "" : Number(c.daily_cap);
  }
}

async function loadFlexiPoints() {
  els.flexiPointsConn.textContent = "Loading…";
  try {
    flexiPointsConfig = await opsApi("/ops/v1/flexi-points/config");
    els.flexiPointsConn.textContent = "Live from Ops API";
    els.flexiPointsConn.classList.remove("error");
  } catch {
    flexiPointsConfig = null;
    els.flexiPointsConn.textContent = "Ops API unavailable";
    els.flexiPointsConn.classList.add("error");
  }
  renderFlexiPoints();
}

els.flexiPointsConfigForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = els.flexiPointsConfigForm.querySelector('button[type="submit"]');
  button.disabled = true;
  const values = formData(els.flexiPointsConfigForm);
  const num = (field) => Number(values[field]);
  const payload = {
    standard_threshold_ngn: num("standard_threshold_ngn"),
    accommodated_threshold_ngn: num("accommodated_threshold_ngn"),
    accelerator_step_ngn: num("accelerator_step_ngn"),
    points_target: num("points_target"),
    // Blank cap means "no cap"; send null so the programme runs uncapped.
    daily_cap: values.daily_cap === "" || values.daily_cap == null ? null : Number(values.daily_cap),
    take_home_points: num("take_home_points"),
    cadence_points: num("cadence_points"),
    cadence_days: num("cadence_days"),
    audit_points: num("audit_points"),
    transfer_window_days: num("transfer_window_days")
  };
  try {
    await opsApi("/ops/v1/flexi-points/config", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("flexi-points-config") },
      body: JSON.stringify(payload)
    });
    await loadFlexiPoints();
    setNotice("Flexi Points programme saved.");
  } catch (error) { setNotice(error.message, true); }
  finally { button.disabled = false; }
});

/* ---------- Accident-free bonus rules (Ops API) ---------- */
const accidentKpiFields = ["points_minor", "points_moderate", "points_major", "warn_points", "forfeit_points"];

async function loadAccidentKpi() {
  els.accidentKpiConn.textContent = "Loading…";
  try {
    const c = await opsApi("/ops/v1/accidents/config");
    els.accidentKpiConn.textContent = "Live from Ops API";
    els.accidentKpiConn.classList.remove("error");
    els.accidentKpiSummary.innerHTML = `
      <article class="fp-card"><span>Points per at-fault accident</span><strong>Minor ${Number(c.points_minor)} · Moderate ${Number(c.points_moderate)} · Major ${Number(c.points_major)}</strong><small>Not at fault, undecided or unclear: 0</small></article>
      <article class="fp-card"><span>Bonus lost at</span><strong>${Number(c.forfeit_points)} points in a month</strong><small>Warning from ${Number(c.warn_points)}${c.major_forfeits_outright ? " · one major always loses it" : ""}</small></article>`;
    for (const field of accidentKpiFields) els.accidentKpiForm.elements[field].value = Number(c[field]);
    els.accidentKpiForm.elements.major_forfeits_outright.value = String(Boolean(c.major_forfeits_outright));
  } catch {
    els.accidentKpiConn.textContent = "Ops API unavailable";
    els.accidentKpiConn.classList.add("error");
    els.accidentKpiSummary.innerHTML = `<p class="subtle">The accident-free rules are unavailable.</p>`;
  }
}

els.accidentKpiForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = els.accidentKpiForm.querySelector('button[type="submit"]');
  button.disabled = true;
  const values = formData(els.accidentKpiForm);
  const payload = Object.fromEntries(accidentKpiFields.map((field) => [field, Number(values[field])]));
  payload.major_forfeits_outright = values.major_forfeits_outright === "true";
  try {
    await opsApi("/ops/v1/accidents/config", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("accident-config") },
      body: JSON.stringify(payload)
    });
    await loadAccidentKpi();
    setNotice("Accident-free bonus rules saved.");
  } catch (error) { setNotice(error.message, true); }
  finally { button.disabled = false; }
});

/* ---------- On-time attendance policy + report (Ops API) ----------
   HR owns the cutoff + soft cap; both are effective-dated in the Ops API and
   reached with the same bearer token as Flexi Points. */

let attendancePolicy = null;
let attendanceOperatorName = new Map();

const minutesToHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const hhmmToMinutes = (s) => {
  const [h, m] = String(s || "").split(":").map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

function renderAttendancePolicy() {
  const p = attendancePolicy && attendancePolicy.current;
  els.attendancePolicySummary.innerHTML = p ? `
    <article class="fp-card"><span>Latest on-time check-in</span><strong>${minutesToHHMM(Number(p.cutoff_minute))}</strong><small>Lagos time · in force from ${String(p.effective_from).slice(0, 10)}</small></article>
    <article class="fp-card"><span>Excuse-rate soft cap</span><strong>${Math.round(Number(p.excuse_rate_soft_cap) * 100)}%</strong><small>Supervisors above this are flagged</small></article>`
    : `<p class="subtle">Attendance policy is unavailable.</p>`;
  if (p && els.attendancePolicyForm) {
    els.attendancePolicyForm.elements.cutoff.value = minutesToHHMM(Number(p.cutoff_minute));
    els.attendancePolicyForm.elements.soft_cap_pct.value = Math.round(Number(p.excuse_rate_soft_cap) * 100);
  }
}

async function loadAttendance() {
  els.attendanceConn.textContent = "Loading…";
  try {
    const [policy, operators] = await Promise.all([
      opsApi("/ops/v1/attendance-policy"),
      opsApi("/ops/v1/operators").catch(() => ({ data: [] }))
    ]);
    attendancePolicy = policy;
    attendanceOperatorName = new Map((operators.data || []).map((o) => [o.operator_id, personName(o.person_id)]));
    els.attendanceConn.textContent = "Live from Ops API";
    els.attendanceConn.classList.remove("error");
  } catch {
    attendancePolicy = null;
    els.attendanceConn.textContent = "Ops API unavailable";
    els.attendanceConn.classList.add("error");
  }
  renderAttendancePolicy();
  // Default the report to the last 7 days and load it once.
  if (!els.attendanceTo.value) {
    const today = new Date();
    const from = new Date(today); from.setDate(from.getDate() - 6);
    els.attendanceTo.value = today.toISOString().slice(0, 10);
    els.attendanceFrom.value = from.toISOString().slice(0, 10);
  }
  await loadAttendanceReport();
}

async function loadAttendanceReport() {
  const from = els.attendanceFrom.value, to = els.attendanceTo.value;
  if (!from || !to) return;
  let report;
  try {
    report = await opsApi(`/ops/v1/attendance-summary?date_from=${from}&date_to=${to}`);
  } catch (error) { setNotice(error.message, true); return; }
  const pct = (v) => (v === null || v === undefined ? "—" : `${v}%`);
  const sups = report.supervisors || [];
  const cap = report.soft_cap;
  els.attendanceSupervisorRows.innerHTML = sups.length ? sups.map((s) => {
    const rate = s.excuse_rate === null ? "—" : `${Math.round(s.excuse_rate * 100)}%`;
    const flag = s.over_soft_cap ? ` <span class="att-flag">⚠ over cap</span>` : "";
    return `<tr${s.over_soft_cap ? ' class="att-over-cap"' : ""}>
      <td><strong>${escapeHtml(personName(s.supervisor_person_id) || "Unassigned")}</strong></td>
      <td>${s.total}</td><td>${pct(s.on_time_pct)}</td><td>${pct(s.excused_late_pct)}</td>
      <td>${rate}${flag}</td></tr>`;
  }).join("") : `<tr><td colspan="5" class="empty">No approved check-ins in this range.</td></tr>`;
  const ops = report.operators || [];
  els.attendanceReportRows.innerHTML = ops.length ? ops.map((o) =>
    `<tr><td>${escapeHtml(attendanceOperatorName.get(o.operator_id) || o.operator_id)}</td>
      <td>${o.total}</td><td>${pct(o.on_time_pct)}</td><td>${pct(o.excused_late_pct)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="empty">No approved check-ins in this range.</td></tr>`;
  els.attendanceConn.textContent = cap === null || cap === undefined
    ? "Live from Ops API"
    : `Live from Ops API · soft cap ${Math.round(cap * 100)}%`;
}

els.attendancePolicyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = els.attendancePolicyForm.querySelector('button[type="submit"]');
  button.disabled = true;
  const values = formData(els.attendancePolicyForm);
  const payload = {
    cutoff_minute: hhmmToMinutes(values.cutoff),
    excuse_rate_soft_cap: Number(values.soft_cap_pct) / 100
  };
  if (values.effective_from) payload.effective_from = values.effective_from;
  try {
    await opsApi("/ops/v1/attendance-policy", {
      method: "PUT",
      headers: { "Idempotency-Key": idempotencyKey("attendance-policy") },
      body: JSON.stringify(payload)
    });
    await loadAttendance();
    els.attendancePolicyForm.hidden = true;
    els.attendancePolicySummary.hidden = false;
    els.attendancePolicyEditBtn.textContent = "Edit the policy";
    setNotice("Attendance policy saved.");
  } catch (error) { setNotice(error.message, true); }
  finally { button.disabled = false; }
});

els.attendanceReportBtn.addEventListener("click", () => { void loadAttendanceReport(); });

els.attendancePolicyEditBtn.addEventListener("click", () => {
  const form = els.attendancePolicyForm;
  const opening = form.hidden;
  // One mode at a time: show the read-only cards OR the editor, never both.
  form.hidden = !opening;
  els.attendancePolicySummary.hidden = opening;
  els.attendancePolicyEditBtn.textContent = opening ? "Cancel" : "Edit the policy";
  if (opening) { const first = form.querySelector("input"); if (first) first.focus(); }
});

/* ---------- HMO facilities directory (Ops API) ----------
   HR owns the HMO relationship, so the Flexicare facility directory is
   maintained here. The data is served from the Ops API (it also feeds the
   reference layer on the supervisor and operator maps) and reached with the
   same bearer token, exactly as the Flexi Points panel above. */

const HOSPITAL_TEMPLATE = {
  headers: ["name", "provider_type", "address", "state", "lga", "phone", "lat", "lng", "coords_quality"],
  example: ["Divine Medical Centre", "Hospital", "53 Norman Williams St, Ikoyi", "Lagos", "Eti-Osa", "", "6.4520", "3.4350", "street"]
};

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadHospitalTemplate() {
  const t = HOSPITAL_TEMPLATE;
  const csv = [t.headers.map(csvCell).join(","), t.example.map(csvCell).join(",")].join("\r\n") + "\r\n";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "fleximos-hospitals-import-template.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderHospitalImportReport(report) {
  const resultEl = els.hospitalImportResult;
  const reportEl = els.hospitalImportReport;
  const s = report.summary;
  resultEl.className = "import-summary " + (s.error ? "warn" : "ok");
  resultEl.textContent = `${report.dry_run ? "Dry-run" : "Committed"}: ${s.create} to ${report.dry_run ? "create" : "created"}, ${s.skip} ${report.dry_run ? "unchanged" : "updated/skipped"}, ${s.error} error${s.error === 1 ? "" : "s"} — of ${s.total} row${s.total === 1 ? "" : "s"}.`;
  if (!report.rows.length) { reportEl.innerHTML = ""; return; }
  const body = report.rows.map((r) => {
    const cls = r.status === "error" ? "err" : r.status === "skip" ? "skip" : "ok";
    const mark = r.status === "error" ? "✕" : r.status === "skip" ? "–" : "✓";
    return `<tr class="${cls}"><td>${r.row}</td><td>${escapeHtml(r.label || "")}</td><td>${mark} ${r.status}</td><td>${escapeHtml(r.reason || "")}</td></tr>`;
  }).join("");
  reportEl.innerHTML = `<table class="import-table"><thead><tr><th>Row</th><th>Facility</th><th>Result</th><th>Detail</th></tr></thead><tbody>${body}</tbody></table>`;
}

async function runHospitalImport(mode) {
  const fileInput = els.hospitalImportFile;
  const resultEl = els.hospitalImportResult;
  const panel = fileInput.closest("details");
  const commitBtn = panel.querySelector('[data-mode="commit"]');
  const file = fileInput.files[0];
  if (!file) { resultEl.className = "import-summary err"; resultEl.textContent = "Choose a sheet first."; return; }
  if (file.size > 8 * 1024 * 1024) { resultEl.className = "import-summary err"; resultEl.textContent = "File is larger than 8MB."; return; }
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
    const report = await opsApi("/ops/v1/imports/hospitals", {
      method: "POST",
      body: JSON.stringify({ file_base64: base64, dry_run: mode !== "commit" })
    });
    renderHospitalImportReport(report);
    if (!report.dry_run) { await loadHospitals(); setNotice(`Imported ${report.summary.create} facilities (${report.summary.skip} updated).`); }
    // Commit is allowed only straight after a dry-run that found rows to create.
    commitBtn.disabled = !(report.dry_run && report.summary.create > 0);
  } catch (error) {
    resultEl.className = "import-summary err";
    resultEl.textContent = `✕ ${error.message}`;
  } finally {
    buttons.forEach((b) => { if (b !== commitBtn) b.disabled = false; });
  }
}

async function loadHospitals() {
  els.hospitalConn.textContent = "Loading…";
  els.hospitalConn.classList.remove("error");
  try {
    // Fetch everything (active and deactivated); the "show deactivated" toggle
    // filters client-side so HR can review the whole roster without a round-trip.
    const res = await opsApi("/ops/v1/hospitals");
    state.hospitals = res.data || [];
    const mapped = state.hospitals.filter((h) => h.lat != null && h.lng != null).length;
    els.hospitalConn.textContent = `${state.hospitals.length} facilities · ${mapped} on the map`;
  } catch {
    state.hospitals = [];
    els.hospitalConn.textContent = "Ops API unavailable";
    els.hospitalConn.classList.add("error");
  }
  renderHospitalTypeOptions();
  renderHospitals();
  updateGeocodeButton();
}

// Show "Geocode now (N pending)" only when active facilities still lack a
// coordinate. The actual geocoding runs server-side (polite, rate-limited);
// this button just queues a run and then refreshes as results land.
function updateGeocodeButton() {
  const btn = els.hospitalGeocodeBtn;
  if (!btn) return;
  const pending = state.hospitals.filter((h) => h.active !== false && (h.lat == null || h.lng == null)).length;
  if (pending === 0 || btn.dataset.busy === "1") {
    if (btn.dataset.busy !== "1") { btn.hidden = true; }
    return;
  }
  btn.hidden = false;
  btn.disabled = false;
  btn.textContent = `📍 Geocode now (${pending} pending)`;
}

async function runGeocode() {
  const btn = els.hospitalGeocodeBtn;
  btn.dataset.busy = "1";
  btn.disabled = true;
  btn.textContent = "Geocoding…";
  try {
    const res = await opsApi("/ops/v1/hospitals/geocode", { method: "POST" });
    if (!res.queued) { setNotice("Nothing to geocode — every active facility already has a coordinate."); }
    else { setNotice(`Geocoding ${res.pending} facilit${res.pending === 1 ? "y" : "ies"} in the background — this can take a minute or two. Refreshing as results land.`); }
    // Poll the pending count a few times so the map fills in without a manual reload.
    let ticks = 0;
    const poll = async () => {
      ticks++;
      await loadHospitals();
      const { pending } = await opsApi("/ops/v1/hospitals/geocode/pending").catch(() => ({ pending: 0 }));
      if (pending > 0 && ticks < 12) { setTimeout(poll, 5000); }
      else { btn.dataset.busy = "0"; updateGeocodeButton(); }
    };
    setTimeout(poll, 4000);
  } catch (error) {
    btn.dataset.busy = "0";
    setNotice(`Couldn't start geocoding: ${error.message}`);
    updateGeocodeButton();
  }
}

function renderHospitalTypeOptions() {
  const types = [...new Set(state.hospitals.map((h) => h.provider_type).filter(Boolean))].sort();
  const current = els.hospitalTypeFilter.value;
  els.hospitalTypeFilter.innerHTML = `<option value="">All types</option>` +
    types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  if (types.includes(current)) els.hospitalTypeFilter.value = current;
}

function coordBadge(q) {
  const label = { street: "street", authoritative: "fixed", city: "approx", lga_centroid: "LGA area", failed: "not mapped" }[q] || q || "—";
  return `<span class="coord-badge ${escapeHtml(q || "failed")}">${escapeHtml(label)}</span>`;
}

function renderHospitals() {
  const rowsEl = els.hospitalRows;
  if (!rowsEl) return;
  const q = hospitalView.q.trim().toLowerCase();
  const visible = state.hospitals.filter((h) => {
    if (!hospitalView.showInactive && h.active === false) return false;
    if (hospitalView.type && h.provider_type !== hospitalView.type) return false;
    if (q) {
      const hay = `${h.name || ""} ${h.address || ""} ${h.lga || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => (a.name || "").localeCompare(b.name || ""));

  els.hospitalCount.textContent = `${visible.length} of ${state.hospitals.length}`;
  if (!visible.length) {
    rowsEl.innerHTML = `<tr><td colspan="7" class="empty">No facilities match this view.</td></tr>`;
    return;
  }
  rowsEl.innerHTML = visible.map((h) => {
    const inactive = h.active === false;
    const action = inactive
      ? `<button type="button" class="linklike" data-hosp-reactivate="${escapeHtml(h.hospital_id)}">Reactivate</button>`
      : `<button type="button" class="linklike danger-text" data-hosp-deactivate="${escapeHtml(h.hospital_id)}">Deactivate</button>`;
    return `<tr class="${inactive ? "is-inactive" : ""}">
      <td><strong>${escapeHtml(h.name || "")}</strong>${h.address ? `<br><small class="subtle">${escapeHtml(h.address)}</small>` : ""}</td>
      <td>${escapeHtml(h.provider_type || "—")}</td>
      <td>${escapeHtml(h.lga || "—")}</td>
      <td>${escapeHtml(h.phone || "—")}</td>
      <td>${coordBadge(h.coords_quality)}</td>
      <td>${inactive ? '<span class="subtle">deactivated</span>' : "active"}</td>
      <td class="actions">${action}</td>
    </tr>`;
  }).join("");
}

async function setHospitalActive(id, next) {
  try {
    await opsApi(`/ops/v1/hospitals/${id}`, {
      method: "PATCH",
      headers: { "Idempotency-Key": idempotencyKey("hospital-life") },
      body: JSON.stringify({ active: next })
    });
    await loadHospitals();
    setNotice(next ? "Facility reactivated." : "Facility deactivated — it will drop off the maps.");
  } catch (error) { setNotice(error.message, true); }
}

// One delegated click handler for the whole HMO section: template download,
// preview/commit, and the per-row deactivate / reactivate actions.
document.getElementById("hmo-facilities")?.addEventListener("click", (event) => {
  const tpl = event.target.closest("[data-template='hospitals']");
  if (tpl) { downloadHospitalTemplate(); return; }
  const run = event.target.closest("[data-import='hospitals']");
  if (run) { void runHospitalImport(run.dataset.mode); return; }
  const deact = event.target.closest("[data-hosp-deactivate]");
  if (deact) {
    const h = state.hospitals.find((x) => x.hospital_id === deact.dataset.hospDeactivate);
    askConfirm("Deactivate facility", `Remove "${h?.name || "this facility"}" from the HMO directory and the maps? You can reactivate it later.`, "Deactivate", () => setHospitalActive(deact.dataset.hospDeactivate, false));
    return;
  }
  const react = event.target.closest("[data-hosp-reactivate]");
  if (react) { void setHospitalActive(react.dataset.hospReactivate, true); return; }
  if (event.target.closest("#hospitalGeocodeBtn")) { void runGeocode(); }
});

// A fresh file selection invalidates a prior dry-run, so re-lock Commit.
els.hospitalImportFile?.addEventListener("change", () => {
  const panel = els.hospitalImportFile.closest("details");
  panel.querySelector('[data-mode="commit"]').disabled = true;
  els.hospitalImportResult.textContent = "";
  els.hospitalImportReport.innerHTML = "";
});

els.hospitalSearch?.addEventListener("input", () => { hospitalView.q = els.hospitalSearch.value; renderHospitals(); });
els.hospitalTypeFilter?.addEventListener("change", () => { hospitalView.type = els.hospitalTypeFilter.value; renderHospitals(); });
els.hospitalInactiveToggle?.addEventListener("change", () => { hospitalView.showInactive = els.hospitalInactiveToggle.checked; renderHospitals(); });

/* ---------- create forms ---------- */
function bindCreate(form, path, prefix, transform, label) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const body = transform(formData(form), form);
      const created = await api(path, { method: "POST", headers: { "Idempotency-Key": idempotencyKey(prefix) }, body: JSON.stringify(body) });
      form.reset();
      const panel = form.closest(".create"); if (panel) panel.open = false;
      await refresh();
      setNotice(`${label} created.`);
      // A new account is issued a sign-in PIN — reveal it once.
      if (created && created.initial_pin) revealPin(`PIN for ${personName(created.person_id)}`, created.initial_pin);
    } catch (error) { setNotice(error.message, true); }
    finally { button.disabled = false; }
  });
}
bindCreate(els.personForm, "/identity/v1/people", "person", (b) => b, "Person");
bindCreate(els.userForm, "/identity/v1/users", "user", (b, form) => {
  b.roles = [...form.querySelectorAll('input[name="roles"]:checked')].map((box) => box.value);
  if (!b.roles.length) throw new Error("Select at least one system role.");
  // operator_class only matters for operators; it drives the contract template.
  if (b.roles.includes("operator")) {
    if (!b.operator_class) throw new Error("Pick rider or driver for an operator.");
  } else {
    delete b.operator_class;
  }
  return b;
}, "User");
bindCreate(els.roleAssignmentForm, "/identity/v1/role-assignments", "role-assignment", (b) => {
  if (b.role === "operator:approve") b.scope_type = "company"; // capability — always company-wide (scope select is disabled, so not submitted)
  if (b.scope_type === "company") b.scope_id = null;
  if (b.valid_from) b.valid_from = new Date(b.valid_from).toISOString(); else delete b.valid_from;
  if (b.valid_to) b.valid_to = new Date(b.valid_to).toISOString(); else delete b.valid_to;
  return b;
}, "Access grant");
bindCreate(els.amoebaForm, "/amoeba/v1/amoebas", "amoeba", (b) => { if (!b.supervisor_person_id) delete b.supervisor_person_id; return b; }, "Amoeba");
bindCreate(els.siteForm, "/amoeba/v1/sites", "site", (b) => {
  b.gps_lat = round6(cleanOptional(b.gps_lat)); b.gps_lng = round6(cleanOptional(b.gps_lng)); b.alert_radius_m = Number(b.alert_radius_m);
  b.address = cleanOptional(b.address); b.accommodation_capacity = Number(b.accommodation_capacity || 0);
  return b;
}, "Site");
bindCreate(els.serviceAccountForm, "/identity/v1/service-accounts", "service-account", (b) => {
  b.scopes = b.scopes.split(",").map((s) => s.trim()).filter(Boolean); return b;
}, "Service account");
els.roleAssignmentForm.elements.scope_type.addEventListener("change", renderAssignmentScopeOptions);
els.roleAssignmentForm.elements.role.addEventListener("change", renderAssignmentPersonOptions);

/* ---------- contract templates (ops-api) ---------- */
els.templateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(els.templateForm).entries());
  try {
    await opsApi("/ops/v1/contract-templates", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("ctpl") },
      body: JSON.stringify(body)
    });
    els.templateForm.reset();
    setNotice("Template published and activated.");
    await refresh();
  } catch (error) { setNotice(error.message || "Could not publish template.", true); }
});
els.templateRows?.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-activate-template]");
  if (!btn) return;
  try {
    await opsApi(`/ops/v1/contract-templates/${btn.dataset.activateTemplate}/activate`, {
      method: "POST", headers: { "Idempotency-Key": idempotencyKey("ctpl-act") }
    });
    setNotice("Template activated.");
    await refresh();
  } catch (error) { setNotice(error.message || "Could not activate template.", true); }
});

/* ---------- Training videos (Ops API) ---------- */
state.trainingVideos = [];
state.trainingReport = [];
let editingTraining = null;

// Mirror the server's YouTube-id extraction so Preview works before saving.
function extractYoutubeId(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  const patterns = [/[?&]v=([A-Za-z0-9_-]{11})/, /youtu\.be\/([A-Za-z0-9_-]{11})/, /\/embed\/([A-Za-z0-9_-]{11})/, /\/shorts\/([A-Za-z0-9_-]{11})/, /\/live\/([A-Za-z0-9_-]{11})/];
  for (const pattern of patterns) { const m = raw.match(pattern); if (m) return m[1]; }
  return null;
}
const audienceLabel = (a) => ({ rider: "Riders", driver: "Drivers", both: "Both" }[a] || a);

async function loadTraining() {
  if (!els.trainingRows) return;
  els.trainingConn.textContent = "Loading…";
  try {
    const result = await opsApi("/ops/v1/training-videos");
    state.trainingVideos = result.data || [];
    els.trainingConn.textContent = `${state.trainingVideos.length} video${state.trainingVideos.length === 1 ? "" : "s"}`;
    els.trainingConn.classList.remove("error");
  } catch {
    state.trainingVideos = [];
    els.trainingConn.textContent = "Ops API unavailable";
    els.trainingConn.classList.add("error");
  }
  renderTraining();
}

function renderTraining() {
  if (!els.trainingRows) return;
  const rows = state.trainingVideos;
  els.trainingRows.innerHTML = rows.length ? rows.map((v) => {
    if (editingTraining === v.training_video_id) {
      return `<tr data-training-row="${escapeHtml(v.training_video_id)}">
        <td><input data-tfield="display_order" type="number" min="0" value="${escapeHtml(String(v.display_order))}" style="width:64px" /></td>
        <td><input data-tfield="title" value="${escapeHtml(v.title)}" style="width:100%" />
          <input data-tfield="youtube_url" value="${escapeHtml(v.youtube_video_id)}" placeholder="YouTube link or id" style="width:100%;margin-top:6px" /></td>
        <td><select data-tfield="audience">${["both", "rider", "driver"].map((a) => `<option value="${a}"${a === v.audience ? " selected" : ""}>${audienceLabel(a)}</option>`).join("")}</select></td>
        <td><label class="inline-check"><input data-tfield="required" type="checkbox"${v.required ? " checked" : ""} /> Required</label></td>
        <td class="actions-col">
          <button class="primary" data-training-save="${escapeHtml(v.training_video_id)}">Save</button>
          <button class="ghost" data-training-cancel="1">Cancel</button>
        </td></tr>`;
    }
    return `<tr>
      <td>${escapeHtml(String(v.display_order))}</td>
      <td><strong>${escapeHtml(v.title)}</strong></td>
      <td>${escapeHtml(audienceLabel(v.audience))}</td>
      <td>${v.required ? '<span class="pill ok">Required</span>' : '<span class="pill">Optional</span>'}</td>
      <td class="actions-col">
        <button class="ghost" data-training-preview="${escapeHtml(v.youtube_video_id)}" data-training-title="${escapeHtml(v.title)}">Preview</button>
        <button class="ghost" data-training-edit="${escapeHtml(v.training_video_id)}">Edit</button>
        <button class="linklike danger-text" data-training-delete="${escapeHtml(v.training_video_id)}">Remove</button>
      </td></tr>`;
  }).join("") : '<tr><td colspan="5" class="subtle">No training videos yet. The gate stays off until you add a required video.</td></tr>';
}

function showTrainingPreview(youtubeId, title) {
  if (!youtubeId) { setNotice("That doesn't look like a valid YouTube link or id.", true); return; }
  els.trainingPreviewTitle.textContent = title ? `Preview — ${title}` : "Preview";
  els.trainingPreviewFrame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?rel=0&modestbranding=1`;
  els.trainingPreviewWrap.hidden = false;
  els.trainingPreviewWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function closeTrainingPreview() {
  els.trainingPreviewFrame.src = "";
  els.trainingPreviewWrap.hidden = true;
}

els.trainingForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = formData(els.trainingForm);
  const payload = {
    youtube_url: values.youtube_url,
    title: values.title,
    audience: values.audience || "both",
    required: els.trainingForm.elements.required.checked,
    display_order: values.display_order === "" || values.display_order == null ? null : Number(values.display_order)
  };
  try {
    await opsApi("/ops/v1/training-videos", {
      method: "POST", headers: { "Idempotency-Key": idempotencyKey("training-video") },
      body: JSON.stringify(payload)
    });
    els.trainingForm.reset();
    closeTrainingPreview();
    setNotice("Training video added — it's live now.");
    await loadTraining();
  } catch (error) { setNotice(error.message || "Could not add the video.", true); }
});

els.trainingFormPreview?.addEventListener("click", () => {
  const url = els.trainingForm.elements.youtube_url.value;
  showTrainingPreview(extractYoutubeId(url), els.trainingForm.elements.title.value);
});
els.trainingPreviewClose?.addEventListener("click", closeTrainingPreview);

els.trainingRows?.addEventListener("click", async (event) => {
  const previewBtn = event.target.closest("[data-training-preview]");
  if (previewBtn) { showTrainingPreview(previewBtn.dataset.trainingPreview, previewBtn.dataset.trainingTitle); return; }
  const editBtn = event.target.closest("[data-training-edit]");
  if (editBtn) { editingTraining = editBtn.dataset.trainingEdit; renderTraining(); return; }
  const cancelBtn = event.target.closest("[data-training-cancel]");
  if (cancelBtn) { editingTraining = null; renderTraining(); return; }
  const saveBtn = event.target.closest("[data-training-save]");
  if (saveBtn) {
    const row = saveBtn.closest("[data-training-row]");
    const field = (name) => row.querySelector(`[data-tfield="${name}"]`);
    const payload = {
      title: field("title").value,
      youtube_url: field("youtube_url").value,
      audience: field("audience").value,
      required: field("required").checked,
      display_order: Number(field("display_order").value)
    };
    try {
      await opsApi(`/ops/v1/training-videos/${encodeURIComponent(saveBtn.dataset.trainingSave)}`, {
        method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("training-video-edit") },
        body: JSON.stringify(payload)
      });
      editingTraining = null;
      setNotice("Training video updated.");
      await loadTraining();
    } catch (error) { setNotice(error.message || "Could not save the video.", true); }
    return;
  }
  const deleteBtn = event.target.closest("[data-training-delete]");
  if (deleteBtn) {
    const video = state.trainingVideos.find((v) => v.training_video_id === deleteBtn.dataset.trainingDelete);
    if (!window.confirm(`Remove "${video?.title || "this video"}" from the training gate? Operators' completion history is kept.`)) return;
    try {
      await opsApi(`/ops/v1/training-videos/${encodeURIComponent(deleteBtn.dataset.trainingDelete)}`, {
        method: "DELETE", headers: { "Idempotency-Key": idempotencyKey("training-video-del") }
      });
      setNotice("Training video removed.");
      await loadTraining();
    } catch (error) { setNotice(error.message || "Could not remove the video.", true); }
  }
});

async function loadTrainingReport() {
  if (!els.trainingReportRows) return;
  els.trainingReportConn.textContent = "Loading…";
  try {
    const result = await opsApi("/ops/v1/training/report");
    state.trainingReport = result.data || [];
    els.trainingReportConn.textContent = `${state.trainingReport.length} operator${state.trainingReport.length === 1 ? "" : "s"}`;
    els.trainingReportConn.classList.remove("error");
  } catch {
    state.trainingReport = [];
    els.trainingReportConn.textContent = "Ops API unavailable";
    els.trainingReportConn.classList.add("error");
  }
  renderTrainingReport();
}

function renderTrainingReport() {
  if (!els.trainingReportRows) return;
  const statusPillFor = (s) => ({ complete: '<span class="pill ok">Complete</span>', in_progress: '<span class="pill">In progress</span>', not_started: '<span class="pill bad">Not started</span>', exempt: '<span class="pill muted">Exempt</span>' }[s] || escapeHtml(s));
  const rows = state.trainingReport;
  els.trainingReportRows.innerHTML = rows.length ? rows.map((r) => `
    <tr>
      <td><strong>${escapeHtml(personName(r.person_id))}</strong></td>
      <td>${escapeHtml(audienceLabel(r.operator_class))}</td>
      <td>${escapeHtml(amoebaName(r.amoeba_id) || r.amoeba_id || "—")}</td>
      <td>${r.required_done}/${r.required_total}</td>
      <td>${statusPillFor(r.status)}</td>
    </tr>`).join("") : '<tr><td colspan="5" class="subtle">No operators in scope.</td></tr>';
}

/* ---------- guarantor PDF on the person (ops-api doc store) ---------- */
let pendingGuarantorPerson = null;
document.addEventListener("click", (event) => {
  const view = event.target.closest("[data-view-guarantor]");
  if (view) { event.preventDefault(); void viewGuarantor(view.dataset.viewGuarantor); return; }
  const btn = event.target.closest("[data-guarantor]");
  if (!btn) return;
  pendingGuarantorPerson = btn.dataset.guarantor;
  els.guarantorFileInput.value = "";
  els.guarantorFileInput.click();
});

// Open the stored guarantor PDF in a new tab. The content route is bearer-auth'd
// (system-admin/HR for person-owned docs), so fetch as a blob rather than a plain link.
async function viewGuarantor(linkId) {
  try {
    const response = await fetch(`${opsApiBase()}/ops/v1/documents/${encodeURIComponent(linkId)}/content`, {
      headers: { Authorization: `Bearer ${token()}` }
    });
    if (!response.ok) throw new Error("Could not open the guarantor document.");
    const objectUrl = URL.createObjectURL(await response.blob());
    window.open(objectUrl, "_blank");
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (error) { setNotice(error.message || "Could not open the guarantor document.", true); }
}
els.guarantorFileInput?.addEventListener("change", async () => {
  const file = els.guarantorFileInput.files[0];
  if (!file || !pendingGuarantorPerson) return;
  if (file.size > 10 * 1024 * 1024) { setNotice("That file is larger than 10MB.", true); return; }
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not read the file."));
      reader.readAsDataURL(file);
    });
    await opsApi("/ops/v1/documents", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("guarantor-doc") },
      body: JSON.stringify({
        owner_type: "person", owner_id: pendingGuarantorPerson, doc_type: "guarantor_form",
        label: "Signed guarantor agreement", content_type: file.type || "application/pdf",
        content_base64: String(dataUrl).split(",")[1]
      })
    });
    const who = personName(pendingGuarantorPerson);
    pendingGuarantorPerson = null;
    await refresh();
    setNotice(`✓ Guarantor document saved for ${who} — the People row now shows “On file”.`);
  } catch (error) { setNotice(error.message || "Could not upload the guarantor document.", true); }
});

/* ---------- user form: operator class selector ---------- */
const operatorCheckbox = () => els.userForm?.querySelector('input[name="roles"][value="operator"]');
function syncOperatorClassField() {
  const on = !!operatorCheckbox()?.checked;
  if (els.operatorClassField) els.operatorClassField.hidden = !on;
  if (els.operatorClassHint) els.operatorClassHint.hidden = !on;
}
operatorCheckbox()?.addEventListener("change", syncOperatorClassField);

/* ---------- toolbars ---------- */
document.querySelectorAll("[data-search]").forEach((input) => {
  input.addEventListener("input", () => { filters[input.dataset.search].q = input.value; renderSection(input.dataset.search); });
});
document.querySelectorAll("[data-status-filter]").forEach((select) => {
  select.addEventListener("change", () => { filters[select.dataset.statusFilter].status = select.value; renderSection(select.dataset.statusFilter); });
});
document.querySelector("[data-guarantor-filter]")?.addEventListener("change", () => renderPeople());
function renderSection(section) {
  ({ people: renderPeople, users: renderUsers, access: renderAccess, amoebas: renderAmoebas, sites: renderSites })[section]?.();
}

/* ---------- row edit / save / lifecycle ---------- */
function rowBody(row, fields) {
  const body = {};
  for (const field of fields) {
    const control = row.querySelector(`[data-field="${field}"]`);
    if (!control) continue;
    body[field] = control.type === "checkbox" ? control.checked : control.value;
  }
  return body;
}

const SAVE = {
  people: async (id, row) => {
    const b = rowBody(row, ["display_name", "phone", "email", "nin", "status"]);
    b.global_status = b.status; delete b.status;
    b.phone = cleanOptional(b.phone); b.email = cleanOptional(b.email); b.nin = cleanOptional(b.nin);
    await api(`/identity/v1/people/${id}`, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("person-update") }, body: JSON.stringify(b) });
    return "Person updated.";
  },
  users: async (id, row) => {
    const b = rowBody(row, ["status"]);
    b.roles = roleDraft || state.users.find((u) => u.user_id === id)?.roles || [];
    // A user may hold no roles — a login whose access is yet to be assigned, or one
    // stripped of a role granted in error (e.g. a test operator). The backend accepts
    // an empty role set; such a login simply can't open any console until a role is added.
    await api(`/identity/v1/users/${id}`, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("user-update") }, body: JSON.stringify(b) });
    return "User updated.";
  },
  access: async (id, row) => {
    const b = rowBody(row, ["valid_to", "status"]);
    b.valid_to = b.valid_to ? new Date(b.valid_to).toISOString() : null;
    await api(`/identity/v1/role-assignments/${id}`, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("ra-update") }, body: JSON.stringify(b) });
    return "Access grant updated.";
  },
  amoebas: async (id, row) => {
    const b = rowBody(row, ["name", "classification", "supervisor_person_id", "status"]);
    b.supervisor_person_id = cleanOptional(b.supervisor_person_id);
    await api(`/amoeba/v1/amoebas/${id}`, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("amoeba-update") }, body: JSON.stringify(b) });
    return "Amoeba updated.";
  },
  sites: async (id, row) => {
    const b = rowBody(row, ["name", "amoeba_id", "gps_lat", "gps_lng", "alert_radius_m", "address", "accommodation_capacity", "status"]);
    b.gps_lat = round6(cleanOptional(b.gps_lat)); b.gps_lng = round6(cleanOptional(b.gps_lng)); b.alert_radius_m = Number(b.alert_radius_m);
    b.address = cleanOptional(b.address); b.accommodation_capacity = Number(b.accommodation_capacity || 0);
    await api(`/amoeba/v1/sites/${id}`, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey("site-update") }, body: JSON.stringify(b) });
    return "Site updated.";
  }
};

// Lifecycle (deactivate / archive / reactivate) via the status endpoints.
const LIFECYCLE = {
  people: (id, next) => ({ path: `/identity/v1/people/${id}`, body: { global_status: next }, prefix: "person-life" }),
  users: (id, next) => ({ path: `/identity/v1/users/${id}`, body: { status: next, roles: state.users.find((u) => u.user_id === id)?.roles || [] }, prefix: "user-life" }),
  access: (id, next) => ({ path: `/identity/v1/role-assignments/${id}`, body: { status: next }, prefix: "ra-life" }),
  amoebas: (id, next) => ({ path: `/amoeba/v1/amoebas/${id}`, body: { status: next }, prefix: "amoeba-life" }),
  sites: (id, next) => ({ path: `/amoeba/v1/sites/${id}`, body: { status: next }, prefix: "site-life" })
};
const LABEL = { people: personName, users: (id) => personName(state.users.find((u) => u.user_id === id)?.person_id), access: (id) => (state.roleAssignments.find((a) => a.role_assignment_id === id)?.role || "grant"), amoebas: amoebaName, sites: siteName };

let pendingLifecycle = null;
function askConfirm(title, body, confirmLabel, onConfirm) {
  els.confirmTitle.textContent = title;
  els.confirmBody.textContent = body;
  els.confirmButton.textContent = confirmLabel;
  pendingLifecycle = onConfirm;
  els.confirmDialog.showModal();
}

// Show a freshly-issued PIN once. It is never retrievable again.
function revealPin(title, pin) {
  els.pinDialogTitle.textContent = title;
  els.pinValue.textContent = pin;
  els.pinDialog.showModal();
}
els.pinCopyButton?.addEventListener("click", () => {
  navigator.clipboard?.writeText(els.pinValue.textContent).then(() => setNotice("PIN copied.")).catch(() => {});
});
els.confirmDialog.addEventListener("close", async () => {
  if (els.confirmDialog.returnValue === "default" && pendingLifecycle) { const fn = pendingLifecycle; pendingLifecycle = null; await fn(); }
  pendingLifecycle = null;
});

document.addEventListener("click", async (event) => {
  const copy = event.target.closest("[data-copy-id]");
  if (copy) { navigator.clipboard?.writeText(copy.dataset.copyId).then(() => setNotice(`Copied ${copy.dataset.copyId}`)).catch(() => {}); return; }

  const members = event.target.closest("[data-amoeba-members]");
  if (members) { const aid = members.dataset.amoebaMembers; if (expandedAmoebas.has(aid)) expandedAmoebas.delete(aid); else expandedAmoebas.add(aid); renderAmoebas(); return; }

  const edit = event.target.closest("[data-edit]");
  if (edit) { editing[edit.dataset.edit] = edit.dataset.id; roleDraft = null; if (edit.dataset.edit === "users") roleDraft = [...(state.users.find((u) => u.user_id === edit.dataset.id)?.roles || [])]; renderSection(edit.dataset.edit); return; }

  const cancel = event.target.closest("[data-cancel]");
  if (cancel) { editing[cancel.dataset.cancel] = null; roleDraft = null; renderSection(cancel.dataset.cancel); return; }

  const addRole = event.target.closest("[data-add-role]");
  if (addRole) { const pick = addRole.closest(".role-chip-list, td").querySelector("[data-role-pick]"); if (pick?.value && roleDraft && !roleDraft.includes(pick.value)) { roleDraft.push(pick.value); renderSection("users"); } return; }
  const removeRole = event.target.closest("[data-remove-role]");
  if (removeRole) { roleDraft = (roleDraft || []).filter((r) => r !== removeRole.dataset.removeRole); renderSection("users"); return; }

  const save = event.target.closest("[data-save]");
  if (save) {
    const section = save.dataset.save; const id = save.dataset.id;
    const row = document.querySelector(`[data-row="${section}:${CSS.escape(id)}"]`);
    save.disabled = true;
    try { const msg = await SAVE[section](id, row); editing[section] = null; roleDraft = null; await refresh(); setNotice(msg); }
    catch (error) { save.disabled = false; setNotice(error.message, true); }
    return;
  }

  const moveAmoeba = event.target.closest("[data-move-amoeba]");
  if (moveAmoeba) {
    const amoebaId = moveAmoeba.dataset.moveAmoeba;
    const pick = document.querySelector(`[data-move-pick="${CSS.escape(amoebaId)}"]`);
    const siteId = pick?.value;
    if (!siteId) { setNotice("Pick a site to move this amoeba to.", true); return; }
    const site = state.sites.find((s) => s.site_id === siteId);
    const beds = Number(site?.accommodation_capacity ?? 0);
    const bedNote = beds
      ? `Destination has ${beds} accommodation bed${beds === 1 ? "" : "s"} — check they fit any accommodated riders before you move.`
      : "Destination has no accommodation beds — any accommodated riders would need housing elsewhere.";
    askConfirm(
      `Move ${amoebaName(amoebaId)} to ${site?.name || "this site"}?`,
      `The amoeba's operators will be based at — and geofenced to — ${site?.name || "the new site"}. The site it leaves stays as an unoccupied location. ${bedNote}`,
      "Move",
      async () => {
        try {
          await api(`/amoeba/v1/amoebas/${amoebaId}/move-site`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey("amoeba-move") }, body: JSON.stringify({ site_id: siteId }) });
          await refresh();
          setNotice(`${amoebaName(amoebaId)} is now based at ${site?.name || "the new site"}.`);
        } catch (error) { setNotice(error.message, true); }
      }
    );
    return;
  }

  const resetPin = event.target.closest("[data-reset-pin]");
  if (resetPin) {
    const id = resetPin.dataset.id;
    const name = personName(state.users.find((u) => u.user_id === id)?.person_id) || id;
    askConfirm(`Reset PIN for ${name}?`, "A new 6-digit PIN is issued and shown once. Their current PIN stops working immediately.", "Reset PIN", async () => {
      try {
        const result = await api(`/identity/v1/users/${id}/reset-pin`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey("pin-reset") } });
        revealPin(`New PIN for ${name}`, result.pin);
      } catch (error) { setNotice(error.message, true); }
    });
    return;
  }

  const life = event.target.closest("[data-lifecycle]");
  if (life) {
    const section = life.dataset.lifecycle; const id = life.dataset.id; const next = life.dataset.next;
    const name = LABEL[section](id) || id;
    const reactivating = next === "active";
    const verb = reactivating ? "Reactivate" : (section === "amoebas" ? "Archive" : "Deactivate");
    const consequence = reactivating ? "They regain access." : (section === "access" ? "This grant stops applying immediately." : "Access is removed, but the record and its history are kept.");
    askConfirm(`${verb} ${name}?`, `${consequence} You can change this again at any time.`, verb, async () => {
      try {
        const spec = LIFECYCLE[section](id, next);
        await api(spec.path, { method: "PATCH", headers: { "Idempotency-Key": idempotencyKey(spec.prefix) }, body: JSON.stringify(spec.body) });
        await refresh();
        setNotice(`${name} ${reactivating ? "reactivated" : (section === "amoebas" ? "archived" : "deactivated")}.`);
      } catch (error) { setNotice(error.message, true); }
    });
    return;
  }

  const issue = event.target.closest("[data-issue-token]");
  if (issue) {
    try {
      const issued = await api(`/identity/v1/service-accounts/${issue.dataset.issueToken}/tokens`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey("service-token") }, body: JSON.stringify({}) });
      document.querySelector(`[data-token-output="${issue.dataset.issueToken}"]`).textContent = issued.token;
      setNotice("Token issued. Copy it now; the API stores only a hash.");
    } catch (error) { setNotice(error.message, true); }
  }
});

if (window.AdminKit) {
  AdminKit.mountViews({ defaultView: "people" });
  AdminKit.wireNavSearch(document.getElementById("navSearch"));
}
document.querySelector("#refreshButton").addEventListener("click", () => refresh());
refresh();
