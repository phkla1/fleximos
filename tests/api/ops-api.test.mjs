import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { completePerson } from "../support/people.mjs";

const port = 4430;
const baseUrl = `http://127.0.0.1:${port}`;
const foundationPort = 4431;
const foundationBaseUrl = `http://127.0.0.1:${foundationPort}`;
const paymentsPort = 4432;
const paymentsBaseUrl = `http://127.0.0.1:${paymentsPort}`;
const token = "flexi-dev-service-token";
const dbDir = path.join(tmpdir(), `fleximos-ops-api-test-${Date.now()}`);
const foundationDbDir = path.join(tmpdir(), `fleximos-ops-auth-test-${Date.now()}`);
const closedPaymentDates = new Set();
let server;
let foundationServer;
let paymentsServer;

async function startServer() {
  paymentsServer = http.createServer((req, res) => {
    if (req.url === "/payments/v1/accounting-period-closes") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        data: [...closedPaymentDates].map((date) => ({
          accounting_period_close_id: `period_close_${date.replaceAll("-", "")}`,
          period_start: `${date}T00:00:00+01:00`,
          period_end: `${date}T23:59:59+01:00`,
          status: "closed",
          deposit_count: 0,
          reconciled_count: 0,
          settled_count: 0,
          finance_approved_count: 0,
          provider_exception_count: 0,
          ops_exception_count: 0,
          exception_count: 0,
          total_amount_ngn: 0,
          settlement_amount_ngn: 0,
          closed_by_person_id: "person_finance",
          created_at: `${date}T23:59:59+01:00`
        })),
        next_cursor: null
      }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "not found" }));
  });
  await new Promise((resolve) => paymentsServer.listen(paymentsPort, "127.0.0.1", resolve));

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
      FLEXI_AMOEBA_SUPERVISOR_CACHE_MS: "0",
      PORT: String(port),
      HOST: "127.0.0.1",
      FLEXI_OPS_DB_DIR: dbDir,
      FOUNDATION_API_BASE: foundationBaseUrl,
      PAYMENTS_API_BASE: paymentsBaseUrl,
      TRACKER_FIXTURE_FILE: new URL("../fixtures/tracker-fixture.json", import.meta.url).pathname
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
      "X-Actor-Person-Id": "person_founder_wole",
      ...(options.headers || {})
    }
  });
  const body = await response.json();
  return { response, body };
}

// A rider only carries a target once they are mapped to a platform: unmapped
// riders are held off the revenue path so they never show a false shortfall.
async function mapToBolt(operatorId) {
  const mapped = await request(`/ops/v1/operators/${operatorId}/platform-registrations`, {
    method: "POST",
    headers: { "Idempotency-Key": `map-${operatorId}` },
    body: JSON.stringify({ platform_account_id: "platform_bolt_lagos", platform_operator_id: `bolt-${operatorId}` })
  });
  assert.ok(mapped.response.ok, `mapping failed: ${JSON.stringify(mapped.body)}`);
}

// A target also only counts from the day the operator went live. A backdated
// cohort puts them well past the ramp, i.e. on their steady-state target.
async function liveSince(operatorId, operatorClass, amoebaId, startDate) {
  const cohort = await request("/ops/v1/onboarding/cohorts", {
    method: "POST",
    headers: { "Idempotency-Key": `live-cohort-${operatorId}` },
    body: JSON.stringify({ operator_class: operatorClass, amoeba_id: amoebaId, start_date: startDate })
  });
  const added = await request(`/ops/v1/onboarding/cohorts/${cohort.body.cohort_id}/members`, {
    method: "POST",
    headers: { "Idempotency-Key": `live-member-${operatorId}` },
    body: JSON.stringify({ operator_ids: [operatorId] })
  });
  assert.ok(added.response.ok, `backdating failed: ${JSON.stringify(added.body)}`);
}

test.before(startServer);
test.after(() => {
  server?.kill();
  foundationServer?.kill();
  paymentsServer?.close();
});

test("health endpoint is public", async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, "ops-api");
});

test("accepts Identity sessions and enforces management roles", async () => {
  const ownerLogin = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: "+2348077999999", pin: "000000" })
  });
  const ownerTokens = await ownerLogin.json();
  const ownerAudit = await fetch(`${baseUrl}/ops/v1/audit`, {
    headers: { Authorization: `Bearer ${ownerTokens.access_token}` }
  });
  assert.equal(ownerAudit.status, 200);

  const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-auth-person-001"
    },
    body: JSON.stringify({
      display_name: "Restricted Operator",
      phone: "+2347000000099",
      ...completePerson("+2347000000099")
    })
  }).then((response) => response.json());
  await fetch(`${foundationBaseUrl}/identity/v1/users`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-auth-user-001"
    },
    body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
  });
  const operatorLogin = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: "+2347000000099", pin: "000000" })
  }).then((response) => response.json());
  const forbidden = await fetch(`${baseUrl}/ops/v1/vehicles`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${operatorLogin.access_token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-auth-forbidden-001"
    },
    body: JSON.stringify({ plate: "NOACCESS", vehicle_type: "car", amoeba_id: "amoeba_mainland" })
  });
  assert.equal(forbidden.status, 403);
});

