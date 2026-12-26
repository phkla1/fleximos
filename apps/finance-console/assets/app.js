const state = {
  people: [],
  amoebas: [],
  operators: [],
  performance: [],
  cashStatus: [],
  cashAdjustments: [],
  closeouts: [],
  mileage: [],
  reservedAccounts: [],
  webhookEvents: [],
  transactions: [],
  reconciliationRuns: [],
  periodCloses: [],
  deliveryCustomers: [],
  allocatedPrices: [],
  costFigures: null,
  expenses: null,
  fuelIssues: null,
  editingCustomerId: null,
  actorProfile: null,
  paymentsHealth: null,
  paymentsAvailable: false,
  lastSandboxMessage: "",
  operatingDate: null
};
const ids = [
  "connectionText", "dateFrom", "dateTo", "operatorCount", "exceptionCount", "notice",
  "revenueContext", "carRevenue", "bikeRevenue", "onlineHours", "operatorAccountList",
  "exceptionList", "operatorDialog", "operatorDialogTitle", "operatorDialogSummary",
  "operatorDialogList", "paymentsContext", "providerMode", "reservedAccountCount",
  "accessMode", "webhookEventCount", "reconciliationRunCount", "periodCloseCount", "lastWebhookAt", "runSandboxTest", "closePeriod",
  "reservedAccountMetric", "reservedAccountMetricNote", "depositMetric", "depositMetricNote",
  "cashExposureMetric", "cashExposureMetricNote", "periodCloseBanner", "cashSummaryList", "cashExceptionList",
  "periodCloseList", "exportCashCsv", "exportAccountsCsv", "exportEarningsCsv", "earningsRows", "earningsFoot", "earningsContext", "adjustmentDialog", "adjustmentForm", "adjustmentDialogTitle",
  "adjustmentDialogSummary", "adjustmentOperatorId", "adjustmentType", "adjustmentAmount",
  "adjustmentReason", "adjustmentEvidence", "adjustmentNotes",
  "deliveryCustomerList", "deliveryCustomerForm", "deliveryCustomerPanel",
  "costBanner", "costBannerTitle", "costBannerText", "costBannerButton", "dailyCostPanel", "costGapsTitle", "costGapsContext", "costGapsList", "costEntry", "dailyCostForm", "expenseForm", "expenseAmoeba", "expenseList",
  "allocatedPriceList", "allocatedPriceForm", "pricingViewOnly", "pricingAccessNote"
];
const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const query = new URLSearchParams(location.search);
const opsBase = query.get("opsApiBase") || window.flexiServiceBase("ops", 4030);
const foundationBase = query.get("foundationApiBase") || window.flexiServiceBase("foundation", 4010);
const paymentsBase = query.get("paymentsApiBase") || window.flexiServiceBase("payments", 4040);
const token = window.flexiServiceToken();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
el.dateFrom.value = today;
el.dateTo.value = today;

const escapeHtml = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const money = (value) => `₦${Number(value || 0).toLocaleString()}`;
const personName = (id) => state.people.find((item) => item.person_id === id)?.display_name || id || "Unknown";
const amoebaName = (id) => state.amoebas.find((item) => item.amoeba_id === id)?.name || id || "Unassigned";
const expectedCashBasis = (basis) => basis === "cash_trip_revenue_share"
  ? "Derived from platform cash-trip share"
  : basis === "performance_report_import"
    ? "From the imported Uber performance report"
    : String(basis || "Platform cash amount");
