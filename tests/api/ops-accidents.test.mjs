import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const port = 4470;
const baseUrl = `http://127.0.0.1:${port}`;
const foundationPort = 4471;
const foundationBaseUrl = `http://127.0.0.1:${foundationPort}`;
const token = "flexi-dev-service-token";
let server;
let foundationServer;

async function waitFor(child, marker) {
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  let output = "";
  while (!output.includes(marker)) {
    const [chunk] = await once(child.stdout, "data");
    output += String(chunk);
  }
}

async function startServer() {
  const cwd = new URL("../..", import.meta.url).pathname;
  const stdio = ["ignore", "pipe", "pipe"];
  foundationServer = spawn("node", ["apps/api-foundation/server.mjs"], {
    cwd, stdio,
    env: {
      ...process.env, FLEXI_SEED_DEMO: "true", PORT: String(foundationPort), HOST: "127.0.0.1",
      FLEXI_DB_DIR: path.join(tmpdir(), `fleximos-accidents-auth-${Date.now()}`)
    }
  });
  await waitFor(foundationServer, "Foundation API:");
  server = spawn("npx", ["tsx", "apps/ops-api/src/main.ts"], {
    cwd, stdio,
    env: {
      ...process.env, FLEXI_SEED_DEMO: "true", PORT: String(port), HOST: "127.0.0.1",
      FLEXI_OPS_DB_DIR: path.join(tmpdir(), `fleximos-accidents-${Date.now()}`),
      FOUNDATION_API_BASE: foundationBaseUrl
    }
  });
  await waitFor(server, "Ops API:");
}