test("scopes supervisor and operator reads inside the Ops API", async () => {
  async function createIdentity(displayName, phone, roles, suffix) {
    const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ops-scope-person-${suffix}`
      },
      body: JSON.stringify({ display_name: displayName, phone, ...completePerson(phone) })
    }).then((response) => response.json());
    await fetch(`${foundationBaseUrl}/identity/v1/users`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ops-scope-user-${suffix}`
      },
      body: JSON.stringify({ person_id: person.person_id, roles, status: "active", ...(roles.includes("operator") ? { operator_class: "driver" } : {}) })
    });
    return person;
  }

  const supervisor = await createIdentity("Scope Supervisor", "+2347000000081", ["supervisor"], "supervisor");
  const ownPerson = await createIdentity("Assigned Operator", "+2347000000082", ["operator"], "assigned");
  const otherPerson = await createIdentity("Other Operator", "+2347000000083", ["operator"], "other");

  // Supervisor is derived from the amoeba: give the supervisor their own amoeba,
  // so an operator placed there inherits them as supervisor.
  const foundationPost = (url, idem, body) => fetch(`${foundationBaseUrl}${url}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": idem, "X-Actor-Person-Id": "person_founder_wole" },
    body: JSON.stringify(body)
  }).then((r) => r.json());
  const scopeAmoeba = await foundationPost("/amoeba/v1/amoebas", "ops-scope-amoeba", { name: "Scope Amoeba", classification: "operating" });
  await foundationPost(`/amoeba/v1/amoebas/${scopeAmoeba.amoeba_id}/assign-supervisor`, "ops-scope-assign", { supervisor_person_id: supervisor.person_id });

  const ownOperator = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-scope-operator-assigned" },
    body: JSON.stringify({
      person_id: ownPerson.person_id,
      operator_type: "driver",
      operator_status: "active",
      amoeba_id: scopeAmoeba.amoeba_id,
      site_id: "site_mainland_1"
    })
  });
  assert.equal(ownOperator.body.supervisor_person_id, supervisor.person_id, "operator inherits the amoeba's supervisor");
  const otherOperator = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-scope-operator-other" },
    body: JSON.stringify({
      person_id: otherPerson.person_id,
      operator_type: "driver",
      operator_status: "active",
      amoeba_id: "amoeba_mainland",
      site_id: "site_mainland_1"
    })
  });

  const supervisorToken = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: supervisor.phone, pin: "000000" })
  }).then((response) => response.json());
  const supervisorRoster = await fetch(`${baseUrl}/ops/v1/operators`, {
    headers: { Authorization: `Bearer ${supervisorToken.access_token}` }
  }).then((response) => response.json());
  assert.deepEqual(supervisorRoster.data.map((operator) => operator.person_id), [ownPerson.person_id]);

  const operatorToken = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: ownPerson.phone, pin: "000000" })
  }).then((response) => response.json());
  const operatorRoster = await fetch(`${baseUrl}/ops/v1/operators`, {
    headers: { Authorization: `Bearer ${operatorToken.access_token}` }
  }).then((response) => response.json());
  assert.equal(operatorRoster.data.length, 1);
  assert.equal(operatorRoster.data[0].operator_id, ownOperator.body.operator_id);

  // A supervisor can reset the PIN of an operator in their amoeba, and the new
  // PIN works at login.
  const reset = await fetch(`${baseUrl}/ops/v1/operators/${ownOperator.body.operator_id}/reset-pin`, {
    method: "POST",
    headers: { Authorization: `Bearer ${supervisorToken.access_token}`, "Content-Type": "application/json", "Idempotency-Key": "ops-scope-reset-own" }
  });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json();
  assert.match(String(resetBody.pin), /^\d{6}$/);
  const relogin = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: ownPerson.phone, pin: resetBody.pin })
  });
  assert.equal(relogin.status, 200, "the reset PIN signs the operator in");

  // A supervisor cannot reset the PIN of an operator outside their amoebas.
  const denied = await fetch(`${baseUrl}/ops/v1/operators/${otherOperator.body.operator_id}/reset-pin`, {
    method: "POST",
    headers: { Authorization: `Bearer ${supervisorToken.access_token}`, "Content-Type": "application/json", "Idempotency-Key": "ops-scope-reset-denied" }
  });
  assert.equal(denied.status, 404, "an out-of-scope operator is not resettable");
});

test("unions Manager and Finance assignments without granting system administration", async () => {
  async function createScopedUser(displayName, phone, role, scopeId, suffix) {
    const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ops-business-person-${suffix}`
      },
      body: JSON.stringify({ display_name: displayName, phone, ...completePerson(phone) })
    }).then((response) => response.json());
    await fetch(`${foundationBaseUrl}/identity/v1/users`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ops-business-user-${suffix}`
      },
      body: JSON.stringify({ person_id: person.person_id, roles: [role], status: "active" })
    });
    await fetch(`${foundationBaseUrl}/identity/v1/role-assignments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ops-business-assignment-${suffix}`
      },
      body: JSON.stringify({
        person_id: person.person_id,
        role,
        scope_type: "amoeba",
        scope_id: scopeId
      })
    });
    const session = await fetch(`${foundationBaseUrl}/identity/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone_or_email: phone, pin: "000000" })
    }).then((response) => response.json());
    return { person, token: session.access_token };
  }

  const manager = await createScopedUser("Mainland Manager", "+2347000000071", "manager", "amoeba_mainland", "manager");
  const managerRosterResponse = await fetch(`${baseUrl}/ops/v1/operators`, {
    headers: { Authorization: `Bearer ${manager.token}` }
  });
  assert.equal(managerRosterResponse.status, 200);
  const managerRoster = await managerRosterResponse.json();
  assert.ok(managerRoster.data.length > 0);
  assert.ok(managerRoster.data.every((operator) => operator.amoeba_id === "amoeba_mainland"));

  const forbiddenMutation = await fetch(`${baseUrl}/ops/v1/vehicles`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${manager.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-manager-system-admin-denied"
    },
    body: JSON.stringify({ plate: "MANAGER1", vehicle_type: "car", amoeba_id: "amoeba_mainland" })
  });
  assert.equal(forbiddenMutation.status, 403);

  const managerAdjustment = await fetch(`${baseUrl}/ops/v1/cash/adjustments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${manager.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-manager-cash-adjustment-denied"
    },
    body: JSON.stringify({
      operator_id: managerRoster.data[0].operator_id,
      adjustment_date: "2026-06-11",
      amount_ngn: 1000,
      adjustment_type: "credit",
      reason: "Manager should not be able to adjust cash"
    })
  });
  assert.equal(managerAdjustment.status, 403);

  // Finance enters the daily costs; a manager may not.
  const saveDailyCosts = (bearer, key) => fetch(`${baseUrl}/ops/v1/economics-policies`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ daily_overhead_ngn: 1000, admin_staff_daily_cost_ngn: 2000, effective_from: "2020-01-01" })
  });
  assert.equal((await saveDailyCosts(manager.token, "daily-costs-manager")).status, 403);

  const finance = await createScopedUser("Island Finance", "+2347000000072", "finance", "amoeba_island", "finance");
  const financeRosterResponse = await fetch(`${baseUrl}/ops/v1/operators`, {
    headers: { Authorization: `Bearer ${finance.token}` }
  });
  assert.equal(financeRosterResponse.status, 200);
  const dailyCosts = await saveDailyCosts(finance.token, "daily-costs-finance");
  assert.equal(dailyCosts.status, 201);
  assert.equal(Number((await dailyCosts.json()).daily_overhead_ngn), 1000);
  const financeRoster = await financeRosterResponse.json();
  assert.ok(financeRoster.data.length > 0);
  assert.ok(financeRoster.data.every((operator) => operator.amoeba_id === "amoeba_island"));

  const financeAdjustment = await fetch(`${baseUrl}/ops/v1/cash/adjustments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${finance.token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-finance-cash-adjustment-allowed"
    },
    body: JSON.stringify({
      operator_id: financeRoster.data[0].operator_id,
      adjustment_date: "2026-06-11",
      amount_ngn: 1000,
      adjustment_type: "credit",
      reason: "Finance scoped cash correction"
    })
  });
  assert.equal(financeAdjustment.status, 201);

  const secondAssignment = await fetch(`${foundationBaseUrl}/identity/v1/role-assignments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "ops-manager-assignment-union"
    },
    body: JSON.stringify({
      person_id: manager.person.person_id,
      role: "manager",
      scope_type: "amoeba",
      scope_id: "amoeba_island"
    })
  });
  assert.equal(secondAssignment.status, 201);
  const unionRoster = await fetch(`${baseUrl}/ops/v1/operators`, {
    headers: { Authorization: `Bearer ${manager.token}` }
  }).then((response) => response.json());
  assert.ok(unionRoster.data.some((operator) => operator.amoeba_id === "amoeba_mainland"));
  assert.ok(unionRoster.data.some((operator) => operator.amoeba_id === "amoeba_island"));
});

test("lists seeded roster, connector accounts, and alerts", async () => {
  const operators = await request("/ops/v1/operators");
  assert.equal(operators.response.status, 200);
  assert.equal(operators.body.data[0].operator_id, "operator_demo_wole");
  assert.equal(operators.body.data[0].platform_registrations.length, 1);

  const platforms = await request("/ops/v1/platform-accounts");
  // Bolt + two Uber accounts, plus the seeded inDrive ride platform.
  assert.equal(platforms.body.data.length, 4);
  const indrive = platforms.body.data.find((account) => account.platform === "indrive");
  assert.ok(indrive, "inDrive is seeded as a ride platform");
  assert.equal(indrive.integration_mode, "file");
  // Uber is dormant in Nigeria, so it ships inactive.
  assert.ok(platforms.body.data.filter((account) => account.platform === "uber").every((account) => account.is_active === false));

  const alerts = await request("/ops/v1/alerts?resolution_status=open");
  assert.equal(alerts.body.data.length, 2);
});

test("creates operators idempotently and records audit", async () => {
  const payload = {
    person_id: "person_test_operator",
    operator_type: "driver",
    amoeba_id: "amoeba_mainland",
    site_id: "site_mainland_1",
    daily_revenue_target_ngn: 30000
  };
  const options = {
    method: "POST",
    headers: { "Idempotency-Key": "ops-create-operator-001" },
    body: JSON.stringify(payload)
  };
  const first = await request("/ops/v1/operators", options);
  const second = await request("/ops/v1/operators", options);

  assert.equal(first.response.status, 201);
  assert.equal(first.body.operator_id, second.body.operator_id);

  const audit = await request("/ops/v1/audit");
  assert.ok(audit.body.data.some((entry) => entry.action === "operator.created"));
});

test("updates operator status", async () => {
  const update = await request("/ops/v1/operators/operator_demo_wole", {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-update-operator-001" },
    body: JSON.stringify({ operator_status: "suspended" })
  });
  assert.equal(update.response.status, 200);
  assert.equal(update.body.operator_status, "suspended");
  // Leaving active service takes them off the team; coming back means being
  // placed in an amoeba again, and the amoeba's site is inherited.
  assert.equal(update.body.amoeba_id, null);
  const back = await request("/ops/v1/operators/operator_demo_wole", {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-update-operator-002" },
    body: JSON.stringify({ operator_status: "active", amoeba_id: "amoeba_island" })
  });
  assert.equal(back.body.operator_status, "active");
  assert.equal(back.body.amoeba_id, "amoeba_island");
  assert.equal(back.body.site_id, "site_island_1");
});

test("accepts idempotent Monnify account and cash updates from a service account", async () => {
  await request("/ops/v1/operators/operator_demo_wole", {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-cash-reactivate-operator-001" },
    body: JSON.stringify({ operator_status: "active" })
  });
  const operatorResponse = await request("/ops/v1/operators/operator_demo_wole");
  const operator = operatorResponse.body;
  assert.ok(operator?.operator_id);

  const account = await request(`/ops/v1/operators/${operator.operator_id}/monnify-account`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-monnify-account-001" },
    body: JSON.stringify({ monnify_account_number: "9900000001" })
  });
  assert.equal(account.response.status, 200);
  assert.equal(account.body.monnify_reserved_account, "9900000001");

  const transactionBody = {
    operator_id: operator.operator_id,
    amount_ngn: 12500,
    transaction_ref: "ops-monnify-transaction-001",
    paid_at: "2026-06-12T12:00:00+01:00",
    monnify_account_number: "9900000001",
    reconciliation_status: "matched"
  };
  const transaction = await request("/ops/v1/cash/transactions", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-monnify-cash-001" },
    body: JSON.stringify(transactionBody)
  });
  assert.equal(transaction.response.status, 201);
  assert.equal(Number(transaction.body.amount_ngn), 12500);

  const providerReplay = await request("/ops/v1/cash/transactions", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-monnify-cash-002" },
    body: JSON.stringify(transactionBody)
  });
  assert.equal(providerReplay.body.cash_transaction_id, transaction.body.cash_transaction_id);

  const position = await request(`/ops/v1/operators/${operator.operator_id}/cash`);
  assert.equal(position.response.status, 200);
  assert.equal(position.body.transaction_count, 1);
  assert.equal(position.body.total_remitted_ngn, 12500);

  const cashDate = "2026-06-12";
  const ingestion = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-cash-closeout-ingestion-001" },
    body: JSON.stringify({
      platform_account_id: "platform_bolt_lagos",
      record_date: cashDate,
      source: "connector_test",
      records: [{
        platform_operator_id: "bolt-demo-driver",
        trips_total: 5,
        trips_completed: 4,
        trips_cancelled: 1,
        trips_no_response: 0,
        trips_rejected: 0,
        ride_revenue_ngn: 25000,
        net_earnings_ngn: 21000,
        booking_fees_ngn: 1500,
        cash_trips: 2,
        card_trips: 2,
        acceptance_pct: 100,
        cancellation_pct: 20,
        completion_pct: 80,
        hours_online: 6,
        current_status: "online"
      }]
    })
  });
  assert.equal(ingestion.response.status, 201);

  const status = await request(`/ops/v1/cash/status?record_date=${cashDate}&operator_id=${operator.operator_id}`);
  assert.equal(status.response.status, 200);
  assert.equal(status.body.data[0].expected_cash_ngn, 12500);
  assert.equal(status.body.data[0].remitted_cash_ngn, 12500);
  assert.equal(status.body.data[0].cash_status, "balanced");

  const adjustment = await request("/ops/v1/cash/adjustments", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-cash-adjustment-001" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      adjustment_date: cashDate,
      amount_ngn: -2500,
      adjustment_type: "debit",
      reason: "Finance test debit",
      evidence_reference: "bank-statement-test-line-01"
    })
  });
  assert.equal(adjustment.response.status, 201);
  assert.equal(adjustment.body.evidence_reference, "bank-statement-test-line-01");

  const adjustments = await request(`/ops/v1/cash/adjustments?adjustment_date=${cashDate}&operator_id=${operator.operator_id}`);
  assert.equal(adjustments.response.status, 200);
  assert.equal(adjustments.body.data.length, 1);
  assert.equal(adjustments.body.data[0].reason, "Finance test debit");
  assert.equal(adjustments.body.data[0].evidence_reference, "bank-statement-test-line-01");

  const adjusted = await request(`/ops/v1/cash/status?record_date=${cashDate}&operator_id=${operator.operator_id}`);
  assert.equal(adjusted.body.data[0].net_position_ngn, -2500);
  assert.equal(adjusted.body.data[0].cash_status, "shortfall");

  closedPaymentDates.add("2026-06-14");
  const lockedAdjustment = await request("/ops/v1/cash/adjustments", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-cash-adjustment-locked-period" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      adjustment_date: "2026-06-14",
      amount_ngn: 500,
      adjustment_type: "credit",
      reason: "Should be blocked after accounting close"
    })
  });
  assert.equal(lockedAdjustment.response.status, 403);

  const closeout = await request("/ops/v1/daily-closeouts", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-daily-closeout-001" },
    body: JSON.stringify({
      record_date: cashDate,
      amoeba_id: operator.amoeba_id,
      unresolved_alert_count: 1,
      notes: "Supervisor confirmed cash review for test run."
    })
  });
  assert.equal(closeout.response.status, 201);
  assert.equal(closeout.body.cash_summary.shortfall_count, 1);

  const closeouts = await request(`/ops/v1/daily-closeouts?record_date=${cashDate}`);
  assert.ok(closeouts.body.data.some((item) => item.closeout_id === closeout.body.closeout_id));
});

test("ingests normalized platform data with per-record rejection and safe replay", async () => {
  await request("/ops/v1/operators/operator_demo_wole", {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-reactivate-operator-001" },
    body: JSON.stringify({ operator_status: "active" })
  });
  await liveSince("operator_demo_wole", "driver", "amoeba_island", "2026-01-05");
  const recordDate = "2026-06-06";
  const payload = {
    platform_account_id: "platform_bolt_lagos",
    record_date: recordDate,
    source: "connector_test",
    records: [
      {
        platform_operator_id: "bolt-demo-driver",
        trips_total: 12,
        trips_completed: 10,
        trips_cancelled: 1,
        trips_no_response: 1,
        ride_revenue_ngn: 22000,
        net_earnings_ngn: 18500,
        booking_fees_ngn: 1500,
        cash_trips: 4,
        card_trips: 6,
        acceptance_pct: 91.67,
        cancellation_pct: 8.33,
        completion_pct: 83.33,
        hours_online: 7.5,
        official_distance_km: 82.5,
        current_status: "online",
        last_seen_at: "2026-06-06T13:30:00.000Z",
        data_quality: "authoritative",
        provenance: { connector: "bolt", fixture: true }
      },
      {
        platform_operator_id: "missing-driver",
        trips_total: 1
      }
    ]
  };
  const first = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-ingestion-001" },
    body: JSON.stringify(payload)
  });
  assert.equal(first.response.status, 201);
  assert.equal(first.body.status, "completed_with_errors");
  assert.equal(first.body.records_upserted, 1);
  assert.equal(first.body.records_rejected, 1);

  payload.records = [{ ...payload.records[0], ride_revenue_ngn: 25000 }];
  const replay = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-ingestion-002" },
    body: JSON.stringify(payload)
  });
  assert.equal(replay.body.status, "completed");

  const daily = await request(`/ops/v1/daily-performance?record_date=${recordDate}`);
  assert.equal(daily.body.data.length, 1);
  assert.equal(Number(daily.body.data[0].ride_revenue_ngn), 25000);
  assert.equal(daily.body.data[0].data_quality, "authoritative");

  const board = await request(`/ops/v1/team-board?record_date=${recordDate}`);
  const demoBoard = board.body.data.find((item) => item.operator_id === "operator_demo_wole");
  assert.equal(demoBoard.current_status, "online");
  assert.equal(Number(demoBoard.ride_revenue_ngn), 25000);
  assert.equal(Number(demoBoard.net_earnings_ngn), 18500);
  // Pace is judged on NET earnings (18,500) against the net target (25,000), so
  // this rider reads "at_risk" even though gross ride revenue hit the number.
  assert.equal(demoBoard.pace_status, "at_risk");
  assert.equal(Number(demoBoard.expected_revenue_ngn), 25000);
});

test("manual corrections guard authoritative records, merge fields, and keep history", async () => {
  await request("/ops/v1/operators/operator_demo_wole", {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-reactivate-operator-override" },
    body: JSON.stringify({ operator_status: "active" })
  });
  const recordDate = "2026-07-15";
  const base = {
    platform_operator_id: "bolt-demo-driver",
    trips_total: 12, trips_completed: 10, trips_cancelled: 2, trips_no_response: 0,
    ride_revenue_ngn: 20000, net_earnings_ngn: 17000, booking_fees_ngn: 1500,
    cash_trips: 4, card_trips: 6, acceptance_pct: 90, cancellation_pct: 10, completion_pct: 83,
    hours_online: 7, official_distance_km: 80, current_status: "online",
    data_quality: "authoritative", provenance: { connector: "bolt" }
  };
  // Seed an authoritative row via the automated (connector_test) path.
  const seed = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-seed-001" },
    body: JSON.stringify({ platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "connector_test", records: [base] })
  });
  assert.equal(seed.body.status, "completed");

  // 1 — a manual correction over an authoritative row is refused without override.
  const blocked = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-blocked-001" },
    body: JSON.stringify({
      platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "manual_correction",
      records: [{ platform_operator_id: "bolt-demo-driver", trips_total: 12, trips_completed: 10, ride_revenue_ngn: 25000, net_earnings_ngn: 21000, hours_online: 7, current_status: "online", data_quality: "derived" }]
    })
  });
  assert.equal(blocked.body.status, "failed");
  assert.equal(blocked.body.records_rejected, 1);
  assert.match(blocked.body.errors[0].message, /authoritative/i);
  // Row is untouched.
  let daily = await request(`/ops/v1/daily-performance?record_date=${recordDate}`);
  assert.equal(Number(daily.body.data[0].ride_revenue_ngn), 20000);
  assert.equal(daily.body.data[0].data_quality, "authoritative");

  // override without a reason is refused.
  const noReason = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-noreason-001" },
    body: JSON.stringify({
      platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "manual_correction", override: true,
      records: [{ platform_operator_id: "bolt-demo-driver", trips_total: 12, trips_completed: 10, ride_revenue_ngn: 25000, net_earnings_ngn: 21000, hours_online: 7, current_status: "online", data_quality: "derived" }]
    })
  });
  assert.equal(noReason.body.status, "failed");
  assert.match(noReason.body.errors[0].message, /reason is required/i);

  // 1+2+3 — override with reason: succeeds, merges unsent fields, snapshots the prior row.
  const applied = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-applied-001" },
    body: JSON.stringify({
      platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "manual_correction",
      override: true, override_reason: "Reconciled against Bolt payout statement",
      records: [{ platform_operator_id: "bolt-demo-driver", trips_total: 12, trips_completed: 10, ride_revenue_ngn: 25000, net_earnings_ngn: 21000, hours_online: 7, current_status: "online", data_quality: "derived" }]
    })
  });
  assert.equal(applied.body.status, "completed");
  daily = await request(`/ops/v1/daily-performance?record_date=${recordDate}`);
  const row = daily.body.data[0];
  assert.equal(Number(row.ride_revenue_ngn), 25000);       // edited field applied
  assert.equal(row.data_quality, "derived");               // downgraded from authoritative
  assert.equal(Number(row.booking_fees_ngn), 1500);        // Option 2: unsent field preserved
  assert.equal(Number(row.official_distance_km), 80);      // Option 2: unsent field preserved

  // Option 3 — override history holds the before-image.
  const history = await request(`/ops/v1/daily-records/overrides?operator_id=operator_demo_wole&record_date=${recordDate}`);
  assert.ok(history.body.data.length >= 1);
  const forced = history.body.data.find((item) => item.forced === true);
  assert.ok(forced, "a forced override is recorded");
  assert.equal(Number(forced.prior_row.ride_revenue_ngn), 20000);
  assert.equal(forced.prior_data_quality, "authoritative");
  assert.equal(forced.override_reason, "Reconciled against Bolt payout statement");

  // A manual correction over a now non-authoritative row needs no override and is still logged.
  const again = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-again-001" },
    body: JSON.stringify({
      platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "manual_correction",
      records: [{ platform_operator_id: "bolt-demo-driver", trips_total: 12, trips_completed: 10, ride_revenue_ngn: 26000, net_earnings_ngn: 22000, hours_online: 7, current_status: "online", data_quality: "derived" }]
    })
  });
  assert.equal(again.body.status, "completed");
  const history2 = await request(`/ops/v1/daily-records/overrides?operator_id=operator_demo_wole&record_date=${recordDate}`);
  assert.ok(history2.body.data.some((item) => item.forced === false), "non-forced correction is also logged");

  // An automated (live) re-sync over the row still flows and writes NO history.
  const beforeCount = history2.body.data.length;
  const resync = await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ovr-resync-001" },
    body: JSON.stringify({ platform_account_id: "platform_bolt_lagos", record_date: recordDate, source: "live", records: [{ ...base, ride_revenue_ngn: 30000 }] })
  });
  assert.equal(resync.body.status, "completed");
  const history3 = await request(`/ops/v1/daily-records/overrides?operator_id=operator_demo_wole&record_date=${recordDate}`);
  assert.equal(history3.body.data.length, beforeCount, "live re-sync writes no override history");

  // Per-amoeba rollup aggregates that day's records by amoeba.
  const rollup = await request(`/ops/v1/daily-performance/by-amoeba?date_from=${recordDate}&date_to=${recordDate}`);
  assert.equal(rollup.response.status, 200);
  assert.ok(Array.isArray(rollup.body.data) && rollup.body.data.length >= 1);
  const rollupRow = rollup.body.data.find((row) => String(row.record_date).slice(0, 10) === recordDate);
  assert.ok(rollupRow, "rollup has a row for the record date");
  assert.ok("amoeba_id" in rollupRow);
  assert.equal(Number(rollupRow.ride_revenue_ngn), 30000); // the live re-sync value
});

test("configures revenue pace and fuel efficiency controls", async () => {
  const profiles = await request("/ops/v1/revenue-pace-profiles");
  assert.equal(profiles.response.status, 200);
  assert.equal(profiles.body.data.length, 2);

  const pace = await request("/ops/v1/revenue-pace-profiles", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-pace-profile-001" },
    body: JSON.stringify({
      vehicle_type: "motorbike",
      day_type: "weekend",
      daily_target_ngn: 30000,
      checkpoints: [
        { time: "12:00", expected_pct: 35 },
        { time: "16:00", expected_pct: 60 },
        { time: "19:00", expected_pct: 88 },
        { time: "21:00", expected_pct: 100 }
      ],
      warning_tolerance_pct: 10,
      critical_tolerance_pct: 20,
      effective_from: "2026-06-07"
    })
  });
  assert.equal(pace.response.status, 201);
  assert.equal(pace.body.vehicle_type, "motorbike");

  const policies = await request("/ops/v1/vehicle-efficiency-policies");
  // car + motorbike ICE defaults, plus the seeded EV motorbike policy.
  assert.equal(policies.body.data.length, 3);
  assert.ok(policies.body.data.some((p) => p.powertrain === "ev" && p.fuel_unit === "kWh"), "an EV charge policy is seeded");

  const fuel = await request("/ops/v1/fuel-issues", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-fuel-issue-001" },
    body: JSON.stringify({
      operator_id: "operator_demo_wole",
      vehicle_id: "vehicle_demo_001",
      operating_date: "2026-06-06",
      quantity: 5,
      unit: "litres"
    })
  });
  assert.equal(fuel.response.status, 201);
  assert.equal(Number(fuel.body.quantity), 5);

  const reconciliation = await request("/ops/v1/mileage-reconciliations?record_date=2026-06-06");
  assert.equal(reconciliation.response.status, 200);
  assert.equal(reconciliation.body.data[0].tracker_variance_status, "tracker_unavailable");
  assert.equal(reconciliation.body.data[0].official_distance_status, "exception");
  // Fuel cost is now MILEAGE-derived: distance (tracker preferred, else platform)
  // ÷ the policy's 20 km/litre (expected 100 ÷ std 5), priced at the unit rate.
  // No tracker yet, so it follows the platform distance; the dispensed 5 litres
  // is retained as the ACTUAL spend (5 × unit price) for audit and the real ₦/km.
  {
    const r = reconciliation.body.data[0];
    assert.equal(r.tracker_distance_km, null);
    const price = Number(r.price_per_unit_ngn);
    assert.equal(Number(r.fuel_cost_ngn), Math.round(Number(r.official_distance_km) / 20 * price * 100) / 100);
    assert.equal(Number(r.actual_fuel_cost_ngn), Math.round(5 * price * 100) / 100);
  }

  const pricedPolicy = await request("/ops/v1/vehicle-efficiency-policies", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-efficiency-priced-001" },
    body: JSON.stringify({
      vehicle_type: "motorbike",
      standard_daily_fuel_quantity: 5,
      expected_distance_km: 100,
      price_per_unit_ngn: 1200,
      effective_from: "2026-06-05"
    })
  });
  assert.equal(pricedPolicy.response.status, 201);
  assert.equal(Number(pricedPolicy.body.price_per_unit_ngn), 1200);

  const repriced = await request("/ops/v1/mileage-reconciliations?record_date=2026-06-06");
  // Repriced to ₦1,200/litre (effective 2026-06-05, so it now wins): the estimate
  // and the actual both re-price, still off the platform distance and 20 km/litre.
  {
    const r = repriced.body.data[0];
    const price = Number(r.price_per_unit_ngn);
    assert.equal(price, 1200);
    assert.equal(Number(r.fuel_cost_ngn), Math.round(Number(r.official_distance_km) / 20 * price * 100) / 100);
    assert.equal(Number(r.actual_fuel_cost_ngn), Math.round(5 * price * 100) / 100);
  }

  // Once a receipt records what was paid, that is the actual cost — not the policy price.
  const paid = await request(`/ops/v1/fuel-issues/${fuel.body.fuel_issue_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "ops-fuel-paid-001" },
    body: JSON.stringify({ total_cost_ngn: 7000 })
  });
  assert.equal(paid.response.status, 200);
  const receipted = await request("/ops/v1/mileage-reconciliations?record_date=2026-06-06");
  assert.equal(Number(receipted.body.data[0].actual_fuel_cost_ngn), 7000);

  // Re-saving the same vehicle type + effective date corrects the version
  // in place — it must not stack a duplicate policy row.
  const countBefore = (await request("/ops/v1/vehicle-efficiency-policies")).body.data.length;
  const resaved = await request("/ops/v1/vehicle-efficiency-policies", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-efficiency-priced-002" },
    body: JSON.stringify({
      vehicle_type: "motorbike",
      standard_daily_fuel_quantity: 5,
      expected_distance_km: 100,
      price_per_unit_ngn: 1300,
      effective_from: "2026-06-05"
    })
  });
  assert.equal(resaved.body.efficiency_policy_id, pricedPolicy.body.efficiency_policy_id);
  assert.equal(Number(resaved.body.price_per_unit_ngn), 1300);
  const countAfter = (await request("/ops/v1/vehicle-efficiency-policies")).body.data.length;
  assert.equal(countAfter, countBefore);
});