const adjustmentKey = (item) => `${item.operator_id}:${String(item.adjustment_date).slice(0, 10)}`;
const lagosDateString = (value) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date(value));
const csvEscape = (value) => {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

function downloadCsv(filename, headers, rows) {
  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// Per-rider daily earnings: one row per operator per day over the scoped range,
// straight from the ride-platform daily records. Gross = ride_revenue_ngn (GMV),
// Net = net_earnings_ngn (take-home after platform commission + booking fees).
function earningsRecords() {
  return state.performance.slice().sort((a, b) =>
    String(b.record_date).localeCompare(String(a.record_date))
    || personName(a.person_id).localeCompare(personName(b.person_id)));
}
function renderEarnings() {
  const rows = earningsRecords();
  if (el.earningsContext) el.earningsContext.textContent = rows.length
    ? `${rows.length} rider-day rows ${state.dateFrom === state.dateTo ? `for ${state.dateFrom}` : `from ${state.dateFrom} to ${state.dateTo}`}. Gross (GMV) is the platform ride price; Net is the rider take-home after platform commission and booking fees.`
    : `No rider earnings in the selected range.`;
  if (!rows.length) {
    el.earningsRows.innerHTML = `<tr><td colspan="8" class="earnings-empty">No rider earnings for this range.</td></tr>`;
    el.earningsFoot.innerHTML = "";
    return;
  }
  el.earningsRows.innerHTML = rows.map((r) => `
    <tr>
      <td>${escapeHtml(String(r.record_date).slice(0, 10))}</td>
      <td>${escapeHtml(personName(r.person_id))}</td>
      <td>${escapeHtml(amoebaName(r.amoeba_id))}</td>
      <td>${escapeHtml(r.platform_display_name || r.platform || "—")}</td>
      <td class="num">${Number(r.trips_completed || 0)}/${Number(r.trips_total || 0)}</td>
      <td class="num">${money(r.ride_revenue_ngn)}</td>
      <td class="num">${money(r.net_earnings_ngn)}</td>
      <td class="num">${Number(r.hours_online || 0).toFixed(1)}</td>
    </tr>`).join("");
  const sum = rows.reduce((t, r) => {
    t.gross += Number(r.ride_revenue_ngn || 0);
    t.net += Number(r.net_earnings_ngn || 0);
    t.trips += Number(r.trips_completed || 0);
    t.hours += Number(r.hours_online || 0);
    return t;
  }, { gross: 0, net: 0, trips: 0, hours: 0 });
  el.earningsFoot.innerHTML = `<tr>
    <td colspan="4">Total · ${rows.length} rows</td>
    <td class="num">${sum.trips.toLocaleString()}</td>
    <td class="num">${money(sum.gross)}</td>
    <td class="num">${money(sum.net)}</td>
    <td class="num">${sum.hours.toFixed(1)}</td>
  </tr>`;
}
function exportEarnings() {
  const headers = ["Date", "Rider", "Amoeba", "Platform", "Vehicle Plate", "Trips Completed", "Trips Total", "Cash Trips", "Gross (GMV) NGN", "Net NGN", "Booking Fees NGN", "Hours Online"];
  const rows = earningsRecords().map((r) => [
    String(r.record_date).slice(0, 10),
    personName(r.person_id),
    amoebaName(r.amoeba_id),
    r.platform_display_name || r.platform || "",
    r.vehicle_plate || "",
    Number(r.trips_completed || 0),
    Number(r.trips_total || 0),
    Number(r.cash_trips || 0),
    Number(r.ride_revenue_ngn || 0),
    Number(r.net_earnings_ngn || 0),
    Number(r.booking_fees_ngn || 0),
    Number(r.hours_online || 0)
  ]);
  if (!rows.length) { el.notice.textContent = "No rider earnings to export for this range."; return; }
  downloadCsv(`rider-earnings-${state.dateFrom}_to_${state.dateTo}.csv`, headers, rows);
}

async function request(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
      ...(options.headers || {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.error?.message || `Request failed: ${response.status}`);
  return body;
}
const ops = (path) => request(opsBase, path);
const foundation = (path) => request(foundationBase, path);
const payments = (path, options) => request(paymentsBase, path, options);

function connection(status, text) {
  const root = document.querySelector(".connection-status");
  root.classList.remove("connected", "error");
  if (status) root.classList.add(status);
  el.connectionText.textContent = text;
}

function currentPeriodClose() {
  return state.periodCloses.find((close) => lagosDateString(close.period_start) === state.operatingDate)
    || state.periodCloses.find((close) => String(close.period_start).slice(0, 10) === state.operatingDate);
}

function hasSystemAccess() {
  const roles = state.actorProfile?.roles || [];
  return state.actorProfile?.actor_type === "service" || roles.includes("owner") || roles.includes("admin");
}

function hasAssignedRole(role) {
  return (state.actorProfile?.role_assignments || []).some((assignment) =>
    assignment.role === role && assignment.status === "active"
  );
}

function canFinanceMutate() {
  return hasSystemAccess() || hasAssignedRole("finance");
}

function accessModeLabel() {
  if (hasSystemAccess()) return "System admin";
  if (hasAssignedRole("finance")) return "Finance actions";
  if (hasAssignedRole("manager")) return "Manager view-only";
  return "View-only";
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
  syncPaymentRecordForm();
  renderEarnings();
  renderPricing();
  renderCostGaps();
  const activeOperators = state.operators.filter((operator) => operator.operator_status === "active");
  const netEarnings = state.performance.reduce((totals, record) => {
    const type = record.platform_vehicle_type || record.vehicle_type;
    if (type === "car") totals.car += Number(record.net_earnings_ngn || 0);
    if (type === "motorbike") totals.bike += Number(record.net_earnings_ngn || 0);
    totals.hours += Number(record.hours_online || 0);
    return totals;
  }, { car: 0, bike: 0, hours: 0 });
  const exceptions = state.mileage.filter((item) =>
    ["outside_tolerance", "review_required"].includes(item.official_distance_status)
    || ["outside_tolerance", "review_required"].includes(item.tracker_variance_status)
  );
  el.operatorCount.textContent = activeOperators.length;
  el.exceptionCount.textContent = exceptions.length;
  el.carRevenue.textContent = money(netEarnings.car);
  el.bikeRevenue.textContent = money(netEarnings.bike);
  el.onlineHours.textContent = netEarnings.hours.toFixed(1);
  el.revenueContext.textContent = `Scoped platform activity ${state.dateFrom === state.dateTo ? `for ${state.operatingDate}` : `from ${state.dateFrom} to ${state.dateTo}`}. This is operational Net Earnings, not accounting revenue or a bank-reconciled cash balance.`;
  const accountByOperator = new Map(state.reservedAccounts.map((account) => [account.operator_id, account]));
  const provisionedOperators = activeOperators.filter((operator) => accountByOperator.has(operator.operator_id));
  const reservedAccountBalance = state.reservedAccounts.reduce((sum, account) => sum + Number(account.current_balance_ngn || 0), 0);
  el.providerMode.textContent = state.paymentsHealth?.provider_mode || "Unavailable";
  el.reservedAccountCount.textContent = state.reservedAccounts.length;
  const financeCanMutate = canFinanceMutate();
  el.accessMode.textContent = accessModeLabel();
  el.webhookEventCount.textContent = state.webhookEvents.length;
  el.reconciliationRunCount.textContent = state.reconciliationRuns.length;
  el.periodCloseCount.textContent = state.periodCloses.length;
  const selectedPeriodClose = currentPeriodClose();
  const periodIsClosed = Boolean(selectedPeriodClose);
  const receivedDeposits = state.transactions.filter((transaction) =>
    ["delivered_to_ops", "reconciled", "settled", "finance_approved"].includes(transaction.status)
  ).length;
  const settledDeposits = state.transactions.filter((transaction) => ["settled", "finance_approved"].includes(transaction.status)).length;
  const approvedDeposits = state.transactions.filter((transaction) => transaction.status === "finance_approved").length;
  const cashTotals = state.cashStatus.reduce((totals, row) => {
    totals.expected += Number(row.expected_cash_ngn || 0);
    totals.remitted += Number(row.remitted_cash_ngn || 0);
    totals.adjustments += Number(row.adjustment_ngn || 0);
    totals.net += Number(row.net_position_ngn || 0);
    totals.shortfalls += row.cash_status === "shortfall" ? 1 : 0;
    totals.credits += row.cash_status === "in_credit" ? 1 : 0;
    return totals;
  }, { expected: 0, remitted: 0, adjustments: 0, net: 0, shortfalls: 0, credits: 0 });
  const opsExceptionCount = cashTotals.shortfalls + cashTotals.credits;
  el.reservedAccountMetric.textContent = state.paymentsAvailable ? money(reservedAccountBalance) : "Offline";
  el.reservedAccountMetricNote.textContent = state.paymentsAvailable
    ? `${state.reservedAccounts.length} reserved accounts · ${provisionedOperators.length} of ${activeOperators.length} active scoped`
    : "Payments Integration unreachable";
  el.depositMetric.textContent = state.paymentsAvailable ? receivedDeposits : "Offline";
  el.depositMetricNote.textContent = state.paymentsAvailable ? `${settledDeposits} settled, ${approvedDeposits} finance-approved` : "Payments ledger unavailable";
  el.cashExposureMetric.textContent = money(cashTotals.net);
  el.cashExposureMetricNote.textContent = `${money(cashTotals.expected)} platform expected, ${money(cashTotals.remitted)} Monnify received`;
  el.lastWebhookAt.textContent = state.paymentsHealth?.last_webhook_at ? new Date(state.paymentsHealth.last_webhook_at).toLocaleString() : "None";
  el.paymentsContext.textContent = state.paymentsAvailable
    ? `Payments Integration is online in ${state.paymentsHealth.provider_mode} mode. ${provisionedOperators.length} of ${activeOperators.length} active scoped operators have reserved accounts.`
    : "Payments Integration is offline or not configured. Finance can still review operational context, but collections tests are unavailable.";
  el.runSandboxTest.disabled = !financeCanMutate || !state.paymentsAvailable || state.paymentsHealth?.provider_mode !== "simulated" || !activeOperators.length;
  el.runSandboxTest.title = financeCanMutate ? "" : "Requires an active Finance role assignment.";
  el.closePeriod.disabled = !financeCanMutate || !state.paymentsAvailable || !state.transactions.length || periodIsClosed;
  el.closePeriod.textContent = periodIsClosed ? "Period closed" : "Close selected period";
  el.closePeriod.title = financeCanMutate ? "" : "Requires an active Finance role assignment.";
  el.periodCloseBanner.className = `period-banner ${periodIsClosed ? "closed" : cashTotals.shortfalls ? "warning" : ""}`;
  el.periodCloseBanner.innerHTML = periodIsClosed ? `
    <div><strong>Accounting period locked</strong><small>${escapeHtml(selectedPeriodClose.status.replaceAll("_", " "))} · ${new Date(selectedPeriodClose.created_at).toLocaleString()}</small></div>
    <div><span>Deposits</span><strong>${selectedPeriodClose.deposit_count}</strong></div>
    <div><span>Approved</span><strong>${selectedPeriodClose.finance_approved_count}</strong></div>
    <div><span>Exceptions</span><strong>${selectedPeriodClose.exception_count}</strong><small>${Number(selectedPeriodClose.ops_exception_count || 0)} cash</small></div>
    <div><span>Total received</span><strong>${money(selectedPeriodClose.total_amount_ngn)}</strong></div>
  ` : `
    <div><strong>Open for Finance review</strong><small>Adjustments and evidence can still be recorded for ${escapeHtml(state.operatingDate)}${state.dateFrom !== state.dateTo ? ` (period close acts on the To date; totals cover ${escapeHtml(state.dateFrom)} to ${escapeHtml(state.dateTo)})` : ""}.</small></div>
    <div><span>Expected</span><strong>${money(cashTotals.expected)}</strong></div>
    <div><span>Received</span><strong>${money(cashTotals.remitted)}</strong></div>
    <div><span>Adjustments</span><strong>${money(cashTotals.adjustments)}</strong></div>
    <div><span>Exceptions</span><strong>${opsExceptionCount}</strong><small>${money(cashTotals.net)} variance</small></div>
  `;

  const cashGroups = [...state.cashStatus.reduce((groups, row) => {
    if (!groups.has(row.amoeba_id)) groups.set(row.amoeba_id, []);
    groups.get(row.amoeba_id).push(row);
    return groups;
  }, new Map()).entries()].sort((a, b) => amoebaName(a[0]).localeCompare(amoebaName(b[0])));
  const closeoutKey = (row) => `${String(row.record_date).slice(0, 10)}:${row.amoeba_id}`;
  const closeouts = new Map(state.closeouts.map((item) => [closeoutKey(item), item]));
  el.cashSummaryList.innerHTML = cashGroups.length ? cashGroups.map(([amoebaId, rows]) => {
    const totals = rows.reduce((memo, row) => {
      memo.expected += Number(row.expected_cash_ngn || 0);
      memo.remitted += Number(row.remitted_cash_ngn || 0);
      memo.net += Number(row.net_position_ngn || 0);
      memo.shortfalls += row.cash_status === "shortfall" ? 1 : 0;
      memo.credits += row.cash_status === "in_credit" ? 1 : 0;
      return memo;
    }, { expected: 0, remitted: 0, net: 0, shortfalls: 0, credits: 0 });
    const closeout = closeouts.get(`${state.operatingDate}:${amoebaId}`);
    const statusClass = totals.shortfalls ? "critical" : totals.credits ? "attention" : "";
    return `
      <article class="summary-card ${statusClass}">
        <div class="card-heading"><div><strong>${escapeHtml(amoebaName(amoebaId))}</strong><small>${rows.length} scoped operators</small></div><span class="pill ${closeout ? "" : "pending"}">${escapeHtml(closeout?.status || "pending closeout")}</span></div>
        <div class="card-kpis">
          <span><strong>${money(totals.expected)}</strong> platform expected</span>
          <span><strong>${money(totals.remitted)}</strong> Monnify received</span>
          <span><strong>${money(totals.net)}</strong> variance</span>
          <span><strong>${totals.shortfalls}</strong> shortfalls</span>
        </div>
      </article>`;
  }).join("") : '<div class="empty">No cash exposure is visible for this operating date.</div>';

  const cashExceptions = state.cashStatus.filter((row) => ["shortfall", "in_credit"].includes(row.cash_status) || Number(row.source_variance_ngn) > 100);
  const adjustmentsByRow = state.cashAdjustments.reduce((groups, item) => {
    const key = adjustmentKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
    return groups;
  }, new Map());
  const adjustmentSummary = (row) => {
    const latest = adjustmentsByRow.get(adjustmentKey(row))?.[0];
    if (!latest) return row.cash_status.replaceAll("_", " ");
    return latest.evidence_reference
      ? `${latest.reason} · Evidence: ${latest.evidence_reference}`
      : latest.reason;
  };
  el.cashExceptionList.innerHTML = cashExceptions.length ? cashExceptions.map((row) => `
    <article class="data-row alert ${row.cash_status === "shortfall" ? "critical" : ""}">
      <div><strong>${escapeHtml(personName(row.person_id))}</strong><small>${escapeHtml(amoebaName(row.amoeba_id))} · ${escapeHtml(row.vehicle_plate || "No vehicle")}</small></div>
      <div><span class="row-label">Platform expected</span><strong>${money(row.expected_cash_ngn)}</strong><small>${Number(row.payment_report_cash_ngn) > 0
        ? `Higher of two Uber sources — performance ${money(row.performance_cash_ngn)}${row.expected_cash_basis === "performance_report_import" ? " (report import)" : ""} vs payment report ${money(row.payment_report_cash_ngn)}${Number(row.source_variance_ngn) > 100 ? ` · ⚠ sources disagree by ${money(row.source_variance_ngn)}` : ""}`
        : escapeHtml(expectedCashBasis(row.expected_cash_basis))}</small></div>
      <div><span class="row-label">Monnify received</span><strong>${money(row.remitted_cash_ngn)}</strong><small>${row.transaction_count} deposits</small></div>
      <div><span class="row-label">Variance</span><strong>${money(row.net_position_ngn)}</strong><small>${row.adjustment_count || 0} adjustments · ${escapeHtml(adjustmentSummary(row))}</small></div>
      <div class="row-actions"><span class="pill ${row.cash_status === "shortfall" ? "open" : "pending"}">${escapeHtml(row.cash_status.replaceAll("_", " "))}</span><button type="button" class="secondary" ${periodIsClosed || !financeCanMutate ? "disabled" : ""} data-adjust-operator="${escapeHtml(row.operator_id)}">${periodIsClosed ? "Locked" : financeCanMutate ? "Adjust" : "View-only"}</button></div>
    </article>`).join("") : '<div class="empty">No cash shortfalls or credits require Finance review.</div>';

  el.periodCloseList.innerHTML = state.periodCloses.length ? state.periodCloses
    .slice()
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 12)
    .map((close) => {
      const providerExceptions = Number(close.provider_exception_count || 0);
      const opsExceptions = Number(close.ops_exception_count || 0);
      const statusClass = close.status === "closed" ? "" : "open";
      return `
        <article class="data-row ${close.status === "closed" ? "" : "alert"}">
          <div><strong>${escapeHtml(lagosDateString(close.period_start))}</strong><small>Closed ${new Date(close.created_at).toLocaleString()} by ${escapeHtml(close.closed_by_person_id || "unknown")}</small></div>
          <div><span class="row-label">Deposits</span><strong>${close.deposit_count}</strong><small>${close.finance_approved_count} finance-approved</small></div>
          <div><span class="row-label">Received</span><strong>${money(close.total_amount_ngn)}</strong><small>Settlement ${money(close.settlement_amount_ngn)}</small></div>
          <div><span class="row-label">Exceptions</span><strong>${close.exception_count}</strong><small>${providerExceptions} provider · ${opsExceptions} cash</small></div>
          <div><span class="pill ${statusClass}">${escapeHtml(close.status.replaceAll("_", " "))}</span></div>
        </article>`;
    }).join("") : '<div class="empty">No accounting periods have been closed yet.</div>';

  const accountGroups = [...activeOperators.reduce((groups, operator) => {
    if (!groups.has(operator.amoeba_id)) groups.set(operator.amoeba_id, []);
    groups.get(operator.amoeba_id).push(operator);
    return groups;
  }, new Map()).entries()].sort((a, b) => amoebaName(a[0]).localeCompare(amoebaName(b[0])));
  el.operatorAccountList.innerHTML = accountGroups.length ? accountGroups.map(([amoebaId, operators]) => `
    <article class="summary-card attention">
      <div class="card-heading"><div><strong>${escapeHtml(amoebaName(amoebaId))}</strong><small>Reserved-account provisioning</small></div><span class="pill ${state.paymentsAvailable ? "pending" : "unavailable"}">${state.paymentsAvailable ? "Active" : "Offline"}</span></div>
      <div class="card-kpis">
        <span><strong>${operators.length}</strong> active operators</span>
        <span><strong>${operators.filter((operator) => accountByOperator.has(operator.operator_id)).length}</strong> provisioned</span>
        <span><strong>${money(operators.reduce((sum, operator) => sum + Number(accountByOperator.get(operator.operator_id)?.current_balance_ngn || 0), 0))}</strong> balance</span>
        <span><strong>${operators.filter((operator) => !accountByOperator.has(operator.operator_id)).length}</strong> pending</span>
      </div>
      <button type="button" class="secondary" data-open-amoeba="${escapeHtml(amoebaId)}">View operators</button>
    </article>`).join("") : '<div class="empty">No active operators are visible in this Finance scope.</div>';

  el.exceptionList.innerHTML = exceptions.length ? exceptions.map((record) => `
    <article class="data-row alert">
      <div><strong>${escapeHtml(personName(record.person_id))}</strong><small>${escapeHtml(record.plate)} · ${escapeHtml(record.vehicle_type)}</small></div>
      <div><span class="row-label">Fuel</span><strong>${record.fuel_quantity === null ? "Not confirmed" : `${Number(record.fuel_quantity)} ${escapeHtml(record.fuel_unit)}`}</strong><small>Expected ${record.expected_distance_km === null ? "unavailable" : `${Number(record.expected_distance_km)} km`}</small></div>
      <div><span class="row-label">Official distance</span><strong>${record.official_distance_km === null ? "Unavailable" : `${Number(record.official_distance_km)} km`}</strong><small>${escapeHtml(String(record.official_distance_status).replaceAll("_", " "))}</small></div>
      <div><span class="row-label">Tracker</span><strong>${record.tracker_distance_km === null ? "Unavailable" : `${Number(record.tracker_distance_km)} km`}</strong><small>${escapeHtml(String(record.tracker_variance_status).replaceAll("_", " "))}</small></div>
      <div><span class="pill pending">Review</span></div>
    </article>`).join("") : '<div class="empty">No fuel or mileage exceptions currently require Finance review.</div>';
}

document.addEventListener("click", (event) => {
  const adjustButton = event.target.closest("[data-adjust-operator]");
  if (adjustButton) {
    openAdjustmentDialog(adjustButton.dataset.adjustOperator);
    return;
  }
  const button = event.target.closest("[data-open-amoeba]");
  if (!button) return;
  const amoebaId = button.dataset.openAmoeba;
  const operators = state.operators.filter((operator) => operator.operator_status === "active" && operator.amoeba_id === amoebaId);
  const accountByOperator = new Map(state.reservedAccounts.map((account) => [account.operator_id, account]));
  el.operatorDialogTitle.textContent = `${amoebaName(amoebaId)} operators`;
  el.operatorDialogSummary.textContent = `${operators.length} active operators, ${operators.filter((operator) => accountByOperator.has(operator.operator_id)).length} provisioned.`;
  el.operatorDialogList.innerHTML = operators.map((operator) => `
    <article class="data-row">
      <div><strong>${escapeHtml(personName(operator.person_id))}</strong><small>${escapeHtml(operator.vehicle_plate || "No vehicle")}</small></div>
      <div><span class="row-label">Reserved account</span><strong>${escapeHtml(accountByOperator.get(operator.operator_id)?.account_number || "Not provisioned")}</strong><small>${escapeHtml(accountByOperator.get(operator.operator_id)?.bank_name || "")}</small></div>
      <div><span class="row-label">Balance</span><strong>${money(accountByOperator.get(operator.operator_id)?.current_balance_ngn || 0)}</strong><small>Total deposits ${money(accountByOperator.get(operator.operator_id)?.total_deposits_ngn || 0)}</small></div>
      <div><span class="pill ${accountByOperator.has(operator.operator_id) ? "" : "unavailable"}">${accountByOperator.has(operator.operator_id) ? "Provisioned" : "Pending"}</span></div>
      <div></div>
    </article>`).join("");
  el.operatorDialog.showModal();
});

document.addEventListener("click", (event) => {
  if (event.target.closest("[data-close-adjustment]")) el.adjustmentDialog.close();
});

function openAdjustmentDialog(operatorId) {
  const row = state.cashStatus.find((item) => item.operator_id === operatorId);
  if (!row) return;
  if (currentPeriodClose()) {
    el.notice.classList.remove("error");
    el.notice.textContent = `Accounting period ${state.operatingDate} is closed. Adjustments are locked.`;
    return;
  }
  if (!canFinanceMutate()) {
    el.notice.classList.remove("error");
    el.notice.textContent = "This workspace is view-only. Adjustments require an active Finance role assignment.";
    return;
  }
  const isShortfall = row.cash_status === "shortfall";
  el.adjustmentOperatorId.value = operatorId;
  el.adjustmentDialogTitle.textContent = `Adjust ${personName(row.person_id)}`;
  el.adjustmentDialogSummary.textContent = `${amoebaName(row.amoeba_id)} · Current variance ${money(row.net_position_ngn)}. Evidence should point to the receipt, bank statement, or approved correction source.`;
  el.adjustmentType.value = isShortfall ? "credit" : "debit";
  el.adjustmentAmount.value = Math.abs(Number(row.net_position_ngn || 0)).toFixed(2);
  el.adjustmentReason.value = isShortfall ? "Monnify/bank evidence covers shortfall" : "Credit correction reviewed";
  el.adjustmentEvidence.value = "";
  el.adjustmentNotes.value = "";
  el.adjustmentDialog.showModal();
}

let refreshSequence = 0;
async function refresh({ keepRange = false } = {}) {
  // Overlapping refreshes (date-change events + the Refresh button) must not
  // let a slower, staler response repaint over the latest range.
  const ticket = ++refreshSequence;
  connection("", "Connecting");
  el.notice.textContent = "Loading scoped Finance data...";
  const [actorProfile, people, amoebas, operators, allPerformance] = await Promise.all([
    foundation("/identity/v1/me").catch(() => ({ actor_type: "service", person_id: "person_system", scopes: [] })),
    foundation("/identity/v1/people"), foundation("/amoeba/v1/amoebas"), ops("/ops/v1/operators"), ops("/ops/v1/daily-performance")
  ]);
  if (ticket !== refreshSequence) return;
  const dates = [...new Set(allPerformance.data.map((item) => String(item.record_date).slice(0, 10)))].sort().reverse();
  let dateFrom = el.dateFrom.value || el.dateTo.value || today;
  let dateTo = el.dateTo.value || dateFrom;
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom];
  const rangeHasData = dates.some((date) => date >= dateFrom && date <= dateTo);
  if (!rangeHasData && dates.length && !keepRange) {
    dateFrom = dates[0];
    dateTo = dates[0];
  }
  el.dateFrom.value = dateFrom;
  el.dateTo.value = dateTo;
  const range = `date_from=${dateFrom}&date_to=${dateTo}`;
  const operatingDate = dateTo;
  // Cost figures are judged by the month: rent or fuel is not entered every day.
  const costMonth = `${operatingDate.slice(0, 8)}01`;
  const [performance, mileage, cashStatus, cashAdjustments, closeouts, deliveryCustomers, allocatedPrices, costFigures, expenses, fuelIssues] = await Promise.all([
    ops(`/ops/v1/daily-performance?${range}`),
    ops(`/ops/v1/mileage-reconciliations?${range}`),
    ops(`/ops/v1/cash/status?${range}`),
    ops(`/ops/v1/cash/adjustments?${range}`),
    ops(`/ops/v1/daily-closeouts?${range}`),
    ops("/ops/v1/delivery-customers").catch(() => ({ data: [] })),
    ops("/ops/v1/delivery-allocated-prices").catch(() => ({ data: [] })),
    // null = could not be read, which must never look like "not entered".
    ops("/ops/v1/cost-figures").catch(() => null),
    ops(`/ops/v1/expenses?period_start=${costMonth}&period_end=${operatingDate}`).catch(() => ({ data: null })),
    ops(`/ops/v1/fuel-issues?date_from=${costMonth}&date_to=${operatingDate}`).catch(() => ({ data: null }))
  ]);
  let paymentsState = {
    paymentsHealth: null,
    reservedAccounts: [],
    webhookEvents: [],
    transactions: [],
    reconciliationRuns: [],
    periodCloses: [],
    paymentsAvailable: false
  };
  try {
    const [paymentsHealth, reservedAccounts, webhookEvents, transactions, reconciliationRuns, periodCloses] = await Promise.all([
      request(paymentsBase, "/health"),
      payments("/payments/v1/reserved-accounts"),
      payments("/payments/v1/webhook-events"),
      payments("/payments/v1/transactions"),
      payments("/payments/v1/reconciliation-runs"),
      payments("/payments/v1/accounting-period-closes")
    ]);
    paymentsState = {
      paymentsHealth,
      reservedAccounts: reservedAccounts.data || [],
      webhookEvents: webhookEvents.data || [],
      transactions: transactions.data || [],
      reconciliationRuns: reconciliationRuns.data || [],
      periodCloses: periodCloses.data || [],
      paymentsAvailable: true
    };
  } catch {
    paymentsState.paymentsAvailable = false;
  }
  if (ticket !== refreshSequence) return;
  Object.assign(state, {
    people: people.data,
    amoebas: amoebas.data,
    operators: operators.data,
    performance: performance.data,
    mileage: mileage.data,
    cashStatus: cashStatus.data,
    cashAdjustments: cashAdjustments.data,
    closeouts: closeouts.data,
    deliveryCustomers: deliveryCustomers.data || [],
    allocatedPrices: allocatedPrices.data || [],
    costFigures,
    expenses: expenses.data,
    fuelIssues: fuelIssues.data,
    actorProfile,
    operatingDate,
    dateFrom,
    dateTo,
    ...paymentsState
  });
  render();
  connection("connected", "Scoped APIs connected");
  el.notice.textContent = state.lastSandboxMessage || (state.paymentsAvailable
    ? `Finance visibility follows active role assignments. ${accessModeLabel()} access is active. Payments Integration is connected for Phase 4D cash closeout testing.`
    : `Finance visibility follows active role assignments. ${accessModeLabel()} access is active. Payments Integration is not currently reachable.`);
}

// Sticky date-range bar: presets + custom range. el.dateFrom / el.dateTo stay
// the single source of truth read by refresh().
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
function detectPreset() {
  const from = el.dateFrom.value, to = el.dateTo.value;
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
  if (name === "today") { el.dateFrom.value = today; el.dateTo.value = today; }
  else if (name === "7d") { el.dateFrom.value = isoAddDays(today, -6); el.dateTo.value = today; }
  else if (name === "month") { el.dateFrom.value = monthStartIso(today); el.dateTo.value = today; }
  highlightPreset(name);
  try { await refresh({ keepRange: true }); updateRangeLabel(); } catch (error) { showError(error); }
});

