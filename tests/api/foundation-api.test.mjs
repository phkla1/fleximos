import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";

const port = 4410;
const baseUrl = `http://127.0.0.1:${port}`;
const token = "flexi-dev-service-token";
// Seeded founder (Wole) — must track server.mjs seedDb, which now uses this
// phone, not the old +2347033550173. The PIN is the SEED_DEMO bootstrap PIN.
const ownerPhone = "+2348077999999";
const ownerPin = "000000";
// People now require a residential address (validatePersonInput); every person
// POST below carries one so the create reaches the behaviour under test.
const testAddress = "1 Test Rd, Lagos";
const dbDir = path.join(tmpdir(), `fleximos-foundation-api-test-${Date.now()}`);

let server;

async function startServer() {
  if (server) return;
  server = spawn("node", ["apps/api-foundation/server.mjs"], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: { ...process.env, FLEXI_SEED_DEMO: "true", PORT: String(port), HOST: "127.0.0.1", FLEXI_DB_DIR: dbDir },
    stdio: ["ignore", "pipe", "pipe"]
  });
  server.stderr.on("data", (chunk) => process.stderr.write(chunk));
  const [chunk] = await once(server.stdout, "data");
  assert.match(String(chunk), /Foundation API/);
}

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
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

// The seed now occupies amoeba_island/amoeba_mainland with sites, and an amoeba
// may belong to only one site. Site tests therefore mint their own amoeba(s) so
// they never collide with seeded sites.
let amoebaSeq = 0;
async function freshAmoeba(label) {
  amoebaSeq += 1;
  const created = await request("/amoeba/v1/amoebas", {
    method: "POST",
    headers: { "Idempotency-Key": `site-test-amoeba-${label}-${amoebaSeq}` },
    body: JSON.stringify({ name: `Site Test ${label} ${amoebaSeq}`, classification: "operating" })
  });
  assert.equal(created.response.status, 201, `fresh amoeba ${label}`);
  return created.body.amoeba_id;
}

test.before(async () => {
  await startServer();
});

test.after(() => {
  server?.kill();
});

test("health endpoint is public", async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("returns a normalized identity profile for human sessions", async () => {
  const login = await fetch(`${baseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: ownerPhone, pin: ownerPin })
  });
  assert.equal(login.status, 200);
  const tokens = await login.json();

  const me = await fetch(`${baseUrl}/identity/v1/me`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` }
  });
  assert.equal(me.status, 200);
  const profile = await me.json();
  assert.equal(profile.actor_type, "human");
  assert.equal(profile.person_id, "person_founder_wole");
  assert.ok(profile.roles.includes("owner"));
  assert.equal(profile.person.display_name, "Wole");
  assert.deepEqual(profile.role_assignments, []);
});