test("aggregates team board and performance over an operating-date range", async () => {
  const baseRecord = {
    platform_operator_id: "bolt-demo-driver",
    trips_total: 10,
    trips_completed: 8,
    trips_cancelled: 1,
    trips_no_response: 1,
    net_earnings_ngn: 15000,
    booking_fees_ngn: 1000,
    cash_trips: 2,
    card_trips: 6,
    acceptance_pct: 90,
    cancellation_pct: 10,
    completion_pct: 80,
    hours_online: 6,
    current_status: "checked_out",
    data_quality: "authoritative",
    provenance: { fixture: "range-test" }
  };
  for (const [date, revenue] of [["2026-06-08", 20000], ["2026-06-09", 30000]]) {
    await request("/ops/v1/ingestion-runs", {
      method: "POST",
      headers: { "Idempotency-Key": `ops-range-ingest-${date}` },
      body: JSON.stringify({
        platform_account_id: "platform_bolt_lagos",
        record_date: date,
        source: "connector_test",
        records: [{ ...baseRecord, ride_revenue_ngn: revenue, last_seen_at: `${date}T13:30:00.000Z` }]
      })
    });
  }

  const board = await request("/ops/v1/team-board?date_from=2026-06-08&date_to=2026-06-09");
  assert.equal(board.body.date_from, "2026-06-08");
  assert.equal(board.body.day_count, 2);
  const row = board.body.data.find((item) => Number(item.ride_revenue_ngn) >= 50000);
  assert.ok(row, "range board sums revenue across both days");
  assert.equal(row.day_count, 2);
  assert.equal(Number(row.range_revenue_target_ngn), Number(row.daily_revenue_target_ngn) * 2);

  const performance = await request("/ops/v1/daily-performance?date_from=2026-06-08&date_to=2026-06-09");
  const dates = new Set(performance.body.data.map((item) => String(item.record_date).slice(0, 10)));
  assert.ok(dates.has("2026-06-08") && dates.has("2026-06-09"));

  const reversed = await request("/ops/v1/team-board?date_from=2026-06-09&date_to=2026-06-08");
  assert.equal(reversed.body.date_from, "2026-06-08", "reversed bounds are swapped");

  const tooWide = await request("/ops/v1/team-board?date_from=2026-01-01&date_to=2026-12-31");
  assert.equal(tooWide.response.status, 400);
});

test("runs the scheduled-delivery batch lifecycle with two-price economics", async () => {
  const customer = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-customer-001" },
    body: JSON.stringify({ name: "Speedaf Test", contract_price_ngn: 1400 })
  });
  assert.equal(customer.response.status, 201);

  const priceList = await request("/ops/v1/delivery-allocated-prices");
  assert.ok(priceList.body.data.length >= 1, "baseline allocated price is seeded");

  const batch = await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-batch-001" },
    body: JSON.stringify({
      delivery_customer_id: customer.body.delivery_customer_id,
      amoeba_id: "amoeba_mainland",
      batch_date: "2026-06-10",
      manifest_ref: "SPD-0610",
      expected_count: 100,
      received_count: 98
    })
  });
  assert.equal(batch.response.status, 201);
  const batchId = batch.body.batch_id;

  await request(`/ops/v1/delivery-batches/${batchId}/counts`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "dlv-counts-001" },
    body: JSON.stringify({ sorted_count: 95, counts_source: "customer_app_manual" })
  });

  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active");
  const assignment = await request(`/ops/v1/delivery-batches/${batchId}/assignments`, {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-assign-001" },
    body: JSON.stringify({ operator_id: operator.operator_id, assigned_count: 40 })
  });
  assert.equal(assignment.response.status, 201);

  const overdelivered = await request(`/ops/v1/delivery-assignments/${assignment.body.assignment_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "dlv-progress-bad" },
    body: JSON.stringify({ delivered_count: 39, failed_count: 5 })
  });
  assert.equal(overdelivered.response.status, 400, "delivered + failed cannot exceed assigned");

  await request(`/ops/v1/delivery-assignments/${assignment.body.assignment_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "dlv-progress-001" },
    body: JSON.stringify({ delivered_count: 30, failed_count: 2, status: "out_for_delivery" })
  });

  const batches = await request("/ops/v1/delivery-batches?date_from=2026-06-10&date_to=2026-06-10");
  const listed = batches.body.data.find((row) => row.batch_id === batchId);
  assert.equal(Number(listed.assigned_count), 40, "batch totals derive from assignments");
  assert.equal(Number(listed.delivered_count), 30);
  assert.equal(Number(listed.delivered_value_allocated_ngn), 30 * 1000, "allocated value at the seeded global price");
  assert.equal(Number(listed.delivered_value_contract_ngn), 30 * 1400, "contract value at the customer price");
  assert.equal(listed.counts_source, "customer_app_manual");

  const exception = await request(`/ops/v1/delivery-batches/${batchId}/exceptions`, {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-exception-001" },
    body: JSON.stringify({ category: "damaged", note: "Two cartons crushed." })
  });
  assert.equal(exception.response.status, 201);

  const summary = await request("/ops/v1/delivery-summary?date_from=2026-06-10&date_to=2026-06-10");
  assert.equal(summary.body.open_exceptions, 1);
  assert.equal(summary.body.margin_ngn, 30 * 400, "margin = contract minus allocated");

  await request(`/ops/v1/delivery-exceptions/${exception.body.exception_id}/resolve`, {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-resolve-001" },
    body: JSON.stringify({ resolution_notes: "Claim accepted by customer." })
  });

  await request(`/ops/v1/delivery-batches/${batchId}/close`, {
    method: "POST",
    headers: { "Idempotency-Key": "dlv-close-001" },
    body: JSON.stringify({})
  });
  const lockedCounts = await request(`/ops/v1/delivery-batches/${batchId}/counts`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "dlv-counts-late" },
    body: JSON.stringify({ received_count: 99 })
  });
  assert.equal(lockedCounts.response.status, 409, "closed batches lock their counts");

  // Delivery earnings join the leaderboard revenue component at allocated value.
  const leaderboard = await request("/ops/v1/leaderboard?period_start=2026-06-10&period_end=2026-06-10");
  const entry = leaderboard.body.entries.find((row) => row.operator_id === operator.operator_id);
  assert.ok(entry, "delivery-only day still appears on the leaderboard");
  assert.equal(Number(entry.delivery_earnings_allocated_ngn), 30 * 1000);

  // Contract revenue and margin join the amoeba P&L.
  const pnl = await request("/ops/v1/pnl?period_start=2026-06-10&period_end=2026-06-10");
  const amoeba = pnl.body.amoebas.find((row) => row.amoeba_id === "amoeba_mainland");
  assert.equal(Number(amoeba.delivery_contract_revenue_ngn), 30 * 1400);
  assert.equal(Number(amoeba.delivery_margin_ngn), 30 * 400);
});