document.getElementById("refreshButton").addEventListener("click", () => refresh().then(updateRangeLabel).catch(showError));
el.runSandboxTest.addEventListener("click", () => runSandboxTest().catch(showError));
el.closePeriod.addEventListener("click", () => closeSelectedPeriod().catch(showError));
el.exportCashCsv.addEventListener("click", exportCashCsv);
el.exportAccountsCsv.addEventListener("click", exportAccountsCsv);
el.exportEarningsCsv.addEventListener("click", exportEarnings);
el.adjustmentForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAdjustment().catch(showError);
});
const paymentRecordForm = document.getElementById("paymentRecordForm");
function syncPaymentRecordForm() {
  if (!paymentRecordForm) return;
  paymentRecordForm.elements.operator_id.innerHTML = state.operators.map((operator) =>
    `<option value="${escapeHtml(operator.operator_id)}">${escapeHtml(personName(operator.person_id))}</option>`).join("");
  const registrations = new Map();
  for (const operator of state.operators) {
    for (const registration of operator.platform_registrations || []) {
      registrations.set(registration.platform_account_id, registration.platform_display_name);
    }
  }
  paymentRecordForm.elements.platform_account_id.innerHTML = [...registrations.entries()].map(([id, name]) =>
    `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
  if (!paymentRecordForm.elements.record_date.value) paymentRecordForm.elements.record_date.value = state.operatingDate || today;
}
paymentRecordForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(paymentRecordForm));
  try {
    await request(opsBase, "/ops/v1/platform-payment-records", {
      method: "POST",
      idempotencyKey: `payrec-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      body: {
        operator_id: values.operator_id,
        platform_account_id: values.platform_account_id,
        record_date: values.record_date,
        amount_ngn: Number(values.amount_ngn),
        transaction_count: values.transaction_count ? Number(values.transaction_count) : null,
        source: "manual"
      }
    });
    paymentRecordForm.reset();
    await refresh();
    el.notice.textContent = "Payment-report total saved — expected cash now uses the higher source.";
    el.notice.classList.remove("error");
  } catch (error) { showError(error); }
});

