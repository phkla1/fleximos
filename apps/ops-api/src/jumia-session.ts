// Jumia portal session (storageState) read/write + JWT expiry decoding.
//
// The Jumia partner portal signs in through Google OAuth, which can only be done
// by a person — never automated. The authenticated session is a short-lived JWT
// (~10h, no refresh) held in the SPA's localStorage, plus a few .jumia.com
// cookies the data API also needs. We persist those as a Playwright storageState
// file off-repo on the box (JUMIA_SESSION_FILE). When it expires, someone with
// the Jumia login must re-capture it. This module lets the ops-admin console do
// that as a single paste (see the console's refresh panel) instead of needing
// SSH: a person signs in, runs one console snippet that copies cookies +
// localStorage, and pastes the blob — we assemble the storageState and write it.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { integrationVar } from "./integration-env.js";

export type JumiaSessionStatus = {
  present: boolean; // a session file exists at the configured path
  jwt_present: boolean; // a jwtToken was found inside it
  valid_until: string | null; // ISO expiry of the JWT
  expired: boolean;
  minutes_left: number | null; // negative once expired; null if unknown
};

// The portal origin whose localStorage/cookies we persist.
const PORTAL_ORIGIN = "https://partners.jumia.com";
const COOKIE_DOMAIN = ".jumia.com";

export function resolveJumiaSessionPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return integrationVar(env, "JUMIA_SESSION_FILE");
}

// Decode a JWT's `exp` (seconds) → epoch ms, without verifying the signature
// (we only read it for display/alerting; the portal enforces it).
export function decodeJwtExpMs(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const exp = JSON.parse(json)?.exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

function jwtFromStorageState(state: any): string | null {
  const origins = Array.isArray(state?.origins) ? state.origins : [];
  for (const o of origins) {
    for (const kv of o?.localStorage || []) {
      if (kv?.name === "jwtToken" && kv?.value) return String(kv.value);
    }
  }
  return null;
}

export function sessionStatusFromFile(path: string | undefined, now = Date.now()): JumiaSessionStatus {
  const empty: JumiaSessionStatus = { present: false, jwt_present: false, valid_until: null, expired: true, minutes_left: null };
  if (!path || !existsSync(path)) return empty;
  let state: any;
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { ...empty, present: true };
  }
  const jwt = jwtFromStorageState(state);
  if (!jwt) return { present: true, jwt_present: false, valid_until: null, expired: true, minutes_left: null };
  const expMs = decodeJwtExpMs(jwt);
  if (expMs == null) return { present: true, jwt_present: true, valid_until: null, expired: false, minutes_left: null };
  return {
    present: true,
    jwt_present: true,
    valid_until: new Date(expMs).toISOString(),
    expired: expMs <= now,
    minutes_left: Math.round((expMs - now) / 60000)
  };
}

// Assemble a Playwright storageState from a pasted capture blob. The console
// snippet produces { cookies: "<document.cookie>", localStorage: { ... } }, but
// we also accept an already-assembled storageState (cookies as an array) so a
// raw export still works.
export function assembleStorageState(capture: any): any {
  if (capture && Array.isArray(capture.cookies) && Array.isArray(capture.origins)) {
    return { cookies: capture.cookies, origins: capture.origins }; // already a storageState
  }
  // cookies: "a=b; c=d" → Playwright cookie records (all .jumia.com, non-httpOnly).
  const cookieStr = typeof capture?.cookies === "string" ? capture.cookies : "";
  const cookies = cookieStr
    .split(";")
    .map((p: string) => p.trim())
    .filter(Boolean)
    .map((pair: string) => {
      const eq = pair.indexOf("=");
      const name = eq === -1 ? pair : pair.slice(0, eq);
      const value = eq === -1 ? "" : pair.slice(eq + 1);
      return { name: name.trim(), value, domain: COOKIE_DOMAIN, path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" };
    });
  // localStorage: object | array of {name,value} → origins
  const lsRaw = capture?.localStorage ?? capture?.localstorage ?? {};
  let ls: { name: string; value: string }[];
  if (Array.isArray(lsRaw)) {
    ls = lsRaw.filter((x: any) => x?.name).map((x: any) => ({ name: String(x.name), value: String(x.value ?? "") }));
  } else {
    ls = Object.entries(lsRaw).map(([name, value]) => ({ name, value: typeof value === "string" ? value : JSON.stringify(value) }));
  }
  return { cookies, origins: [{ origin: PORTAL_ORIGIN, localStorage: ls }] };
}

export type JumiaWriteResult = { ok: true; status: JumiaSessionStatus } | { ok: false; error: string };

export function writeJumiaSession(path: string | undefined, capture: any): JumiaWriteResult {
  if (!path) return { ok: false, error: "No JUMIA_SESSION_FILE configured on this environment." };
  let state: any;
  try {
    state = assembleStorageState(capture);
  } catch (e: any) {
    return { ok: false, error: `Could not read the pasted session: ${String(e?.message).slice(0, 160)}` };
  }
  const jwt = jwtFromStorageState(state);
  if (!jwt) return { ok: false, error: "No jwtToken found in the pasted session — make sure you ran the snippet while signed in to the Jumia portal." };
  const expMs = decodeJwtExpMs(jwt);
  if (expMs != null && expMs <= Date.now()) {
    return { ok: false, error: "That session's token is already expired — sign in to the Jumia portal again and re-copy before pasting." };
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state), { mode: 0o600 });
  } catch (e: any) {
    return { ok: false, error: `Could not save the session file: ${String(e?.message).slice(0, 160)}` };
  }
  return { ok: true, status: sessionStatusFromFile(path) };
}