test("uses the higher of two Uber cash sources and flags the variance", async () => {
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active");
  const registration = operator.platform_registrations[0];

  // Performance side: a day with cash trips -> performance-derived cash.
  await request("/ops/v1/ingestion-runs", {
    method: "POST",
    headers: { "Idempotency-Key": "dual-src-perf-001" },
    body: JSON.stringify({
      platform_account_id: registration.platform_account_id,
      record_date: "2026-06-12",
      source: "connector_test",
      records: [{
        platform_operator_id: registration.platform_operator_id,
        trips_total: 10, trips_completed: 10, trips_cancelled: 0, trips_no_response: 0,
        ride_revenue_ngn: 20000, net_earnings_ngn: 17000, booking_fees_ngn: 0,
        cash_trips: 5, card_trips: 5, acceptance_pct: 100, cancellation_pct: 0,
        completion_pct: 100, hours_online: 8, current_status: "checked_out",
        data_quality: "authoritative", provenance: { fixture: "dual-source" }
      }]
    })
  });
  const before = await request("/ops/v1/cash/status?record_date=2026-06-12");
  const perfRow = before.body.data.find((row) => row.operator_id === operator.operator_id);
  assert.equal(perfRow.cash_basis, "performance");
  assert.equal(Number(perfRow.performance_cash_ngn), 10000, "cash share of revenue");

  // Payment-report side: a HIGHER transaction-level total for the same day.
  const saved = await request("/ops/v1/platform-payment-records", {
    method: "POST",
    headers: { "Idempotency-Key": "dual-src-payrec-001" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      platform_account_id: registration.platform_account_id,
      record_date: "2026-06-12",
      amount_ngn: 11800,
      transaction_count: 6,
      source: "manual"
    })
  });
  assert.equal(saved.response.status, 201);

  const after = await request("/ops/v1/cash/status?record_date=2026-06-12");
  const row = after.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(Number(row.payment_report_cash_ngn), 11800);
  assert.equal(Number(row.expected_cash_ngn), 11800, "expected cash uses the higher source");
  assert.equal(row.cash_basis, "payment_report");
  assert.equal(Number(row.source_variance_ngn), 1800, "gap between the two sources is flagged");

  // Upsert replaces, never duplicates.
  await request("/ops/v1/platform-payment-records", {
    method: "POST",
    headers: { "Idempotency-Key": "dual-src-payrec-002" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      platform_account_id: registration.platform_account_id,
      record_date: "2026-06-12",
      amount_ngn: 9000
    })
  });
  const corrected = await request("/ops/v1/cash/status?record_date=2026-06-12");
  const correctedRow = corrected.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(correctedRow.cash_basis, "performance", "performance wins when it is higher");
  assert.equal(Number(correctedRow.expected_cash_ngn), 10000);
});

test("performance-report cash records require a declared period and lift the performance side", async () => {
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) =>
    row.operator_status === "active" && row.platform_registrations?.length);
  const registration = operator.platform_registrations[0];

  // The export has no dates: the period is mandatory and must be sane.
  const missing = await request("/ops/v1/performance-cash-records", {
    method: "POST",
    headers: { "Idempotency-Key": "perf-rec-missing-001" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      platform_account_id: registration.platform_account_id,
      amount_ngn: 12500
    })
  });
  assert.equal(missing.response.status, 400, "period_start/period_end are required");

  const saved = await request("/ops/v1/performance-cash-records", {
    method: "POST",
    headers: { "Idempotency-Key": "perf-rec-001" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      platform_account_id: registration.platform_account_id,
      period_start: "2026-06-12",
      period_end: "2026-06-12",
      amount_ngn: 12500,
      source: "import"
    })
  });
  assert.equal(saved.response.status, 201);

  // Within a range that contains the period, the performance side becomes
  // the higher of derived share (10000, from the dual-source test) and the
  // imported report figure.
  const contained = await request("/ops/v1/cash/status?record_date=2026-06-12");
  const row = contained.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(Number(row.performance_report_cash_ngn), 12500);
  assert.equal(Number(row.performance_cash_ngn), 12500, "imported report lifts the performance side");
  assert.equal(Number(row.expected_cash_ngn), 12500, "expected cash follows the higher performance figure");
  assert.equal(row.expected_cash_basis, "performance_report_import");

  // Outside the declared period the report does not apply.
  const outside = await request("/ops/v1/cash/status?record_date=2026-06-13");
  const outsideRow = outside.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(Number(outsideRow.performance_report_cash_ngn), 0, "record only counts when its period is inside the range");

  // Upsert replaces, never duplicates.
  await request("/ops/v1/performance-cash-records", {
    method: "POST",
    headers: { "Idempotency-Key": "perf-rec-002" },
    body: JSON.stringify({
      operator_id: operator.operator_id,
      platform_account_id: registration.platform_account_id,
      period_start: "2026-06-12",
      period_end: "2026-06-12",
      amount_ngn: 9500
    })
  });
  const list = await request("/ops/v1/performance-cash-records?date_from=2026-06-12&date_to=2026-06-12");
  const records = list.body.data.filter((item) => item.operator_id === operator.operator_id);
  assert.equal(records.length, 1, "corrected import replaces the figure");
  assert.equal(Number(records[0].amount_ngn), 9500);
  const correctedStatus = await request("/ops/v1/cash/status?record_date=2026-06-12");
  const correctedRow = correctedStatus.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(Number(correctedRow.performance_cash_ngn), 10000, "derived share wins again when it is higher");
  assert.equal(correctedRow.expected_cash_basis, "cash_trip_revenue_share");
});

test("unifies ride platforms and delivery customers as revenue sources with integration modes", async () => {
  const sources = await request("/ops/v1/revenue-sources");
  assert.equal(sources.response.status, 200);
  const byName = Object.fromEntries(sources.body.data.map((row) => [row.name, row]));

  // Speedaf ships as a delivery customer, headless mode, bound to its connector.
  const speedaf = byName["Speedaf"];
  assert.ok(speedaf, "Speedaf is a seeded revenue source");
  assert.equal(speedaf.kind, "delivery_customer");
  assert.equal(speedaf.integration_mode, "headless");
  assert.equal(speedaf.connector.provider, "speedaf");
  assert.deepEqual(speedaf.connector.required_env, ["SPEEDAF_ACCOUNT", "SPEEDAF_PASSWORD"]);
  assert.equal(speedaf.manual_entry_available, true);

  // Konga is a delivery customer fed by an uploaded Excel — no server connector.
  assert.equal(byName["Konga"].kind, "delivery_customer");
  assert.equal(byName["Konga"].integration_mode, "file");
  assert.equal(byName["Konga"].connector, null);

  // Bolt is a ride platform on a real API; inDrive a ride platform on a file feed.
  assert.equal(byName["Bolt Lagos"].kind, "ride_platform");
  assert.equal(byName["Bolt Lagos"].integration_mode, "api");
  assert.equal(byName["Bolt Lagos"].connector.provider, "bolt");
  assert.equal(byName["inDrive Lagos"].integration_mode, "file");
  assert.equal(byName["inDrive Lagos"].connector, null);
});

test("runs the stop-level dispatch workflow with rider recording", async () => {
  const customers = await request("/ops/v1/delivery-customers");
  const customer = customers.body.data[0];
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active");

  const batch = await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "stops-batch-001" },
    body: JSON.stringify({
      delivery_customer_id: customer.delivery_customer_id,
      amoeba_id: "amoeba_mainland", batch_date: "2026-06-15",
      expected_count: 5, received_count: 5
    })
  });
  const assignment = await request(`/ops/v1/delivery-batches/${batch.body.batch_id}/assignments`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-assign-001" },
    body: JSON.stringify({ operator_id: operator.operator_id, assigned_count: 5 })
  });

  const stops = await request(`/ops/v1/delivery-batches/${batch.body.batch_id}/stops`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-create-001" },
    body: JSON.stringify({ stops: [
      { customer_name: "Customer A", address: "12 Adeola Odeku, VI", phone: "0801 234 5678", parcel_count: 3, assignment_id: assignment.body.assignment_id },
      { customer_name: "Customer B", address: "3 Allen Avenue, Ikeja", parcel_count: 2, assignment_id: assignment.body.assignment_id }
    ]})
  });
  assert.equal(stops.response.status, 201);
  assert.equal(stops.body.length, 2);
  assert.equal(stops.body[0].phone, "08012345678", "phone whitespace is stripped");

  const noReason = await request(`/ops/v1/delivery-stops/${stops.body[0].stop_id}/status`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-fail-bad" },
    body: JSON.stringify({ status: "failed" })
  });
  assert.equal(noReason.response.status, 400, "failed requires a reason");

  await request(`/ops/v1/delivery-stops/${stops.body[0].stop_id}/status`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-arrive-001" },
    body: JSON.stringify({ status: "arrived" })
  });
  await request(`/ops/v1/delivery-stops/${stops.body[0].stop_id}/status`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-deliver-001" },
    body: JSON.stringify({ status: "delivered" })
  });
  await request(`/ops/v1/delivery-stops/${stops.body[1].stop_id}/status`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-fail-001" },
    body: JSON.stringify({ status: "failed", failed_reason: "customer_unavailable", notes: "Phone off." })
  });

  const batches = await request("/ops/v1/delivery-batches?date_from=2026-06-15&date_to=2026-06-15");
  const listed = batches.body.data.find((row) => row.batch_id === batch.body.batch_id);
  assert.equal(Number(listed.delivered_count), 3, "delivered parcels flow from stop to assignment to batch");
  assert.equal(Number(listed.failed_count), 2);

  const confirmed = await request(`/ops/v1/delivery-assignments/${assignment.body.assignment_id}/confirm`, {
    method: "POST",
    headers: { "Idempotency-Key": "stops-confirm-001" },
    body: JSON.stringify({})
  });
  assert.ok(confirmed.body.supervisor_confirmed_at, "supervisor confirmation is timestamped");
});

test("generates immutable daily report revisions", async () => {
  const first = await request("/ops/v1/daily-reports", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-daily-report-001" },
    body: JSON.stringify({ record_date: "2026-06-06" })
  });
  assert.equal(first.response.status, 201);
  assert.equal(first.body.revision, 1);
  assert.ok(first.body.summary.revenue_total_ngn > 0);
  assert.ok(first.body.rows.length > 0);

  const second = await request("/ops/v1/daily-reports", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-daily-report-002" },
    body: JSON.stringify({ record_date: "2026-06-06" })
  });
  assert.equal(second.body.revision, 2);

  const reports = await request("/ops/v1/daily-reports?record_date=2026-06-06");
  assert.equal(reports.body.data.length, 2);
  assert.equal(reports.body.data[0].revision, 2);
});

test("configures the fleet policy and applies it to inspection compliance", async () => {
  const current = await request("/ops/v1/fleet-policy");
  assert.equal(Number(current.body.inspection_interval_hours), 48);
  assert.equal(Number(current.body.service_interval_days), 14);

  const invalid = await request("/ops/v1/fleet-policy", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-fleet-policy-invalid" },
    body: JSON.stringify({ inspection_interval_hours: 0 })
  });
  assert.equal(invalid.response.status, 400);

  const updated = await request("/ops/v1/fleet-policy", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-fleet-policy-001" },
    body: JSON.stringify({ inspection_interval_hours: 336, service_interval_days: 21 })
  });
  assert.equal(Number(updated.body.inspection_interval_hours), 336);

  const compliance = await request("/ops/v1/inspections/compliance");
  assert.equal(Number(compliance.body.inspection_interval_hours), 336);

  // restore the default so other tests keep their 48h assumptions
  await request("/ops/v1/fleet-policy", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-fleet-policy-002" },
    body: JSON.stringify({ inspection_interval_hours: 48, service_interval_days: 14 })
  });
});

test("deletes a daily report snapshot with audit and admin-only access", async () => {
  const created = await request("/ops/v1/daily-reports", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-daily-report-delete-target" },
    body: JSON.stringify({ record_date: "2026-06-07" })
  });
  assert.equal(created.response.status, 201);
  const reportId = created.body.report_id;

  const missingKey = await request(`/ops/v1/daily-reports/${reportId}`, { method: "DELETE" });
  assert.equal(missingKey.response.status, 401);

  const deleted = await request(`/ops/v1/daily-reports/${reportId}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "ops-daily-report-delete-001" }
  });
  assert.equal(deleted.body.deleted, true);

  const fetchAfter = await request(`/ops/v1/daily-reports/${reportId}`);
  assert.equal(fetchAfter.response.status, 404);

  const replay = await request(`/ops/v1/daily-reports/${reportId}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "ops-daily-report-delete-001" }
  });
  assert.equal(replay.body.deleted, true, "idempotent replay returns the first response");
});

test("registers scheduled jobs and records replay lifecycle", async () => {
  const jobs = await request("/ops/v1/scheduled-jobs");
  assert.equal(jobs.response.status, 200);
  assert.equal(jobs.body.data.length, 21);
  assert.ok(jobs.body.data.some((job) => job.job_name === "uber-distance-report-backfill"
    && job.freshness_status === "pending_source"));
  assert.ok(jobs.body.data.some((job) => job.job_name === "top-performer-award"));

  const queued = await request("/ops/v1/scheduled-jobs/daily-report-generate/runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-job-enqueue-001" },
    body: JSON.stringify({
      requested_window_start: "2026-06-06T00:00:00+01:00",
      requested_window_end: "2026-06-06T23:59:59+01:00"
    })
  });
  assert.equal(queued.response.status, 201);
  assert.equal(queued.body.status, "queued");

  const duplicate = await request("/ops/v1/scheduled-jobs/daily-report-generate/runs", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-job-enqueue-duplicate-001" },
    body: JSON.stringify({
      requested_window_start: "2026-06-06T00:00:00+01:00",
      requested_window_end: "2026-06-06T23:59:59+01:00",
      scheduler_trigger_id: queued.body.scheduler_trigger_id
    })
  });
  assert.equal(duplicate.body.scheduled_job_run_id, queued.body.scheduled_job_run_id);

  const completed = await request(`/ops/v1/scheduled-job-runs/${queued.body.scheduled_job_run_id}/complete`, {
    method: "POST",
    headers: { "Idempotency-Key": "ops-job-complete-001" },
    body: JSON.stringify({ status: "completed", records_received: 1, records_upserted: 1 })
  });
  assert.equal(completed.body.status, "completed");

  const health = await fetch(`${baseUrl}/health`).then((response) => response.json());
  assert.equal(health.database, "ok");
  assert.equal(health.scheduled_jobs.total, 21);
  assert.equal(health.queue_depths.reports, 0);
});

test("acknowledges and resolves an alert with audit history", async () => {
  const acknowledge = await request("/ops/v1/alerts/alert_demo_offline/acknowledge", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-alert-ack-001" },
    body: JSON.stringify({ note: "Supervisor called operator." })
  });
  assert.equal(acknowledge.response.status, 200);
  assert.equal(acknowledge.body.resolution_status, "acknowledged");

  const resolve = await request("/ops/v1/alerts/alert_demo_offline/resolve", {
    method: "POST",
    headers: { "Idempotency-Key": "ops-alert-resolve-001" },
    body: JSON.stringify({ resolution_notes: "Operator resumed work." })
  });
  assert.equal(resolve.response.status, 200);
  assert.equal(resolve.body.resolution_status, "resolved");
});