/* ---------- Uber Payment Transactions CSV import ---------- */

// Minimal CSV parser that honours quoted fields (Uber's cash column
// contains commas inside quotes).
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') inQuotes = false;
      else field += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field); field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

// "(3,700.00)" -> 3700; " -   " -> 0. Uber shows collected cash in
// accounting notation; we want the magnitude the driver holds.
function parseUberCash(value) {
  const cleaned = String(value || "").replaceAll(",", "").replace(/[()\s₦]/g, "").replace("-", "");
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? Math.abs(amount) : 0;
}

document.getElementById("paymentCsvInput")?.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  const statusEl = document.getElementById("paymentCsvStatus");
  if (!file) return;
  statusEl.textContent = "Reading file…";
  try {
    if (!state.operators.length) throw new Error("Operator roster is still loading — wait for the console to connect, then re-select the file.");
    const rows = parseCsv(await file.text());
    const headers = rows[0].map((header) => header.trim().toLowerCase());
    const column = (pattern) => headers.findIndex((header) => pattern.test(header));
    const uuidCol = column(/^driver uuid$/);
    const firstCol = column(/^driver first name$/);
    const lastCol = column(/^driver surname$/);
    const dateCol = column(/^vs reporting$/);
    const cashCol = column(/payouts\s*:\s*cash collected/);
    if (dateCol < 0 || cashCol < 0) throw new Error("This does not look like an Uber Payment Transactions export (missing 'vs reporting' or 'Cash collected' columns).");

    // operator lookup: Uber driver UUID via platform registrations, then name
    const byExternalId = new Map();
    const byName = new Map();
    for (const operator of state.operators) {
      const registrations = operator.platform_registrations || [];
      const uber = registrations.find((registration) => /uber/i.test(registration.platform_display_name || "")) || registrations[0];
      for (const registration of registrations) {
        byExternalId.set(String(registration.platform_operator_id).toLowerCase(), { operator, registration });
      }
      if (uber) byName.set(personName(operator.person_id).toLowerCase().replace(/\s+/g, " "), { operator, registration: uber });
    }

    const totals = new Map();
    const unmatched = new Set();
    for (const row of rows.slice(1)) {
      const cash = parseUberCash(row[cashCol]);
      if (!cash) continue;
      const date = String(row[dateCol] || "").trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const uuid = String(row[uuidCol] || "").trim().toLowerCase();
      const fullName = `${String(row[firstCol] || "").trim()} ${String(row[lastCol] || "").trim()}`.toLowerCase().replace(/\s+/g, " ");
      const reversedName = `${String(row[lastCol] || "").trim()} ${String(row[firstCol] || "").trim()}`.toLowerCase().replace(/\s+/g, " ");
      const match = byExternalId.get(uuid) || byName.get(fullName) || byName.get(reversedName);
      if (!match) { unmatched.add(fullName || uuid); continue; }
      const key = `${match.operator.operator_id}|${match.registration.platform_account_id}|${date}`;
      const entry = totals.get(key) || { amount: 0, count: 0, match, date };
      entry.amount += cash; entry.count += 1;
      totals.set(key, entry);
    }
    if (!totals.size) throw new Error("No matching cash rows found in the file.");

    statusEl.textContent = `Saving ${totals.size} daily totals…`;
    for (const entry of totals.values()) {
      await request(opsBase, "/ops/v1/platform-payment-records", {
        method: "POST",
        idempotencyKey: `payrec-import-${entry.match.operator.operator_id}-${entry.date}-${Date.now()}`,
        body: {
          operator_id: entry.match.operator.operator_id,
          platform_account_id: entry.match.registration.platform_account_id,
          record_date: entry.date,
          amount_ngn: Math.round(entry.amount * 100) / 100,
          transaction_count: entry.count,
          source: "import",
          notes: `Imported from ${file.name}`
        }
      });
    }
    const drivers = new Set([...totals.values()].map((entry) => entry.match.operator.operator_id)).size;
    // Jump the console to the imported days so the results are visible
    // immediately — imports usually cover past dates, not today.
    const importedDates = [...totals.values()].map((entry) => entry.date).sort();
    el.dateFrom.value = importedDates[0];
    el.dateTo.value = importedDates[importedDates.length - 1];
    statusEl.textContent = `✓ Imported ${totals.size} daily totals for ${drivers} driver${drivers === 1 ? "" : "s"} — showing ${importedDates[0]}${importedDates[0] === importedDates[importedDates.length - 1] ? "" : ` to ${importedDates[importedDates.length - 1]}`} below.`
      + (unmatched.size ? ` ⚠ Unmatched (fix names/UUIDs in the roster): ${[...unmatched].slice(0, 5).join(", ")}${unmatched.size > 5 ? "…" : ""}` : "");
    event.target.value = "";
    await refresh({ keepRange: true });
  } catch (error) {
    statusEl.textContent = `Import failed: ${error.message}`;
  }
});

