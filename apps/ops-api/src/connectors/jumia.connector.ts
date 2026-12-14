import { integrationVar } from "../integration-env.js";
import { sessionStatusFromFile } from "../jumia-session.js";

// Jumia Logistics Partners has no usable API (the portal's Export is broken), so
// the connector drives their portal headlessly: it reuses a PERSISTED login
// session (Google OAuth is completed once by a person, its storageState saved on
// the box) and reads three date-filterable surfaces for a target Event Date —
// Package Details (who/when), Transaction Details (money), Drivers (roster) — then
// joins them on RELATED ENTITY (internally `stopId`) to produce per-rider/day gross.
//
// Fully env-gated: off unless a session file (or a test fixture) is configured, so
// an unconfigured server never launches a browser. Playwright is imported lazily.
//
// The parse/join/aggregate below is PURE and unit-tested against real captured data
// (see scratchpad/jumia_parse_test.ts). The Playwright scrape (pullDay/pullRoster)
// is written against the DOM observed by hand and is marked LIVE-VALIDATION-REQUIRED:
// it needs one assisted-session run to confirm selectors, pagination and the exact
// XHR endpoints before it is armed — signing in is done by a person, never blind.

export type JumiaConfig = {
  baseUrl: string;
  sessionFile?: string;   // Playwright storageState JSON (persisted login)
  windowDays: number;
  fixtureFile?: string;   // test mode: a JSON JumiaDay, no browser
};

// One Package Details row (a parcel). RELATED ENTITY == stopId is the join key.
export type JumiaPackageRow = {
  tracking_number: string;
  stop_id: string;              // RELATED ENTITY
  service_code: string | null;
  payment_method: string | null;
  size: string | null;
  zone: string | null;
  event_date: string | null;    // YYYY-MM-DD
  node_name: string | null;
  rider_name: string | null;
  rider_name_norm: string | null;
  raw: Record<string, unknown>;
};

// One Transaction Details row (a fee line). Keyed to a stop_id (RELATED ENTITY).
export type JumiaTransactionRow = {
  transaction_number: string;
  invoice_number: string | null;
  stop_id: string;              // RELATED ENTITY
  transaction_type: string | null;
  type_norm: string | null;     // lowercased/trimmed, for matching
  type_level: string | null;
  transaction_date: string | null; // YYYY-MM-DD
  total_amount_ngn: number | null;
  notes: string | null;
  raw: Record<string, unknown>;
};

// One Drivers-roster row (our registered Jumia drivers). The mapping bridge.
export type JumiaDriverRow = {
  jumia_driver_id: string | null; // document id (or portal driver id if exposed)
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  full_name_norm: string | null;
  phone: string | null;
  phone_key: string | null;       // last-10 digits — our cross-platform match key
  email: string | null;
  document_id: string | null;
  status: string | null;
  active: boolean | null;
  raw: Record<string, unknown>;
};

export type JumiaDay = {
  event_date: string;             // the day pulled (YYYY-MM-DD)
  packages: JumiaPackageRow[];
  transactions: JumiaTransactionRow[];
  drivers: JumiaDriverRow[];
};

export type JumiaHealth = { status: "ok" | "degraded" | "down" | "not_configured"; detail: string; latency_ms?: number; alert?: boolean };

// The transaction types that are rider EARNINGS (owner-confirmed 11 Dec 2026).
// Compared normalised (lowercased, collapsed whitespace). Override via env if Jumia
// renames them; anything else is surfaced in `unknownTxnTypes` for review, never
// silently counted or silently dropped.
const DEFAULT_EARNING_TYPES = [
  "Delivery Agent - FWD - Customer Door Delivery Fee",
  "Last Mile - Exceptional Surcharge Fee"
];

export function jumiaConfigFromEnv(env = process.env): JumiaConfig | null {
  const v = (name: string) => integrationVar(env, name);
  const fixtureFile = v("JUMIA_FIXTURE_FILE");
  const sessionFile = v("JUMIA_SESSION_FILE");
  // A fixture alone is enough (test mode). Otherwise we need a persisted session.
  if (!fixtureFile && !sessionFile) return null;
  return {
    baseUrl: (v("JUMIA_BASE_URL") || "https://partners.jumia.com").replace(/\/$/, ""),
    sessionFile: sessionFile || undefined,
    windowDays: Math.max(1, Number(v("JUMIA_WINDOW_DAYS") || 2)),
    fixtureFile: fixtureFile || undefined
  };
}