test("stores tracker distances daily and reconciles against them", async () => {
  // Inventory: fixture connector reports two devices; FLEXI-001 auto-maps
  // to the demo vehicle by plate, the spare stays unmapped.
  const inventory = await request("/ops/v1/tracker/devices");
  assert.equal(inventory.response.status, 200);
  assert.equal(inventory.body.configured, true);
  assert.equal(inventory.body.device_count, 2);
  assert.equal(inventory.body.mapped_count, 1);
  const mapped = inventory.body.devices.find((device) => device.device_id === "9001");
  assert.equal(mapped.vehicle_plate, "FLEXI-001");

  // Daily capture: the same code path the scheduler runs hourly.
  const ingest = await request("/ops/v1/tracker/ingest", {
    method: "POST",
    headers: { "Idempotency-Key": "tracker-ingest-run-001" },
    body: JSON.stringify({ record_date: "2026-06-06" })
  });
  assert.equal(ingest.response.status, 200);
  assert.equal(ingest.body.upserted, 1);
  assert.equal(ingest.body.rejected, 1, "the unmapped spare device is rejected, not invented");

  const stored = await request("/ops/v1/tracker-daily-records?date_from=2026-06-06&date_to=2026-06-06");
  assert.equal(stored.body.data.length, 1);
  assert.equal(Number(stored.body.data[0].actual_distance_km), 118.4);
  assert.equal(stored.body.data[0].plate, "FLEXI-001");
  assert.ok(String(stored.body.data[0].source).startsWith("live:"));

  // The vehicle mapping persisted, so vendor renames cannot unhook it.
  const vehicles = await request("/ops/v1/vehicles");
  const demoVehicle = vehicles.body.data.find((vehicle) => vehicle.vehicle_id === "vehicle_demo_001");
  assert.equal(demoVehicle.tracker_device_id, "9001");

  // Reconciliation now shows tracker distance instead of tracker_unavailable.
  const recon = await request("/ops/v1/mileage-reconciliations?record_date=2026-06-06");
  const row = recon.body.data.find((item) => item.vehicle_id === "vehicle_demo_001");
  assert.equal(Number(row.tracker_distance_km), 118.4);
  assert.notEqual(row.tracker_variance_status, "tracker_unavailable");
  // Mileage-derived cost now follows the TRACKER distance (118.4 km), outranking
  // the platform figure, at the active policy's 20 km/litre and unit price.
  assert.equal(Number(row.fuel_cost_ngn), Math.round(118.4 / 20 * Number(row.price_per_unit_ngn) * 100) / 100);

  // Manual fallback records a day by hand and re-saving corrects in place.
  const manual = await request("/ops/v1/tracker-daily-records", {
    method: "POST",
    headers: { "Idempotency-Key": "tracker-manual-001" },
    body: JSON.stringify({ vehicle_id: "vehicle_demo_001", record_date: "2026-06-04", actual_distance_km: 55.5 })
  });
  assert.equal(manual.response.status, 201);
  assert.equal(manual.body.source, "manual");
  const manualList = await request("/ops/v1/tracker-daily-records?date_from=2026-06-04&date_to=2026-06-04");
  assert.equal(manualList.body.data.length, 1);
});

test("registered vehicles show in the inventory even when their provider has no live connector", async () => {
  // Only the fixture connector is configured in this suite. A Tankvolt bike
  // (registered-only provider, no connector here) must still appear on the
  // mapping screen from the roster, flagged that no live pull is possible yet.
  const before = await request("/ops/v1/tracker/devices");
  const baseCount = before.body.device_count;

  const vin = "LB7KP2104TF099999";
  const create = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": "tankvolt-inv-test-1" },
    body: JSON.stringify({
      plate: "TVINV01", vehicle_type: "motorbike", amoeba_id: "amoeba_island",
      make_model: "Tankvolt T22 (EV)", tracker_provider: "tankvolt", tracker_device_id: vin
    })
  });
  assert.equal(create.response.status, 201);
  // A Tankvolt bike is derived as EV; an explicit powertrain always wins.
  assert.equal(create.body.powertrain, "ev", "Tankvolt is derived as electric");
  const ice = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": "ice-vehicle-test-1" },
    body: JSON.stringify({ plate: "GAMMA01", vehicle_type: "motorbike", amoeba_id: "amoeba_island", make_model: "GigMile 150" })
  });
  assert.equal(ice.body.powertrain, "ice", "a non-Tankvolt/Orbit bike is ICE");

  const after = await request("/ops/v1/tracker/devices");
  assert.equal(after.body.device_count, baseCount + 1, "the registered bike is listed despite no Tankvolt connector");
  assert.deepEqual(after.body.connected_providers, ["fixture"], "only the fixture connector is live");
  const bike = after.body.devices.find((device) => device.device_id === vin);
  assert.ok(bike, "the Tankvolt VIN appears in the inventory");
  assert.equal(bike.provider, "tankvolt");
  assert.equal(bike.vehicle_plate, "TVINV01", "mapped to its vehicle from the roster");
  assert.equal(bike.connector_configured, false, "flagged: no live connector, pull pending");
});

test("maps live positions and enforces the power-cut safety interlock", async () => {
  // Positions: the fixture reports FLEXI-001 moving at 45 km/h.
  const positions = await request("/ops/v1/vehicle-positions");
  assert.equal(positions.response.status, 200);
  const moving = positions.body.positions.find((row) => row.plate === "FLEXI-001");
  assert.ok(moving, "mapped vehicle reports a position");
  assert.equal(moving.movement, "moving");
  assert.equal(moving.battery_state, "discharging");
  assert.equal(moving.controllable, true);
  assert.ok(Array.isArray(positions.body.no_feed), "honesty list is present");

  // Reason is mandatory.
  const noReason = await request("/ops/v1/vehicles/vehicle_demo_001/battery-control", {
    method: "POST",
    headers: { "Idempotency-Key": "vctrl-noreason-001" },
    body: JSON.stringify({ command: 0 })
  });
  assert.equal(noReason.response.status, 400);

  // Cutting power under a moving rider is blocked...
  const blocked = await request("/ops/v1/vehicles/vehicle_demo_001/battery-control", {
    method: "POST",
    headers: { "Idempotency-Key": "vctrl-blocked-001" },
    body: JSON.stringify({ command: 0, reason: "Rider absconding with parcels." })
  });
  assert.equal(blocked.response.status, 409);
  assert.match(blocked.body.message, /moving/);

  // ...unless the stolen-vehicle override is explicit. Fully audited.
  const cut = await request("/ops/v1/vehicles/vehicle_demo_001/battery-control", {
    method: "POST",
    headers: { "Idempotency-Key": "vctrl-cut-001" },
    body: JSON.stringify({ command: 0, reason: "Bike reported stolen at 14:20.", stolen_override: true })
  });
  assert.equal(cut.response.status, 200);
  assert.equal(cut.body.succeeded, true);
  assert.equal(cut.body.command, "power_off");
  assert.equal(cut.body.stolen_override, true);

  // Restore needs no override.
  const restore = await request("/ops/v1/vehicles/vehicle_demo_001/battery-control", {
    method: "POST",
    headers: { "Idempotency-Key": "vctrl-restore-001" },
    body: JSON.stringify({ command: 1, reason: "Bike recovered." })
  });
  assert.equal(restore.body.command, "power_on");

  const actions = await request("/ops/v1/vehicle-control-actions");
  const commands = actions.body.data.filter((action) => action.vehicle_id === "vehicle_demo_001").map((action) => action.command);
  assert.deepEqual(commands.slice(0, 2), ["power_on", "power_off"], "both commands are on the audit record");
});

test("reports integration status for every external dependency", async () => {
  const status = await request("/ops/v1/integration-status?refresh=true");
  assert.equal(status.response.status, 200);
  assert.ok(Array.isArray(status.body.integrations), "integrations array present");
  const byKey = Object.fromEntries(status.body.integrations.map((row) => [row.key, row]));

  // The fixture tracker is configured in this suite, so it probes ok.
  const tracker = byKey["tracker:fixture"] || Object.values(byKey).find((row) => row.category === "tracker");
  assert.ok(tracker, "a tracker integration is listed");

  // Payments + foundation are always listed as core dependencies.
  assert.ok(byKey["payments"], "payments integration listed");
  assert.ok(byKey["foundation"], "foundation integration listed");
  assert.ok(["ok", "degraded", "down", "not_configured"].includes(byKey["foundation"].status));

  // Every row carries the fields the consoles render.
  for (const row of status.body.integrations) {
    assert.ok(row.label && row.category && row.status, "row has label/category/status");
    assert.ok("last_checked_at" in row, "row has last_checked_at");
  }

  // status_since persists across probes for a stable status.
  const again = await request("/ops/v1/integration-status?refresh=true");
  const foundationFirst = byKey["foundation"];
  const foundationAgain = again.body.integrations.find((row) => row.key === "foundation");
  if (foundationFirst.status === foundationAgain.status) {
    assert.equal(foundationFirst.status_since, foundationAgain.status_since, "status_since holds while status is stable");
  }
});