/* ---------- Uber performance CSV import (first source) ---------- */
// The performance export has no date column, so the user must declare the
// period it covers before the file picker unlocks; the figures are saved
// against exactly that period.

const perfPeriodStart = document.getElementById("perfPeriodStart");
const perfPeriodEnd = document.getElementById("perfPeriodEnd");
const performanceCsvInput = document.getElementById("performanceCsvInput");
const performanceCsvStatus = document.getElementById("performanceCsvStatus");

function performancePeriod() {
  let start = perfPeriodStart?.value || "";
  let end = perfPeriodEnd?.value || "";
  if (start && end && start > end) [start, end] = [end, start];
  return start && end ? { start, end } : null;
}

function syncPerformanceImportLock() {
  if (!performanceCsvInput) return;
  const period = performancePeriod();
  performanceCsvInput.disabled = !period;
  if (!period) {
    performanceCsvStatus.textContent = "Enter the covered period above to unlock the file picker.";
  } else if (performanceCsvStatus.textContent.startsWith("Enter the covered period")) {
    performanceCsvStatus.textContent = `Figures will be recorded as covering ${period.start} to ${period.end}.`;
  }
}
perfPeriodStart?.addEventListener("change", syncPerformanceImportLock);
perfPeriodEnd?.addEventListener("change", syncPerformanceImportLock);

const normalizePhone = (value) => String(value || "").replace(/\D/g, "").slice(-10);

performanceCsvInput?.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  performanceCsvStatus.textContent = "Reading file…";
  try {
    const period = performancePeriod();
    if (!period) throw new Error("Enter the period this export covers first — the file itself has no dates.");
    if (!state.operators.length) throw new Error("Operator roster is still loading — wait for the console to connect, then re-select the file.");
    const rows = parseCsv(await file.text());
    const headers = rows[0].map((header) => header.trim().toLowerCase());
    const column = (pattern) => headers.findIndex((header) => pattern.test(header));
    const firstCol = column(/^driver first name$/);
    const lastCol = column(/^driver surname$/);
    const phoneCol = column(/^driver phone$/);
    const cashCol = column(/^cash collected$/);
    if (cashCol < 0) throw new Error("This does not look like an Uber performance export (missing the 'Cash Collected' column).");

    // operator lookup: phone digits first, then name (either order)
    const byPhone = new Map();
    const byName = new Map();
    for (const operator of state.operators) {
      const registrations = operator.platform_registrations || [];
      const uber = registrations.find((registration) => /uber/i.test(registration.platform_display_name || "")) || registrations[0];
      if (!uber) continue;
      const person = state.people.find((item) => item.person_id === operator.person_id);
      const phone = normalizePhone(person?.phone || person?.phone_number || "");
      if (phone) byPhone.set(phone, { operator, registration: uber });
      byName.set(personName(operator.person_id).toLowerCase().replace(/\s+/g, " "), { operator, registration: uber });
    }

    const saves = [];
    const unmatched = new Set();
    for (const row of rows.slice(1)) {
      const cash = parseUberCash(row[cashCol]);
      if (!cash) continue;
      const phone = normalizePhone(row[phoneCol]);
      const fullName = `${String(row[firstCol] || "").trim()} ${String(row[lastCol] || "").trim()}`.toLowerCase().replace(/\s+/g, " ");
      const reversedName = `${String(row[lastCol] || "").trim()} ${String(row[firstCol] || "").trim()}`.toLowerCase().replace(/\s+/g, " ");
      const match = (phone && byPhone.get(phone)) || byName.get(fullName) || byName.get(reversedName);
      if (!match) { unmatched.add(fullName || phone); continue; }
      saves.push({ match, cash });
    }
    if (!saves.length) throw new Error("No matching cash rows found in the file.");

    performanceCsvStatus.textContent = `Saving ${saves.length} driver totals for ${period.start} to ${period.end}…`;
    for (const entry of saves) {
      await request(opsBase, "/ops/v1/performance-cash-records", {
        method: "POST",
        idempotencyKey: `perfrec-import-${entry.match.operator.operator_id}-${period.start}-${period.end}-${Date.now()}`,
        body: {
          operator_id: entry.match.operator.operator_id,
          platform_account_id: entry.match.registration.platform_account_id,
          period_start: period.start,
          period_end: period.end,
          amount_ngn: entry.cash,
          source: "import",
          notes: `Imported from ${file.name}`
        }
      });
    }
    // Jump to the declared period so the imported figures show at once.
    el.dateFrom.value = period.start;
    el.dateTo.value = period.end;
    performanceCsvStatus.textContent = `✓ Imported ${saves.length} driver totals covering ${period.start} to ${period.end} — showing that range below.`
      + (unmatched.size ? ` ⚠ Unmatched (fix phones/names in the roster): ${[...unmatched].slice(0, 5).join(", ")}${unmatched.size > 5 ? "…" : ""}` : "");
    event.target.value = "";
    await refresh({ keepRange: true });
  } catch (error) {
    performanceCsvStatus.textContent = `Import failed: ${error.message}`;
  }
});

