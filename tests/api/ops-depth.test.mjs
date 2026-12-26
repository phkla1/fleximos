import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { completePerson } from "../support/people.mjs";

const port = 4440;
const baseUrl = `http://127.0.0.1:${port}`;
const foundationPort = 4441;
const foundationBaseUrl = `http://127.0.0.1:${foundationPort}`;
const token = "flexi-dev-service-token";
const dbDir = path.join(tmpdir(), `fleximos-ops-depth-test-${Date.now()}`);
const mediaDir = path.join(tmpdir(), `fleximos-ops-depth-media-${Date.now()}`);
const foundationDbDir = path.join(tmpdir(), `fleximos-ops-depth-auth-test-${Date.now()}`);
let server;
let foundationServer;

async function startServer() {
  foundationServer = spawn("node", ["apps/api-foundation/server.mjs"], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: {
      ...process.env,
      FLEXI_SEED_DEMO: "true",
      PORT: String(foundationPort),
      HOST: "127.0.0.1",
      FLEXI_DB_DIR: foundationDbDir
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  foundationServer.stderr.on("data", (chunk) => process.stderr.write(chunk));
  let foundationOutput = "";
  while (!foundationOutput.includes("Foundation API:")) {
    const [chunk] = await once(foundationServer.stdout, "data");
    foundationOutput += String(chunk);
  }

  server = spawn("npx", ["tsx", "apps/ops-api/src/main.ts"], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: {
      ...process.env,
      FLEXI_SEED_DEMO: "true",
      PORT: String(port),
      HOST: "127.0.0.1",
      FLEXI_OPS_DB_DIR: dbDir,
      FLEXI_OPS_MEDIA_DIR: mediaDir,
      FOUNDATION_API_BASE: foundationBaseUrl
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  server.stderr.on("data", (chunk) => process.stderr.write(chunk));
  let output = "";
  while (!output.includes("Ops API:")) {
    const [chunk] = await once(server.stdout, "data");
    output += String(chunk);
  }
}

async function request(url, options = {}) {
  const response = await fetch(`${baseUrl}${url}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  return { response, body };
}

const post = (url, key, payload) =>
  request(url, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(payload) });

const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

test.before(startServer);
test.after(() => {
  server?.kill();
  foundationServer?.kill();
});

test("registers a camera capture and serves its content back", async () => {
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const { response, body } = await post("/ops/v1/media", "depth-media-001", {
    kind: "incident_evidence",
    content_type: "image/png",
    content_base64: pixel,
    captured_at: new Date().toISOString(),
    gps_lat: 6.5244,
    gps_lng: 3.3792
  });
  assert.equal(response.status, 201);
  assert.ok(body.media_id.startsWith("media_"));
  assert.equal(body.byte_size, 70);

  const content = await fetch(`${baseUrl}/ops/v1/media/${body.media_id}/content`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(content.status, 200);
  assert.equal(content.headers.get("content-type"), "image/png");
  assert.equal((await content.arrayBuffer()).byteLength, 70);

  const rejected = await post("/ops/v1/media", "depth-media-002", {
    content_type: "application/pdf",
    content_base64: pixel,
    captured_at: new Date().toISOString()
  });
  assert.equal(rejected.response.status, 400);
});

test("runs the structured deviation-reason workflow on an alert", async () => {
  const alerts = await request("/ops/v1/alerts");
  const alert = alerts.body.data.find((item) => item.alert_id === "alert_demo_offline");
  assert.ok(alert, "expected the seeded demo alert");

  const badCode = await post(`/ops/v1/alerts/${alert.alert_id}/deviation-reason`, "depth-deviation-bad", {
    reason_code: "dog_ate_my_phone"
  });
  assert.equal(badCode.response.status, 400);

  const submitted = await post(`/ops/v1/alerts/${alert.alert_id}/deviation-reason`, "depth-deviation-001", {
    reason_code: "network_app_issue",
    note: "App kept logging me out."
  });
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.body.deviation_review_status, "pending");

  const reviewed = await post(`/ops/v1/alerts/${alert.alert_id}/deviation-reason/review`, "depth-deviation-review-001", {
    decision: "accepted",
    note: "Confirmed platform outage window."
  });
  assert.equal(reviewed.response.status, 200);
  assert.equal(reviewed.body.deviation_review_status, "accepted");

  const escalated = await post(`/ops/v1/alerts/${alert.alert_id}/escalate`, "depth-escalate-001", {
    note: "Recurring issue this week."
  });
  assert.equal(escalated.response.status, 200);
  assert.equal(escalated.body.resolution_status, "escalated");

  const queue = await request("/ops/v1/escalations");
  assert.equal(queue.response.status, 200);
  assert.ok(queue.body.escalated_alerts.some((item) => item.alert_id === alert.alert_id));
});

test("reports, acknowledges, and resolves a field incident", async () => {
  const created = await post("/ops/v1/incidents", "depth-incident-001", {
    operator_id: "operator_demo_wole",
    incident_type: "breakdown",
    description: "Engine cut out on Third Mainland Bridge.",
    gps_lat: 6.501,
    gps_lng: 3.396
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.severity, "normal");
  assert.equal(created.body.status, "open");

  const badType = await post("/ops/v1/incidents", "depth-incident-002", {
    operator_id: "operator_demo_wole",
    incident_type: "alien_abduction"
  });
  assert.equal(badType.response.status, 400);

  const acknowledged = await post(`/ops/v1/incidents/${created.body.incident_id}/acknowledge`, "depth-incident-ack-001", {});
  assert.equal(acknowledged.body.status, "acknowledged");
  // Acknowledging takes ownership by default.
  assert.equal(acknowledged.body.owner_person_id, "person_system");

  const detailed = await request(`/ops/v1/incidents/${created.body.incident_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "depth-incident-details-001" },
    body: JSON.stringify({ required_action: "Recover the vehicle and inspect the alternator." })
  });
  assert.equal(detailed.response.status, 200);
  assert.equal(detailed.body.required_action, "Recover the vehicle and inspect the alternator.");

  const resolved = await post(`/ops/v1/incidents/${created.body.incident_id}/resolve`, "depth-incident-resolve-001", {
    resolution_notes: "Mechanic dispatched, vehicle recovered.",
    cost_implication_ngn: 18500
  });
  assert.equal(resolved.body.status, "resolved");
  assert.equal(Number(resolved.body.cost_implication_ngn), 18500);

  const list = await request("/ops/v1/incidents?status=resolved");
  assert.ok(list.body.data.some((item) => item.incident_id === created.body.incident_id));
});

test("accepts supervisor-logged incident categories", async () => {
  const created = await post("/ops/v1/incidents", "depth-incident-sup-001", {
    operator_id: "operator_demo_wole",
    incident_type: "customer_complaint",
    description: "Customer says parcels arrived late twice this week.",
    required_action: "Call the customer, review the routing.",
    cost_implication_ngn: 0
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.incident_type, "customer_complaint");
  assert.equal(created.body.required_action, "Call the customer, review the routing.");
});

test("tracks vehicle inspections and 48-hour compliance", async () => {
  const inspection = await post("/ops/v1/inspections", "depth-inspection-001", {
    vehicle_id: "vehicle_demo_001",
    odometer_km: 45210,
    fuel_level_pct: 60,
    condition: "needs_repair",
    issue_categories: ["brakes"],
    notes: "Rear brake pads are worn through."
  });
  assert.equal(inspection.response.status, 201);
  assert.equal(inspection.body.review_status, "pending");

  const compliance = await request("/ops/v1/inspections/compliance");
  assert.equal(compliance.response.status, 200);
  const vehicle = compliance.body.vehicles.find((item) => item.vehicle_id === "vehicle_demo_001");
  assert.equal(vehicle.inspection_status, "current");

  const reviewed = await post(`/ops/v1/inspections/${inspection.body.inspection_id}/review`, "depth-inspection-review-001", {
    decision: "follow_up",
    note: "Book the brake replacement this week."
  });
  assert.equal(reviewed.body.review_status, "follow_up");
});

test("moves a maintenance report through repair with a cost that lands in P&L", async () => {
  const report = await post("/ops/v1/maintenance-reports", "depth-maintenance-001", {
    vehicle_id: "vehicle_demo_001",
    category: "brakes",
    description: "Brake pads replacement from inspection."
  });
  assert.equal(report.response.status, 201);
  assert.equal(report.body.status, "open");

  const inRepair = await post(`/ops/v1/maintenance-reports/${report.body.maintenance_id}/status`, "depth-maintenance-002", {
    status: "in_repair"
  });
  assert.equal(inRepair.body.status, "in_repair");

  const resolved = await post(`/ops/v1/maintenance-reports/${report.body.maintenance_id}/status`, "depth-maintenance-003", {
    status: "resolved",
    cost_ngn: 18500,
    resolution_notes: "Pads and discs replaced."
  });
  assert.equal(resolved.body.status, "resolved");
  assert.equal(Number(resolved.body.cost_ngn), 18500);
});

test("computes amoeba P&L with expenses, transfer pricing and central allocation", async () => {
  await post("/ops/v1/ingestion-runs", "depth-pnl-ingest-001", {
    platform_account_id: "platform_bolt_lagos",
    record_date: today,
    source: "manual_correction",
    records: [{
      platform_operator_id: "bolt-demo-driver",
      trips_total: 20,
      trips_completed: 18,
      ride_revenue_ngn: 42000,
      net_earnings_ngn: 36500,
      cash_trips: 10,
      card_trips: 8,
      acceptance_pct: 92,
      hours_online: 9,
      current_status: "online"
    }]
  });

  const direct = await post("/ops/v1/expenses", "depth-expense-001", {
    expense_date: today,
    amoeba_id: "amoeba_island",
    category: "fuel",
    description: "Fuel float for island fleet",
    amount_ngn: 6000
  });
  assert.equal(direct.response.status, 201);

  const central = await post("/ops/v1/expenses", "depth-expense-002", {
    expense_date: today,
    category: "overhead",
    allocation: "central",
    description: "Head-office internet",
    amount_ngn: 4000
  });
  assert.equal(central.body.amoeba_id, null);

  const transfer = await post("/ops/v1/transfer-price-events", "depth-transfer-001", {
    external_event_id: "tms-event-0001",
    event_date: today,
    from_amoeba_id: "amoeba_island",
    to_amoeba_id: "amoeba_mainland",
    amount_ngn: 2500,
    description: "Shared dispatcher time"
  });
  assert.equal(transfer.response.status, 201);
  const replay = await post("/ops/v1/transfer-price-events", "depth-transfer-001b", {
    external_event_id: "tms-event-0001",
    event_date: today,
    from_amoeba_id: "amoeba_island",
    to_amoeba_id: "amoeba_mainland",
    amount_ngn: 2500
  });
  assert.equal(replay.body.transfer_price_event_id, transfer.body.transfer_price_event_id);

  const pnl = await request(`/ops/v1/pnl?period_start=${today}&period_end=${today}`);
  assert.equal(pnl.response.status, 200);
  const island = pnl.body.amoebas.find((row) => row.amoeba_id === "amoeba_island");
  assert.ok(island, "expected island amoeba in P&L");
  assert.equal(island.net_earnings_ngn, 36500);
  assert.equal(island.direct_expenses_ngn, 6000);
  assert.equal(island.maintenance_costs_ngn, 18500);
  // A resolved incident (operator_demo_wole, ₦18,500) was closed earlier in this
  // run; convention B recognises it in P&L at resolved_at, so it lands today.
  assert.equal(island.incident_costs_ngn, 18500);
  assert.equal(island.transfer_price_credits_ngn, 2500);
  // Only the demo operator is active, so the island bears the full central cost.
  assert.equal(island.central_allocation_ngn, 4000);
  assert.equal(
    island.gross_pnl_ngn,
    // Zero unless today is the 1st, when one day is the whole month so far.
    36500 - 6000 - 18500 - 18500 - 4000 + 2500 - island.rider_pay_ngn
  );
  // Incident + maintenance now outweigh the day's earnings, so the island is
  // loss-making; hourly P&L is still derived from gross over hours online.
  assert.ok(island.gross_pnl_ngn < 0);
  assert.equal(island.hourly_pnl_ngn, Math.round((island.gross_pnl_ngn / island.hours_online) * 100) / 100);
});

test("entering a cost figure late recalculates a past P&L", async () => {
  const url = `/ops/v1/pnl?period_start=${today}&period_end=${today}`;
  const before = (await request(url)).body;
  assert.equal(before.complete, false);
  assert.ok(before.missing_costs.some((item) => item.key === "daily_overhead_ngn"));
  assert.equal(before.monthly_pay.left_out_months.length + before.monthly_pay.included_months.length, 1);

  const status = (await request("/ops/v1/cost-figures")).body;
  assert.ok(status.missing.length);
  const saved = await post("/ops/v1/economics-policies", "depth-costs-001", {
    daily_overhead_ngn: 9000, admin_staff_daily_cost_ngn: 3000, driver_monthly_pay_ngn: 90000, effective_from: status.suggested_from
  });
  assert.equal(saved.response.status, 201);

  const after = (await request(url)).body;
  assert.equal(after.complete, true);
  assert.equal(after.totals.daily_overhead_ngn, 9000);
  assert.equal(after.totals.admin_staff_ngn, 3000);
  // The ₦4,000 of head-office internet is overhead, so it is not charged twice.
  assert.equal(after.central_expenses_already_covered_ngn, 4000);
  assert.equal(after.central_expenses_ngn, 0);
  assert.equal(Math.round(before.totals.gross_pnl_ngn - after.totals.gross_pnl_ngn), 9000 + 3000 - 4000);
  assert.deepEqual((await request("/ops/v1/cost-figures")).body.missing, []);

  // From the 1st to today, the running month carries its expected pay.
  const month = (await request(`/ops/v1/pnl?period_start=${today.slice(0, 7)}-01&period_end=${today}`)).body;
  assert.deepEqual(month.monthly_pay.included_months, [today.slice(0, 7)]);
  assert.ok(month.totals.rider_pay_ngn > 0);

  const repeated = await post("/ops/v1/expenses", "depth-expense-dup", { expense_date: today, category: "rent", allocation: "central", amount_ngn: 100 });
  assert.equal(repeated.response.status, 400);
  assert.match(repeated.body.message || repeated.body.error.message, /counted twice/);
});

test("ranks operators on the leaderboard and validates config weights", async () => {
  const leaderboard = await request(`/ops/v1/leaderboard?period_start=${today}&period_end=${today}`);
  assert.equal(leaderboard.response.status, 200);
  assert.ok(leaderboard.body.entries.length >= 1);
  const top = leaderboard.body.entries[0];
  assert.equal(top.rank, 1);
  assert.equal(top.badge, "gold");
  assert.ok(top.performance_score > 0 && top.performance_score <= 100);
  assert.ok(top.components.acceptance_score > 0);
  // State-aware scoring: every component carries a state, and the rendered score
  // must match it — never a misleading default 0/100 for a held-out metric.
  //   measured       → a real number
  //   data_gap       → 0 (counts against the operator, a visible data problem)
  //   not_applicable → null (held out, no flag)
  //   unconfirmed    → null (held out, flagged for a supervisor)
  for (const entry of leaderboard.body.entries) {
    const st = entry.component_states;
    assert.ok(st, "every entry carries component_states");
    // Cash is only scored when it was actually measured.
    if (st.cash_receipt === "measured") assert.ok(entry.components.cash_receipt_score !== null);
    else assert.equal(entry.components.cash_receipt_score, null, "cash is only a number when measured");
    // Acceptance maps exactly to its state.
    if (st.acceptance === "measured") assert.ok(entry.components.acceptance_score !== null);
    if (st.acceptance === "data_gap") assert.equal(entry.components.acceptance_score, 0, "a data gap scores 0, not null");
    if (st.acceptance === "not_applicable" || st.acceptance === "unconfirmed") {
      assert.equal(entry.components.acceptance_score, null, "a held-out acceptance is null, not 0/100");
    }
    assert.ok(entry.performance_score >= 0 && entry.performance_score <= 100);
    assert.ok(entry.data_quality && ["ok", "partial"].includes(entry.data_quality.confidence));
  }

  // Fleet consolidation the manager reads.
  const dq = leaderboard.body.data_quality_summary;
  assert.ok(dq, "leaderboard carries a data_quality_summary");
  assert.equal(dq.total_operators, leaderboard.body.entries.length);
  assert.ok(dq.completeness_pct >= 0 && dq.completeness_pct <= 100);
  assert.ok(Array.isArray(dq.pipeline_gaps) && Array.isArray(dq.unconfirmed_on_demand));

  // Supervisor "no on-demand that day" confirmation: validates input and is
  // idempotent per (operator, date).
  const noOperator = await post("/ops/v1/on-demand-confirmations", "depth-odc-bad", { record_date: today });
  assert.equal(noOperator.response.status, 400);
  const confirm = await post("/ops/v1/on-demand-confirmations", "depth-odc-001", {
    operator_id: top.operator_id, record_date: today, note: "Delivery-only day."
  });
  assert.equal(confirm.response.status, 200);
  assert.equal(confirm.body.status, "no_on_demand");
  const confirmAgain = await post("/ops/v1/on-demand-confirmations", "depth-odc-002", {
    operator_id: top.operator_id, record_date: today
  });
  assert.equal(confirmAgain.response.status, 200);
  assert.equal(confirmAgain.body.confirmation_id, confirm.body.confirmation_id, "same (operator, date) stays one row");

  const sorted = await request(`/ops/v1/leaderboard?period_start=${today}&period_end=${today}&sort=trips`);
  assert.equal(sorted.body.sort, "trips");

  const badWeights = await post("/ops/v1/leaderboard-config", "depth-leaderboard-bad", {
    acceptance_weight: 0.9,
    online_weight: 0.9,
    cash_weight: 0.1,
    revenue_weight: 0.1
  });
  assert.equal(badWeights.response.status, 400);

  const updated = await post("/ops/v1/leaderboard-config", "depth-leaderboard-001", {
    acceptance_weight: 0.25,
    online_weight: 0.25,
    cash_weight: 0.25,
    revenue_weight: 0.25,
    default_timeline: "today"
  });
  assert.equal(updated.response.status, 200);
  assert.equal(Number(updated.body.acceptance_weight), 0.25);
  assert.equal(updated.body.default_timeline, "today");
});

test("keeps depth mutations behind role authorization", async () => {
  const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "depth-auth-person-001"
    },
    body: JSON.stringify({ display_name: "Depth Operator", phone: "+2347000000441", ...completePerson("+2347000000441") })
  }).then((response) => response.json());
  const depthUser = await fetch(`${foundationBaseUrl}/identity/v1/users`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "depth-auth-user-001"
    },
    body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
  }).then((response) => response.json());
  const login = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: "+2347000000441", pin: depthUser.initial_pin })
  }).then((response) => response.json());

  const forbiddenExpense = await fetch(`${baseUrl}/ops/v1/expenses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${login.access_token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "depth-auth-expense-001"
    },
    body: JSON.stringify({ expense_date: today, category: "fuel", amoeba_id: "amoeba_island", amount_ngn: 100 })
  });
  assert.equal(forbiddenExpense.status, 403);

  const forbiddenReview = await fetch(`${baseUrl}/ops/v1/inspections/none/review`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${login.access_token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "depth-auth-review-001"
    },
    body: JSON.stringify({ decision: "approved" })
  });
  assert.equal(forbiddenReview.status, 403);
});