test("issues a PIN at creation, enforces it on login, locks out, and resets", async () => {
  const person = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "pin-person-001" },
    body: JSON.stringify({ display_name: "PIN Tester", legal_name: "PIN Tester", phone: "+2347000000777", nin: "77700000001", residential_address: testAddress })
  });
  const created = await request("/identity/v1/users", {
    method: "POST",
    headers: { "Idempotency-Key": "pin-user-001" },
    body: JSON.stringify({ person_id: person.body.person_id, roles: ["operator"], operator_class: "rider", status: "active" })
  });
  assert.equal(created.response.status, 201);
  assert.match(String(created.body.initial_pin), /^\d{6}$/);
  assert.equal(created.body.pin_hash, undefined, "the PIN hash is never returned");

  const login = (pin) => fetch(`${baseUrl}/identity/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: "+2347000000777", pin })
  });
  assert.equal((await login("123123")).status, 401, "wrong PIN is rejected");
  assert.equal((await login(created.body.initial_pin)).status, 200, "correct PIN signs in");

  // Five consecutive wrong PINs lock the account.
  for (let i = 0; i < 5; i++) await login("000001");
  const locked = await login(created.body.initial_pin);
  assert.equal(locked.status, 401, "locked even with the right PIN");
  assert.equal((await locked.json()).error.code, "account_locked");

  // A reset issues a new working PIN and clears the lockout.
  const reset = await request(`/identity/v1/users/${created.body.user_id}/reset-pin`, {
    method: "POST", headers: { "Idempotency-Key": "pin-reset-001" }, body: "{}"
  });
  assert.equal(reset.response.status, 200);
  assert.match(String(reset.body.pin), /^\d{6}$/);
  assert.equal((await login(reset.body.pin)).status, 200, "the new PIN works and the lock is cleared");
});

test("restricts user create/edit to admins, and the owner role to owners", async () => {
  const mkUser = async (name, phone, roles, suffix) => {
    const person = await request("/identity/v1/people", {
      method: "POST", headers: { "Idempotency-Key": `og-person-${suffix}` },
      body: JSON.stringify({ display_name: name, phone, residential_address: testAddress })
    });
    const user = await request("/identity/v1/users", {
      method: "POST", headers: { "Idempotency-Key": `og-user-${suffix}` },
      body: JSON.stringify({ person_id: person.body.person_id, roles, status: "active" })
    });
    assert.equal(user.response.status, 201);
    return { person_id: person.body.person_id, user_id: user.body.user_id, pin: user.body.initial_pin, phone };
  };
  const loginToken = async (phone, pin) => {
    const res = await fetch(`${baseUrl}/identity/v1/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone_or_email: phone, pin })
    });
    assert.equal(res.status, 200, `login for ${phone}`);
    return (await res.json()).access_token;
  };
  const postUser = (bearer, personId, roles, key) => fetch(`${baseUrl}/identity/v1/users`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ person_id: personId, roles, status: "active" })
  });
  const target = async (phone, key) => (await request("/identity/v1/people", {
    method: "POST", headers: { "Idempotency-Key": key },
    body: JSON.stringify({ display_name: "OG Target", phone, residential_address: testAddress })
  })).body.person_id;

  const admin = await mkUser("Owner Gate Admin", "+2347000000801", ["admin"], "admin");
  // A non-admin actor for guard B: a supervisor (not an operator, whose creation
  // would trip the operator-completeness gate — irrelevant to this test).
  const supervisor = await mkUser("Owner Gate Supervisor", "+2347000000802", ["supervisor"], "sup");
  const adminToken = await loginToken(admin.phone, admin.pin);
  const supervisorToken = await loginToken(supervisor.phone, supervisor.pin);
  const ownerToken = await loginToken(ownerPhone, ownerPin); // seeded owner (Wole)
  const t1 = await target("+2347000000811", "og-target-1");
  const t2 = await target("+2347000000812", "og-target-2");
  const t3 = await target("+2347000000813", "og-target-3");

  // Guard B: a non-admin (supervisor) session cannot create users at all.
  assert.equal((await postUser(supervisorToken, t1, ["supervisor"], "og-by-nonadmin")).status, 403,
    "a non-admin cannot create users");

  // Guard A: an admin cannot mint an owner, but can create ordinary users.
  assert.equal((await postUser(adminToken, t1, ["owner"], "og-admin-makes-owner")).status, 403,
    "an admin cannot assign the owner role");
  assert.equal((await postUser(adminToken, t1, ["supervisor"], "og-admin-makes-sup")).status, 201,
    "an admin can assign non-owner roles");

  // An owner can mint another owner.
  assert.equal((await postUser(ownerToken, t2, ["owner", "admin"], "og-owner-makes-owner")).status, 201,
    "an owner can assign the owner role");

  // PATCH: an admin cannot promote an existing user to owner; an owner can.
  const base = await postUser(adminToken, t3, ["supervisor"], "og-patch-base");
  assert.equal(base.status, 201);
  const baseUserId = (await base.json()).user_id;
  const patch = (bearer, key) => fetch(`${baseUrl}/identity/v1/users/${baseUserId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ roles: ["supervisor", "owner"], status: "active" })
  });
  assert.equal((await patch(adminToken, "og-admin-promote")).status, 403, "an admin cannot promote to owner");
  assert.equal((await patch(ownerToken, "og-owner-promote")).status, 200, "an owner can promote to owner");
});

test("creates, returns, and deactivates scoped role assignments", async () => {
  const person = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "test-role-person-001" },
    body: JSON.stringify({
      display_name: "Scoped Manager",
      phone: "+2347000000011",
      residential_address: testAddress
    })
  });
  const user = await request("/identity/v1/users", {
    method: "POST",
    headers: { "Idempotency-Key": "test-role-user-001" },
    body: JSON.stringify({
      person_id: person.body.person_id,
      roles: ["manager"],
      status: "active"
    })
  });
  assert.equal(user.response.status, 201);

  // One active user per person: a second account for the same person is refused.
  const dupUser = await request("/identity/v1/users", {
    method: "POST",
    headers: { "Idempotency-Key": "test-role-user-dup-001" },
    body: JSON.stringify({ person_id: person.body.person_id, roles: ["supervisor"], status: "active" })
  });
  assert.equal(dupUser.response.status, 409, "a person can't have two active user accounts");

  const assignment = await request("/identity/v1/role-assignments", {
    method: "POST",
    headers: { "Idempotency-Key": "test-role-assignment-001" },
    body: JSON.stringify({
      person_id: person.body.person_id,
      role: "manager",
      scope_type: "amoeba",
      scope_id: "amoeba_mainland"
    })
  });
  assert.equal(assignment.response.status, 201);

  const duplicate = await request("/identity/v1/role-assignments", {
    method: "POST",
    headers: { "Idempotency-Key": "test-role-assignment-duplicate-001" },
    body: JSON.stringify({
      person_id: person.body.person_id,
      role: "manager",
      scope_type: "amoeba",
      scope_id: "amoeba_mainland"
    })
  });
  assert.equal(duplicate.response.status, 409);

  const login = await fetch(`${baseUrl}/identity/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: "+2347000000011", pin: user.body.initial_pin })
  }).then((response) => response.json());
  const activeProfile = await fetch(`${baseUrl}/identity/v1/me`, {
    headers: { Authorization: `Bearer ${login.access_token}` }
  }).then((response) => response.json());
  assert.equal(activeProfile.role_assignments.length, 1);
  assert.equal(activeProfile.role_assignments[0].scope_id, "amoeba_mainland");

  const deactivate = await request(`/identity/v1/role-assignments/${assignment.body.role_assignment_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "test-role-assignment-deactivate-001" },
    body: JSON.stringify({ status: "inactive" })
  });
  assert.equal(deactivate.response.status, 200);
  assert.equal(deactivate.body.status, "inactive");

  const inactiveProfile = await fetch(`${baseUrl}/identity/v1/me`, {
    headers: { Authorization: `Bearer ${login.access_token}` }
  }).then((response) => response.json());
  assert.deepEqual(inactiveProfile.role_assignments, []);
});

test("lists seeded people and amoebas", async () => {
  const people = await request("/identity/v1/people");
  assert.equal(people.response.status, 200);
  assert.ok(people.body.data.some((person) => person.person_id === "person_founder_wole"));

  const amoebas = await request("/amoeba/v1/amoebas");
  assert.equal(amoebas.response.status, 200);
  assert.deepEqual(
    amoebas.body.data.map((amoeba) => amoeba.amoeba_id).sort(),
    ["amoeba_central", "amoeba_island", "amoeba_mainland"]
  );

  const sites = await request("/amoeba/v1/sites");
  assert.equal(sites.response.status, 200);
  assert.deepEqual(
    sites.body.data.map((site) => site.site_id).sort(),
    ["site_island_1", "site_island_2", "site_mainland_1", "site_mainland_2"]
  );
});

test("creates people idempotently", async () => {
  const headers = { "Idempotency-Key": "test-create-person-001" };
  const payload = {
    display_name: "Test Operator",
    phone: "+2347000000000",
    residential_address: testAddress
  };

  const first = await request("/identity/v1/people", {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
  const second = await request("/identity/v1/people", {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  assert.equal(first.response.status, 201);
  assert.equal(second.response.status, 201);
  assert.equal(first.body.person_id, second.body.person_id);
});

test("stores, validates, and deduplicates the national ID number (NIN)", async () => {
  const created = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "test-person-nin-001" },
    body: JSON.stringify({ display_name: "NIN Holder", phone: "+2347000000111", nin: "12345678901", residential_address: testAddress })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.nin, "12345678901");

  const invalid = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "test-person-nin-002" },
    body: JSON.stringify({ display_name: "Bad NIN", phone: "+2347000000112", nin: "12AB", residential_address: testAddress })
  });
  assert.equal(invalid.response.status, 400);
  assert.ok(invalid.body.error.details.some((item) => item.field === "nin"));

  const duplicate = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "test-person-nin-003" },
    body: JSON.stringify({ display_name: "NIN Copycat", phone: "+2347000000113", nin: "12345678901", residential_address: testAddress })
  });
  assert.equal(duplicate.response.status, 409);

  const updated = await request(`/identity/v1/people/${created.body.person_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "test-person-nin-004" },
    body: JSON.stringify({ nin: "10987654321" })
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.nin, "10987654321");
});