const rangeChanged = () => {
  highlightPreset("custom");
  refresh({ keepRange: true }).then(updateRangeLabel).catch(showError);
};
el.dateFrom.addEventListener("change", rangeChanged);
el.dateTo.addEventListener("change", rangeChanged);
function showError(error) { unlockSubmitButtons(); connection("error", "API error"); el.notice.textContent = error.message; el.notice.classList.add("error"); }

function exportCashCsv() {
  const closeoutKey = (row) => `${String(row.record_date).slice(0, 10)}:${row.amoeba_id}`;
  const closeouts = new Map(state.closeouts.map((item) => [closeoutKey(item), item]));
  const adjustmentsByRow = state.cashAdjustments.reduce((groups, item) => {
    const key = adjustmentKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
    return groups;
  }, new Map());
  const headers = [
    "operating_date", "amoeba", "operator", "vehicle_plate", "platform_expected_ngn",
    "monnify_received_ngn", "finance_adjustment_ngn", "net_position_ngn", "cash_status",
    "expected_cash_basis", "deposit_count", "latest_paid_at", "adjustment_count",
    "latest_adjustment_reason", "latest_evidence_reference", "closeout_status"
  ];
  const rows = state.cashStatus
    .slice()
    .sort((a, b) => amoebaName(a.amoeba_id).localeCompare(amoebaName(b.amoeba_id)) || personName(a.person_id).localeCompare(personName(b.person_id)))
    .map((row) => [
      String(row.record_date).slice(0, 10),
      amoebaName(row.amoeba_id),
      personName(row.person_id),
      row.vehicle_plate || "",
      row.expected_cash_ngn || 0,
      row.remitted_cash_ngn || 0,
      row.adjustment_ngn || 0,
      row.net_position_ngn || 0,
      row.cash_status || "",
      expectedCashBasis(row.expected_cash_basis),
      row.transaction_count || 0,
      row.latest_paid_at || "",
      row.adjustment_count || 0,
      adjustmentsByRow.get(adjustmentKey(row))?.[0]?.reason || "",
      adjustmentsByRow.get(adjustmentKey(row))?.[0]?.evidence_reference || "",
      closeouts.get(`${String(row.record_date).slice(0, 10)}:${row.amoeba_id}`)?.status || "pending_closeout"
    ]);
  downloadCsv(`fleximotion-cash-closeout-${state.operatingDate || today}.csv`, headers, rows);
}

function exportAccountsCsv() {
  const activeOperators = state.operators.filter((operator) => operator.operator_status === "active");
  const accountByOperator = new Map(state.reservedAccounts.map((account) => [account.operator_id, account]));
  const headers = [
    "amoeba", "operator", "operator_id", "vehicle_plate", "provisioning_status",
    "account_number", "account_name", "bank_name", "provider", "current_balance_ngn",
    "total_deposits_ngn", "last_deposit_at"
  ];
  const rows = activeOperators
    .slice()
    .sort((a, b) => amoebaName(a.amoeba_id).localeCompare(amoebaName(b.amoeba_id)) || personName(a.person_id).localeCompare(personName(b.person_id)))
    .map((operator) => {
      const account = accountByOperator.get(operator.operator_id);
      return [
        amoebaName(operator.amoeba_id),
        personName(operator.person_id),
        operator.operator_id,
        operator.vehicle_plate || "",
        account ? "provisioned" : "pending",
        account?.account_number || "",
        account?.account_name || "",
        account?.bank_name || "",
        account?.provider || "",
        account?.current_balance_ngn || 0,
        account?.total_deposits_ngn || 0,
        account?.last_deposit_at || ""
      ];
    });
  downloadCsv(`fleximotion-reserved-accounts-${state.operatingDate || today}.csv`, headers, rows);
}

async function submitAdjustment() {
  if (!canFinanceMutate()) throw new Error("This action requires an active Finance role assignment.");
  if (currentPeriodClose()) throw new Error("This accounting period is closed. Adjustments are locked.");
  const operatorId = el.adjustmentOperatorId.value;
  const row = state.cashStatus.find((item) => item.operator_id === operatorId);
  if (!row) throw new Error("Cash row is no longer available. Refresh and try again.");
  const type = el.adjustmentType.value;
  const rawAmount = Number(el.adjustmentAmount.value || 0);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) throw new Error("Adjustment amount must be greater than zero.");
  const signedAmount = type === "debit" ? -rawAmount : rawAmount;
  el.notice.classList.remove("error");
  el.notice.textContent = `Saving finance adjustment for ${personName(row.person_id)}...`;
  await request(opsBase, "/ops/v1/cash/adjustments", {
    method: "POST",
    idempotencyKey: `finance-adjustment-${operatorId}-${state.operatingDate || today}-${Date.now()}`,
    body: {
      operator_id: operatorId,
      adjustment_date: state.operatingDate || today,
      amount_ngn: signedAmount,
      adjustment_type: type,
      reason: el.adjustmentReason.value,
      evidence_reference: el.adjustmentEvidence.value || null,
      notes: el.adjustmentNotes.value || null
    }
  });
  el.adjustmentDialog.close();
  state.lastSandboxMessage = `Finance adjustment saved for ${personName(row.person_id)}.`;
  await refresh();
}

async function runSandboxTest() {
  if (!canFinanceMutate()) throw new Error("This action requires an active Finance role assignment.");
  const activeOperators = state.operators.filter((operator) => operator.operator_status === "active");
  const operator = activeOperators.find((item) => !state.reservedAccounts.some((account) => account.operator_id === item.operator_id)) || activeOperators[0];
  if (!operator) throw new Error("No active operator is available for a sandbox test.");
  el.notice.classList.remove("error");
  el.notice.textContent = `Running sandbox deposit test for ${personName(operator.person_id)}...`;
  const account = await payments(`/payments/v1/operators/${operator.operator_id}/reserved-account`, {
    method: "POST",
    idempotencyKey: `finance-console-provision-${operator.operator_id}`,
    body: {
      customer_name: personName(operator.person_id),
      customer_email: `${operator.operator_id}@sandbox.fleximotion.example`,
      amoeba_id: operator.amoeba_id
    }
  });
  const reference = `finance-console-${operator.operator_id}-${Date.now()}`;
  await payments("/payments/v1/test/simulate-deposit", {
    method: "POST",
    idempotencyKey: reference,
    body: {
      operator_id: operator.operator_id,
      amount_ngn: 5000,
      transaction_reference: reference,
      paid_at: new Date().toISOString()
    }
  });
  await payments("/payments/v1/reconciliation-runs", {
    method: "POST",
    idempotencyKey: `finance-console-reconcile-${reference}`,
    body: {
      period_start: `${state.operatingDate || today}T00:00:00+01:00`,
      period_end: `${state.operatingDate || today}T23:59:59+01:00`
    }
  });
  state.lastSandboxMessage = `Sandbox deposit delivered through ${account.bank_name || "Monnify Sandbox Bank"} account ${account.account_number}.`;
  el.notice.textContent = state.lastSandboxMessage;
  await refresh();
}

