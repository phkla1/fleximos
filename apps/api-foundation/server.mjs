import http from "node:http";
import path from "node:path";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const port = Number(process.env.PORT || 4010);
const host = process.env.HOST || "127.0.0.1";
const serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";
// Seed demo org (amoebas/sites) only when explicitly enabled — dev/test set this;
// a clean UAT/production install leaves the org empty for HR to build.
const SEED_DEMO = process.env.FLEXI_SEED_DEMO === "true";
const dbDir = process.env.FLEXI_DB_DIR || path.resolve(".data/foundation-pglite");

// Backend selection: a PostgreSQL URL wins (deployments); PGlite otherwise.
// Type parsers + JSONB param stringification keep both backends identical
// from the handlers' point of view (see ops-api database.service.ts).
pg.types.setTypeParser(1082, (value) => value);
pg.types.setTypeParser(1700, (value) => parseFloat(value));
pg.types.setTypeParser(20, (value) => parseInt(value, 10));
const databaseUrl = process.env.FLEXI_FOUNDATION_DATABASE_URL || "";
const pool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 10 }) : null;
const pglite = databaseUrl ? null : new PGlite(`file://${dbDir}`);
const encodeParams = (params) => params.map((param) =>
  param !== null && typeof param === "object" && !(param instanceof Date) ? JSON.stringify(param) : param);
const db = {
  async query(sql, params = []) {
    if (pool) return params.length ? pool.query(sql, encodeParams(params)) : pool.query(sql);
    return pglite.query(sql, params);
  },
  async exec(sql) {
    if (pool) return pool.query(sql);
    return pglite.exec(sql);
  }
};

const allowedPersonStatuses = new Set(["active", "inactive", "suspended"]);
const allowedUserStatuses = new Set(["active", "inactive", "suspended"]);
const allowedAssignmentRoles = new Set(["manager", "finance", "supervisor", "operator", "operator:approve"]);
const allowedScopeTypes = new Set(["company", "amoeba", "site", "team"]);
const allowedAssignmentStatuses = new Set(["active", "inactive"]);
const allowedAmoebaClassifications = new Set(["operating", "shared_services", "investment"]);
const allowedAmoebaStatuses = new Set(["active", "archived"]);
const allowedSiteStatuses = new Set(["active", "inactive"]);

function now() {
  return new Date().toISOString();
}

function prefixed(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

// Session tokens: opaque random strings, stored only as SHA-256 hashes in the
// sessions table (same pattern as service_account_tokens). Access tokens are
// short-lived; refresh tokens are long-lived and rotate on every use. This
// replaced the old forgeable `dev_access_<userId>` scheme.
const ACCESS_TTL_MS = Number(process.env.FLEXI_ACCESS_TTL_MIN || 60) * 60000;
const REFRESH_TTL_MS = Number(process.env.FLEXI_REFRESH_TTL_DAYS || 30) * 86400000;
function sessionToken(prefix) {
  return `${prefix}_${randomBytes(32).toString("hex")}`;
}

// Operator PINs: a random 6-digit code, stored only as a salted scrypt hash.
// The plaintext is shown once at issue/reset and never retrievable again.
const PIN_LOCK_THRESHOLD = 5;
const PIN_LOCK_MINUTES = 15;
function generatePin() {
  return String(Math.floor(randomBytes(4).readUInt32BE(0) % 1000000)).padStart(6, "0");
}
function hashPin(pin) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(String(pin), salt, 32).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPin(pin, stored) {
  if (!stored || typeof stored !== "string") return false;
  const [scheme, salt, expected] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !expected) return false;
  const derived = scryptSync(String(pin), salt, 32);
  const expectedBuf = Buffer.from(expected, "hex");
  return derived.length === expectedBuf.length && timingSafeEqual(derived, expectedBuf);
}
// The first owner needs a known PIN to bootstrap; everyone else gets a random
// one at account creation.
const bootstrapPin = process.env.FLEXI_BOOTSTRAP_PIN || "000000";
// Never expose the PIN hash; surface only whether a PIN is set.
function publicUser(u) {
  if (!u) return u;
  const { pin_hash, ...rest } = u;
  return { ...rest, has_pin: !!pin_hash };
}

function page(data) {
  return { data, next_cursor: null };
}

async function one(sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows[0] || null;
}

async function many(sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows;
}

async function exec(sql, params = []) {
  return db.query(sql, params);
}