test("accepts everyday phone formats at login", async () => {
  // All three normalize to the seeded owner phone (+2348077999999).
  for (const identifier of ["0807 799 9999", "+234 807-799-9999", "08077999999"]) {
    const session = await request("/identity/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ phone_or_email: identifier, pin: ownerPin })
    });
    assert.equal(session.response.status, 200, `login should accept "${identifier}"`);
    assert.ok(session.body.access_token);
  }
  const rejected = await request("/identity/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ phone_or_email: "0807 799 9999", pin: "999999" })
  });
  assert.equal(rejected.response.status, 401);
});

const loginOwner = () => fetch(`${baseUrl}/identity/v1/auth/login`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ phone_or_email: ownerPhone, pin: ownerPin })
}).then((r) => r.json());
const me = (accessToken) => fetch(`${baseUrl}/identity/v1/me`, { headers: { Authorization: `Bearer ${accessToken}` } });

test("issues opaque session tokens and rejects forged dev_access_ tokens", async () => {
  const session = await loginOwner();
  assert.match(session.access_token, /^flexi_at_/);
  assert.match(session.refresh_token, /^flexi_rt_/);
  assert.ok(Number(session.expires_in) > 0);
  // The old forgeable scheme must be dead: knowing a user_id grants nothing.
  const forged = await me("dev_access_user_founder_wole");
  assert.equal(forged.status, 401);
  const forgedPerson = await me("dev_access_person_founder_wole");
  assert.equal(forgedPerson.status, 401);
});