async function closeSelectedPeriod() {
  if (!canFinanceMutate()) throw new Error("This action requires an active Finance role assignment.");
  if (currentPeriodClose()) {
    state.lastSandboxMessage = `Accounting period ${state.operatingDate} is already closed.`;
    await refresh();
    return;
  }
  const periodStart = `${state.operatingDate || today}T00:00:00+01:00`;
  const periodEnd = `${state.operatingDate || today}T23:59:59+01:00`;
  const opsExceptionCount = state.cashStatus.filter((row) => ["shortfall", "in_credit"].includes(row.cash_status)).length;
  el.notice.classList.remove("error");
  el.notice.textContent = opsExceptionCount
    ? `Running reconciliation and closing with ${opsExceptionCount} cash exceptions...`
    : "Running reconciliation and closing the selected period...";
  await payments("/payments/v1/reconciliation-runs", {
    method: "POST",
    idempotencyKey: `finance-console-reconcile-period-${state.operatingDate || today}`,
    body: { period_start: periodStart, period_end: periodEnd }
  });
  const latestTransactions = await payments("/payments/v1/transactions");
  const periodTransactions = (latestTransactions.data || []).filter((transaction) => {
    const paidAt = new Date(transaction.paid_at).getTime();
    return paidAt >= new Date(periodStart).getTime() && paidAt <= new Date(periodEnd).getTime();
  });
  for (const transaction of periodTransactions.filter((item) => item.status === "reconciled")) {
    await payments(`/payments/v1/transactions/${encodeURIComponent(transaction.transaction_reference)}/settle`, {
      method: "POST",
      idempotencyKey: `finance-console-settle-${transaction.transaction_reference}`,
      body: { notes: "Finance console period close." }
    });
  }
  const afterSettlement = await payments("/payments/v1/transactions");
  const approvalTransactions = (afterSettlement.data || []).filter((transaction) => {
    const paidAt = new Date(transaction.paid_at).getTime();
    return paidAt >= new Date(periodStart).getTime() && paidAt <= new Date(periodEnd).getTime()
      && transaction.status === "settled";
  });
  for (const transaction of approvalTransactions) {
    await payments(`/payments/v1/transactions/${encodeURIComponent(transaction.transaction_reference)}/finance-approve`, {
      method: "POST",
      idempotencyKey: `finance-console-approve-${transaction.transaction_reference}`,
      body: { notes: "Finance console period close." }
    });
  }
  const close = await payments("/payments/v1/accounting-period-closes", {
    method: "POST",
    idempotencyKey: `finance-console-period-close-${state.operatingDate || today}`,
    body: {
      period_start: periodStart,
      period_end: periodEnd,
      ops_exception_count: opsExceptionCount,
      notes: opsExceptionCount
        ? `Closed from Finance console with ${opsExceptionCount} Ops cash exceptions still visible.`
        : "Closed from Finance console."
    }
  });
  state.lastSandboxMessage = `Accounting period ${close.status.replaceAll("_", " ")} with ${close.deposit_count} deposits and ${close.exception_count} exceptions.`;
  await refresh();
}

/* ---------- delivery pricing (commercial; moved here from ops-admin) ----------
   Finance owns contract + allocated prices. Writes hit requireFinanceMutation on
   the server; the UI also hides the editors for a view-only (manager) actor. */
const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const idem = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function allocatedStatus(price, sameScope) {
  const today = lagosToday();
  const from = String(price.effective_from || "").slice(0, 10);
  const to = price.effective_to ? String(price.effective_to).slice(0, 10) : null;
  if (from && from > today) return "scheduled";
  if (to && to < today) return "superseded";
  const started = sameScope
    .map((r) => String(r.effective_from || "").slice(0, 10))
    .filter((d) => d && d <= today).sort();
  const latest = started[started.length - 1];
  return from === latest ? "current" : "superseded";
}

const longDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" });

// Flags every cost figure nobody has entered yet, so a missing cost is never
// read as a cost of zero. The server checks every day since work began.
function renderCostGaps() {
  const month = new Date(`${state.operatingDate}T00:00:00`).toLocaleDateString("en-NG", { month: "long", year: "numeric" });
  const canEnter = canFinanceMutate();
  const missingFigures = state.costFigures?.missing || [];
  const figureItem = (label, key, where = "Enter it below") => {
    const gap = missingFigures.find((item) => item.key === key);
    return {
      label, unread: !state.costFigures, missing: Boolean(gap),
      detail: gap ? `Not entered for ${gap.missing_days === gap.total_days ? "any day" : `${gap.missing_days} days`} since ${longDate(gap.first_missing_date)}` : "",
      where: canEnter ? where : "Finance, an owner or an admin enters it here"
    };
  };
  const fuelExpenses = state.expenses?.filter((item) => item.category === "fuel");
  const runningExpenses = state.expenses?.filter((item) => item.category !== "fuel");
  // The figures profit cannot do without stay in a banner until they are entered.
  el.costBanner.hidden = !missingFigures.length;
  if (missingFigures.length) {
    const names = missingFigures.map((item) => item.label.toLowerCase());
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    el.costBannerTitle.textContent = `Profit is overstated: ${list} not entered`;
    el.costBannerText.textContent = `Missing since ${longDate(missingFigures.map((item) => item.first_missing_date).sort()[0])}. Once entered, past profit is recalculated automatically.`;
    el.costBannerButton.hidden = !canEnter;
  }
  const items = [
    figureItem("Total daily overhead", "daily_overhead_ngn"),
    figureItem("Total admin staff daily cost", "admin_staff_daily_cost_ngn"),
    figureItem("Package rate", "package_rate", "Set it under Delivery pricing, dated from the first day missing"),
    {
      label: "Running expenses", unread: state.expenses === null, missing: !runningExpenses?.length,
      detail: `None entered for ${month}`, where: canEnter ? "Enter it below, under record an expense" : "Finance, a manager, an owner or an admin enters it"
    },
    {
      label: "Fuel", unread: state.expenses === null, missing: !fuelExpenses?.length,
      detail: `None entered for ${month}${state.fuelIssues?.length ? ". Fuel logged by supervisors is not in the P&L yet" : ""}`,
      where: canEnter ? "Enter it below, under record an expense" : "Finance, a manager, an owner or an admin enters it"
    }
  ];
  const gaps = items.filter((item) => item.unread || item.missing);
  const missing = gaps.filter((item) => !item.unread);
  el.costGapsTitle.textContent = missing.length
    ? `${missing.length} cost ${missing.length === 1 ? "figure" : "figures"} not entered`
    : gaps.length ? "Some cost figures could not be checked" : "All key cost figures have been entered";
  el.costGapsContext.textContent = gaps.length
    ? "Profit and breakeven figures are incomplete until these are entered."
    : "Overhead and admin staff cost are entered for every day, and this month has fuel and running expenses.";
  el.costGapsList.innerHTML = gaps.map((item) => `
    <article class="data-row alert ${item.unread ? "" : "critical"}">
      <div><strong>${item.label}</strong><small>${item.unread ? "Could not be checked. Refresh to try again" : escapeHtml(item.detail)}</small></div>
      <div><small>${item.unread ? "" : item.where}</small></div>
    </article>`).join("");
  el.costEntry.hidden = !canEnter;
  if (!el.expenseAmoeba.options.length && state.costFigures) fillCostForms();
  el.expenseList.innerHTML = state.expenses === null
    ? '<div class="empty">Expenses could not be loaded.</div>'
    : state.expenses.map((item) => `
    <article class="data-row">
      <div><strong>${escapeHtml(item.category)}</strong><small>${escapeHtml(item.description || "No description")}</small></div>
      <div><strong>${item.amoeba_id ? escapeHtml(amoebaName(item.amoeba_id)) : "Whole company"}</strong><small>${escapeHtml(String(item.expense_date).slice(0, 10))}</small></div>
      <div><strong>${money(item.amount_ngn)}</strong></div>
    </article>`).join("") || `<div class="empty">None entered for ${month}.</div>`;
}

// Start both forms from what is already in force. Runs on first load and after
// a save, never on a plain refresh, so it cannot wipe half-typed figures.
const costFields = ["daily_overhead_ngn", "admin_staff_daily_cost_ngn"];
function fillCostForms() {
  const daily = el.dailyCostForm.elements;
  const current = state.costFigures?.current || {};
  for (const field of costFields) daily[field].value = current[field] || "";
  // Start where the first gap is, so nothing before it is left out.
  daily.effective_from.value = state.costFigures?.suggested_from || today;
  el.expenseForm.reset();
  el.expenseForm.elements.expense_date.value = today;
  el.expenseAmoeba.innerHTML = '<option value="">Whole company (shared by headcount)</option>'
    + state.amoebas.map((item) => `<option value="${escapeHtml(item.amoeba_id)}">${escapeHtml(item.name)}</option>`).join("");
}

async function saveCost(path, prefix, body, message) {
  try {
    await request(opsBase, path, { method: "POST", idempotencyKey: idem(prefix), body });
    await refresh({ keepRange: true });
    fillCostForms();
    el.notice.textContent = message;
    el.notice.classList.remove("error");
  } catch (error) { showError(error); }
}

el.dailyCostForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.dailyCostForm));
  // A blank figure is left out, so it stays "not entered" instead of becoming ₦0.
  const figures = Object.fromEntries(costFields.filter((field) => values[field]).map((field) => [field, Number(values[field])]));
  if (!Object.keys(figures).length) return showError(new Error("Enter at least one figure."));
  saveCost("/ops/v1/economics-policies", "daily-costs", {
    policy_name: "Daily costs", ...figures, effective_from: values.effective_from
  }, `Saved. Profit is recalculated from ${longDate(values.effective_from)}.`);
});