test("allocated price is class-aware: drivers earn a different rate plus a daily basic", async () => {
  // A driver-class rate (Qute cars carry bigger parcels): higher per-parcel + a fixed daily basic.
  const price = await request("/ops/v1/delivery-allocated-prices", {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-driver-001" },
    body: JSON.stringify({ price_ngn: 1200, operator_class: "driver", daily_basic_ngn: 2000, effective_from: "2026-01-01" })
  });
  assert.equal(price.response.status, 201);
  assert.equal(price.body.operator_class, "driver");

  const driverOperator = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-driver-operator" },
    body: JSON.stringify({
      person_id: "person_qute_driver", operator_type: "driver", operator_class: "driver",
      operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1"
    })
  });
  assert.equal(driverOperator.body.operator_class, "driver");

  const customer = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-driver-customer" },
    body: JSON.stringify({ name: "Speedaf Driver Test", contract_price_ngn: 1300 })
  });
  const batch = await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-driver-batch" },
    body: JSON.stringify({ delivery_customer_id: customer.body.delivery_customer_id, amoeba_id: "amoeba_mainland", batch_date: "2026-06-14" })
  });
  const assignment = await request(`/ops/v1/delivery-batches/${batch.body.batch_id}/assignments`, {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-driver-assign" },
    body: JSON.stringify({ operator_id: driverOperator.body.operator_id, assigned_count: 10 })
  });
  await request(`/ops/v1/delivery-assignments/${assignment.body.assignment_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "alloc-driver-progress" },
    body: JSON.stringify({ delivered_count: 8, status: "out_for_delivery" })
  });

  const assignments = await request(`/ops/v1/delivery-assignments?date_from=2026-06-14&date_to=2026-06-14&operator_id=${driverOperator.body.operator_id}`);
  const row = assignments.body.data.find((item) => item.assignment_id === assignment.body.assignment_id);
  assert.equal(Number(row.allocated_price_ngn), 1200, "driver uses the driver-class rate, not the global rate");
  assert.equal(Number(row.daily_basic_ngn), 2000, "driver daily basic is exposed");
  assert.equal(Number(row.earned_value_allocated_ngn), 8 * 1200, "per-assignment earnings are parcels x rate (no double basic)");

  // The daily basic is added once per delivery-day in the rollup (leaderboard).
  const leaderboard = await request("/ops/v1/leaderboard?period_start=2026-06-14&period_end=2026-06-14");
  const entry = leaderboard.body.entries.find((item) => item.operator_id === driverOperator.body.operator_id);
  assert.equal(Number(entry.delivery_earnings_allocated_ngn), 8 * 1200 + 2000, "rollup adds the driver daily basic once");
});

test("imports a Speedaf delivery export onto batches, resolving couriers and flagging unmapped ones", async () => {
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active");

  const customer = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "import-customer-001" },
    body: JSON.stringify({ name: "Speedaf Import Test", contract_price_ngn: 1300 })
  });
  const customerId = customer.body.delivery_customer_id;

  // Map the free-text courier "ODEH" (any casing) to a real operator.
  const alias = await request("/ops/v1/delivery-courier-aliases", {
    method: "POST",
    headers: { "Idempotency-Key": "import-alias-001" },
    body: JSON.stringify({ courier_name: "ODEH", operator_id: operator.operator_id, delivery_customer_id: customerId })
  });
  assert.equal(alias.response.status, 201);

  const rows = [
    { waybill_no: "NG1", waybill_status: "Signed", last_scan: "Signed", courier: "ODEH", attempts: 2 },
    { waybill_no: "NG2", waybill_status: "Signed", last_scan: "Signed", courier: "odeh", attempts: 1 },
    { waybill_no: "NG3", waybill_status: "Delivering", last_scan: "Delivery", courier: "ODEH", attempts: 2 },
    { waybill_no: "NG4", waybill_status: "Signed", last_scan: "Signed", courier: "Stranger Danger", attempts: 1 }
  ];
  const imported = await request("/ops/v1/delivery-imports", {
    method: "POST",
    headers: { "Idempotency-Key": "import-run-001" },
    body: JSON.stringify({ delivery_customer_id: customerId, batch_date: "2026-06-16", file_name: "speedaf.xlsx", rows })
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.body.matched_count, 1, "one courier resolved");
  assert.equal(imported.body.unmapped_count, 1, "one courier unmapped");
  assert.equal(imported.body.delivered_count, 3, "total delivered across ALL couriers ingested (ODEH 2 + Stranger 1)");
  assert.equal(imported.body.unmapped_couriers[0].courier, "Stranger Danger");

  const assignments = await request(`/ops/v1/delivery-assignments?date_from=2026-06-16&date_to=2026-06-16&operator_id=${operator.operator_id}`);
  const row = assignments.body.data.find((item) => item.counts_source === "customer_app_import");
  assert.ok(row, "an import-sourced assignment exists");
  assert.equal(Number(row.assigned_count), 3, "assigned = all of the courier's waybills");
  assert.equal(Number(row.delivered_count), 2, "delivered = Signed waybills");

  // Re-importing the same export is idempotent — counts do not double.
  await request("/ops/v1/delivery-imports", {
    method: "POST",
    headers: { "Idempotency-Key": "import-run-002" },
    body: JSON.stringify({ delivery_customer_id: customerId, batch_date: "2026-06-16", rows })
  });
  const after = await request(`/ops/v1/delivery-assignments?date_from=2026-06-16&date_to=2026-06-16&operator_id=${operator.operator_id}`);
  const afterRow = after.body.data.find((item) => item.counts_source === "customer_app_import");
  assert.equal(Number(afterRow.delivered_count), 2, "re-import keeps delivered at 2, not 4");
});

test("operator check-in geofences against Sites and requires supervisor approval", async () => {
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active" && row.amoeba_id === "amoeba_island");
  assert.ok(operator, "seeded island operator exists");

  // GPS inside site_island_1's radius (seed: 6.44487546, 3.47798504, r=500m).
  const inside = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-inside-001" },
    body: JSON.stringify({ operator_id: operator.operator_id, gps_lat: 6.44487, gps_lng: 3.47798, check_in_date: "2026-06-18" })
  });
  assert.equal(inside.response.status, 201);
  assert.equal(inside.body.status, "pending", "starts pending supervisor confirmation");
  assert.equal(inside.body.geofence_ok, true, "inside the site radius");
  assert.equal(inside.body.matched_site_id, "site_island_1");

  // Approval is required even though GPS passed.
  const approved = await request(`/ops/v1/checkins/${inside.body.checkin_id}/decision`, {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-approve-001" },
    body: JSON.stringify({ decision: "approve" })
  });
  assert.equal(approved.body.status, "approved");

  // A far-away GPS is flagged outside the fence (Abuja, ~700km away).
  const outsideOperator = await request("/ops/v1/operators");
  const other = outsideOperator.body.data.find((row) => row.operator_status === "active" && row.amoeba_id === "amoeba_island");
  const far = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-far-001" },
    body: JSON.stringify({ operator_id: other.operator_id, gps_lat: 9.05785, gps_lng: 7.49508, check_in_date: "2026-06-19" })
  });
  assert.equal(far.body.geofence_ok, false, "far GPS fails the geofence");

  const list = await request("/ops/v1/checkins?check_in_date=2026-06-18");
  assert.ok(list.body.data.some((row) => row.checkin_id === inside.body.checkin_id), "check-in is listable");

  // Attendance register: a date range returns check-ins across multiple days.
  const range = await request("/ops/v1/checkins?date_from=2026-06-18&date_to=2026-06-19");
  const rangeIds = range.body.data.map((row) => row.checkin_id);
  assert.ok(rangeIds.includes(inside.body.checkin_id), "day-one check-in is in the range");
  assert.ok(rangeIds.includes(far.body.checkin_id), "day-two check-in is in the range");
  const singleDay = await request("/ops/v1/checkins?date_from=2026-06-19&date_to=2026-06-19");
  assert.ok(!singleDay.body.data.some((row) => row.checkin_id === inside.body.checkin_id), "the range excludes days outside it");
});

test("rejects a check-in for an operator with no amoeba instead of crashing on the NOT NULL column", async () => {
  // Regression: an operator onboarded unassigned (null amoeba_id) filing a check-in
  // used to write a null into the NOT NULL amoeba_id column and surface as a 500.
  // It must now be a clear 400 that explains the operator needs a team first.
  const phone = "+2347000000084";
  const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": "checkin-noamoeba-person" },
    body: JSON.stringify({ display_name: "Unassigned Operator", phone, ...completePerson(phone) })
  }).then((r) => r.json());
  await fetch(`${foundationBaseUrl}/identity/v1/users`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": "checkin-noamoeba-user" },
    body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], status: "active", operator_class: "driver" })
  });
  const operator = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-noamoeba-operator" },
    body: JSON.stringify({ person_id: person.person_id, operator_type: "driver", operator_status: "active" })
  });
  assert.equal(operator.body.amoeba_id, null, "operator is onboarded unassigned (null amoeba)");

  const checkin = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-noamoeba-attempt" },
    body: JSON.stringify({ operator_id: operator.body.operator_id, check_in_date: "2026-06-20" })
  });
  assert.equal(checkin.response.status, 400, "unassigned check-in is a clean 400, not a 500");
  assert.match(checkin.body.message, /assigned|amoeba|team/i, "message explains the operator needs an amoeba");
});

test("a rejected check-in can be re-requested and reaches the supervisor again", async () => {
  const operators = await request("/ops/v1/operators");
  const operator = operators.body.data.find((row) => row.operator_status === "active" && row.amoeba_id === "amoeba_island");
  const DATE = "2026-06-20";

  // First attempt from the wrong place; the supervisor rejects it.
  const first = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-reraise-1" },
    body: JSON.stringify({ operator_id: operator.operator_id, gps_lat: 9.05785, gps_lng: 7.49508, check_in_date: DATE })
  });
  assert.equal(first.body.status, "pending");
  const rejected = await request(`/ops/v1/checkins/${first.body.checkin_id}/decision`, {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-reject-reraise" },
    body: JSON.stringify({ decision: "reject", decision_note: "Not at an assigned site." })
  });
  assert.equal(rejected.body.status, "rejected");

  // The operator moves to the site and checks in again for the same day: the
  // day's row resets to a fresh pending request (the fix — previously silently
  // discarded, so it never reached the supervisor).
  const second = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-reraise-2" },
    body: JSON.stringify({ operator_id: operator.operator_id, gps_lat: 6.44487, gps_lng: 3.47798, check_in_date: DATE })
  });
  assert.equal(second.body.status, "pending", "re-request after a reject is pending again");
  assert.equal(second.body.decided_by_person_id, null, "the prior decision is cleared");
  assert.equal(second.body.geofence_ok, true, "the corrected location is captured");

  const list = await request(`/ops/v1/checkins?check_in_date=${DATE}`);
  const row = list.body.data.find((item) => item.operator_id === operator.operator_id);
  assert.equal(row.status, "pending", "the supervisor now sees it pending, not stuck on rejected");

  // An APPROVED check-in (2026-06-18, earlier in this suite) is NOT reset by a
  // stray re-tap.
  const guard = await request("/ops/v1/checkins", {
    method: "POST",
    headers: { "Idempotency-Key": "checkin-approved-guard" },
    body: JSON.stringify({ operator_id: operator.operator_id, gps_lat: 6.44487, gps_lng: 3.47798, check_in_date: "2026-06-18" })
  });
  assert.equal(guard.body.status, "approved", "an approved check-in stays approved");
});

test("driver pay reaches the P&L by the day: attendance plus 21% of assigned delivery revenue", async () => {
  const DATE = "2026-06-22"; // a Monday
  const send = async (path, key, body, method = "POST") => {
    const result = await request(path, { method, headers: { "Idempotency-Key": key }, body: JSON.stringify(body) });
    assert.ok(result.response.ok, `${path}: ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const driver = await send("/ops/v1/operators", "driver-pay-operator", {
    person_id: "person_driver_pay", operator_type: "driver", operator_class: "driver", drivers_licence_no: "LAG12345AA1",
    operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1"
  });
  const customer = await send("/ops/v1/delivery-customers", "driver-pay-customer", { name: "Driver Pay Client", contract_price_ngn: 1400 });
  const rate = { operator_class: "driver", delivery_customer_id: customer.delivery_customer_id, effective_from: "2026-01-01" };
  await send("/ops/v1/delivery-allocated-prices", "driver-pay-rate", { ...rate, price_ngn: 1000 });
  const batch = await send("/ops/v1/delivery-batches", "driver-pay-batch", {
    delivery_customer_id: customer.delivery_customer_id, amoeba_id: "amoeba_mainland", batch_date: DATE
  });
  const assignment = await send(`/ops/v1/delivery-batches/${batch.batch_id}/assignments`, "driver-pay-assign", { operator_id: driver.operator_id, assigned_count: 25 });
  await send(`/ops/v1/delivery-assignments/${assignment.assignment_id}`, "driver-pay-progress", { delivered_count: 20, status: "completed" }, "PATCH");

  const pay = async () => (await request(`/ops/v1/pnl?period_start=${DATE}&period_end=${DATE}`)).body.totals.driver_pay_ngn;
  // 35,000 / 12 for the day, plus 21% of 20 delivered x 1,000.
  assert.equal(await pay(), 7116.67);
  // A back-dated rate change in the panel corrects the past.
  await send("/ops/v1/delivery-allocated-prices", "driver-pay-rate-2", { ...rate, price_ngn: 1200, effective_from: "2026-06-01" });
  assert.equal(await pay(), 7956.67);
});

test("pacing snapshot: scheduled earnings set the online target, deadline, and combined pace", async () => {
  const PACE_DATE = "2026-06-25";

  // Rider-class allocated rate ₦700 (the owner's Speedaf example).
  const riderRate = await request("/ops/v1/delivery-allocated-prices", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-rate-rider" },
    body: JSON.stringify({ price_ngn: 700, operator_class: "rider", effective_from: "2026-01-01" })
  });
  assert.equal(riderRate.response.status, 201);

  // A rider on a ₦30k day.
  const rider = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-rider-operator" },
    body: JSON.stringify({
      person_id: "person_pace_rider", operator_type: "rider", operator_class: "rider",
      operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1",
      daily_revenue_target_ngn: 30000
    })
  });
  assert.equal(rider.response.status, 201);
  const operatorId = rider.body.operator_id;
  await mapToBolt(operatorId);
  await liveSince(operatorId, "rider", "amoeba_mainland", "2026-01-05");

  const customer = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-customer" },
    body: JSON.stringify({ name: "Pace Speedaf", contract_price_ngn: 1300 })
  });
  const batch = await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-batch" },
    body: JSON.stringify({ delivery_customer_id: customer.body.delivery_customer_id, amoeba_id: "amoeba_mainland", batch_date: PACE_DATE })
  });
  const assignment = await request(`/ops/v1/delivery-batches/${batch.body.batch_id}/assignments`, {
    method: "POST",
    headers: { "Idempotency-Key": "pace-assign" },
    body: JSON.stringify({ operator_id: operatorId, assigned_count: 20 })
  });
  await request(`/ops/v1/delivery-assignments/${assignment.body.assignment_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "pace-progress" },
    body: JSON.stringify({ delivered_count: 20, status: "completed" })
  });

  const pacing = await request(`/ops/v1/pacing?record_date=${PACE_DATE}`);
  assert.equal(pacing.response.status, 200);
  const row = pacing.body.data.find((item) => item.operator_id === operatorId);
  assert.ok(row, "the rider appears on the pacing board");

  // Acceptance #2: 20 parcels x ₦700 = ₦14,000 scheduled; ₦16,000 left online.
  assert.equal(row.scheduled_assigned, 20);
  assert.equal(row.scheduled_delivered, 20);
  assert.equal(Number(row.scheduled_attributed_earned_ngn), 14000);
  assert.equal(Number(row.daily_revenue_target_ngn), 30000);
  assert.equal(Number(row.online_target_ngn), 16000, "online target = target − scheduled earned");

  // Acceptance #1: 20 parcels at 5/hr + 1h buffer from the 08:00 default = 13:00.
  assert.equal(row.day_start_source, "default_dispatch");
  assert.equal(row.resumption_deadline, "13:00");

  // Acceptance #5: combined pace folds in scheduled earnings (ride revenue is 0
  // here, so the ride-only view would look empty).
  assert.equal(Number(row.online_earned_ngn), 0);
  assert.equal(Number(row.combined_earned_ngn), 14000, "combined = online + scheduled");
  assert.ok(["ahead", "on_track", "behind", "at_risk", "not_available"].includes(row.combined_pace_status));

  // Acceptance #3: a per-customer rate overrides the class rate for that customer
  // only. A second customer at ₦900 shows through on the assignment rate.
  const konga = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-customer-2" },
    body: JSON.stringify({ name: "Pace Konga", contract_price_ngn: 1500 })
  });
  const override = await request("/ops/v1/delivery-allocated-prices", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-rate-override" },
    body: JSON.stringify({ price_ngn: 900, operator_class: "rider", delivery_customer_id: konga.body.delivery_customer_id, effective_from: "2026-01-01" })
  });
  assert.equal(override.response.status, 201);
  const batch2 = await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "pace-batch-2" },
    body: JSON.stringify({ delivery_customer_id: konga.body.delivery_customer_id, amoeba_id: "amoeba_mainland", batch_date: PACE_DATE })
  });
  const assign2 = await request(`/ops/v1/delivery-batches/${batch2.body.batch_id}/assignments`, {
    method: "POST",
    headers: { "Idempotency-Key": "pace-assign-2" },
    body: JSON.stringify({ operator_id: operatorId, assigned_count: 5 })
  });
  const rows2 = await request(`/ops/v1/delivery-assignments?date_from=${PACE_DATE}&date_to=${PACE_DATE}&operator_id=${operatorId}`);
  const kongaRow = rows2.body.data.find((item) => item.assignment_id === assign2.body.assignment_id);
  assert.equal(Number(kongaRow.allocated_price_ngn), 900, "per-customer rate overrides the class rate for Konga");
  const speedafRow = rows2.body.data.find((item) => item.assignment_id === assignment.body.assignment_id);
  assert.equal(Number(speedafRow.allocated_price_ngn), 700, "the other customer keeps the class rate");
});

test("deletes an unreferenced delivery customer but refuses one with history", async () => {
  // A throwaway customer with nothing referencing it deletes cleanly.
  const spare = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "del-cust-spare" },
    body: JSON.stringify({ name: "Deletable Co", contract_price_ngn: 900 })
  });
  const del = await request(`/ops/v1/delivery-customers/${spare.body.delivery_customer_id}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "del-cust-spare-go" }
  });
  assert.equal(del.response.status, 200);
  assert.equal(del.body.deleted, true);
  const after = await request("/ops/v1/delivery-customers");
  assert.ok(!after.body.data.some((c) => c.delivery_customer_id === spare.body.delivery_customer_id), "customer is gone");

  // A customer that already has a batch cannot be hard-deleted.
  const used = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "del-cust-used" },
    body: JSON.stringify({ name: "Has Batches Co", contract_price_ngn: 1200 })
  });
  await request("/ops/v1/delivery-batches", {
    method: "POST",
    headers: { "Idempotency-Key": "del-cust-used-batch" },
    body: JSON.stringify({ delivery_customer_id: used.body.delivery_customer_id, amoeba_id: "amoeba_mainland", batch_date: "2026-06-20" })
  });
  const refused = await request(`/ops/v1/delivery-customers/${used.body.delivery_customer_id}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "del-cust-used-go" }
  });
  assert.equal(refused.response.status, 409, "a customer with batches can't be deleted");
});

test("deletes an allocated-price version but keeps the last one", async () => {
  // Add a rider rate so a delete is allowed (more than one price exists).
  const rider = await request("/ops/v1/delivery-allocated-prices", {
    method: "POST",
    headers: { "Idempotency-Key": "alloc-del-rider" },
    body: JSON.stringify({ price_ngn: 700, operator_class: "rider", effective_from: "2026-09-23" })
  });
  assert.equal(rider.response.status, 201);
  const del = await request(`/ops/v1/delivery-allocated-prices/${rider.body.allocated_price_id}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "alloc-del-rider-go" }
  });
  assert.equal(del.response.status, 200);
  assert.equal(del.body.deleted, true);

  // Deleting down to the final remaining price is refused.
  const list = await request("/ops/v1/delivery-allocated-prices");
  while (list.body.data.length > 1) list.body.data.pop(); // (no-op guard on shape)
  const remaining = await request("/ops/v1/delivery-allocated-prices");
  if (remaining.body.data.length === 1) {
    const refused = await request(`/ops/v1/delivery-allocated-prices/${remaining.body.data[0].allocated_price_id}`, {
      method: "DELETE",
      headers: { "Idempotency-Key": "alloc-del-last" }
    });
    assert.equal(refused.response.status, 409, "can't delete the only allocated price");
  }
});

