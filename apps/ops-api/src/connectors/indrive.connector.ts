import crypto from "node:crypto";
import fs from "node:fs";
import { integrationVar } from "../integration-env.js";

// inDrive has no API yet, so we read the fleet workbook inDrive shares with us
// (a Google Sheet, BigQuery-backed). The live data lives in CONNECTED tabs
// (`orders_list`, `extract`) — but the Sheets *values* API cannot read a Connected
// Sheet's cells (it returns HTTP 400), so we read inDrive's cell-EXTRACTED copies,
// which they refresh nightly: `order_list_extract` (one row per completed order,
// stable order_uuid + exact timestamp — our spine) and `report trial` (weekly
// per-driver money). We read cells BY HEADER NAME via the Sheets API, never by
// column position, because the columns drift and some tabs are hand-maintained.
// Tab names are overridable via INDRIVE_LAGOS_{ORDERS,ROSTER,WEEKLY}_TAB.
//
// Access is a dedicated Google service account (read-only), its email shared as a
// Viewer on the sheet. Fully env-gated: off unless the SA credentials (or a test
// fixture) are configured, so an unconfigured server never calls Google.
//
// Per-ride MONEY arrives as the `gmv_clean_local` column on order_list_extract
// (added by inDrive Nov 2026) — per-order GROSS price in NGN. Net take-home is
// gmv*(1-commission). We read it by header and stay null-safe: if a row or tab
// lacks it, that order's gmv is null and the rollup skips it (no zero-earnings day).

export type IndriveConfig = {
  sheetId: string;
  saEmail?: string;
  privateKey?: string;
  ordersTab: string;
  rosterTab: string;
  weeklyTab: string;
  fixtureFile?: string;
};

export type IndriveOrderRow = {
  order_uuid: string;
  driver_id: string;
  driver_name: string | null;
  driver_phone: string | null;
  nin: string | null;
  vehicle_plate: string | null;
  order_timestamp: string | null; // ISO
  order_date: string | null;      // YYYY-MM-DD (Lagos-local, as the sheet carries it)
  distance_km: number | null;
  gmv_ngn: number | null;         // per-order gross price — null until inDrive exposes it
  from_address: string | null;
  to_address: string | null;
  week_start: string | null;
  week_end: string | null;
  raw: Record<string, unknown>;
};

export type IndriveSheet = {
  orders: IndriveOrderRow[];
  roster: Record<string, unknown>[];
  weekly: Record<string, unknown>[];
};

export type IndriveHealth = { status: "ok" | "degraded" | "down" | "not_configured"; detail: string; latency_ms?: number };

export function indriveConfigFromEnv(env = process.env): IndriveConfig | null {
  const v = (name: string) => integrationVar(env, name);
  const sheetId = v("INDRIVE_LAGOS_SHEET_ID");
  const fixtureFile = v("INDRIVE_LAGOS_FIXTURE_FILE");
  const saEmail = v("INDRIVE_LAGOS_SA_EMAIL");
  const keyInline = v("INDRIVE_LAGOS_SA_PRIVATE_KEY");
  const keyFile = v("INDRIVE_LAGOS_SA_KEY_FILE");
  // A fixture alone is enough (test mode). Otherwise we need the sheet id + SA creds.
  if (!fixtureFile && !(sheetId && saEmail && (keyInline || keyFile))) return null;

  let privateKey = keyInline ? keyInline.replace(/\\n/g, "\n") : undefined;
  if (!privateKey && keyFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(keyFile, "utf8"));
      privateKey = String(parsed.private_key || "");
    } catch { /* leave undefined — health check reports it */ }
  }
  return {
    sheetId: sheetId || "",
    saEmail: saEmail || undefined,
    privateKey,
    // Cell-extracted tabs (the Sheets values API cannot read the connected
    // orders_list/extract tabs directly — they 400). Overridable per deployment.
    ordersTab: v("INDRIVE_LAGOS_ORDERS_TAB") || "order_list_extract",
    rosterTab: v("INDRIVE_LAGOS_ROSTER_TAB") || "Source",
    weeklyTab: v("INDRIVE_LAGOS_WEEKLY_TAB") || "report trial",
    fixtureFile: fixtureFile || undefined
  };
}

/* ---------- pure parsing helpers (unit-testable, no I/O) ---------- */

export function normalizeHeader(header: unknown): string {
  return String(header ?? "").trim().toLowerCase().replace(/[\s.]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
}

export function rowsToObjects(values: unknown[][]): Record<string, unknown>[] {
  if (!values || !values.length) return [];
  const headers = values[0].map(normalizeHeader);
  const out: Record<string, unknown>[] = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i] || [];
    if (!row.some((cell) => String(cell ?? "").trim() !== "")) continue; // skip blank rows
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => { if (h) obj[h] = row[idx] ?? null; });
    out.push(obj);
  }
  return out;
}