export function earningTypesFromEnv(env = process.env): Set<string> {
  const raw = integrationVar(env, "JUMIA_EARNING_TYPES");
  const list = raw ? raw.split(",") : DEFAULT_EARNING_TYPES;
  return new Set(list.map(normType).filter(Boolean) as string[]);
}

// ---- pure helpers (unit-tested) ---------------------------------------------

export function normType(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function normName(value: unknown): string {
  // Order-insensitive token key — Jumia names come in a different order/spelling
  // from ours, so this is only ever a WEAK confirm, never the primary match.
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}

export function phoneKey(value: unknown): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

export function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

// "10 Dec 2026" -> "2026-12-10". Returns null if unrecognised (never guesses).
const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12"
};
export function parseEventDate(value: unknown): string | null {
  const s = String(value ?? "").trim();
  const m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/);
  if (m) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo) return `${m[3]}-${mo}-${m[1].padStart(2, "0")}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // already ISO
  return null;
}

// Map raw scraped column objects -> typed rows. Keys match the portal column
// headers (lower_snake); the scraper produces these.
// The live portal returns camelCase with some nested {name} objects; older
// fixtures use flat snake_case. Read the live shape first, fall back to fixtures.
function nameOf(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "object") { const n = (v as any).name; return n != null ? String(n).trim() : null; }
  const s = String(v).trim();
  return s === "" || s === "-" ? null : s;
}
export function toPackageRow(o: Record<string, unknown>): JumiaPackageRow {
  const rider = nameOf(o.driver) ?? (o.rider_name != null ? String(o.rider_name).trim() : null);
  return {
    tracking_number: String(o.trackingNumber ?? o.tracking_number ?? "").trim(),
    stop_id: String(o.stopId ?? o.related_entity ?? o.stop_id ?? "").trim(),
    service_code: o.serviceCode != null ? String(o.serviceCode).trim() : (o.service_code != null ? String(o.service_code).trim() : null),
    payment_method: nameOf(o.paymentMethod) ?? (o.payment_method != null ? String(o.payment_method).trim() : null),
    size: o.size != null ? String(o.size).trim() : null,
    zone: o.zone != null ? String(o.zone).trim() : null,
    event_date: parseEventDate(o.eventDate ?? o.event_date),
    node_name: nameOf(o.node) ?? (o.node_name != null ? String(o.node_name).trim() : null),
    rider_name: rider,
    rider_name_norm: rider ? normName(rider) : null,
    raw: o
  };
}

export function toTransactionRow(o: Record<string, unknown>): JumiaTransactionRow {
  const type = o.type != null ? String(o.type).trim() : (o.transaction_type != null ? String(o.transaction_type).trim() : null);
  return {
    transaction_number: String(o.number ?? o.transaction_number ?? "").trim(),
    invoice_number: o.invoiceNumber != null ? String(o.invoiceNumber).trim() : (o.invoice_number != null ? String(o.invoice_number).trim() : null),
    stop_id: String(o.stopId ?? o.related_entity ?? o.stop_id ?? "").trim(),
    transaction_type: type,
    type_norm: type ? normType(type) : null,
    type_level: o.typeLevel != null ? String(o.typeLevel).trim() : (o.type_level != null ? String(o.type_level).trim() : null),
    transaction_date: parseEventDate(o.createdAt ?? o.transaction_date),
    total_amount_ngn: parseAmount(o.amount ?? o.total_amount),
    notes: o.notes != null && String(o.notes).trim() !== "-" ? String(o.notes).trim() : null,
    raw: o
  };
}

export function toDriverRow(o: Record<string, unknown>): JumiaDriverRow {
  const first = o.first_name != null ? String(o.first_name).trim() : "";
  const last = o.last_name != null ? String(o.last_name).trim() : "";
  const full = `${first} ${last}`.trim() || null;
  const doc = o.document_id != null ? String(o.document_id).trim() : null;
  const activeRaw = o.active;
  return {
    jumia_driver_id: doc, // DOCUMENT ID is the stable id until a portal driver id is confirmed
    first_name: first || null,
    last_name: last || null,
    full_name: full,
    full_name_norm: full ? normName(full) : null,
    phone: o.phone != null ? String(o.phone).trim() : null,
    phone_key: phoneKey(o.phone),
    email: o.email != null ? String(o.email).trim().toLowerCase() : null,
    document_id: doc,
    status: o.status != null ? String(o.status).trim() : null,
    active: typeof activeRaw === "boolean" ? activeRaw : (activeRaw != null ? /active|true|1/i.test(String(activeRaw)) : null),
    raw: o
  };
}

// ---- the join + aggregation (the heart of the integration) ------------------

export type RiderDayGross = {
  rider_name: string;
  rider_name_norm: string;
  event_date: string;
  gross_ngn: number;
  entity_count: number;
  stop_ids: string[];
};

export type JumiaAggregate = {
  perRiderDay: RiderDayGross[];
  // Guard (owner-requested): entities that resolve to >1 distinct rider. Held OUT
  // of the rollup, surfaced for an alert, never silently split.
  multiRiderEntities: { stop_id: string; riders: string[]; gross_ngn: number }[];
  // Transactions whose type is neither a known earning type nor an ignorable one —
  // surfaced so a new/renamed Jumia fee type never slips by uncounted or miscounted.
  unknownTxnTypes: { type: string; count: number; amount_ngn: number }[];
  // Fee entities with no matching package (so no rider) — can't attribute; flagged.
  orphanEntities: string[];
  totals: { entities: number; packages: number; transactions: number; gross_ngn: number };
};

// Aggregate a day's scraped rows into per-rider/day gross.
// Rule: one RELATED ENTITY = one rider (verified). Sum EARNING transactions PER
// ENTITY (unique by transaction_number), attribute to that entity's single rider,
// then sum per rider/day. Never a packages×transactions cartesian.
export function aggregateJumia(day: JumiaDay, earningTypes: Set<string> = earningTypesFromEnv()): JumiaAggregate {
  // entity -> distinct riders (display kept) and the entity's event date
  const entityRiders = new Map<string, Map<string, string>>(); // stop_id -> riderNorm -> display
  const entityDate = new Map<string, string>();
  for (const p of day.packages) {
    if (!p.stop_id) continue;
    if (!entityRiders.has(p.stop_id)) entityRiders.set(p.stop_id, new Map());
    if (p.rider_name && p.rider_name_norm) entityRiders.get(p.stop_id)!.set(p.rider_name_norm, p.rider_name);
    if (p.event_date && !entityDate.has(p.stop_id)) entityDate.set(p.stop_id, p.event_date);
  }

  // entity -> gross (sum of EARNING transactions, unique by transaction_number)
  const entityGross = new Map<string, number>();
  const seenTxn = new Set<string>();
  const unknown = new Map<string, { count: number; amount: number }>();
  for (const t of day.transactions) {
    if (!t.stop_id || !t.transaction_number) continue;
    if (seenTxn.has(t.transaction_number)) continue; // idempotent per transaction number
    seenTxn.add(t.transaction_number);
    const amount = t.total_amount_ngn ?? 0;
    if (t.type_norm && earningTypes.has(t.type_norm)) {
      entityGross.set(t.stop_id, (entityGross.get(t.stop_id) || 0) + amount);
    } else {
      const key = t.transaction_type || "(blank)";
      const u = unknown.get(key) || { count: 0, amount: 0 };
      u.count += 1; u.amount += amount;
      unknown.set(key, u);
    }
  }

  const perRiderKey = new Map<string, RiderDayGross>(); // riderNorm|date -> agg
  const multiRider: JumiaAggregate["multiRiderEntities"] = [];
  const orphans: string[] = [];
  const allEntities = new Set<string>([...entityRiders.keys(), ...entityGross.keys()]);
  let grossTotal = 0;

  for (const stopId of allEntities) {
    const riders = entityRiders.get(stopId);
    const gross = entityGross.get(stopId) || 0;
    grossTotal += gross;
    if (!riders || riders.size === 0) { orphans.push(stopId); continue; } // fee but no package
    if (riders.size > 1) {
      multiRider.push({ stop_id: stopId, riders: [...riders.values()], gross_ngn: gross });
      continue; // GUARD: never silently misattribute
    }
    const [[riderNorm, riderDisplay]] = [...riders.entries()];
    const date = entityDate.get(stopId);
    if (!date) { orphans.push(stopId); continue; } // can't place it in a day
    const key = `${riderNorm}|${date}`;
    const row = perRiderKey.get(key) || { rider_name: riderDisplay, rider_name_norm: riderNorm, event_date: date, gross_ngn: 0, entity_count: 0, stop_ids: [] };
    row.gross_ngn += gross;
    row.entity_count += 1;
    row.stop_ids.push(stopId);
    perRiderKey.set(key, row);
  }

  return {
    perRiderDay: [...perRiderKey.values()].sort((a, b) => b.gross_ngn - a.gross_ngn),
    multiRiderEntities: multiRider,
    unknownTxnTypes: [...unknown.entries()].map(([type, u]) => ({ type, count: u.count, amount_ngn: u.amount })).sort((a, b) => b.amount_ngn - a.amount_ngn),
    orphanEntities: orphans,
    totals: { entities: allEntities.size, packages: day.packages.length, transactions: day.transactions.length, gross_ngn: grossTotal }
  };
}

// ---- connector (scrape) -----------------------------------------------------

export class JumiaConnector {
  readonly provider = "jumia";
  readonly label = "Jumia Logistics Partners portal";
  readonly earningTypes: Set<string>;

  constructor(private readonly config: JumiaConfig, env = process.env) {
    this.earningTypes = earningTypesFromEnv(env);
  }

  async healthCheck(): Promise<JumiaHealth> {
    if (this.config.fixtureFile) return { status: "ok", detail: "Fixture mode." };
    const started = Date.now();
    try {
      const res = await fetch(this.config.baseUrl, { signal: AbortSignal.timeout(4000) });
      const latency = Date.now() - started;
      if (!res.ok) return { status: "degraded", detail: `Portal returned HTTP ${res.status}.`, latency_ms: latency };
      if (!this.config.sessionFile) return { status: "degraded", detail: "Portal reachable but no login session configured.", latency_ms: latency };
      const s = sessionStatusFromFile(this.config.sessionFile);
      if (!s.present) return { status: "degraded", detail: "Session file missing — capture a login to resume.", latency_ms: latency, alert: true };
      if (!s.jwt_present) return { status: "degraded", detail: "Session file has no token — re-capture a login.", latency_ms: latency, alert: true };
      if (s.expired) return { status: "down", detail: "Login session EXPIRED — re-capture to resume Jumia revenue.", latency_ms: latency };
      if (s.minutes_left != null && s.minutes_left < 90) return { status: "degraded", detail: `Login session expires in ${s.minutes_left} min — re-capture soon.`, latency_ms: latency, alert: true };
      const until = s.valid_until ? ` (valid until ${s.valid_until.slice(11, 16)} UTC ${s.valid_until.slice(0, 10)})` : "";
      return { status: "ok", detail: `Portal reachable; session valid${until}.`, latency_ms: latency };
    } catch (error: any) {
      return { status: "down", detail: `Portal unreachable: ${String(error?.message).slice(0, 120)}`, latency_ms: Date.now() - started };
    }
  }

  // Pull one day. In fixture mode, read the JSON fixture (used by tests + a dry run).
  async pullDay(eventDate: string): Promise<JumiaDay> {
    if (this.config.fixtureFile) {
      const fs = await import("node:fs");
      const parsed = JSON.parse(fs.readFileSync(this.config.fixtureFile, "utf8"));
      return {
        event_date: eventDate,
        packages: (parsed.packages || []).map(toPackageRow),
        transactions: (parsed.transactions || []).map(toTransactionRow),
        drivers: (parsed.drivers || []).map(toDriverRow)
      };
    }
    return this.scrapeDay(eventDate);
  }

  // LIVE-VALIDATION-REQUIRED. Drives the portal with the persisted session and
  // collects the backend JSON the tables render from (our own session reading its
  // own responses; no credential handling). Selectors/endpoints/pagination to be
  // confirmed in the one assisted-session run before this is armed.
  // Live-validated 12 Dec 2026. The portal is an Angular SPA: each surface is an
  // infinite-scroll table that fetches the NEXT limit/offset page when the table
  // container is scrolled near its bottom (a `scroll` event on div.table-container
  // — a synthetic mouse-wheel does NOT trip it; export is broken; there is no
  // paginator). We never call the backend API ourselves; we drive the UI and read
  // the responses the SPA itself makes. Lists come back most-recent-first, so we
  // stop scrolling a dated surface once its oldest loaded row predates the window.
  private readonly PKG_RE = /hmt-stops\/api\/partners\/[^/]+\/packages/;
  private readonly TXN_RE = /invoicing\/api\/v1\/partners\/[^/]+\/transactions(\?|$)/; // NOT …/transactions/types
  private readonly DRV_RE = /skydrivers\/api\/v1\/partners\/[^/]+\/drivers(\?|$)/;

  private async scrapeDay(eventDate: string): Promise<JumiaDay> {
    if (!this.config.sessionFile) throw new Error("Jumia: no session file configured; capture a login session first.");
    // Fail fast (and visibly, in the job run) rather than launch a browser just to
    // scrape nothing when the login has lapsed — someone must refresh it first.
    const session = sessionStatusFromFile(this.config.sessionFile);
    if (!session.present || !session.jwt_present) throw new Error("Jumia: no valid login session on file; refresh it in Revenue sources.");
    if (session.expired) throw new Error("Jumia: login session expired; refresh it in Revenue sources to resume the revenue pull.");
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ storageState: this.config.sessionFile, viewport: { width: 1500, height: 1000 } });
      const page = await context.newPage();

      // Capture the backend JSON responses the SPA fetches, routed by exact endpoint
      // (loose matching would fold the transaction-TYPES list into transactions).
      const captured: { packages: any[]; transactions: any[]; drivers: any[] } = { packages: [], transactions: [], drivers: [] };
      page.on("response", async (res: any) => {
        const url = res.url();
        if (!res.ok()) return;
        const isPkg = this.PKG_RE.test(url), isTxn = this.TXN_RE.test(url), isDrv = this.DRV_RE.test(url);
        if (!isPkg && !isTxn && !isDrv) return;
        let body: any; try { body = await res.json(); } catch { return; }
        const rows = Array.isArray(body) ? body : (body?.data || body?.content || body?.items || []);
        if (!Array.isArray(rows) || !rows.length) return;
        if (isPkg) captured.packages.push(...rows);
        else if (isTxn) captured.transactions.push(...rows);
        else if (isDrv) captured.drivers.push(...rows);
      });

      // Window start: the connector re-pulls a rolling window each run, so stragglers
      // (e.g. a fee posted a day late) are caught by a later idempotent run.
      const ws = new Date(eventDate + "T00:00:00Z");
      ws.setUTCDate(ws.getUTCDate() - Math.max(0, this.config.windowDays - 1));
      const windowStart = ws.toISOString().slice(0, 10);

      await this.loadAll(page, "/package-details", () => captured.packages, (r) => String(r.eventDate || "").slice(0, 10), windowStart);
      await this.loadAll(page, "/transaction-details", () => captured.transactions, (r) => String(r.createdAt || "").slice(0, 10), windowStart);
      await this.loadAll(page, "/drivers", () => captured.drivers, null, null); // full roster, no date window

      return {
        event_date: eventDate,
        packages: captured.packages.map(toPackageRow),
        transactions: captured.transactions.map(toTransactionRow),
        drivers: captured.drivers.map(toDriverRow)
      };
    } finally {
      await browser.close();
    }
  }

  // Navigate to a surface and scroll its table until the SPA stops loading new rows
  // (end of data) or, for a dated surface, until the oldest loaded row predates the
  // window. Safe caps bound every loop so a UI change can never hang the job.
  private async loadAll(
    page: any, path: string,
    getRows: () => any[],
    dateOf: ((r: any) => string) | null,
    windowStart: string | null
  ): Promise<void> {
    await page.goto(`${this.config.baseUrl}${path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(6000); // first page of results
    let stable = 0;
    for (let i = 0; i < 80; i++) {
      const before = getRows().length;
      await page.evaluate(() => {
        const el = (document.querySelector("div.table-container") || document.querySelector("table")?.parentElement) as HTMLElement | null;
        if (!el) return;
        el.scrollTop = Math.min(el.scrollTop + 600, el.scrollHeight);
        el.dispatchEvent(new Event("scroll", { bubbles: true }));
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 150) {
          el.scrollTop = el.scrollHeight;
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
        }
      }).catch(() => {});
      await page.waitForTimeout(2300);
      const rows = getRows();
      if (rows.length === before) { if (++stable >= 3) break; } else stable = 0;
      if (dateOf && windowStart && rows.length) {
        const oldest = rows.map(dateOf).filter(Boolean).sort()[0];
        if (oldest && oldest < windowStart) break;
      }
    }
  }
}