async function initDb() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS people (
      person_id TEXT PRIMARY KEY,
      legal_name TEXT,
      display_name TEXT NOT NULL,
      phone TEXT UNIQUE,
      email TEXT UNIQUE,
      nin TEXT UNIQUE,
      global_status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    );

    ALTER TABLE people ADD COLUMN IF NOT EXISTS nin TEXT UNIQUE;
    -- Contract merge fields live on the person (spec: operator-contract-activation).
    -- Address is compulsory for all personnel; licence is operator-specific (drivers).
    ALTER TABLE people ADD COLUMN IF NOT EXISTS residential_address TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS drivers_licence_no TEXT;

    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL REFERENCES people(person_id),
      roles JSONB NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    );

    -- Operator sign-in PIN (hashed) + brute-force lockout. Additive.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_set_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_set_by TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_failed_count INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;
    -- Operator pay class (rider/driver), set when the operator role is granted. Drives
    -- which contract template the operator accepts.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS operator_class TEXT;
    -- Original creator of the login (for the approver≠creator separation-of-duties check).
    ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by TEXT;

    -- Login sessions: opaque access + refresh tokens stored as SHA-256 hashes,
    -- with real expiry and server-side revocation. Replaces the old non-expiring,
    -- forgeable dev_access_ tokens.
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      person_id TEXT NOT NULL,
      access_token_hash TEXT NOT NULL UNIQUE,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      access_expires_at TIMESTAMPTZ NOT NULL,
      refresh_expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_access ON sessions(access_token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_refresh ON sessions(refresh_token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS role_assignments (
      role_assignment_id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL REFERENCES people(person_id),
      role TEXT NOT NULL,
      scope_type TEXT NOT NULL,
      scope_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      valid_from TIMESTAMPTZ NOT NULL,
      valid_to TIMESTAMPTZ,
      created_by_person_id TEXT,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK (
        (scope_type = 'company' AND scope_id IS NULL)
        OR (scope_type <> 'company' AND scope_id IS NOT NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_role_assignments_person
      ON role_assignments(person_id, status, valid_from, valid_to);
    CREATE INDEX IF NOT EXISTS idx_role_assignments_scope
      ON role_assignments(role, scope_type, scope_id, status);

    CREATE TABLE IF NOT EXISTS service_accounts (
      service_account_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      scopes JSONB NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE IF NOT EXISTS service_account_tokens (
      token_id TEXT PRIMARY KEY,
      service_account_id TEXT NOT NULL REFERENCES service_accounts(service_account_id),
      token_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS amoebas (
      amoeba_id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      classification TEXT NOT NULL,
      status TEXT NOT NULL,
      parent_amoeba_id TEXT REFERENCES amoebas(amoeba_id),
      supervisor_person_id TEXT REFERENCES people(person_id),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    );

    -- Amoeba = operators under exactly one supervisor (who owns its P&L). The old
    -- "coordinator" concept is dropped; existing DBs keep that vestigial column.
    ALTER TABLE amoebas ADD COLUMN IF NOT EXISTS supervisor_person_id TEXT;

    CREATE TABLE IF NOT EXISTS amoeba_sites (
      site_id TEXT PRIMARY KEY,
      amoeba_id TEXT NOT NULL REFERENCES amoebas(amoeba_id),
      name TEXT NOT NULL,
      gps_lat DOUBLE PRECISION,
      gps_lng DOUBLE PRECISION,
      alert_radius_m INTEGER NOT NULL DEFAULT 1000,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (amoeba_id, name)
    );

    -- Site is a first-class location: carries its own address and bed capacity
    -- (accommodation_capacity may be 0 = no accommodation). Parking / battery
    -- capacities are deferred.
    ALTER TABLE amoeba_sites ADD COLUMN IF NOT EXISTS address TEXT;
    ALTER TABLE amoeba_sites ADD COLUMN IF NOT EXISTS accommodation_capacity INTEGER NOT NULL DEFAULT 0;
    -- There is no "primary"/owning amoeba for a site: an amoeba is BASED AT a
    -- site, many amoebas can be based at one site, and a site may have none.
    -- amoeba_sites.amoeba_id is now only the (informational) creating amoeba and
    -- may be NULL once every amoeba moves away. The based-at truth is the join
    -- below. Geofencing and site-inheritance resolve through the join, not here.
    ALTER TABLE amoeba_sites ALTER COLUMN amoeba_id DROP NOT NULL;

    -- Which amoebas are based at a site (M:N). This is the source of truth for a
    -- site's amoebas; amoeba_sites.amoeba_id is a legacy creator marker only.
    CREATE TABLE IF NOT EXISTS amoeba_site_links (
      amoeba_id TEXT NOT NULL REFERENCES amoebas(amoeba_id),
      site_id TEXT NOT NULL REFERENCES amoeba_sites(site_id),
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (amoeba_id, site_id)
    );

    -- Back-populate links from the existing one-amoeba-per-site rows (idempotent).
    -- Skip sites whose legacy amoeba_id is NULL: those have moved to the M:N model and
    -- their links already live in amoeba_site_links (inserting NULL would violate NOT NULL).
    INSERT INTO amoeba_site_links (amoeba_id, site_id, is_primary, created_at, updated_at)
    SELECT amoeba_id, site_id, is_primary, created_at, updated_at FROM amoeba_sites s
    WHERE s.amoeba_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM amoeba_site_links l WHERE l.amoeba_id = s.amoeba_id AND l.site_id = s.site_id
    );

    CREATE TABLE IF NOT EXISTS audit_history (
      history_id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      changed_at TIMESTAMPTZ NOT NULL,
      actor_person_id TEXT,
      change_type TEXT NOT NULL,
      diff JSONB NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_history_entity
      ON audit_history(entity_type, entity_id, changed_at);

    CREATE TABLE IF NOT EXISTS idempotency_records (
      idempotency_key TEXT PRIMARY KEY,
      status INTEGER NOT NULL,
      body JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    );
  `);

  const seeded = await one("SELECT person_id FROM people WHERE person_id = $1", ["person_founder_wole"]);
  if (!seeded) await seedDb();
  // Demo org (amoebas + sites) seeds only when explicitly enabled (dev/test),
  // idempotently on every boot — so enabling demo mode on an existing install and
  // restarting adds the missing org, not only a clean DB. Amoebas first (sites
  // FK to them). A clean UAT/production install keeps no demo org.
  if (SEED_DEMO) { await seedDemoAmoebas(); await seedSites(); }
}

async function addHistory(entityType, entityId, actorPersonId, changeType, diff) {
  await exec(
    `INSERT INTO audit_history
      (history_id, entity_type, entity_id, changed_at, actor_person_id, change_type, diff)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [prefixed("hist"), entityType, entityId, now(), actorPersonId || "person_system", changeType, diff]
  );
}

async function seedDb() {
  const timestamp = now();
  const ownerPerson = {
    person_id: "person_founder_wole",
    legal_name: "Wole",
    display_name: "Wole",
    phone: "+2348077999999",
    email: "wole@fleximotion.online",
    global_status: "active",
    created_at: timestamp,
    updated_at: timestamp
  };
  const user = {
    user_id: "user_founder_wole",
    person_id: ownerPerson.person_id,
    roles: ["owner", "admin"],
    status: "active",
    created_at: timestamp,
    updated_at: timestamp
  };
  const serviceAccount = {
    service_account_id: "svc_foundation_dev",
    name: "Foundation Dev Service",
    scopes: ["identity:*", "amoeba:*"],
    status: "active",
    created_at: timestamp,
    updated_at: timestamp
  };

  await exec(
    `INSERT INTO people
      (person_id, legal_name, display_name, phone, email, global_status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    Object.values(ownerPerson)
  );
  await addHistory("person", ownerPerson.person_id, ownerPerson.person_id, "seeded", ownerPerson);

  await exec(
    `INSERT INTO users (user_id, person_id, roles, status, created_at, updated_at, pin_hash, pin_set_at, pin_set_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [user.user_id, user.person_id, user.roles, user.status, user.created_at, user.updated_at,
     hashPin(bootstrapPin), timestamp, user.person_id]
  );
  await addHistory("user", user.user_id, ownerPerson.person_id, "seeded", user);

  await exec(
    `INSERT INTO service_accounts
      (service_account_id, name, scopes, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      serviceAccount.service_account_id,
      serviceAccount.name,
      serviceAccount.scopes,
      serviceAccount.status,
      serviceAccount.created_at,
      serviceAccount.updated_at
    ]
  );

}

// Demo amoebas — the fixed IDs the ops demo roster references. Idempotent and
// run on every boot under SEED_DEMO (see seedDb's caller), so enabling demo mode
// on an EXISTING install and restarting adds the missing org — not only a clean
// DB. A real UAT/production install leaves SEED_DEMO off and keeps no demo org.
async function seedDemoAmoebas() {
  const timestamp = now();
  const amoebas = [
    { amoeba_id: "amoeba_island", name: "Island", classification: "operating" },
    { amoeba_id: "amoeba_mainland", name: "Mainland", classification: "operating" },
    { amoeba_id: "amoeba_central", name: "Central", classification: "shared_services" }
  ];
  for (const [index, amoeba] of amoebas.entries()) {
    if (await one("SELECT amoeba_id FROM amoebas WHERE amoeba_id = $1", [amoeba.amoeba_id])) continue;
    const record = {
      ...amoeba,
      status: "active",
      parent_amoeba_id: null,
      supervisor_person_id: null,
      // Distinct created_at keeps `ORDER BY created_at ASC` stable (island,
      // mainland, central), mirroring production where amoebas are made over time.
      created_at: new Date(Date.parse(timestamp) + index).toISOString(),
      updated_at: timestamp
    };
    await exec(
      `INSERT INTO amoebas
        (amoeba_id, name, classification, status, parent_amoeba_id, supervisor_person_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        record.amoeba_id,
        record.name,
        record.classification,
        record.status,
        record.parent_amoeba_id,
        record.supervisor_person_id,
        record.created_at,
        record.updated_at
      ]
    );
    await addHistory("amoeba", record.amoeba_id, "person_founder_wole", "seeded", record);
  }
}

async function seedSites() {
  const timestamp = now();
  const sites = [
    {
      site_id: "site_island_1",
      amoeba_id: "amoeba_island",
      name: "Lekki Awudu Ekpegha",
      gps_lat: 6.44487546164212,
      gps_lng: 3.47798504327489,
      alert_radius_m: 500,
      is_primary: true,
      accommodation_capacity: 10
    },
    {
      site_id: "site_island_2",
      amoeba_id: "amoeba_island",
      name: "Lekki Olabanji Olajide",
      gps_lat: 6.43226684371674,
      gps_lng: 3.47199894037545,
      alert_radius_m: 500,
      is_primary: false
    },
    {
      site_id: "site_mainland_1",
      amoeba_id: "amoeba_mainland",
      name: "Ifako Ijaiye",
      gps_lat: 6.63418881933445,
      gps_lng: 3.32725882290423,
      alert_radius_m: 1000,
      is_primary: true,
      accommodation_capacity: 10
    },
    {
      site_id: "site_mainland_2",
      amoeba_id: "amoeba_mainland",
      name: "Anthony WABMA",
      gps_lat: 6.56214734154072,
      gps_lng: 3.36711174962463,
      alert_radius_m: 1000,
      is_primary: false
    }
  ];

  for (const site of sites) {
    if (await one("SELECT site_id FROM amoeba_sites WHERE site_id = $1", [site.site_id])) continue;
    const record = { address: null, accommodation_capacity: 0, ...site, status: "active", created_at: timestamp, updated_at: timestamp };
    await exec(
      `INSERT INTO amoeba_sites
        (site_id, amoeba_id, name, gps_lat, gps_lng, alert_radius_m, is_primary, status, address, accommodation_capacity, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        record.site_id,
        record.amoeba_id,
        record.name,
        record.gps_lat,
        record.gps_lng,
        record.alert_radius_m,
        record.is_primary,
        record.status,
        record.address,
        record.accommodation_capacity,
        record.created_at,
        record.updated_at
      ]
    );
    await exec(
      `INSERT INTO amoeba_site_links (amoeba_id, site_id, is_primary, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [record.amoeba_id, record.site_id, record.is_primary, record.created_at, record.updated_at]
    );
    await addHistory("amoeba_site", record.site_id, "person_founder_wole", "seeded", record);
  }
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    ...headers
  });
  res.end(JSON.stringify(body, null, 2));
}

function error(res, status, code, message, details = []) {
  json(res, status, {
    error: {
      code,
      message,
      request_id: `req_${randomUUID().replaceAll("-", "").slice(0, 26)}`,
      details
    }
  });
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text);
}

async function authIdentity(req) {
  const header = req.headers.authorization || "";
  if (header === `Bearer ${serviceToken}`) {
    return { kind: "service", actor_person_id: "person_system", scopes: ["identity:*", "amoeba:*"] };
  }
  if (header.startsWith("Bearer flexi_at_")) {
    const user = await userForAccessToken(header.replace("Bearer ", ""));
    if (user) return { kind: "user", actor_person_id: user.person_id, user };
  }
  if (header.startsWith("Bearer flexi_sa_")) {
    const hashed = tokenHash(header.replace("Bearer ", ""));
    const tokenRecord = await one(
      `SELECT sat.*, sa.scopes, sa.status AS service_account_status
       FROM service_account_tokens sat
       JOIN service_accounts sa ON sa.service_account_id = sat.service_account_id
       WHERE sat.token_hash = $1`,
      [hashed]
    );
    if (tokenRecord?.status === "active" && tokenRecord.service_account_status === "active") {
      return {
        kind: "service_account",
        actor_person_id: "person_system",
        scopes: tokenRecord.scopes,
        account: { service_account_id: tokenRecord.service_account_id }
      };
    }
  }
  return null;
}

async function assertAuth(req, res) {
  const auth = await authIdentity(req);
  if (auth) return auth;
  error(res, 401, "unauthorized", "Missing or invalid bearer token.");
  return null;
}

// Mint a fresh access + refresh pair as a new session row. Returns only the
// plaintext tokens (the server keeps hashes). expires_in is the access TTL.
async function issueSession(user, req) {
  const accessToken = sessionToken("flexi_at");
  const refreshToken = sessionToken("flexi_rt");
  const timestamp = now();
  await exec(
    `INSERT INTO sessions
      (session_id, user_id, person_id, access_token_hash, refresh_token_hash,
       access_expires_at, refresh_expires_at, user_agent, created_at, last_used_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [prefixed("session"), user.user_id, user.person_id, tokenHash(accessToken), tokenHash(refreshToken),
     new Date(Date.now() + ACCESS_TTL_MS).toISOString(), new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
     String(req.headers["user-agent"] || "").slice(0, 300), timestamp]
  );
  return { access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", expires_in: Math.floor(ACCESS_TTL_MS / 1000) };
}

// Rotate a session: issue new tokens into the SAME row and extend expiry, so the
// presented refresh token is single-use (its hash no longer matches afterwards).
async function rotateSession(session, req) {
  const accessToken = sessionToken("flexi_at");
  const refreshToken = sessionToken("flexi_rt");
  const timestamp = now();
  await exec(
    `UPDATE sessions SET access_token_hash=$2, refresh_token_hash=$3,
       access_expires_at=$4, refresh_expires_at=$5, user_agent=$6, last_used_at=$7
     WHERE session_id=$1`,
    [session.session_id, tokenHash(accessToken), tokenHash(refreshToken),
     new Date(Date.now() + ACCESS_TTL_MS).toISOString(), new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
     String(req.headers["user-agent"] || "").slice(0, 300), timestamp]
  );
  return { access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", expires_in: Math.floor(ACCESS_TTL_MS / 1000) };
}

// Resolve an access token to its user, or null if the session is unknown,
// expired, revoked, or the user is no longer active.
async function userForAccessToken(rawToken) {
  const session = await one("SELECT * FROM sessions WHERE access_token_hash=$1", [tokenHash(rawToken)]);
  if (!session || session.revoked_at || new Date(session.access_expires_at) <= new Date()) return null;
  const user = await one("SELECT * FROM users WHERE user_id=$1", [session.user_id]);
  if (!user || user.status !== "active") return null;
  exec("UPDATE sessions SET last_used_at=$2 WHERE session_id=$1", [session.session_id, now()]).catch(() => {});
  return user;
}

function assertSystemAdmin(auth, res) {
  if (auth.kind === "service") return true;
  if (auth.kind === "service_account" && (auth.scopes || []).some((scope) => scope === "identity:*")) return true;
  if (auth.kind === "user" && (auth.user.roles || []).some((role) => role === "owner" || role === "admin")) return true;
  error(res, 403, "forbidden", "This action requires a system administrator.");
  return false;
}

// Owner/root only — distinct from system-admin (which also admits `admin`/HR).
// Used to gate granting the operator:approve permission: if HR admins could grant
// it they could manufacture a rubber-stamp approver and defeat the onboarding gate.
function isOwnerActor(auth) {
  if (auth.kind === "service") return true;
  if (auth.kind === "service_account" && (auth.scopes || []).some((scope) => scope === "identity:*")) return true;
  return auth.kind === "user" && (auth.user.roles || []).some((role) => role === "owner");
}
const OWNER_ONLY_ROLES = new Set(["operator:approve"]);

async function assertIdempotency(req, res) {
  const key = req.headers["idempotency-key"];
  if (typeof key === "string" && key.length >= 8) return key;
  error(res, 400, "missing_idempotency_key", "Mutating requests require an Idempotency-Key header.");
  return null;
}

async function idempotentResponse(key) {
  return one("SELECT status, body FROM idempotency_records WHERE idempotency_key = $1", [key]);
}

async function onceForIdempotency(key, responseFactory) {
  const cached = await idempotentResponse(key);
  if (cached) return cached;
  const response = await responseFactory();
  await exec(
    "INSERT INTO idempotency_records (idempotency_key, status, body, created_at) VALUES ($1, $2, $3, $4)",
    [key, response.status, response.body, now()]
  );
  return response;
}

function pathParts(req) {
  return new URL(req.url, `http://${req.headers.host}`).pathname.split("/").filter(Boolean);
}

async function findPersonByPhoneOrEmail(phone, email, exceptPersonId = null) {
  if (!phone && !email) return null;
  return one(
    `SELECT * FROM people
     WHERE person_id <> COALESCE($1, '')
       AND (($2::text IS NOT NULL AND phone = $2) OR ($3::text IS NOT NULL AND email = $3))
     LIMIT 1`,
    [exceptPersonId, phone || null, email || null]
  );
}

// Normalise a Nigerian mobile number to +234 E.164, or return null if it isn't a
// valid NG mobile. Mirrors the batch importer's rule so every entry path (manual
// HR add AND bulk import) stores the SAME format: accepts a leading 0
// (08031234567), a stripped-0 10-digit number (8031234567, as Excel leaves it),
// and a +234/234 prefix.
function normalizeNgPhone(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  let national;
  if (digits.length === 10) national = digits;
  else if (digits.length === 11 && digits.startsWith("0")) national = digits.slice(1);
  else if (digits.length === 13 && digits.startsWith("234")) national = digits.slice(3);
  if (!national || !/^[789]\d{9}$/.test(national)) return null;
  return `+234${national}`;
}

function hasPhone(body) {
  return body.phone !== undefined && body.phone !== null && String(body.phone).trim() !== "";
}

function validatePersonInput(body, partial = false) {
  const details = [];
  if (!partial && !body.display_name) details.push({ field: "display_name", reason: "required" });
  // Address is compulsory for all personnel (contract merge field + general record).
  if (!partial && (!body.residential_address || !String(body.residential_address).trim())) {
    details.push({ field: "residential_address", reason: "required" });
  }
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) details.push({ field: "email", reason: "invalid_email" });
  if (body.nin && !/^\d{11}$/.test(String(body.nin))) details.push({ field: "nin", reason: "invalid_nin_must_be_11_digits" });
  if (hasPhone(body) && !normalizeNgPhone(body.phone)) details.push({ field: "phone", reason: "invalid_phone_must_be_ng_mobile" });
  if (body.global_status && !allowedPersonStatuses.has(body.global_status)) {
    details.push({ field: "global_status", reason: "invalid_status" });
  }
  return details;
}

async function validateAmoebaInput(body, partial = false) {
  const details = [];
  if (!partial && !body.name) details.push({ field: "name", reason: "required" });
  if (!partial && !body.classification) details.push({ field: "classification", reason: "required" });
  if (body.classification && !allowedAmoebaClassifications.has(body.classification)) {
    details.push({ field: "classification", reason: "invalid_classification" });
  }
  if (body.status && !allowedAmoebaStatuses.has(body.status)) details.push({ field: "status", reason: "invalid_status" });
  if (body.parent_amoeba_id && !(await one("SELECT amoeba_id FROM amoebas WHERE amoeba_id = $1", [body.parent_amoeba_id]))) {
    details.push({ field: "parent_amoeba_id", reason: "not_found" });
  }
  if (body.supervisor_person_id && !(await one("SELECT person_id FROM people WHERE person_id = $1", [body.supervisor_person_id]))) {
    details.push({ field: "supervisor_person_id", reason: "not_found" });
  }
  return details;
}

async function validateSiteInput(body, partial = false) {
  const details = [];
  if (!partial && !body.amoeba_id) details.push({ field: "amoeba_id", reason: "required" });
  if (!partial && !body.name) details.push({ field: "name", reason: "required" });
  if (body.amoeba_id && !(await one("SELECT amoeba_id FROM amoebas WHERE amoeba_id = $1", [body.amoeba_id]))) {
    details.push({ field: "amoeba_id", reason: "not_found" });
  }
  if (body.gps_lat !== undefined && body.gps_lat !== null && (Number(body.gps_lat) < -90 || Number(body.gps_lat) > 90 || Number.isNaN(Number(body.gps_lat)))) {
    details.push({ field: "gps_lat", reason: "invalid_latitude" });
  }
  if (body.gps_lng !== undefined && body.gps_lng !== null && (Number(body.gps_lng) < -180 || Number(body.gps_lng) > 180 || Number.isNaN(Number(body.gps_lng)))) {
    details.push({ field: "gps_lng", reason: "invalid_longitude" });
  }
  if (body.alert_radius_m !== undefined && (!Number.isInteger(Number(body.alert_radius_m)) || Number(body.alert_radius_m) < 1)) {
    details.push({ field: "alert_radius_m", reason: "invalid_radius" });
  }
  if (body.accommodation_capacity !== undefined && body.accommodation_capacity !== "" && (!Number.isInteger(Number(body.accommodation_capacity)) || Number(body.accommodation_capacity) < 0)) {
    details.push({ field: "accommodation_capacity", reason: "invalid_capacity" });
  }
  if (body.status && !allowedSiteStatuses.has(body.status)) details.push({ field: "status", reason: "invalid_status" });
  return details;
}

// Attach the full set of amoebas each site serves (M:N) as `amoeba_ids`, falling
// back to the row's primary amoeba_id when no link rows exist.
async function attachAmoebaIds(rows) {
  if (!rows.length) return rows;
  const links = await many("SELECT amoeba_id, site_id FROM amoeba_site_links");
  const bySite = new Map();
  for (const link of links) {
    if (!bySite.has(link.site_id)) bySite.set(link.site_id, []);
    bySite.get(link.site_id).push(link.amoeba_id);
  }
  for (const row of rows) {
    row.amoeba_ids = bySite.get(row.site_id) || (row.amoeba_id ? [row.amoeba_id] : []);
  }
  return rows;
}

async function historyPage(entityType, entityId) {
  return page(
    await many(
      `SELECT changed_at, actor_person_id, change_type, diff
       FROM audit_history
       WHERE entity_type = $1 AND entity_id = $2
       ORDER BY changed_at ASC`,
      [entityType, entityId]
    )
  );
}

async function activeRoleAssignments(personId) {
  return many(
    `SELECT * FROM role_assignments
     WHERE person_id=$1 AND status='active'
       AND valid_from <= NOW()
       AND (valid_to IS NULL OR valid_to > NOW())
     ORDER BY role, scope_type, scope_id`,
    [personId]
  );
}

async function validateRoleAssignment(body, partial = false) {
  const details = [];
  if (!partial && !body.person_id) details.push({ field: "person_id", reason: "required" });
  if (!partial && !body.role) details.push({ field: "role", reason: "required" });
  if (!partial && !body.scope_type) details.push({ field: "scope_type", reason: "required" });
  if (body.person_id && !(await one("SELECT person_id FROM people WHERE person_id=$1", [body.person_id]))) {
    details.push({ field: "person_id", reason: "not_found" });
  }
  if (body.role && !allowedAssignmentRoles.has(body.role)) details.push({ field: "role", reason: "invalid_role" });
  if (body.scope_type && !allowedScopeTypes.has(body.scope_type)) details.push({ field: "scope_type", reason: "invalid_scope_type" });
  if (body.status && !allowedAssignmentStatuses.has(body.status)) details.push({ field: "status", reason: "invalid_status" });
  if (body.scope_type === "company" && body.scope_id) details.push({ field: "scope_id", reason: "must_be_empty_for_company" });
  if (body.scope_type && body.scope_type !== "company" && !body.scope_id) details.push({ field: "scope_id", reason: "required" });
  if (body.scope_type === "amoeba" && body.scope_id && !(await one("SELECT amoeba_id FROM amoebas WHERE amoeba_id=$1", [body.scope_id]))) {
    details.push({ field: "scope_id", reason: "amoeba_not_found" });
  }
  if (body.scope_type === "site" && body.scope_id && !(await one("SELECT site_id FROM amoeba_sites WHERE site_id=$1", [body.scope_id]))) {
    details.push({ field: "scope_id", reason: "site_not_found" });
  }
  if (body.valid_to && body.valid_from && new Date(body.valid_to) <= new Date(body.valid_from)) {
    details.push({ field: "valid_to", reason: "must_follow_valid_from" });
  }
  return details;
}

async function handleIdentity(req, res, parts) {
  const [, version, resource, id, action, tokenId] = parts;
  if (version !== "v1") return error(res, 404, "not_found", "Unsupported Identity API version.");

  if (resource === "auth" && id === "login" && req.method === "POST") {
    const body = await readBody(req);
    // Accept the formats people actually type: spaces/dashes anywhere, and
    // Nigerian local format (08165407221) alongside +2348165407221.
    const rawIdentifier = String(body.phone_or_email || "").trim();
    const digits = rawIdentifier.replace(/[\s\-().]/g, "");
    const candidates = new Set([rawIdentifier, digits]);
    if (/^0\d{10}$/.test(digits)) candidates.add(`+234${digits.slice(1)}`);
    if (/^234\d{10}$/.test(digits)) candidates.add(`+${digits}`);
    if (rawIdentifier.includes("@")) candidates.add(rawIdentifier.toLowerCase());
    const candidateList = [...candidates];
    const placeholders = candidateList.map((_, index) => `$${index + 1}`).join(", ");
    const user = await one(
      `SELECT u.*
       FROM users u
       JOIN people p ON p.person_id = u.person_id
       WHERE p.phone IN (${placeholders}) OR p.email IN (${placeholders})
       LIMIT 1`,
      candidateList
    );
    // Uniform response for an unknown account or one without a PIN set — no
    // account enumeration.
    if (!user || !user.pin_hash) return error(res, 401, "invalid_login", "Invalid login credentials.");
    // Brute-force lockout: after N consecutive wrong PINs, lock for a window.
    if (user.pin_locked_until && new Date(user.pin_locked_until) > new Date()) {
      return error(res, 401, "account_locked", "Too many attempts. Try again later or ask HR or your supervisor to reset your PIN.");
    }
    if (!verifyPin(String(body.pin || ""), user.pin_hash)) {
      const failed = Number(user.pin_failed_count || 0) + 1;
      const lockUntil = failed >= PIN_LOCK_THRESHOLD ? new Date(Date.now() + PIN_LOCK_MINUTES * 60000).toISOString() : null;
      await exec(
        "UPDATE users SET pin_failed_count = $2, pin_locked_until = $3, updated_at = $4 WHERE user_id = $1",
        [user.user_id, lockUntil ? 0 : failed, lockUntil, now()]
      );
      return error(res, 401, "invalid_login", "Invalid login credentials.");
    }
    if (Number(user.pin_failed_count || 0) !== 0 || user.pin_locked_until) {
      await exec("UPDATE users SET pin_failed_count = 0, pin_locked_until = NULL, updated_at = $2 WHERE user_id = $1", [user.user_id, now()]);
    }
    return json(res, 200, await issueSession(user, req));
  }

  if (resource === "auth" && id === "refresh" && req.method === "POST") {
    const body = await readBody(req);
    const raw = String(body.refresh_token || "");
    const session = raw.startsWith("flexi_rt_")
      ? await one("SELECT * FROM sessions WHERE refresh_token_hash=$1", [tokenHash(raw)])
      : null;
    if (!session || session.revoked_at || new Date(session.refresh_expires_at) <= new Date()) {
      return error(res, 401, "invalid_refresh", "Invalid or expired refresh token.");
    }
    const user = await one("SELECT user_id, status FROM users WHERE user_id=$1", [session.user_id]);
    if (!user || user.status !== "active") return error(res, 401, "invalid_refresh", "Invalid or expired refresh token.");
    return json(res, 200, await rotateSession(session, req));
  }

  if (resource === "auth" && id === "logout" && req.method === "POST") {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer flexi_at_")) {
      await exec("UPDATE sessions SET revoked_at=$2 WHERE access_token_hash=$1 AND revoked_at IS NULL", [tokenHash(header.replace("Bearer ", "")), now()]);
    }
    return json(res, 200, { ok: true });
  }

  const auth = await assertAuth(req, res);
  if (!auth) return;

  if (resource === "people" && !id && req.method === "GET") {
    return json(res, 200, page(await many("SELECT * FROM people ORDER BY created_at ASC")));
  }

  if (resource === "people" && !id && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = validatePersonInput(body);
    if (details.length) return error(res, 400, "validation_failed", "Person request is invalid.", details);
    // Store the normalised +234 form so the dup-check and every downstream match
    // see a consistent number regardless of how it was typed.
    const normalizedPhone = hasPhone(body) ? normalizeNgPhone(body.phone) : null;
    if (await findPersonByPhoneOrEmail(normalizedPhone, body.email)) {
      return error(res, 409, "duplicate_person", "A person with this phone or email already exists.");
    }
    if (body.nin && (await one("SELECT person_id FROM people WHERE nin = $1", [String(body.nin)]))) {
      return error(res, 409, "duplicate_person", "A person with this NIN already exists.");
    }
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      const person = {
        person_id: prefixed("person"),
        legal_name: body.legal_name || body.display_name,
        display_name: body.display_name,
        phone: normalizedPhone,
        email: body.email || null,
        nin: body.nin ? String(body.nin) : null,
        residential_address: body.residential_address ? String(body.residential_address).trim() : null,
        drivers_licence_no: body.drivers_licence_no ? String(body.drivers_licence_no).trim() : null,
        global_status: body.global_status || "active",
        created_at: timestamp,
        updated_at: timestamp
      };
      await exec(
        `INSERT INTO people
          (person_id, legal_name, display_name, phone, email, nin, residential_address, drivers_licence_no, global_status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          person.person_id,
          person.legal_name,
          person.display_name,
          person.phone,
          person.email,
          person.nin,
          person.residential_address,
          person.drivers_licence_no,
          person.global_status,
          person.created_at,
          person.updated_at
        ]
      );
      await addHistory("person", person.person_id, auth.actor_person_id, "created", person);
      return { status: 201, body: person };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "people" && id && action === "history" && req.method === "GET") {
    if (!(await one("SELECT person_id FROM people WHERE person_id = $1", [id]))) return error(res, 404, "not_found", "Person not found.");
    return json(res, 200, await historyPage("person", id));
  }

  if (resource === "people" && id && !action && req.method === "GET") {
    const person = await one("SELECT * FROM people WHERE person_id = $1", [id]);
    return person ? json(res, 200, person) : error(res, 404, "not_found", "Person not found.");
  }

  if (resource === "people" && id && !action && req.method === "PATCH") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const person = await one("SELECT * FROM people WHERE person_id = $1", [id]);
    if (!person) return error(res, 404, "not_found", "Person not found.");
    const details = validatePersonInput(body, true);
    if (details.length) return error(res, 400, "validation_failed", "Person update is invalid.", details);
    // Only touch the phone if this update supplies one; normalise it on write.
    const phoneForWrite = ("phone" in body) ? (hasPhone(body) ? normalizeNgPhone(body.phone) : null) : person.phone;
    if (await findPersonByPhoneOrEmail(("phone" in body) ? phoneForWrite : null, body.email, id)) {
      return error(res, 409, "duplicate_person", "A person with this phone or email already exists.");
    }
    if (body.nin && (await one("SELECT person_id FROM people WHERE nin = $1 AND person_id <> $2", [String(body.nin), id]))) {
      return error(res, 409, "duplicate_person", "A person with this NIN already exists.");
    }
    const response = await onceForIdempotency(key, async () => {
      const updated = { ...person, ...body, phone: phoneForWrite, updated_at: now() };
      await exec(
        `UPDATE people SET
          legal_name = $2,
          display_name = $3,
          phone = $4,
          email = $5,
          nin = $6,
          global_status = $7,
          residential_address = $9,
          drivers_licence_no = $10,
          updated_at = $8
         WHERE person_id = $1`,
        [id, updated.legal_name, updated.display_name, updated.phone, updated.email, updated.nin ? String(updated.nin) : null, updated.global_status, updated.updated_at,
         updated.residential_address ? String(updated.residential_address).trim() : null,
         updated.drivers_licence_no ? String(updated.drivers_licence_no).trim() : null]
      );
      await addHistory("person", id, auth.actor_person_id, "updated", body);
      return { status: 200, body: updated };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "users" && !id && req.method === "GET") return json(res, 200, page((await many("SELECT * FROM users ORDER BY created_at ASC")).map(publicUser)));

  if (resource === "users" && !id && req.method === "POST") {
    // Creating a login is a system-admin (owner/admin/service) action. Without
    // this, any authenticated session could POST here and mint accounts/roles —
    // the HR console merely hides the form, which is not a real control.
    if (!assertSystemAdmin(auth, res)) return;
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    // Owner is the root-of-trust that gates operator:approve, so only an owner
    // may mint another owner — HR admins cannot escalate a new account to owner.
    if (Array.isArray(body.roles) && body.roles.includes("owner") && !isOwnerActor(auth)) {
      return error(res, 403, "forbidden", "Only an owner can assign the owner role.");
    }
    if (!(await one("SELECT person_id FROM people WHERE person_id = $1", [body.person_id]))) {
      return error(res, 400, "validation_failed", "person_id must reference an existing person.");
    }
    // One active login per person: if they already have one, edit it instead.
    if (await one("SELECT user_id FROM users WHERE person_id = $1 AND status = 'active'", [body.person_id])) {
      return error(res, 409, "duplicate_user", "This person already has an active user account — edit that account instead of creating another.");
    }
    // Operator onboarding gate: when the operator role is granted, HR must pick the
    // class (rider/driver) and the person's merge fields must be complete — otherwise
    // error back to the person record. operator_class also marks this as a NEW operator
    // that must go through the contract flow (existing operators have it null).
    const isOperator = Array.isArray(body.roles) && body.roles.includes("operator");
    let operatorClass = null;
    if (isOperator) {
      operatorClass = String(body.operator_class || "").toLowerCase();
      if (!["rider", "driver"].includes(operatorClass)) {
        return error(res, 400, "validation_failed", "Choose rider or driver for an operator.", [{ field: "operator_class", reason: "required" }]);
      }
      const person = await one("SELECT * FROM people WHERE person_id = $1", [body.person_id]);
      const missing = [];
      if (!person.residential_address || !String(person.residential_address).trim()) missing.push("residential address");
      if (!person.nin) missing.push("NIN");
      if (!person.phone) missing.push("phone");
      if (!person.legal_name) missing.push("legal name");
      if (operatorClass === "driver" && !person.drivers_licence_no) missing.push("driver's licence no.");
      if (missing.length) {
        return error(res, 400, "person_incomplete",
          `This person's details are incomplete for an operator. Complete them on the person record first — missing: ${missing.join(", ")}.`,
          missing.map((f) => ({ field: f, reason: "required_on_person" })));
      }
    }
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      // Every account is issued a 6-digit sign-in PIN at creation; the plaintext
      // is returned once here and never again. Demo/seed installs use the shared
      // bootstrap PIN for easy sign-in; production issues a random PIN.
      const pin = SEED_DEMO ? bootstrapPin : generatePin();
      const user = {
        user_id: prefixed("user"),
        person_id: body.person_id,
        roles: body.roles || [],
        status: body.status || "active",
        operator_class: operatorClass,
        created_by: auth.actor_person_id,
        created_at: timestamp,
        updated_at: timestamp
      };
      await exec(
        `INSERT INTO users (user_id, person_id, roles, status, operator_class, created_by, created_at, updated_at, pin_hash, pin_set_at, pin_set_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [user.user_id, user.person_id, user.roles, user.status, user.operator_class, user.created_by, user.created_at, user.updated_at,
         hashPin(pin), timestamp, auth.actor_person_id]
      );
      await addHistory("user", user.user_id, auth.actor_person_id, "created", user);
      return { status: 201, body: { ...user, initial_pin: pin } };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "users" && id && action === "history" && req.method === "GET") {
    if (!(await one("SELECT user_id FROM users WHERE user_id = $1", [id]))) return error(res, 404, "not_found", "User not found.");
    return json(res, 200, await historyPage("user", id));
  }

  if (resource === "users" && id && !action && req.method === "GET") {
    const user = await one("SELECT * FROM users WHERE user_id = $1", [id]);
    return user ? json(res, 200, publicUser(user)) : error(res, 404, "not_found", "User not found.");
  }

  if (resource === "users" && id && action === "reset-pin" && req.method === "POST") {
    if (!assertSystemAdmin(auth, res)) return;
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const target = await one("SELECT user_id FROM users WHERE user_id = $1", [id]);
    if (!target) return error(res, 404, "not_found", "User not found.");
    // A trusted service (e.g. the Ops API doing a supervisor reset) can attribute
    // the reset to the real actor; otherwise it is the authenticated caller.
    const resetBody = await readBody(req).catch(() => ({}));
    const resetBy = (auth.kind === "service" || auth.kind === "service_account") && resetBody.reset_by
      ? String(resetBody.reset_by) : auth.actor_person_id;
    const response = await onceForIdempotency(key, async () => {
      const pin = generatePin();
      const timestamp = now();
      await exec(
        `UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_set_by = $4,
           pin_failed_count = 0, pin_locked_until = NULL, updated_at = $3 WHERE user_id = $1`,
        [id, hashPin(pin), timestamp, resetBy]
      );
      // A PIN reset invalidates every live session for that user — anyone holding
      // an old token must sign in again with the new PIN.
      await exec("UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL", [id, timestamp]);
      await addHistory("user", id, resetBy, "pin_reset", { pin_set_at: timestamp, pin_set_by: resetBy });
      return { status: 200, body: { user_id: id, pin } };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "users" && id && !action && req.method === "PATCH") {
    // Editing a login (roles/status) is a system-admin action — same reasoning
    // as create: don't rely on the UI being hidden from non-admins.
    if (!assertSystemAdmin(auth, res)) return;
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const user = await one("SELECT * FROM users WHERE user_id = $1", [id]);
    if (!user) return error(res, 404, "not_found", "User not found.");
    // Only an owner may add OR remove the owner role. A non-owner editing an
    // account (e.g. a status toggle) sends the existing roles back unchanged,
    // so we gate only on the owner bit actually flipping — not on its presence.
    if (Array.isArray(body.roles)) {
      const wantsOwner = body.roles.includes("owner");
      const hadOwner = Array.isArray(user.roles) && user.roles.includes("owner");
      if (wantsOwner !== hadOwner && !isOwnerActor(auth)) {
        return error(res, 403, "forbidden", "Only an owner can grant or remove the owner role.");
      }
    }
    if (body.status && !allowedUserStatuses.has(body.status)) {
      return error(res, 400, "validation_failed", "User status is invalid.", [{ field: "status", reason: "invalid_status" }]);
    }
    // Keep the one-active-login-per-person invariant on (re)activation too.
    if ((body.status || user.status) === "active"
      && (await one("SELECT user_id FROM users WHERE person_id = $1 AND status = 'active' AND user_id <> $2", [user.person_id, id]))) {
      return error(res, 409, "duplicate_user", "Another active user account already exists for this person — deactivate it first.");
    }
    const response = await onceForIdempotency(key, async () => {
      const updated = { ...user, ...body, updated_at: now() };
      await exec("UPDATE users SET roles = $2, status = $3, updated_at = $4 WHERE user_id = $1", [
        id,
        updated.roles,
        updated.status,
        updated.updated_at
      ]);
      // Deactivating (or otherwise moving off 'active') kills live sessions — a
      // departed user can't keep working off an existing token.
      if (updated.status !== "active") {
        await exec("UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL", [id, updated.updated_at]);
      }
      await addHistory("user", id, auth.actor_person_id, "updated", body);
      return { status: 200, body: publicUser(updated) };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "role-assignments" && !id && req.method === "GET") {
    if (!assertSystemAdmin(auth, res)) return;
    const url = new URL(req.url, `http://${req.headers.host}`);
    const personId = url.searchParams.get("person_id");
    const role = url.searchParams.get("role");
    const clauses = [];
    const params = [];
    if (personId) {
      params.push(personId);
      clauses.push(`ra.person_id=$${params.length}`);
    }
    if (role) {
      params.push(role);
      clauses.push(`ra.role=$${params.length}`);
    }
    const rows = await many(
      `SELECT ra.*, p.display_name
       FROM role_assignments ra
       JOIN people p ON p.person_id=ra.person_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY ra.created_at ASC`,
      params
    );
    return json(res, 200, page(rows));
  }

  if (resource === "role-assignments" && !id && req.method === "POST") {
    if (!assertSystemAdmin(auth, res)) return;
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = await validateRoleAssignment(body);
    if (details.length) return error(res, 400, "validation_failed", "Role assignment request is invalid.", details);
    if (OWNER_ONLY_ROLES.has(body.role) && !isOwnerActor(auth)) {
      return error(res, 403, "forbidden", "Only an owner can grant the operator-approver permission.");
    }
    // Approvers are managers: operator:approve is only meaningful for someone who holds
    // the Manager SYSTEM role (set in Users & roles) — that is what lets them open the
    // Manager console where approvals happen. Owner/admin already approve inherently
    // (isSystemAdmin), so the grant is redundant for them.
    if (body.role === "operator:approve") {
      const targetUser = await one("SELECT roles FROM users WHERE person_id = $1 AND status = 'active'", [body.person_id]);
      const roles = Array.isArray(targetUser?.roles) ? targetUser.roles : [];
      if (roles.includes("owner") || roles.includes("admin")) {
        return error(res, 400, "already_approves", "The owner and HR admins already approve operators — no grant is needed for them.");
      }
      if (!roles.includes("manager")) {
        return error(res, 400, "not_a_manager", "Give this person the Manager role in Users & roles first — only a manager can hold the operator-approver permission.");
      }
    }
    const existing = await one(
      `SELECT role_assignment_id FROM role_assignments
       WHERE person_id=$1 AND role=$2 AND scope_type=$3
         AND COALESCE(scope_id,'')=COALESCE($4,'') AND status='active'`,
      [body.person_id, body.role, body.scope_type, body.scope_id || null]
    );
    if (existing) return error(res, 409, "duplicate_assignment", "This active role assignment already exists.");
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      const assignment = {
        role_assignment_id: prefixed("roleasg"),
        person_id: body.person_id,
        role: body.role,
        scope_type: body.scope_type,
        scope_id: body.scope_type === "company" ? null : body.scope_id,
        status: body.status || "active",
        valid_from: body.valid_from || timestamp,
        valid_to: body.valid_to || null,
        created_by_person_id: auth.actor_person_id,
        created_at: timestamp,
        updated_at: timestamp
      };
      await exec(
        `INSERT INTO role_assignments
         (role_assignment_id, person_id, role, scope_type, scope_id, status,
          valid_from, valid_to, created_by_person_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        Object.values(assignment)
      );
      await addHistory("role_assignment", assignment.role_assignment_id, auth.actor_person_id, "created", assignment);
      return { status: 201, body: assignment };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "role-assignments" && id && action === "history" && req.method === "GET") {
    if (!assertSystemAdmin(auth, res)) return;
    if (!(await one("SELECT role_assignment_id FROM role_assignments WHERE role_assignment_id=$1", [id]))) {
      return error(res, 404, "not_found", "Role assignment not found.");
    }
    return json(res, 200, await historyPage("role_assignment", id));
  }

  if (resource === "role-assignments" && id && !action && req.method === "PATCH") {
    if (!assertSystemAdmin(auth, res)) return;
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const assignment = await one("SELECT * FROM role_assignments WHERE role_assignment_id=$1", [id]);
    if (!assignment) return error(res, 404, "not_found", "Role assignment not found.");
    const body = await readBody(req);
    // Changing (including revoking) an operator:approve grant is owner-only too.
    if ((OWNER_ONLY_ROLES.has(assignment.role) || OWNER_ONLY_ROLES.has(body.role)) && !isOwnerActor(auth)) {
      return error(res, 403, "forbidden", "Only an owner can change the operator-approver permission.");
    }
    const candidate = { ...assignment, ...body };
    const details = await validateRoleAssignment(candidate, true);
    if (details.length) return error(res, 400, "validation_failed", "Role assignment update is invalid.", details);
    const response = await onceForIdempotency(key, async () => {
      const updated = {
        ...candidate,
        scope_id: candidate.scope_type === "company" ? null : candidate.scope_id,
        updated_at: now()
      };
      await exec(
        `UPDATE role_assignments SET role=$2, scope_type=$3, scope_id=$4,
         status=$5, valid_from=$6, valid_to=$7, updated_at=$8
         WHERE role_assignment_id=$1`,
        [id, updated.role, updated.scope_type, updated.scope_id, updated.status,
         updated.valid_from, updated.valid_to, updated.updated_at]
      );
      await addHistory("role_assignment", id, auth.actor_person_id, "updated", body);
      return { status: 200, body: updated };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "me" && req.method === "GET") {
    if (auth.user) {
      const person = await one("SELECT * FROM people WHERE person_id = $1", [auth.user.person_id]);
      const roleAssignments = await activeRoleAssignments(auth.user.person_id);
      return json(res, 200, {
        actor_type: "human",
        person_id: auth.user.person_id,
        user_id: auth.user.user_id,
        roles: auth.user.roles,
        role_assignments: roleAssignments,
        status: auth.user.status,
        operator_class: auth.user.operator_class || null,
        person
      });
    }
    return json(res, 200, {
      actor_type: "service",
      person_id: auth.actor_person_id,
      service_account_id: auth.account?.service_account_id || "foundation_service_token",
      service_account: auth.account?.service_account_id || "foundation_service_token",
      scopes: auth.scopes || []
    });
  }

  if (resource === "service-accounts" && !id && req.method === "GET") {
    return json(res, 200, page(await many("SELECT * FROM service_accounts ORDER BY created_at ASC")));
  }

  if (resource === "service-accounts" && !id && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    if (!body.name || !Array.isArray(body.scopes)) return error(res, 400, "validation_failed", "name and scopes are required.");
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      const account = {
        service_account_id: prefixed("svc"),
        name: body.name,
        scopes: body.scopes,
        status: "active",
        created_at: timestamp,
        updated_at: timestamp
      };
      await exec(
        "INSERT INTO service_accounts (service_account_id, name, scopes, status, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [account.service_account_id, account.name, account.scopes, account.status, account.created_at, account.updated_at]
      );
      return { status: 201, body: account };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "service-accounts" && id && action === "tokens" && !tokenId && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    if (!(await one("SELECT service_account_id FROM service_accounts WHERE service_account_id = $1", [id]))) {
      return error(res, 404, "not_found", "Service account not found.");
    }
    const response = await onceForIdempotency(key, async () => {
      const rawToken = `flexi_sa_${randomBytes(24).toString("hex")}`;
      const token = {
        token_id: prefixed("sat"),
        service_account_id: id,
        token_hash: tokenHash(rawToken),
        status: "active",
        created_at: now(),
        revoked_at: null
      };
      await exec(
        "INSERT INTO service_account_tokens (token_id, service_account_id, token_hash, status, created_at, revoked_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [token.token_id, token.service_account_id, token.token_hash, token.status, token.created_at, token.revoked_at]
      );
      return {
        status: 201,
        body: { token_id: token.token_id, service_account_id: id, token: rawToken, status: token.status, created_at: token.created_at }
      };
    });
    return json(res, response.status, response.body);
  }

  if (resource === "service-accounts" && id && action === "tokens" && tokenId && req.method === "DELETE") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const token = await one("SELECT * FROM service_account_tokens WHERE token_id = $1 AND service_account_id = $2", [tokenId, id]);
    if (!token) return error(res, 404, "not_found", "Service account token not found.");
    const response = await onceForIdempotency(key, async () => {
      await exec("UPDATE service_account_tokens SET status = $2, revoked_at = $3 WHERE token_id = $1", [tokenId, "revoked", now()]);
      return { status: 200, body: { token_id: tokenId, status: "revoked" } };
    });
    return json(res, response.status, response.body);
  }

  return error(res, 404, "not_found", "Identity route not found.");
}

async function handleAmoeba(req, res, parts) {
  const [, version, resource, id, action] = parts;
  if (version !== "v1" || !["amoebas", "sites"].includes(resource)) {
    return error(res, 404, "not_found", "Unsupported Amoeba API route.");
  }
  const auth = await assertAuth(req, res);
  if (!auth) return;

  if (resource === "sites") {
    if (!id && req.method === "GET") {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const amoebaId = url.searchParams.get("amoeba_id");
      const rows = amoebaId
        ? await many("SELECT s.* FROM amoeba_sites s JOIN amoeba_site_links l ON l.site_id = s.site_id WHERE l.amoeba_id = $1 ORDER BY s.created_at ASC", [amoebaId])
        : await many("SELECT * FROM amoeba_sites ORDER BY created_at ASC");
      return json(res, 200, page(await attachAmoebaIds(rows)));
    }

    if (!id && req.method === "POST") {
      const key = await assertIdempotency(req, res);
      if (!key) return;
      const cached = await idempotentResponse(key);
      if (cached) return json(res, cached.status, cached.body);
      const body = await readBody(req);
      const details = await validateSiteInput(body);
      if (details.length) return error(res, 400, "validation_failed", "Site request is invalid.", details);
      if (await one("SELECT site_id FROM amoeba_sites WHERE amoeba_id = $1 AND lower(name) = lower($2)", [body.amoeba_id, body.name])) {
        return error(res, 409, "duplicate_site", "A site with this name already exists for this amoeba.");
      }
      // One site per amoeba: a new site's amoeba must not already be on another site.
      if (await one("SELECT site_id FROM amoeba_site_links WHERE amoeba_id = $1", [body.amoeba_id])) {
        return error(res, 409, "amoeba_has_site", "That amoeba is already assigned to a site. An amoeba can belong to only one site.");
      }
      const response = await onceForIdempotency(key, async () => {
        const timestamp = now();
        const site = {
          site_id: prefixed("site"),
          amoeba_id: body.amoeba_id,
          name: body.name,
          gps_lat: body.gps_lat === undefined || body.gps_lat === "" ? null : Number(body.gps_lat),
          gps_lng: body.gps_lng === undefined || body.gps_lng === "" ? null : Number(body.gps_lng),
          alert_radius_m: body.alert_radius_m === undefined || body.alert_radius_m === "" ? 1000 : Number(body.alert_radius_m),
          is_primary: Boolean(body.is_primary),
          status: body.status || "active",
          address: body.address || null,
          accommodation_capacity: body.accommodation_capacity === undefined || body.accommodation_capacity === "" ? 0 : Number(body.accommodation_capacity),
          created_at: timestamp,
          updated_at: timestamp
        };
        await exec(
          `INSERT INTO amoeba_sites
            (site_id, amoeba_id, name, gps_lat, gps_lng, alert_radius_m, is_primary, status, address, accommodation_capacity, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            site.site_id,
            site.amoeba_id,
            site.name,
            site.gps_lat,
            site.gps_lng,
            site.alert_radius_m,
            site.is_primary,
            site.status,
            site.address,
            site.accommodation_capacity,
            site.created_at,
            site.updated_at
          ]
        );
        await exec(
          `INSERT INTO amoeba_site_links (amoeba_id, site_id, is_primary, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [site.amoeba_id, site.site_id, site.is_primary, site.created_at, site.updated_at]
        );
        site.amoeba_ids = [site.amoeba_id];
        await addHistory("amoeba_site", site.site_id, auth.actor_person_id, "created", site);
        return { status: 201, body: site };
      });
      return json(res, response.status, response.body);
    }

    if (id && action === "history" && req.method === "GET") {
      if (!(await one("SELECT site_id FROM amoeba_sites WHERE site_id = $1", [id]))) return error(res, 404, "not_found", "Site not found.");
      return json(res, 200, await historyPage("amoeba_site", id));
    }

    const site = id ? await one("SELECT * FROM amoeba_sites WHERE site_id = $1", [id]) : null;
    if (id && !site) return error(res, 404, "not_found", "Site not found.");

    if (id && !action && req.method === "GET") return json(res, 200, (await attachAmoebaIds([site]))[0]);

    if (id && !action && req.method === "PATCH") {
      const key = await assertIdempotency(req, res);
      if (!key) return;
      const cached = await idempotentResponse(key);
      if (cached) return json(res, cached.status, cached.body);
      const body = await readBody(req);
      const details = await validateSiteInput(body, true);
      if (details.length) return error(res, 400, "validation_failed", "Site update is invalid.", details);
      const nextAmoebaId = body.amoeba_id || site.amoeba_id;
      const nextName = body.name || site.name;
      if (await one("SELECT site_id FROM amoeba_sites WHERE amoeba_id = $1 AND lower(name) = lower($2) AND site_id <> $3", [nextAmoebaId, nextName, id])) {
        return error(res, 409, "duplicate_site", "A site with this name already exists for this amoeba.");
      }
      // One site per amoeba: a changed primary amoeba must not already be on another site.
      if (nextAmoebaId !== site.amoeba_id && await one("SELECT site_id FROM amoeba_site_links WHERE amoeba_id = $1 AND site_id <> $2", [nextAmoebaId, id])) {
        return error(res, 409, "amoeba_has_site", "That amoeba is already assigned to another site. An amoeba can belong to only one site.");
      }
      const response = await onceForIdempotency(key, async () => {
        const updated = {
          ...site,
          ...body,
          gps_lat: body.gps_lat === undefined || body.gps_lat === "" ? site.gps_lat : Number(body.gps_lat),
          gps_lng: body.gps_lng === undefined || body.gps_lng === "" ? site.gps_lng : Number(body.gps_lng),
          alert_radius_m: body.alert_radius_m === undefined || body.alert_radius_m === "" ? site.alert_radius_m : Number(body.alert_radius_m),
          is_primary: body.is_primary === undefined ? site.is_primary : Boolean(body.is_primary),
          address: body.address === undefined ? site.address : (body.address || null),
          accommodation_capacity: body.accommodation_capacity === undefined || body.accommodation_capacity === "" ? site.accommodation_capacity : Number(body.accommodation_capacity),
          updated_at: now()
        };
        await exec(
          `UPDATE amoeba_sites SET
            amoeba_id = $2,
            name = $3,
            gps_lat = $4,
            gps_lng = $5,
            alert_radius_m = $6,
            is_primary = $7,
            status = $8,
            address = $9,
            accommodation_capacity = $10,
            updated_at = $11
           WHERE site_id = $1`,
          [
            id,
            updated.amoeba_id,
            updated.name,
            updated.gps_lat,
            updated.gps_lng,
            updated.alert_radius_m,
            updated.is_primary,
            updated.status,
            updated.address,
            updated.accommodation_capacity,
            updated.updated_at
          ]
        );
        // Keep the primary link in step with a changed primary amoeba.
        if (updated.amoeba_id !== site.amoeba_id) {
          await exec(
            `UPDATE amoeba_site_links SET amoeba_id = $1, updated_at = $2 WHERE site_id = $3 AND is_primary = TRUE`,
            [updated.amoeba_id, updated.updated_at, id]
          );
        }
        await attachAmoebaIds([updated]);
        await addHistory("amoeba_site", id, auth.actor_person_id, "updated", body);
        return { status: 200, body: updated };
      });
      return json(res, response.status, response.body);
    }

    // Share a site with an additional amoeba (M:N): POST /sites/:id/amoebas {amoeba_id}
    if (id && action === "amoebas" && !parts[5] && req.method === "POST") {
      const key = await assertIdempotency(req, res);
      if (!key) return;
      const cached = await idempotentResponse(key);
      if (cached) return json(res, cached.status, cached.body);
      const body = await readBody(req);
      if (!body.amoeba_id) return error(res, 400, "validation_failed", "amoeba_id is required.", [{ field: "amoeba_id", reason: "required" }]);
      if (!(await one("SELECT amoeba_id FROM amoebas WHERE amoeba_id = $1", [body.amoeba_id]))) {
        return error(res, 400, "validation_failed", "Amoeba not found.", [{ field: "amoeba_id", reason: "not_found" }]);
      }
      // One site per amoeba: can't share with an amoeba already linked to another site.
      if (await one("SELECT site_id FROM amoeba_site_links WHERE amoeba_id = $1 AND site_id <> $2", [body.amoeba_id, id])) {
        return error(res, 409, "amoeba_has_site", "That amoeba is already assigned to another site. An amoeba can belong to only one site.");
      }
      const response = await onceForIdempotency(key, async () => {
        const timestamp = now();
        await exec(
          `INSERT INTO amoeba_site_links (amoeba_id, site_id, is_primary, created_at, updated_at)
           VALUES ($1, $2, FALSE, $3, $3)
           ON CONFLICT (amoeba_id, site_id) DO NOTHING`,
          [body.amoeba_id, id, timestamp]
        );
        await addHistory("amoeba_site", id, auth.actor_person_id, "amoeba_linked", { amoeba_id: body.amoeba_id });
        return { status: 200, body: (await attachAmoebaIds([{ ...site }]))[0] };
      });
      return json(res, response.status, response.body);
    }

    // Stop sharing a site with an amoeba: DELETE /sites/:id/amoebas/:amoeba_id
    if (id && action === "amoebas" && parts[5] && req.method === "DELETE") {
      const key = await assertIdempotency(req, res);
      if (!key) return;
      const cached = await idempotentResponse(key);
      if (cached) return json(res, cached.status, cached.body);
      const linkAmoebaId = parts[5];
      if (linkAmoebaId === site.amoeba_id) {
        return error(res, 409, "primary_link", "Can't unlink a site's primary amoeba.");
      }
      const response = await onceForIdempotency(key, async () => {
        await exec("DELETE FROM amoeba_site_links WHERE site_id = $1 AND amoeba_id = $2 AND is_primary = FALSE", [id, linkAmoebaId]);
        await addHistory("amoeba_site", id, auth.actor_person_id, "amoeba_unlinked", { amoeba_id: linkAmoebaId });
        return { status: 200, body: (await attachAmoebaIds([{ ...site }]))[0] };
      });
      return json(res, response.status, response.body);
    }

    return error(res, 404, "not_found", "Site route not found.");
  }

  if (!id && req.method === "GET") return json(res, 200, page(await many("SELECT * FROM amoebas ORDER BY created_at ASC")));

  if (!id && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = await validateAmoebaInput(body);
    if (details.length) return error(res, 400, "validation_failed", "Amoeba request is invalid.", details);
    if (await one("SELECT amoeba_id FROM amoebas WHERE lower(name) = lower($1)", [body.name])) {
      return error(res, 409, "duplicate_amoeba", "An amoeba with this name already exists.");
    }
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      const amoeba = {
        amoeba_id: prefixed("amoeba"),
        name: body.name,
        classification: body.classification,
        status: "active",
        parent_amoeba_id: body.parent_amoeba_id || null,
        supervisor_person_id: body.supervisor_person_id || null,
        created_at: timestamp,
        updated_at: timestamp
      };
      await exec(
        `INSERT INTO amoebas
          (amoeba_id, name, classification, status, parent_amoeba_id, supervisor_person_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          amoeba.amoeba_id,
          amoeba.name,
          amoeba.classification,
          amoeba.status,
          amoeba.parent_amoeba_id,
          amoeba.supervisor_person_id,
          amoeba.created_at,
          amoeba.updated_at
        ]
      );
      await addHistory("amoeba", amoeba.amoeba_id, auth.actor_person_id, "created", amoeba);
      return { status: 201, body: amoeba };
    });
    return json(res, response.status, response.body);
  }

  const amoeba = await one("SELECT * FROM amoebas WHERE amoeba_id = $1", [id]);
  if (!amoeba) return error(res, 404, "not_found", "Amoeba not found.");

  if (!action && req.method === "GET") return json(res, 200, amoeba);

  if (!action && req.method === "PATCH") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = await validateAmoebaInput(body, true);
    if (details.length) return error(res, 400, "validation_failed", "Amoeba update is invalid.", details);
    if (body.name && (await one("SELECT amoeba_id FROM amoebas WHERE lower(name) = lower($1) AND amoeba_id <> $2", [body.name, id]))) {
      return error(res, 409, "duplicate_amoeba", "An amoeba with this name already exists.");
    }
    const response = await onceForIdempotency(key, async () => {
      const updated = { ...amoeba, ...body, updated_at: now() };
      await exec(
        `UPDATE amoebas SET
          name = $2,
          classification = $3,
          status = $4,
          parent_amoeba_id = $5,
          supervisor_person_id = $6,
          updated_at = $7
         WHERE amoeba_id = $1`,
        [
          id,
          updated.name,
          updated.classification,
          updated.status,
          updated.parent_amoeba_id,
          updated.supervisor_person_id,
          updated.updated_at
        ]
      );
      await addHistory("amoeba", id, auth.actor_person_id, "updated", body);
      return { status: 200, body: updated };
    });
    return json(res, response.status, response.body);
  }

  if (action === "classify" && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = await validateAmoebaInput({ classification: body.classification }, true);
    if (!body.reason) details.push({ field: "reason", reason: "required" });
    if (details.length) return error(res, 400, "validation_failed", "Amoeba classification request is invalid.", details);
    const response = await onceForIdempotency(key, async () => {
      const updated = { ...amoeba, classification: body.classification, updated_at: now() };
      await exec("UPDATE amoebas SET classification = $2, updated_at = $3 WHERE amoeba_id = $1", [id, updated.classification, updated.updated_at]);
      await addHistory("amoeba", id, auth.actor_person_id, "classification_changed", { classification: body.classification, reason: body.reason });
      return { status: 200, body: updated };
    });
    return json(res, response.status, response.body);
  }

  if (action === "assign-supervisor" && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const details = await validateAmoebaInput({ supervisor_person_id: body.supervisor_person_id }, true);
    if (!body.supervisor_person_id) details.push({ field: "supervisor_person_id", reason: "required" });
    if (details.length) return error(res, 400, "validation_failed", "Supervisor assignment request is invalid.", details);
    const response = await onceForIdempotency(key, async () => {
      const updated = { ...amoeba, supervisor_person_id: body.supervisor_person_id, updated_at: now() };
      await exec("UPDATE amoebas SET supervisor_person_id = $2, updated_at = $3 WHERE amoeba_id = $1", [id, updated.supervisor_person_id, updated.updated_at]);
      await addHistory("amoeba", id, auth.actor_person_id, "supervisor_assigned", { supervisor_person_id: body.supervisor_person_id });
      return { status: 200, body: updated };
    });
    return json(res, response.status, response.body);
  }

  // Move an amoeba to a different site: POST /amoebas/:id/move-site {site_id}.
  // An amoeba is based at exactly one site, so this repoints its based-at link.
  // No "primary amoeba" concept: the move is unrestricted, and a site left with
  // no amoebas is simply unoccupied.
  if (action === "move-site" && req.method === "POST") {
    const key = await assertIdempotency(req, res);
    if (!key) return;
    const cached = await idempotentResponse(key);
    if (cached) return json(res, cached.status, cached.body);
    const body = await readBody(req);
    const siteId = body.site_id;
    if (!siteId) return error(res, 400, "validation_failed", "site_id is required.", [{ field: "site_id", reason: "required" }]);
    const site = await one("SELECT * FROM amoeba_sites WHERE site_id = $1", [siteId]);
    if (!site) return error(res, 400, "validation_failed", "Target site not found.", [{ field: "site_id", reason: "not_found" }]);
    if (String(site.status || "active") !== "active") return error(res, 409, "site_inactive", "That site is not active.");
    const response = await onceForIdempotency(key, async () => {
      const timestamp = now();
      const priorLinks = await many("SELECT site_id FROM amoeba_site_links WHERE amoeba_id = $1", [id]);
      // Rebase: drop the amoeba's current based-at link(s) and add the target.
      await exec("DELETE FROM amoeba_site_links WHERE amoeba_id = $1", [id]);
      await exec(
        `INSERT INTO amoeba_site_links (amoeba_id, site_id, is_primary, created_at, updated_at)
         VALUES ($1, $2, FALSE, $3, $3) ON CONFLICT (amoeba_id, site_id) DO NOTHING`,
        [id, siteId, timestamp]
      );
      // If this amoeba was a vacated site's stored creator and nobody else is
      // based there now, clear the stale marker so the site reads as unoccupied.
      for (const link of priorLinks) {
        if (link.site_id === siteId) continue;
        const remaining = await one("SELECT amoeba_id FROM amoeba_site_links WHERE site_id = $1 LIMIT 1", [link.site_id]);
        await exec(
          "UPDATE amoeba_sites SET amoeba_id = $2, updated_at = $3 WHERE site_id = $1 AND amoeba_id = $4",
          [link.site_id, remaining ? remaining.amoeba_id : null, timestamp, id]
        );
      }
      await addHistory("amoeba", id, auth.actor_person_id, "site_moved", { from: priorLinks.map((l) => l.site_id), to: siteId });
      await addHistory("amoeba_site", siteId, auth.actor_person_id, "amoeba_based", { amoeba_id: id });
      return { status: 200, body: { ...amoeba, site_id: siteId } };
    });
    return json(res, response.status, response.body);
  }

  if (action === "history" && req.method === "GET") return json(res, 200, await historyPage("amoeba", id));

  return error(res, 404, "not_found", "Amoeba route not found.");
}