// Numbers may arrive with thousands separators, a trailing %, or currency noise.
export function parseNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const cleaned = String(value).replace(/[,\s%₦]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// inDrive stamps orders as "DD.MM.YYYY HH:MM:SS" (Lagos-local). We keep the local
// calendar date (that is the day the ride belongs to) and an ISO timestamp.
export function parseIndriveTimestamp(value: unknown): { iso: string | null; date: string | null } {
  const raw = String(value ?? "").trim();
  const m = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) {
    // Fall back to anything Date can parse (e.g. an already-ISO value).
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return { iso: d.toISOString(), date: d.toISOString().slice(0, 10) };
    return { iso: null, date: null };
  }
  const [, dd, mm, yyyy, hh = "0", min = "0", ss = "0"] = m;
  const date = `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  const iso = `${date}T${hh.padStart(2, "0")}:${min.padStart(2, "0")}:${ss.padStart(2, "0")}+01:00`;
  return { iso, date };
}

function firstPresent(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== "") return obj[k];
  return null;
}

export function parseOrderRow(obj: Record<string, unknown>): IndriveOrderRow | null {
  const orderUuid = String(firstPresent(obj, ["order_uuid", "order_id"]) ?? "").trim();
  const driverId = String(firstPresent(obj, ["driver_id", "done_driver_id", "user_id"]) ?? "").trim();
  if (!orderUuid || !driverId) return null; // without a stable id we can't ingest idempotently
  const ts = parseIndriveTimestamp(firstPresent(obj, ["order_timestamp", "order_time", "timestamp"]));
  const str = (v: unknown) => { const s = String(v ?? "").trim(); return s === "" ? null : s; };
  return {
    order_uuid: orderUuid,
    driver_id: driverId,
    driver_name: str(firstPresent(obj, ["name", "driver_name"])),
    driver_phone: str(firstPresent(obj, ["phone", "driver_phone"])),
    nin: str(firstPresent(obj, ["nin"])),
    vehicle_plate: str(firstPresent(obj, ["license_plate", "vehicle_plate", "plate"])),
    order_timestamp: ts.iso,
    order_date: ts.date,
    distance_km: parseNumber(firstPresent(obj, ["distance_km"])),
    // Per-order gross price. The order_list_extract tab currently carries this as
    // `gmv_local` (was `gmv_clean_local`); the other aliases are accepted defensively
    // in case the column is renamed again. Missing this column silently zeroes inDrive
    // earnings, so keep the live header first in the list.
    gmv_ngn: parseNumber(firstPresent(obj, ["gmv_local", "gmv", "gmv_clean_local", "gmv_ngn", "order_price", "price", "income_courier_order"])),
    from_address: str(firstPresent(obj, ["from_address"])),
    to_address: str(firstPresent(obj, ["to_address"])),
    week_start: str(firstPresent(obj, ["week_start"])),
    week_end: str(firstPresent(obj, ["week_end"])),
    raw: obj
  };
}

export function parseSheet(tabs: { orders: unknown[][]; roster: unknown[][]; weekly: unknown[][] }): IndriveSheet {
  return {
    orders: rowsToObjects(tabs.orders).map(parseOrderRow).filter((r): r is IndriveOrderRow => !!r),
    roster: rowsToObjects(tabs.roster),
    weekly: rowsToObjects(tabs.weekly)
  };
}

/* ---------- Google access (service-account JWT, no extra deps) ---------- */

async function accessToken(saEmail: string, privateKey: string): Promise<string> {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "RS256", typ: "JWT" });
  const claims = b64({
    iss: saEmail,
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  });
  const signingInput = `${header}.${claims}`;
  const signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(privateKey).toString("base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${signingInput}.${signature}` })
  });
  if (!res.ok) throw new Error(`inDrive service-account token failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).access_token as string;
}

async function getTab(sheetId: string, tab: string, token: string): Promise<unknown[][]> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(tab)}`
    + `?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 400) return []; // tab absent (e.g. no weekly tab configured) — not fatal
  if (!res.ok) throw new Error(`inDrive Sheets read of "${tab}" failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).values || [];
}

export async function fetchIndriveSheet(config: IndriveConfig): Promise<IndriveSheet> {
  if (config.fixtureFile) {
    const parsed = JSON.parse(fs.readFileSync(config.fixtureFile, "utf8"));
    // Fixture may be already-parsed ({orders,roster,weekly} of objects) or raw grids.
    if (Array.isArray(parsed.orders) && parsed.orders.length && !Array.isArray(parsed.orders[0])) {
      return {
        orders: (parsed.orders as Record<string, unknown>[]).map(parseOrderRow).filter((r): r is IndriveOrderRow => !!r),
        roster: parsed.roster || [],
        weekly: parsed.weekly || []
      };
    }
    return parseSheet({ orders: parsed.orders || [], roster: parsed.roster || [], weekly: parsed.weekly || [] });
  }
  if (!config.saEmail || !config.privateKey) throw new Error("inDrive service-account credentials are not configured.");
  const token = await accessToken(config.saEmail, config.privateKey);
  const [orders, roster, weekly] = await Promise.all([
    getTab(config.sheetId, config.ordersTab, token),
    getTab(config.sheetId, config.rosterTab, token),
    getTab(config.sheetId, config.weeklyTab, token)
  ]);
  return parseSheet({ orders, roster, weekly });
}

export async function indriveHealth(config: IndriveConfig | null): Promise<IndriveHealth> {
  if (!config) return { status: "not_configured", detail: "inDrive sheet credentials not set." };
  const started = Date.now();
  if (config.fixtureFile) return { status: "ok", detail: "Fixture connector (test mode).", latency_ms: 0 };
  if (!config.saEmail || !config.privateKey) return { status: "degraded", detail: "Service-account key missing or unreadable." };
  try {
    await accessToken(config.saEmail, config.privateKey);
    return { status: "ok", detail: "Service-account token acquired; sheet pull is armed.", latency_ms: Date.now() - started };
  } catch (error: any) {
    return { status: "down", detail: String(error?.message).slice(0, 160), latency_ms: Date.now() - started };
  }
}