test("refresh rotates tokens and the old refresh/access are single-use", async () => {
  const session = await loginOwner();
  const rotated = await fetch(`${baseUrl}/identity/v1/auth/refresh`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token })
  });
  assert.equal(rotated.status, 200);
  const next = await rotated.json();
  assert.match(next.access_token, /^flexi_at_/);
  assert.notEqual(next.access_token, session.access_token);
  assert.equal((await me(next.access_token)).status, 200);
  // Rotation invalidates the previous pair.
  assert.equal((await me(session.access_token)).status, 401);
  const replay = await fetch(`${baseUrl}/identity/v1/auth/refresh`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token })
  });
  assert.equal(replay.status, 401, "the old refresh token must not be reusable");
});

test("logout revokes the session server-side", async () => {
  const session = await loginOwner();
  assert.equal((await me(session.access_token)).status, 200);
  const out = await fetch(`${baseUrl}/identity/v1/auth/logout`, {
    method: "POST", headers: { Authorization: `Bearer ${session.access_token}` }
  });
  assert.equal(out.status, 200);
  assert.equal((await me(session.access_token)).status, 401);
});

test("a PIN reset revokes that user's live sessions", async () => {
  const phone = "+234700" + String(Date.now()).slice(-7);
  const person = await request("/identity/v1/people", {
    method: "POST", headers: { "Idempotency-Key": `sess-person-${Date.now()}` },
    body: JSON.stringify({ display_name: "Session Test", legal_name: "Session Test", phone, nin: "77700000013", residential_address: testAddress })
  });
  assert.equal(person.response.status, 201);
  const user = await request("/identity/v1/users", {
    method: "POST", headers: { "Idempotency-Key": `sess-user-${Date.now()}` },
    body: JSON.stringify({ person_id: person.body.person_id, roles: ["operator"], operator_class: "rider" })
  });
  assert.equal(user.response.status, 201);
  const login = await fetch(`${baseUrl}/identity/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_or_email: phone, pin: user.body.initial_pin })
  }).then((r) => r.json());
  assert.equal((await me(login.access_token)).status, 200);
  const reset = await request(`/identity/v1/users/${user.body.user_id}/reset-pin`, {
    method: "POST", headers: { "Idempotency-Key": `sess-reset-${Date.now()}` }
  });
  assert.equal(reset.response.status, 200);
  assert.equal((await me(login.access_token)).status, 401, "a PIN reset must kill existing sessions");
});

test("rejects duplicate person contact details", async () => {
  const duplicate = await request("/identity/v1/people", {
    method: "POST",
    headers: { "Idempotency-Key": "test-duplicate-person-001" },
    body: JSON.stringify({
      display_name: "Duplicate Founder",
      phone: ownerPhone,
      residential_address: testAddress
    })
  });

  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.body.error.code, "duplicate_person");
});

test("assigns amoeba supervisor and records history", async () => {
  const assign = await request("/amoeba/v1/amoebas/amoeba_island/assign-supervisor", {
    method: "POST",
    headers: { "Idempotency-Key": "test-assign-supervisor-001" },
    body: JSON.stringify({ supervisor_person_id: "person_founder_wole" })
  });

  assert.equal(assign.response.status, 200);
  assert.equal(assign.body.supervisor_person_id, "person_founder_wole");

  const history = await request("/amoeba/v1/amoebas/amoeba_island/history");
  assert.equal(history.response.status, 200);
  assert.ok(history.body.data.some((entry) => entry.change_type === "supervisor_assigned"));
});

test("creates and updates physical sites with history", async () => {
  const amoebaId = await freshAmoeba("updates");
  const create = await request("/amoeba/v1/sites", {
    method: "POST",
    headers: { "Idempotency-Key": "test-create-site-001" },
    body: JSON.stringify({
      amoeba_id: amoebaId,
      name: "QA Yard",
      gps_lat: 6.45,
      gps_lng: 3.48,
      alert_radius_m: 750,
      is_primary: false
    })
  });

  assert.equal(create.response.status, 201);
  assert.equal(create.body.name, "QA Yard");
  assert.equal(create.body.alert_radius_m, 750);

  const update = await request(`/amoeba/v1/sites/${create.body.site_id}`, {
    method: "PATCH",
    headers: { "Idempotency-Key": "test-update-site-001" },
    body: JSON.stringify({
      alert_radius_m: 900,
      status: "inactive"
    })
  });

  assert.equal(update.response.status, 200);
  assert.equal(update.body.alert_radius_m, 900);
  assert.equal(update.body.status, "inactive");

  const filtered = await request(`/amoeba/v1/sites?amoeba_id=${amoebaId}`);
  assert.equal(filtered.response.status, 200);
  assert.ok(filtered.body.data.every((site) => site.amoeba_id === amoebaId));

  const history = await request(`/amoeba/v1/sites/${create.body.site_id}/history`);
  assert.equal(history.response.status, 200);
  assert.ok(history.body.data.some((entry) => entry.change_type === "updated"));
});

test("amoeba supervisor persists via the row-edit PATCH path", async () => {
  // Mirror the hr-admin row edit: PATCH /amoebas/:id with supervisor_person_id.
  const patch = await request("/amoeba/v1/amoebas/amoeba_island", {
    method: "PATCH",
    headers: { "Idempotency-Key": "test-amoeba-patch-supervisor" },
    body: JSON.stringify({ name: "Island", classification: "operating", status: "active", supervisor_person_id: "person_founder_wole" })
  });
  assert.equal(patch.response.status, 200);
  assert.equal(patch.body.supervisor_person_id, "person_founder_wole");
  const got = await request("/amoeba/v1/amoebas/amoeba_island");
  assert.equal(got.body.supervisor_person_id, "person_founder_wole", "supervisor persisted after PATCH");
});

test("sites carry accommodation capacity and can be shared across amoebas", async () => {
  const primaryId = await freshAmoeba("primary");
  const sharedId = await freshAmoeba("shared");
  const create = await request("/amoeba/v1/sites", {
    method: "POST",
    headers: { "Idempotency-Key": "test-create-site-cap-001" },
    body: JSON.stringify({ amoeba_id: primaryId, name: "Shared Lodge", accommodation_capacity: 8 })
  });
  assert.equal(create.response.status, 201);
  assert.equal(create.body.accommodation_capacity, 8);
  assert.deepEqual(create.body.amoeba_ids, [primaryId]);
  const siteId = create.body.site_id;

  // Share it with a second amoeba (M:N).
  const link = await request(`/amoeba/v1/sites/${siteId}/amoebas`, {
    method: "POST",
    headers: { "Idempotency-Key": "test-link-site-001" },
    body: JSON.stringify({ amoeba_id: sharedId })
  });
  assert.equal(link.response.status, 200);
  assert.deepEqual([...link.body.amoeba_ids].sort(), [primaryId, sharedId].sort());

  // It now appears under the second amoeba's site list.
  const shared = await request(`/amoeba/v1/sites?amoeba_id=${sharedId}`);
  assert.ok(shared.body.data.some((s) => s.site_id === siteId));

  // The primary amoeba can't be unlinked; a shared one can.
  const primary = await request(`/amoeba/v1/sites/${siteId}/amoebas/${primaryId}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "test-unlink-primary-001" }
  });
  assert.equal(primary.response.status, 409);
  const unlink = await request(`/amoeba/v1/sites/${siteId}/amoebas/${sharedId}`, {
    method: "DELETE",
    headers: { "Idempotency-Key": "test-unlink-shared-001" }
  });
  assert.equal(unlink.response.status, 200);
  assert.deepEqual(unlink.body.amoeba_ids, [primaryId]);
});

test("creates service account token and authenticates with it", async () => {
  const account = await request("/identity/v1/service-accounts", {
    method: "POST",
    headers: { "Idempotency-Key": "test-service-account-001" },
    body: JSON.stringify({
      name: "Ops Integration Test",
      scopes: ["identity:read", "amoeba:read"]
    })
  });

  assert.equal(account.response.status, 201);

  const issued = await request(`/identity/v1/service-accounts/${account.body.service_account_id}/tokens`, {
    method: "POST",
    headers: { "Idempotency-Key": "test-service-token-001" },
    body: JSON.stringify({})
  });

  assert.equal(issued.response.status, 201);
  assert.match(issued.body.token, /^flexi_sa_/);

  const response = await fetch(`${baseUrl}/identity/v1/me`, {
    headers: { Authorization: `Bearer ${issued.body.token}` }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service_account, account.body.service_account_id);
});

test("validates amoeba classification changes", async () => {
  const invalid = await request("/amoeba/v1/amoebas/amoeba_island/classify", {
    method: "POST",
    headers: { "Idempotency-Key": "test-invalid-classification-001" },
    body: JSON.stringify({
      classification: "random",
      reason: "testing validation"
    })
  });

  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.body.error.code, "validation_failed");
});