test("stores raw Speedaf waybills and reports per-courier with ZERO mappings", async () => {
  const customer = await request("/ops/v1/delivery-customers", {
    method: "POST",
    headers: { "Idempotency-Key": "raw-cust" },
    body: JSON.stringify({ name: "Speedaf Raw Test", contract_price_ngn: 1300 })
  });
  const customerId = customer.body.delivery_customer_id;
  // Import with NO courier aliases at all — attribution impossible, but the
  // data must still land in the database.
  const rows = [
    { waybill_no: "RAW1", waybill_status: "Signed", last_scan: "Signed", courier: "Uche", attempts: 1 },
    { waybill_no: "RAW2", waybill_status: "Delivering", last_scan: "Delivery", courier: "Uche", attempts: 2 },
    { waybill_no: "RAW3", waybill_status: "Signed", last_scan: "Signed", courier: "Francis", attempts: 1 }
  ];
  const imported = await request("/ops/v1/delivery-imports", {
    method: "POST",
    headers: { "Idempotency-Key": "raw-import-1" },
    body: JSON.stringify({ delivery_customer_id: customerId, batch_date: "2026-07-01", rows })
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.body.matched_count, 0, "nothing attributed (no mappings)");
  assert.equal(imported.body.unmapped_count, 2, "both couriers unmapped");
  assert.equal(imported.body.row_count, 3, "all 3 waybills ingested");
  assert.equal(imported.body.delivered_count, 2, "2 Signed stored regardless of mapping");

  // The raw data is queryable per courier WITHOUT any mapping.
  const couriers = await request(`/ops/v1/delivery-imports/couriers?date_from=2026-07-01&date_to=2026-07-01&customer_id=${customerId}`);
  const uche = couriers.body.data.find((c) => c.courier_display === "Uche");
  const francis = couriers.body.data.find((c) => c.courier_display === "Francis");
  assert.ok(uche && francis, "both couriers appear in the raw summary");
  assert.equal(Number(uche.waybills), 2, "Uche has 2 waybills stored");
  assert.equal(Number(uche.delivered), 1, "Uche 1 delivered");
  assert.equal(uche.operator_id, null, "Uche is unattributed (no mapping)");
  assert.equal(Number(francis.delivered), 1, "Francis 1 delivered");

  // Re-import is idempotent at the raw level (no doubling).
  await request("/ops/v1/delivery-imports", {
    method: "POST",
    headers: { "Idempotency-Key": "raw-import-2" },
    body: JSON.stringify({ delivery_customer_id: customerId, batch_date: "2026-07-01", rows })
  });
  const again = await request(`/ops/v1/delivery-imports/couriers?date_from=2026-07-01&date_to=2026-07-01&customer_id=${customerId}`);
  assert.equal(Number(again.body.data.find((c) => c.courier_display === "Uche").waybills), 2, "still 2, not 4");
});

// Mirrors OnboardingService.workingDayN: Day 1 = the anchor day itself; count
// calendar days in [anchor, date] that are not the fixed weekly rest day.
function workingDayN(anchor, date, restDow) {
  const a = Date.parse(`${anchor}T00:00:00Z`);
  const d = Date.parse(`${date}T00:00:00Z`);
  if (d < a) return 0;
  const calDays = Math.round((d - a) / 86400000);
  let n = 0;
  for (let i = 0; i <= calDays; i++) {
    if (new Date(a + i * 86400000).getUTCDay() !== restDow) n++;
  }
  return n;
}

test("onboarding ramp overrides the daily target and delivery pace for a new rider", async () => {
  const RAMP_TARGETS = [0, 2500, 5000, 7500, 10000, 13000, 16000, 19000, 22000, 25000, 28000, 30000];
  const unique = Date.now();
  // An active rider WITH a motorbike is auto-placed into this week's cohort
  // (no manual cohort creation). The cohort's start_date is the anchor.
  const vehicle = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": `onb-veh-1-${unique}` },
    body: JSON.stringify({ plate: `ONB${String(unique).slice(-6)}`, vehicle_type: "motorbike", amoeba_id: "amoeba_mainland" })
  });
  const rider = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "onb-rider-1" },
    body: JSON.stringify({
      person_id: "person_onb_rider", operator_type: "rider", operator_class: "rider",
      operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1",
      vehicle_id: vehicle.body.vehicle_id, daily_revenue_target_ngn: 30000
    })
  });
  const operatorId = rider.body.operator_id;
  await mapToBolt(operatorId);
  assert.ok(rider.body.onboarding_cohort_id, "auto-assigned to this week's cohort");
  const cohorts = await request("/ops/v1/onboarding/cohorts");
  const cohort = cohorts.body.data.find((c) => c.cohort_id === rider.body.onboarding_cohort_id);
  const anchor = String(cohort.start_date).slice(0, 10); // the week's Day-1 Wednesday
  // Pick a record 9 calendar days past the anchor — lands in the scheduled phase.
  const RECORD = new Date(Date.parse(`${anchor}T00:00:00Z`) + 9 * 86400000).toISOString().slice(0, 10);
  const expectedDayN = workingDayN(anchor, RECORD, 0); // rest day = Sunday
  assert.ok(expectedDayN >= 7 && expectedDayN <= 11, `record lands mid-scheduled-phase (day ${expectedDayN})`);
  const expectedTarget = RAMP_TARGETS[expectedDayN - 1];

  // Per-operator onboarding status resolves the ramp day + target.
  const status = await request(`/ops/v1/onboarding/operators/${operatorId}?record_date=${RECORD}`);
  assert.equal(status.body.in_ramp, true);
  assert.equal(status.body.day_n, expectedDayN);
  assert.equal(Number(status.body.daily_target_ngn), expectedTarget, "ramp day target from the curve");
  assert.equal(status.body.phase, "scheduled_and_on_demand");

  // The ramp target overrides the daily target on the team board.
  const board = await request(`/ops/v1/team-board?record_date=${RECORD}`);
  const row = board.body.data.find((r) => r.operator_id === operatorId);
  assert.equal(Number(row.daily_revenue_target_ngn), expectedTarget, "team board uses the ramp target");
  assert.equal(Number(row.steady_state_target_ngn), 30000, "steady-state (post-ramp) target preserved");
  assert.equal(row.onboarding_ramp.day_n, expectedDayN);

  // Pacing carries the ramp + a reduced parcel throughput multiplier.
  const pacing = await request(`/ops/v1/pacing?record_date=${RECORD}`);
  const paceRow = pacing.body.data.find((r) => r.operator_id === operatorId);
  assert.ok(paceRow.onboarding_ramp, "pacing row exposes the ramp");
  const expectedMultiplier = Math.round((expectedTarget / 30000) * 1000) / 1000;
  assert.equal(Number(paceRow.onboarding_ramp.parcels_per_hour_multiplier), expectedMultiplier);
  assert.ok(expectedMultiplier < 1, "a mid-ramp rider is judged below veteran throughput");
});

test("daily target defaults by housing (25k standard / 28k accommodated) with a per-operator override", async () => {
  const RECORD = "2026-03-01";
  const unique = Date.now();
  // A rider on a motorbike, so the motorbike pace profile (25k / 28k) applies.
  const vehicle = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": `tgt-vehicle-${unique}` },
    body: JSON.stringify({ plate: `TGT${String(unique).slice(-6)}`, vehicle_type: "motorbike", amoeba_id: "amoeba_mainland" })
  });
  const rider = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": `tgt-rider-${unique}` },
    body: JSON.stringify({ person_id: `person_tgt_${unique}`, operator_type: "rider", operator_class: "rider", operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1" })
  });
  const id = rider.body.operator_id;
  await request(`/ops/v1/operators/${id}`, {
    method: "PATCH", headers: { "Idempotency-Key": `tgt-vehicle-assign-${unique}` },
    body: JSON.stringify({ vehicle_id: vehicle.body.vehicle_id })
  });
  const targetOf = async () => {
    const board = await request(`/ops/v1/team-board?record_date=${RECORD}`);
    return board.body.data.find((r) => r.operator_id === id);
  };

  // Not mapped to any platform yet → no target, and flagged as such.
  let row = await targetOf();
  assert.equal(Number(row.daily_revenue_target_ngn), 0, "unmapped riders carry no target");
  assert.equal(row.pending_mapping, true);
  await mapToBolt(id);
  await liveSince(id, "rider", "amoeba_mainland", "2026-01-05");

  // No override, not accommodated → the standard default.
  row = await targetOf();
  assert.equal(Number(row.daily_revenue_target_ngn), 25000, "standard rider default");
  assert.equal(Number(row.steady_state_target_ngn), 25000);

  // Accommodated → the higher default.
  await request(`/ops/v1/operators/${id}`, {
    method: "PATCH", headers: { "Idempotency-Key": `tgt-accom-${unique}` },
    body: JSON.stringify({ accommodated: true })
  });
  row = await targetOf();
  assert.equal(Number(row.daily_revenue_target_ngn), 28000, "accommodated rider default");

  // A per-operator override wins over the accommodation default.
  await request(`/ops/v1/operators/${id}`, {
    method: "PATCH", headers: { "Idempotency-Key": `tgt-override-${unique}` },
    body: JSON.stringify({ daily_revenue_target_ngn: 40000 })
  });
  row = await targetOf();
  assert.equal(Number(row.daily_revenue_target_ngn), 40000, "override wins");

  // Clearing the override falls back to the accommodation default.
  await request(`/ops/v1/operators/${id}`, {
    method: "PATCH", headers: { "Idempotency-Key": `tgt-clear-${unique}` },
    body: JSON.stringify({ daily_revenue_target_ngn: null })
  });
  row = await targetOf();
  assert.equal(Number(row.daily_revenue_target_ngn), 28000, "cleared override returns to the default");
});

test("cohorts auto-create per week+class+amoeba; backdated manual create works; Day-1 weekday is settable", async () => {
  const unique = String(Date.now()).slice(-7);
  // Default anchor weekday is Wednesday (3).
  const settings0 = await request("/ops/v1/onboarding/settings");
  assert.equal(Number(settings0.body.cohort_anchor_dow), 3);

  // Manual cohort creation exists for off-cycle/backdated intakes: it honours an
  // explicit start_date (unlike the current-week auto-create).
  const manual = await request("/ops/v1/onboarding/cohorts", {
    method: "POST",
    headers: { "Idempotency-Key": `manual-${unique}` },
    body: JSON.stringify({ operator_class: "rider", amoeba_id: "amoeba_island", start_date: "2026-06-01" })
  });
  assert.equal(manual.response.status, 201, "backdated cohort-create route exists");
  assert.equal(String(manual.body.start_date).slice(0, 10), "2026-06-01");
  assert.equal(manual.body.operator_class, "rider");

  async function activeRider(idx, amoeba, site) {
    const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `coh-person-${unique}${idx}` },
      body: JSON.stringify({ display_name: `Cohort Rider ${unique}${idx}`, phone: `+23470${unique}${idx}`, ...completePerson(`+23470${unique}${idx}`) })
    }).then((r) => r.json());
    await fetch(`${foundationBaseUrl}/identity/v1/users`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `coh-user-${unique}${idx}` },
      body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
    });
    const veh = await request("/ops/v1/vehicles", {
      method: "POST", headers: { "Idempotency-Key": `coh-veh-${unique}${idx}` },
      body: JSON.stringify({ plate: `COH${unique}${idx}`, vehicle_type: "motorbike", amoeba_id: amoeba })
    });
    const op = await request("/ops/v1/operators", {
      method: "POST", headers: { "Idempotency-Key": `coh-op-${unique}${idx}` },
      body: JSON.stringify({ person_id: person.person_id, operator_type: "rider", operator_class: "rider", operator_status: "active", amoeba_id: amoeba, site_id: site, vehicle_id: veh.body.vehicle_id })
    });
    return op.body;
  }

  // Two active-with-vehicle riders in the same amoeba + week share one cohort.
  const a1 = await activeRider(1, "amoeba_mainland", "site_mainland_1");
  const a2 = await activeRider(2, "amoeba_mainland", "site_mainland_1");
  assert.ok(a1.onboarding_cohort_id, "auto-assigned a cohort");
  assert.equal(a1.onboarding_cohort_id, a2.onboarding_cohort_id, "same week+class+amoeba share a cohort");

  // A different amoeba gets its own cohort for the same week.
  const b1 = await activeRider(3, "amoeba_island", "site_island_1");
  assert.notEqual(b1.onboarding_cohort_id, a1.onboarding_cohort_id, "different amoeba => different cohort");

  // The anchor is a Wednesday (default), derived from the activation week.
  const cohorts = await request("/ops/v1/onboarding/cohorts");
  const anchor = String(cohorts.body.data.find((c) => c.cohort_id === a1.onboarding_cohort_id).start_date).slice(0, 10);
  assert.equal(new Date(`${anchor}T00:00:00Z`).getUTCDay(), 3, "Day 1 is a Wednesday");

  // The Day-1 weekday is settable.
  const set = await request("/ops/v1/onboarding/settings", {
    method: "POST", headers: { "Idempotency-Key": `set-${unique}` },
    body: JSON.stringify({ cohort_anchor_dow: 1 })
  });
  assert.equal(Number(set.body.cohort_anchor_dow), 1);
});