await initDb();

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return json(res, 204, {});
  try {
    const parts = pathParts(req);
    if (parts.length === 0) {
      return json(res, 200, {
        name: "Fleximotion Identity/Amoeba Foundation API",
        status: "ok",
        version: "v1",
        database: "PGlite/PostgreSQL",
        auth: { type: "Bearer", development_token: serviceToken },
        links: {
          health: "/health",
          people: "/identity/v1/people",
          users: "/identity/v1/users",
          service_accounts: "/identity/v1/service-accounts",
          amoebas: "/amoeba/v1/amoebas",
          sites: "/amoeba/v1/sites",
          admin_console: "http://127.0.0.1:4173/apps/hr-admin-console/",
          developer_portal: "http://127.0.0.1:4173/apps/developer-portal/"
        },
        examples: [
          {
            label: "List amoebas",
            method: "GET",
            path: "/amoeba/v1/amoebas",
            curl: `curl -H 'Authorization: Bearer ${serviceToken}' http://127.0.0.1:${port}/amoeba/v1/amoebas`
          },
          {
            label: "List people",
            method: "GET",
            path: "/identity/v1/people",
            curl: `curl -H 'Authorization: Bearer ${serviceToken}' http://127.0.0.1:${port}/identity/v1/people`
          }
        ]
      });
    }
    if (parts[0] === "health") return json(res, 200, { status: "ok", service: "api-foundation", database: "PGlite/PostgreSQL" });
    if (parts[0] === "identity") return handleIdentity(req, res, parts);
    if (parts[0] === "amoeba") return handleAmoeba(req, res, parts);
    return error(res, 404, "not_found", "Route not found.");
  } catch (err) {
    return error(res, 500, "internal_error", err.message);
  }
});

server.listen(port, host, () => {
  console.log(`Foundation API: http://${host}:${port}`);
});