let counter = 0;
const call = (base, bearer) => async (url, method = "GET", payload) => {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`, "Content-Type": "application/json",
      "Idempotency-Key": `accident-test-${counter += 1}`
    },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  return { status: response.status, body: await response.json() };
};
const admin = call(baseUrl, token);
const foundation = call(foundationBaseUrl, token);

async function createUser(displayName, phone, role, amoebaId, operatorClass = "rider") {
  const created = await foundation("/identity/v1/people", "POST", {
    display_name: displayName, legal_name: displayName, phone,
    nin: `778${phone.slice(-8)}`, residential_address: "1 Test Street, Lagos",
    ...(operatorClass === "driver" ? { drivers_licence_no: "LAG12345AA1" } : {})
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const person = created.body;
  const user = await foundation("/identity/v1/users", "POST", {
    person_id: person.person_id, roles: [role], status: "active",
    ...(role === "operator" ? { operator_class: operatorClass } : {})
  });
  assert.equal(user.status, 201, JSON.stringify(user.body));
  if (amoebaId) {
    await foundation("/identity/v1/role-assignments", "POST", {
      person_id: person.person_id, role, scope_type: "amoeba", scope_id: amoebaId
    });
  }
  const session = (await foundation("/identity/v1/auth/login", "POST", { phone_or_email: phone, pin: user.body.initial_pin })).body;
  return { person_id: person.person_id, api: call(baseUrl, session.access_token) };
}

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
const people = {};
let riderOperatorId;
let otherOperatorId;

test.before(async () => {
  await startServer();
  people.rider = await createUser("Accident Rider", "+2347000000301", "operator");
  people.other = await createUser("Other Rider", "+2347000000302", "operator");
  people.supervisor = await createUser("Accident Supervisor", "+2347000000303", "supervisor", "amoeba_mainland");
  people.manager = await createUser("Accident Manager", "+2347000000304", "manager", "amoeba_mainland");
  people.outsider = await createUser("Island Supervisor", "+2347000000305", "supervisor", "amoeba_island");
  const operator = async (personId) => {
    const { status, body } = await admin("/ops/v1/operators", "POST", {
      person_id: personId, operator_type: "rider", operator_status: "active",
      amoeba_id: "amoeba_mainland", site_id: "site_mainland_1"
    });
    assert.equal(status, 201, JSON.stringify(body));
    return body.operator_id;
  };
  riderOperatorId = await operator(people.rider.person_id);
  otherOperatorId = await operator(people.other.person_id);
});
test.after(() => { server?.kill(); foundationServer?.kill(); });

const accidentKpi = async () => {
  const { status, body } = await people.rider.api("/ops/v1/earnings/me");
  assert.equal(status, 200);
  return { ...body.kpis.find((item) => item.key === "accident_free"), pay: body.projected_pay_ngn };
};
const file = async (extra = {}) => {
  const { status, body } = await people.rider.api("/ops/v1/accidents", "POST", { operator_id: riderOperatorId, ...extra });
  assert.equal(status, 201);
  return body;
};

test("a rider files only their own accident, and the reporter role cannot be spoofed", async () => {
  const mine = await file({ severity: "moderate", injuries: "third_party", reporter_role: "supervisor", description: "Clipped a mirror." });
  assert.equal(mine.reporter_role, "operator");
  assert.equal(mine.third_party_involved, true);
  assert.equal(mine.review_status, "reported");
  assert.equal(mine.effective_fault, null);

  const someoneElse = await people.rider.api("/ops/v1/accidents", "POST", { operator_id: otherOperatorId });
  assert.equal(someoneElse.status, 404);
  const hidden = await people.other.api(`/ops/v1/accidents/${mine.accident_id}`);
  assert.equal(hidden.status, 404);

  for (const bad of [{ severity: "huge" }, { injuries: "some" }, { occurred_at: "2999-01-01T00:00:00Z" }]) {
    const rejected = await people.rider.api("/ops/v1/accidents", "POST", { operator_id: riderOperatorId, ...bad });
    assert.equal(rejected.status, 400);
  }
  // It is an accident, not an incident.
  const incidents = await admin("/ops/v1/incidents");
  assert.ok(!incidents.body.data.some((item) => item.operator_id === riderOperatorId));
});

test("fault moves the KPI only once decided, and an overrule moves it back", async () => {
  const before = await accidentKpi();
  assert.equal(before.state, "on_track");
  assert.equal(before.undecided_count, 1);
  // This rider has no vehicle registered: the target falls back to the rider rate, never ₦0.
  assert.ok((await people.rider.api("/ops/v1/earnings/me")).body.daily_target_ngn > 0);
  // Today is still winnable until it has been counted.
  const [year, month, day] = today.split("-").map(Number);
  const attendance = (await people.rider.api("/ops/v1/earnings/me")).body.kpis.find((item) => item.key === "attendance");
  assert.equal(attendance.days_left, new Date(Date.UTC(year, month, 0)).getUTCDate() - day + 1);

  const accident = await file({ severity: "minor" });
  const faultUrl = `/ops/v1/accidents/${accident.accident_id}/fault`;
  const overrideUrl = `/ops/v1/accidents/${accident.accident_id}/override`;

  // Role gates, enforced by the server.
  assert.equal((await people.rider.api(faultUrl, "POST", { fault: "not_at_fault", fault_reason: "me" })).status, 403);
  assert.equal((await people.outsider.api(faultUrl, "POST", { fault: "at_fault", fault_reason: "x" })).status, 404);
  assert.equal((await people.supervisor.api(overrideUrl, "POST", { final_fault: "at_fault", override_reason: "x" })).status, 403);
  // A reason is compulsory; severity cannot be slipped through a plain edit.
  assert.equal((await people.supervisor.api(faultUrl, "POST", { fault: "at_fault" })).status, 400);
  assert.equal((await people.supervisor.api(`/ops/v1/accidents/${accident.accident_id}`, "PATCH", { severity: "major" })).status, 400);
  assert.equal((await people.supervisor.api(`/ops/v1/accidents/${accident.accident_id}`, "PATCH", { status: "closed" })).status, 409);

  const opened = await people.supervisor.api(`/ops/v1/accidents/${accident.accident_id}`, "PATCH", { review_status: "under_review" });
  assert.equal(opened.body.review_status, "under_review");
  assert.equal((await accidentKpi()).state, "on_track");

  const decided = await people.supervisor.api(faultUrl, "POST", { fault: "at_fault", severity: "major", fault_reason: "Ran the light." });
  assert.equal(decided.status, 200);
  assert.equal(decided.body.points, 4);
  const lost = await accidentKpi();
  assert.equal(lost.state, "forfeited");
  assert.equal(lost.pay, before.pay - 20000);

  const overruled = await people.manager.api(overrideUrl, "POST", { final_fault: "not_at_fault", override_reason: "Dashcam shows green." });
  assert.equal(overruled.status, 200);
  assert.equal(overruled.body.fault, "at_fault");
  assert.equal(overruled.body.effective_fault, "not_at_fault");
  const restored = await accidentKpi();
  assert.equal(restored.state, "on_track");
  assert.equal(restored.pay, before.pay);

  // The supervisor can no longer rewrite it.
  assert.equal((await people.supervisor.api(faultUrl, "POST", { fault: "at_fault", fault_reason: "again" })).status, 409);
});

test("policy is editable by owner/admin only, validated, and applied", async () => {
  const defaults = (await people.rider.api("/ops/v1/accidents/config")).body;
  assert.deepEqual(
    [defaults.points_minor, defaults.points_moderate, defaults.points_major, defaults.warn_points, defaults.forfeit_points, defaults.major_forfeits_outright],
    [1, 2, 4, 2, 4, false]
  );
  assert.equal((await people.supervisor.api("/ops/v1/accidents/config", "POST", { points_minor: 0 })).status, 403);
  assert.equal((await people.manager.api("/ops/v1/accidents/config", "POST", { points_minor: 0 })).status, 403);
  for (const bad of [{ points_minor: 3 }, { warn_points: 5 }, { forfeit_points: "" }, { points_major: 1.5 }, { major_forfeits_outright: "yes" }]) {
    assert.equal((await admin("/ops/v1/accidents/config", "POST", bad)).status, 400, JSON.stringify(bad));
  }
  const accident = await file({ severity: "minor" });
  await people.supervisor.api(`/ops/v1/accidents/${accident.accident_id}/fault`, "POST", { fault: "at_fault", fault_reason: "Too fast." });
  assert.equal((await accidentKpi()).state, "on_track");
  const saved = await admin("/ops/v1/accidents/config", "POST", { warn_points: 1 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.updated_by_person_id, "person_system");
  assert.equal((await accidentKpi()).state, "at_risk");
  await admin("/ops/v1/accidents/config", "POST", { warn_points: 2 });
});

test("a closed accident's damage cost reaches the amoeba's P&L", async () => {
  const pnl = async () => {
    const { status, body } = await admin(`/ops/v1/pnl?period_start=${today}&period_end=${today}`);
    assert.equal(status, 200);
    return Number(body.totals.incident_costs_ngn);
  };
  const before = await pnl();
  const accident = await file({ severity: "minor" });
  const url = `/ops/v1/accidents/${accident.accident_id}`;
  await people.supervisor.api(`${url}/fault`, "POST", { fault: "undetermined", fault_reason: "No witnesses." });
  await people.supervisor.api(url, "PATCH", { vehicle_damage_cost_ngn: 7500 });
  assert.equal(await pnl(), before);
  const closed = await people.supervisor.api(url, "PATCH", { status: "closed" });
  assert.equal(closed.body.status, "closed");
  assert.equal(await pnl(), before + 7500);
});

test("SOS files no record, says honestly who was reached, and can be answered once", async () => {
  const counts = async () => [
    (await admin("/ops/v1/incidents")).body.data.length,
    (await admin("/ops/v1/accidents")).body.data.length
  ];
  const before = await counts();
  const sos = await people.rider.api("/ops/v1/sos", "POST", { operator_id: riderOperatorId, gps_lat: 6.5, gps_lng: 3.4 });
  assert.equal(sos.status, 201);
  assert.equal(sos.body.devices_reached, 0);
  assert.deepEqual(await counts(), before);

  const seen = (await people.supervisor.api("/ops/v1/sos")).body.data.find((item) => item.sos_id === sos.body.sos_id);
  assert.equal(seen.operator_id, riderOperatorId);
  assert.equal(seen.gps_lat, 6.5);
  assert.equal(seen.acknowledged_at, null);
  assert.equal((await people.outsider.api("/ops/v1/sos")).body.data.length, 0);

  const ackUrl = `/ops/v1/sos/${sos.body.sos_id}/acknowledge`;
  assert.equal((await people.rider.api(ackUrl, "POST", {})).status, 403);
  assert.equal((await people.outsider.api(ackUrl, "POST", {})).status, 404);
  assert.equal((await people.supervisor.api(ackUrl, "POST", {})).status, 200);
  assert.equal((await people.supervisor.api(ackUrl, "POST", {})).status, 409);
  const mine = (await people.rider.api("/ops/v1/sos")).body.data.find((item) => item.sos_id === sos.body.sos_id);
  assert.ok(mine.acknowledged_at);
  assert.equal(mine.acknowledged_by_person_id, people.supervisor.person_id);
});

test("a supervisor can only close out their own amoeba, and never a day still to come", async () => {
  const closeout = (api, record_date) => api("/ops/v1/daily-closeouts", "POST", { record_date, amoeba_id: "amoeba_mainland" });
  assert.equal((await closeout(people.outsider.api, today)).status, 403);
  // 400 at any hour: outside the window it is not open, inside it the day has not ended.
  assert.equal((await closeout(people.supervisor.api, "2099-01-01")).status, 400);
  const saved = await admin("/ops/v1/daily-closeouts?record_date=2099-01-01");
  assert.equal(saved.body.data.length, 0);
});

test("a driver gets no rider pay or bonus figures", async () => {
  const driver = await createUser("Test Driver", "+2347000000306", "operator", undefined, "driver");
  const created = await admin("/ops/v1/operators", "POST", {
    person_id: driver.person_id, operator_status: "active", amoeba_id: "amoeba_mainland", site_id: "site_mainland_1"
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { status, body } = await driver.api("/ops/v1/earnings/me");
  assert.equal(status, 200);
  assert.equal(body.pay_plan, null);
  assert.equal(body.cash_taken_ngn, null);
  assert.equal(body.projected_pay_ngn, null);
  assert.deepEqual(body.kpis, []);
  // The nightly calculation must cope with someone who has no pay plan.
  assert.equal((await admin("/ops/v1/earnings/recompute", "POST", {})).status, 200);
});