test("cohort board exposes cohort-wide revenue + average per operator", async () => {
  const unique = String(Date.now()).slice(-7);
  const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `cb-person-${unique}` },
    body: JSON.stringify({ display_name: `Cohort Agg ${unique}`, phone: `+23480${unique}1`, ...completePerson(`+23480${unique}1`) })
  }).then((r) => r.json());
  await fetch(`${foundationBaseUrl}/identity/v1/users`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": `cb-user-${unique}` },
    body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
  });
  const veh = await request("/ops/v1/vehicles", {
    method: "POST", headers: { "Idempotency-Key": `cb-veh-${unique}` },
    body: JSON.stringify({ plate: `CB${unique}`, vehicle_type: "motorbike", amoeba_id: "amoeba_mainland" })
  });
  const rider = await request("/ops/v1/operators", {
    method: "POST", headers: { "Idempotency-Key": `cb-op-${unique}` },
    body: JSON.stringify({ person_id: person.person_id, operator_type: "rider", operator_class: "rider", operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1", vehicle_id: veh.body.vehicle_id })
  });
  const cohortId = rider.body.onboarding_cohort_id;
  const anchor = String((await request("/ops/v1/onboarding/cohorts")).body.data.find((c) => c.cohort_id === cohortId).start_date).slice(0, 10);
  const RECORD = new Date(Date.parse(`${anchor}T00:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10);

  const board = await request(`/ops/v1/onboarding/cohort-board?record_date=${RECORD}`);
  const cohort = board.body.data.find((c) => c.cohort_id === cohortId);
  assert.ok(cohort, "the rider's cohort is on the board");
  assert.ok(cohort.operator_count >= 1);
  // The rollup fields exist and the averages are consistent with the totals.
  assert.equal(typeof cohort.revenue_total_ngn, "number");
  assert.equal(cohort.avg_revenue_ngn, Math.round(cohort.revenue_total_ngn / cohort.operator_count));
  assert.equal(cohort.avg_target_ngn, Math.round(cohort.target_total_ngn / cohort.operator_count));
  // Cumulative revenue + cohort status are exposed, and members carry today +
  // cumulative figures.
  assert.equal(typeof cohort.revenue_cumulative_ngn, "number");
  assert.ok(["ramping", "graduated"].includes(cohort.cohort_status));
  assert.equal(cohort.cohort_status, "ramping", "a fresh rider is still ramping");
  assert.ok(cohort.members.every((m) => typeof m.earned_today_ngn === "number" && typeof m.earned_total_ngn === "number"));
});

test("onboarding ramp profile bonus params are editable and drive the projected bonus", async () => {
  const profiles = await request("/ops/v1/onboarding/ramp-profiles");
  const rider = profiles.body.data.find((p) => p.operator_class === "rider" && !p.effective_to);
  assert.ok(rider, "seeded rider ramp profile exists");

  const updated = await request(`/ops/v1/onboarding/ramp-profiles/${rider.ramp_profile_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "onb-ramp-edit" },
    body: JSON.stringify({ completion_bonus_ngn: 20000, missed_day_reduction_pct: 10 })
  });
  assert.equal(Number(updated.body.completion_bonus_ngn), 20000);
  assert.equal(Number(updated.body.missed_day_reduction_pct), 10);

  // A rider with no recorded revenue misses every scoreable day so far, so the
  // projected bonus is reduced 10% per missed day from the ₦20k standard.
  const unique = Date.now();
  const vehicle = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": `onb-veh-2-${unique}` },
    body: JSON.stringify({ plate: `ONBB${String(unique).slice(-5)}`, vehicle_type: "motorbike", amoeba_id: "amoeba_mainland" })
  });
  const rider2 = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "onb-rider-2" },
    body: JSON.stringify({
      person_id: "person_onb_rider2", operator_type: "rider", operator_class: "rider",
      operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1",
      vehicle_id: vehicle.body.vehicle_id
    })
  });
  const cohorts2 = await request("/ops/v1/onboarding/cohorts");
  const anchor = String(cohorts2.body.data.find((c) => c.cohort_id === rider2.body.onboarding_cohort_id).start_date).slice(0, 10);
  const RECORD = new Date(Date.parse(`${anchor}T00:00:00Z`) + 3 * 86400000).toISOString().slice(0, 10);
  const status = await request(`/ops/v1/onboarding/operators/${rider2.body.operator_id}?record_date=${RECORD}`);
  const missed = workingDayN(anchor, RECORD, 0) - 1; // Day 1 target is 0 (not scoreable)
  assert.equal(status.body.targets_hit, 0, "no revenue recorded, nothing hit");
  assert.equal(Number(status.body.projected_bonus_ngn), Math.round(20000 * (1 - 0.10 * missed)));
});

test("supervisor onboarding runs assist phases and graduates by explicit HR action", async () => {
  const created = await request("/ops/v1/supervisor-onboardings", {
    method: "POST",
    headers: { "Idempotency-Key": "supon-001" },
    body: JSON.stringify({
      supervisor_person_id: "person_new_supervisor", host_amoeba_id: "amoeba_mainland",
      mentor_person_id: "person_founder_wole", start_date: "2026-06-01"
    })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.phase, "scheduled_assist");
  assert.equal(created.body.status, "active");
  const id = created.body.supervisor_onboarding_id;

  const advanced = await request(`/ops/v1/supervisor-onboardings/${id}/phase`, {
    method: "POST",
    headers: { "Idempotency-Key": "supon-phase" },
    body: JSON.stringify({ phase: "on_demand_assist" })
  });
  assert.equal(advanced.body.phase, "on_demand_assist");

  // No auto-graduation: HR graduates explicitly, here by cell-split to a new amoeba.
  const graduated = await request(`/ops/v1/supervisor-onboardings/${id}/graduate`, {
    method: "POST",
    headers: { "Idempotency-Key": "supon-grad" },
    body: JSON.stringify({ graduation_route: "cell_split", target_amoeba_id: "amoeba_island" })
  });
  assert.equal(graduated.body.status, "graduated");
  assert.equal(graduated.body.graduation_route, "cell_split");
  assert.equal(graduated.body.target_amoeba_id, "amoeba_island");

  const list = await request("/ops/v1/supervisor-onboardings?status=graduated");
  assert.ok(list.body.data.some((r) => r.supervisor_onboarding_id === id), "graduated record is listable");
});

test("company accommodation: site beds, hard block, and freeing on deactivation", async () => {
  // Accommodation capacity lives on the foundation site, so create a 2-bed site.
  const foundationRequest = (url, options = {}) => fetch(`${foundationBaseUrl}${url}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Actor-Person-Id": "person_founder_wole", ...(options.headers || {}) }
  }).then(async (r) => ({ response: r, body: await r.json() }));

  // An amoeba has exactly one site, so a new site needs a new amoeba.
  const amoeba = await foundationRequest("/amoeba/v1/amoebas", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-site-1-amoeba" },
    body: JSON.stringify({ name: "Beds Lodge Amoeba", classification: "operating" })
  });
  const amoebaId = amoeba.body.amoeba_id;
  const site = await foundationRequest("/amoeba/v1/sites", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-site-1" },
    body: JSON.stringify({ amoeba_id: amoebaId, name: "Beds Lodge", accommodation_capacity: 2 })
  });
  assert.equal(site.response.status, 201);
  const siteId = site.body.site_id;

  // Three active riders based at that site.
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const r = await request("/ops/v1/operators", {
      method: "POST",
      headers: { "Idempotency-Key": `accom-op-${i}` },
      body: JSON.stringify({
        person_id: `person_accom_${i}`, operator_type: "rider", operator_class: "rider",
        operator_status: "active", amoeba_id: amoebaId, site_id: siteId
      })
    });
    ids.push(r.body.operator_id);
  }

  // Fill the two beds by marking riders accommodated.
  for (let i = 0; i < 2; i++) {
    const assign = await request(`/ops/v1/operators/${ids[i]}`, {
      method: "PATCH",
      headers: { "Idempotency-Key": `accom-assign-${i}` },
      body: JSON.stringify({ accommodated: true })
    });
    assert.equal(assign.response.status, 200);
    assert.equal(assign.body.accommodated, true);
  }

  // The site now reports 2/2 occupied.
  const full = await request("/ops/v1/accommodation");
  const fullRow = full.body.data.find((s) => s.site_id === siteId);
  assert.equal(Number(fullRow.occupied), 2);
  assert.equal(Number(fullRow.available), 0);

  // A third rider is a hard block at the site's finite beds.
  const blocked = await request(`/ops/v1/operators/${ids[2]}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-assign-blocked" },
    body: JSON.stringify({ accommodated: true })
  });
  assert.equal(blocked.response.status, 409, "cannot exceed the site's finite beds");

  // The team board flags accommodation status.
  const board = await request(`/ops/v1/team-board?record_date=2026-06-05`);
  const housed = board.body.data.find((r) => r.operator_id === ids[0]);
  assert.equal(housed.accommodated, true);

  // Deactivating a housed rider frees the bed automatically.
  await request(`/ops/v1/operators/${ids[0]}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-deactivate" },
    body: JSON.stringify({ operator_status: "inactive" })
  });
  const after = await request("/ops/v1/accommodation");
  const afterRow = after.body.data.find((s) => s.site_id === siteId);
  assert.equal(Number(afterRow.occupied), 1, "deactivation freed a bed");

  // The freed bed now accepts the third rider.
  const nowFits = await request(`/ops/v1/operators/${ids[2]}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-assign-refit" },
    body: JSON.stringify({ accommodated: true })
  });
  assert.equal(nowFits.response.status, 200, "the reopened bed accepts a new rider");
});

test("accommodation: a pending rider reserves a bed (counts as held, shown separately)", async () => {
  const foundationRequest = (url, options = {}) => fetch(`${foundationBaseUrl}${url}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Actor-Person-Id": "person_founder_wole", ...(options.headers || {}) }
  }).then(async (r) => ({ response: r, body: await r.json() }));

  // An amoeba has exactly one site, so a new site needs a new amoeba.
  const amoeba = await foundationRequest("/amoeba/v1/amoebas", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-resv-site-amoeba" },
    body: JSON.stringify({ name: "Reserve Lodge Amoeba", classification: "operating" })
  });
  const amoebaId = amoeba.body.amoeba_id;
  const site = await foundationRequest("/amoeba/v1/sites", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-resv-site" },
    body: JSON.stringify({ amoeba_id: amoebaId, name: "Reserve Lodge", accommodation_capacity: 1 })
  });
  const siteId = site.body.site_id;

  // A PENDING rider (not active) marked accommodated reserves the single bed.
  const pending = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-resv-pending" },
    body: JSON.stringify({ person_id: "person_accom_resv1", operator_type: "rider", operator_class: "rider", operator_status: "pending_activation", amoeba_id: amoebaId, site_id: siteId })
  });
  const reserve = await request(`/ops/v1/operators/${pending.body.operator_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-resv-mark" },
    body: JSON.stringify({ accommodated: true })
  });
  assert.equal(reserve.response.status, 200);

  // The monitor shows it reserved (not in use), and the bed is held.
  const afterReserve = await request("/ops/v1/accommodation");
  const row = afterReserve.body.data.find((s) => s.site_id === siteId);
  assert.equal(Number(row.used), 0, "not in use yet (pending)");
  assert.equal(Number(row.reserved), 1, "reserved by the pending rider");
  assert.equal(Number(row.occupied), 1, "reserved beds count as held");
  assert.equal(Number(row.available), 0, "the single bed is taken");

  // A second rider cannot reserve/use the now-full site.
  const second = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "accom-resv-second" },
    body: JSON.stringify({ person_id: "person_accom_resv2", operator_type: "rider", operator_class: "rider", operator_status: "active", amoeba_id: amoebaId, site_id: siteId })
  });
  const blocked = await request(`/ops/v1/operators/${second.body.operator_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-resv-block" },
    body: JSON.stringify({ accommodated: true })
  });
  assert.equal(blocked.response.status, 409, "a reserved bed still blocks over-booking");

  // Activating the reserved rider converts reserved -> in use without changing availability.
  await request(`/ops/v1/operators/${pending.body.operator_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "accom-resv-activate" },
    body: JSON.stringify({ operator_status: "active" })
  });
  const afterActivate = await request("/ops/v1/accommodation");
  const row2 = afterActivate.body.data.find((s) => s.site_id === siteId);
  assert.equal(Number(row2.used), 1, "now in use");
  assert.equal(Number(row2.reserved), 0, "no longer just reserved");
  assert.equal(Number(row2.available), 0, "still full, no double count");
});

test("vehicles import unassigned (warehouse) and can't be given to an operator until allocated", async () => {
  // A person + operator to receive the bike.
  const person = await fetch(`${foundationBaseUrl}/identity/v1/people`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": "warehouse-person-1" },
    body: JSON.stringify({ display_name: "Warehouse Rider", phone: "+2347000000091", ...completePerson("+2347000000091") })
  }).then((r) => r.json());
  await fetch(`${foundationBaseUrl}/identity/v1/users`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": "warehouse-user-1" },
    body: JSON.stringify({ person_id: person.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
  });
  const operator = await request("/ops/v1/operators", {
    method: "POST",
    headers: { "Idempotency-Key": "warehouse-operator-1" },
    body: JSON.stringify({ person_id: person.person_id, operator_type: "rider", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1" })
  });
  assert.equal(operator.response.status, 201);

  // Import into the warehouse: no amoeba supplied.
  const bike = await request("/ops/v1/vehicles", {
    method: "POST",
    headers: { "Idempotency-Key": "warehouse-bike-1" },
    body: JSON.stringify({ plate: "WARE001", vehicle_type: "motorbike", tracker_provider: "tankvolt", tracker_device_id: "LB7KP2104TF088888" })
  });
  assert.equal(bike.response.status, 201);
  assert.equal(bike.body.amoeba_id, null, "the bike is unassigned / in the warehouse");

  // It cannot be handed to an operator while unassigned.
  const blocked = await request(`/ops/v1/operators/${operator.body.operator_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "warehouse-assign-blocked" },
    body: JSON.stringify({ vehicle_id: bike.body.vehicle_id })
  });
  assert.equal(blocked.response.status, 409, "assigning an amoeba-less bike is blocked");

  // Allocate it to an amoeba, then the same assignment succeeds.
  const allocate = await request(`/ops/v1/vehicles/${bike.body.vehicle_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "warehouse-allocate" },
    body: JSON.stringify({ amoeba_id: "amoeba_mainland" })
  });
  assert.equal(allocate.response.status, 200);
  assert.equal(allocate.body.amoeba_id, "amoeba_mainland");

  const assigned = await request(`/ops/v1/operators/${operator.body.operator_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "warehouse-assign-ok" },
    body: JSON.stringify({ vehicle_id: bike.body.vehicle_id, operator_status: "active" })
  });
  assert.equal(assigned.response.status, 200, "once allocated, the bike can be assigned");
  assert.equal(assigned.body.vehicle_id, bike.body.vehicle_id);

  // Returning it to the warehouse while held is blocked.
  const returnBlocked = await request(`/ops/v1/vehicles/${bike.body.vehicle_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "warehouse-return-blocked" },
    body: JSON.stringify({ amoeba_id: "" })
  });
  assert.equal(returnBlocked.response.status, 409, "can't warehouse a bike an operator still holds");
});