el.costBannerButton.addEventListener("click", () => {
  // Only package rates left: those are set under Delivery pricing.
  if (state.costFigures?.missing.every((item) => item.key === "package_rate")) {
    el.allocatedPriceForm.closest("details").open = true;
    el.allocatedPriceForm.scrollIntoView({ block: "center" });
    return;
  }
  el.dailyCostPanel.open = true;
  el.dailyCostPanel.scrollIntoView({ block: "center" });
  el.dailyCostForm.elements.daily_overhead_ngn.focus({ preventScroll: true });
});

el.expenseForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.expenseForm));
  saveCost("/ops/v1/expenses", "expense", {
    ...values,
    amoeba_id: values.amoeba_id || null,
    allocation: values.amoeba_id ? "direct" : "central",
    amount_ngn: Number(values.amount_ngn)
  }, "Expense saved.");
});

function renderPricing() {
  if (!el.deliveryCustomerList) return;
  const canEdit = canFinanceMutate();
  if (el.pricingViewOnly) el.pricingViewOnly.hidden = canEdit;
  if (el.pricingAccessNote) el.pricingAccessNote.textContent = accessModeLabel();
  if (el.deliveryCustomerPanel) el.deliveryCustomerPanel.hidden = !canEdit;
  const allocPanel = el.allocatedPriceForm ? el.allocatedPriceForm.closest("details") : null;
  if (allocPanel) allocPanel.hidden = !canEdit;

  el.deliveryCustomerList.innerHTML = state.deliveryCustomers.length ? state.deliveryCustomers.map((customer) => {
    if (canEdit && state.editingCustomerId === customer.delivery_customer_id) {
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
    const actions = canEdit
      ? `<span class="row-actions"><button type="button" class="linklike" data-edit-customer="${escapeHtml(customer.delivery_customer_id)}">Edit</button> <button type="button" class="linklike danger" data-delete-customer="${escapeHtml(customer.delivery_customer_id)}" data-customer-name="${escapeHtml(customer.name)}">Delete</button></span>`
      : "";
    return `
    <article class="policy-row ${customer.status === "active" ? "" : "superseded"}">
      <div><strong>${escapeHtml(customer.name)}</strong><small>${escapeHtml(customer.contact || "No contact")}</small><span class="pill ${customer.status === "active" ? "" : "superseded"}">${escapeHtml(customer.status)}</span></div>
      <div><strong>₦${Number(customer.contract_price_ngn).toLocaleString()}/package contract</strong><small>Finance-facing; operators see the allocated price only</small>${actions}</div>
    </article>`;
  }).join("") : `<div class="empty">No delivery customers defined yet.</div>`;

  const customerName = new Map(state.deliveryCustomers.map((c) => [c.delivery_customer_id, c.name]));
  const customerSelect = el.allocatedPriceForm ? el.allocatedPriceForm.elements.delivery_customer_id : null;
  if (customerSelect) {
    const current = customerSelect.value;
    customerSelect.innerHTML = `<option value="">Any customer (default)</option>`
      + state.deliveryCustomers.map((c) => `<option value="${escapeHtml(c.delivery_customer_id)}">${escapeHtml(c.name)}</option>`).join("");
    customerSelect.value = current;
  }

  el.allocatedPriceList.innerHTML = state.allocatedPrices.length ? state.allocatedPrices.map((price) => {
    const operatorClass = price.operator_class || "all";
    const sameScope = state.allocatedPrices.filter((row) =>
      (row.operator_class || "all") === operatorClass
      && (row.delivery_customer_id || null) === (price.delivery_customer_id || null));
    const status = allocatedStatus(price, sameScope);
    const classLabel = operatorClass === "all" ? "All" : operatorClass === "driver" ? "Drivers" : "Riders";
    const customerLabel = price.delivery_customer_id ? (customerName.get(price.delivery_customer_id) || "customer") : null;
    const basic = Number(price.daily_basic_ngn || 0);
    const del = canEdit
      ? `<button type="button" class="linklike danger" data-delete-allocated="${escapeHtml(price.allocated_price_id)}" data-price-label="${escapeHtml(classLabel)} ₦${Number(price.price_ngn).toLocaleString()}">Delete</button>`
      : "";
    return `
    <article class="policy-row ${status === "current" ? "" : "superseded"}">
      <div><strong>₦${Number(price.price_ngn).toLocaleString()}/package allocated</strong><small>${classLabel}${customerLabel ? ` · ${escapeHtml(customerLabel)}` : ""}${basic ? ` · ₦${basic.toLocaleString()}/day basic` : ""} · effective from ${escapeHtml(String(price.effective_from).slice(0, 10))}</small></div>
      <div><span class="pill ${status === "current" ? "" : "superseded"}">${status}</span>${del}</div>
    </article>`;
  }).join("") : `<div class="empty">No allocated prices set yet.</div>`;

  const effFrom = el.allocatedPriceForm ? el.allocatedPriceForm.elements.effective_from : null;
  if (effFrom && !effFrom.value) effFrom.value = lagosToday();
}

// Create a delivery customer with its contract price.
el.deliveryCustomerForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.deliveryCustomerForm));
  if (!(Number(values.contract_price_ngn) > 0)) { showError(new Error("A delivery customer needs a contract price.")); return; }
  const automated = values.integration_mode === "api" || values.integration_mode === "headless";
  try {
    await request(opsBase, "/ops/v1/delivery-customers", {
      method: "POST",
      idempotencyKey: idem("dcustomer"),
      body: {
        name: values.name,
        contract_price_ngn: Number(values.contract_price_ngn),
        integration_mode: values.integration_mode,
        connector_provider: automated && values.connector_provider ? String(values.connector_provider).trim() : null,
        status: values.status
      }
    });
    el.deliveryCustomerForm.reset();
    await refresh({ keepRange: true });
    el.notice.textContent = "Delivery customer added.";
    el.notice.classList.remove("error");
  } catch (error) { showError(error); }
});

// Edit / save / delete a delivery customer.
el.deliveryCustomerList?.addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-edit-customer]");
  const cancel = event.target.closest("[data-cancel-customer]");
  const save = event.target.closest("[data-save-customer]");
  const del = event.target.closest("[data-delete-customer]");
  if (edit) { state.editingCustomerId = edit.dataset.editCustomer; render(); return; }
  if (cancel) { state.editingCustomerId = null; render(); return; }
  if (save) {
    const row = save.closest("[data-customer-row]");
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    try {
      await request(opsBase, `/ops/v1/delivery-customers/${save.dataset.saveCustomer}`, {
        method: "PATCH",
        idempotencyKey: idem("dcustomer-edit"),
        body: {
          contract_price_ngn: Number(field("contract_price_ngn").value),
          contact: field("contact").value.trim() || null,
          status: field("status").value
        }
      });
      state.editingCustomerId = null;
      await refresh({ keepRange: true });
      el.notice.textContent = "Delivery customer updated.";
      el.notice.classList.remove("error");
    } catch (error) { showError(error); }
    return;
  }
  if (del) {
    if (!window.confirm(`Delete delivery customer "${del.dataset.customerName}"? This cannot be undone.`)) return;
    try {
      await request(opsBase, `/ops/v1/delivery-customers/${del.dataset.deleteCustomer}`, {
        method: "DELETE", idempotencyKey: idem("dcustomer-del")
      });
      await refresh({ keepRange: true });
      el.notice.textContent = "Delivery customer deleted.";
      el.notice.classList.remove("error");
    } catch (error) { showError(error); }
  }
});

// Set an allocated price.
el.allocatedPriceForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(el.allocatedPriceForm));
  try {
    await request(opsBase, "/ops/v1/delivery-allocated-prices", {
      method: "POST",
      idempotencyKey: idem("allocated"),
      body: {
        price_ngn: Number(values.price_ngn),
        operator_class: values.operator_class,
        daily_basic_ngn: Number(values.daily_basic_ngn || 0),
        delivery_customer_id: values.delivery_customer_id || null,
        effective_from: values.effective_from
      }
    });
    el.allocatedPriceForm.reset();
    el.allocatedPriceForm.elements.effective_from.value = lagosToday();
    await refresh({ keepRange: true });
    el.notice.textContent = "Allocated price saved.";
    el.notice.classList.remove("error");
  } catch (error) { showError(error); }
});

// Delete an allocated-price version.
el.allocatedPriceList?.addEventListener("click", async (event) => {
  const del = event.target.closest("[data-delete-allocated]");
  if (!del) return;
  if (!window.confirm(`Delete allocated price ${del.dataset.priceLabel}? This cannot be undone.`)) return;
  try {
    await request(opsBase, `/ops/v1/delivery-allocated-prices/${del.dataset.deleteAllocated}`, {
      method: "DELETE", idempotencyKey: idem("allocated-del")
    });
    await refresh({ keepRange: true });
    el.notice.textContent = "Allocated price deleted.";
    el.notice.classList.remove("error");
  } catch (error) { showError(error); }
});

refresh().then(syncRangeUI).catch(showError);
