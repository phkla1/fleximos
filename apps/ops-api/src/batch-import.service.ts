import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import { OnboardingService } from "./onboarding.service.js";
import { parseWorkbookSheets, parseDelimited } from "./xlsx-lite.js";

// Batch importers for go-live roster migration: operators (person → user →
// operator, with ramp maturity from start_date) and vehicles (plate/VIN, optional
// amoeba + operator link). Both run as a dry-run report first (per-row
// create/skip/error, nothing written) and then commit the same parse. ops-api
// orchestrates the foundation person/user creation server-side with its service
// token, so one upload lands across both services. Idempotent: re-running a
// partially-applied sheet skips rows that already exist.

type Body = Record<string, unknown>;
type Verdict = "create" | "skip" | "error";
type RowReport = {
  row: number;
  status: Verdict;
  reason?: string;
  // populated on a committed create
  person_id?: string;
  operator_id?: string;
  vehicle_id?: string;
  hospital_id?: string;
  item_id?: string;
  initial_pin?: string;
  label?: string;
};
type ImportReport = {
  dry_run: boolean;
  summary: { total: number; create: number; skip: number; error: number };
  rows: RowReport[];
};

@Injectable()
export class BatchImportService {
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService
  ) {}

  /* ------------------------------ sheet reading ------------------------------ */

  // Decode an uploaded sheet into a raw string grid. Accepts an .xlsx
  // (file_base64, detected by the ZIP magic bytes), a CSV/TSV (file_base64 or
  // file_text), or pre-parsed rows (array of objects — used by tests).
  private readGrid(body: Body, spec?: Record<string, string[]>): { header: string[]; rows: string[][]; firstDataRow: number } | { records: Body[] } {
    if (Array.isArray(body.rows)) return { records: body.rows as Body[] };
    let grid: string[][] | null = null;
    if (typeof body.file_text === "string" && body.file_text.length) {
      grid = parseDelimited(body.file_text);
    } else if (body.file_base64 !== undefined) {
      const buffer = Buffer.from(String(body.file_base64), "base64");
      const isXlsx = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b; // "PK"
      try {
        grid = isXlsx ? this.pickSheet(parseWorkbookSheets(buffer), spec) : parseDelimited(buffer.toString("utf8"));
      } catch (error: any) {
        throw new BadRequestException(`Could not read the file: ${String(error?.message).slice(0, 160)}`);
      }
    }
    if (!grid) throw new BadRequestException("Provide a sheet (file_base64 or file_text) or rows.");
    grid = grid.filter((r) => r.some((cell) => String(cell ?? "").trim() !== ""));
    if (grid.length < 1) throw new BadRequestException("The sheet is empty.");
    // Real spreadsheets often carry a title/logo/blank row above the header (and
    // the xlsx template ships with a title row). Find the row that actually looks
    // like the header — the one matching the most known column names — instead of
    // assuming row 1. Falls back to row 1 when nothing matches (e.g. no spec).
    let headerIdx = 0;
    if (spec) {
      let best = 0;
      const scan = Math.min(grid.length, 10);
      for (let i = 0; i < scan; i++) {
        const matches = this.headerMatchCount(grid[i], spec);
        if (matches > best) { best = matches; headerIdx = i; }
      }
    }
    return {
      header: grid[headerIdx].map((h) => String(h ?? "")),
      rows: grid.slice(headerIdx + 1),
      firstDataRow: headerIdx + 2 // 1-based row number of the first data row, for error reporting
    };
  }

  // Choose which worksheet to import from a multi-tab workbook. Excel files often
  // carry a hidden cover/template tab as the first physical sheet while the data
  // the user sees is on a visible named tab. So: ignore hidden tabs (unless there
  // is nothing else), and among the visible ones pick the tab whose rows best
  // match the expected columns, tie-breaking on how much data it has.
  private pickSheet(sheets: Array<{ name: string; grid: string[][]; hidden: boolean }>, spec?: Record<string, string[]>): string[][] {
    const candidates = sheets
      .map((s) => ({ ...s, rows: s.grid.filter((r) => r.some((c) => String(c ?? "").trim() !== "")) }))
      .filter((s) => s.rows.length > 0);
    if (!candidates.length) return [];
    const visible = candidates.filter((s) => !s.hidden);
    const pool = visible.length ? visible : candidates;
    const score = (rows: string[][]) => {
      if (!spec) return 0;
      let best = 0;
      for (let i = 0; i < Math.min(rows.length, 10); i++) best = Math.max(best, this.headerMatchCount(rows[i], spec));
      return best;
    };
    let chosen = pool[0], bestScore = -1, bestRows = -1;
    for (const s of pool) {
      const sc = score(s.rows);
      if (sc > bestScore || (sc === bestScore && s.rows.length > bestRows)) { chosen = s; bestScore = sc; bestRows = s.rows.length; }
    }
    return chosen.grid;
  }

  // How many columns in this row match a known field alias — used to locate the
  // real header row when title/blank rows sit above it.
  private headerMatchCount(row: string[], spec: Record<string, string[]>): number {
    let count = 0;
    for (const cell of row) {
      const n = this.norm(String(cell ?? ""));
      if (!n) continue;
      if (Object.values(spec).some((needles) => needles.some((needle) => n === needle || n.includes(needle)))) count++;
    }
    return count;
  }

  private norm(value: string): string {
    return String(value || "").toLowerCase().replace(/[\s_]+/g, " ").trim();
  }

  // Accept the date shapes staff sheets actually contain and emit YYYY-MM-DD:
  // unpadded ISO (2026-8-28, 2026/9/1), day-first (28/08/2026 — the NG norm), and
  // Excel date serials. Rejects anything that isn't a real calendar date.
  private normalizeDate(raw: string): { date?: string; error?: string } {
    const s = String(raw ?? "").trim();
    if (!s) return {};
    let y: number | undefined, m: number | undefined, d: number | undefined, mt: RegExpMatchArray | null;
    if ((mt = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
    else if ((mt = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
    else if (/^\d{3,6}(\.0+)?$/.test(s)) {
      const serial = Math.round(Number(s)); // Excel serial: days since 1899-12-30
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      y = dt.getUTCFullYear(); m = dt.getUTCMonth() + 1; d = dt.getUTCDate();
    } else return { error: `start_date '${raw}' isn't a date (use YYYY-MM-DD)` };
    const pad = (n: number) => String(n).padStart(2, "0");
    const iso = `${y}-${pad(m!)}-${pad(d!)}`;
    const check = new Date(`${iso}T00:00:00Z`);
    if (isNaN(check.getTime()) || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) {
      return { error: `start_date '${raw}' isn't a valid calendar date` };
    }
    return { date: iso };
  }

  // Canonicalise a Nigerian phone to +234XXXXXXXXXX. Tolerant to how staff sheets
  // actually arrive: +234…, 234…, local 0-prefixed (0803…), and — crucially —
  // Excel silently stripping the leading 0 so an 11-digit number arrives as 10
  // (8031234567). NG mobile national numbers are 10 digits starting 7/8/9.
  private normalizePhone(raw: string): { phone?: string; error?: string } {
    const digits = String(raw || "").replace(/\D/g, "");
    let national: string | undefined;
    if (digits.length === 10) national = digits;                                  // 8031234567 (Excel stripped the 0)
    else if (digits.length === 11 && digits.startsWith("0")) national = digits.slice(1); // 08031234567
    else if (digits.length === 13 && digits.startsWith("234")) national = digits.slice(3); // 234…/+234…
    if (!national || !/^[789]\d{9}$/.test(national)) {
      return { error: `phone '${raw}' is not a valid Nigerian mobile number` };
    }
    return { phone: `+234${national}` };
  }

  // Map a header row to canonical field names via a spec of accepted substrings,
  // then turn each data row into a { _row, <field>: value } record. Tolerant to
  // wording/casing, like the Speedaf parser.
  private toRecords(header: string[], rows: string[][], spec: Record<string, string[]>, baseRow = 2): Body[] {
    const fieldByColumn = header.map((h) => {
      const n = this.norm(h);
      for (const [field, needles] of Object.entries(spec)) {
        if (needles.some((needle) => n === needle || n.includes(needle))) return field;
      }
      return null;
    });
    const records: Body[] = [];
    rows.forEach((cells, index) => {
      const record: Body = { _row: index + baseRow }; // 1-based spreadsheet row, past the header
      fieldByColumn.forEach((field, col) => {
        if (field && cells[col] !== undefined) {
          const value = String(cells[col]).trim();
          if (value !== "") record[field] = value;
        }
      });
      records.push(record);
    });
    return records;
  }

  /* --------------------------- foundation helpers --------------------------- */

  private async foundationGet(path: string): Promise<any[]> {
    const response = await fetch(`${this.foundationBase}${path}`, {
      headers: { Authorization: `Bearer ${this.serviceToken}` }
    });
    if (!response.ok) throw new BadRequestException(`Could not reach the identity service (${path} → ${response.status}).`);
    const body: any = await response.json();
    return body.data || body || [];
  }

  private async foundationPost(path: string, idemKey: string, payload: Body): Promise<any> {
    const response = await fetch(`${this.foundationBase}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.serviceToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idemKey
      },
      body: JSON.stringify(payload)
    });
    const body: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      // The identity service nests its message under `error` ({ error: { message } }).
      // Read that first so callers get the real reason, not "[object Object]".
      const detail = body?.error?.message || body?.message
        || (typeof body?.error === "string" ? body.error : null)
        || `status ${response.status}`;
      throw new Error(String(detail));
    }
    return body;
  }

  private idemKey(scope: string): string {
    return `import-${scope}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }

  // name → id for amoebas and sites (both live in foundation). Case-insensitive
  // on the display name; an id passed straight through also resolves.
  private async resolveMaps() {
    const [amoebas, sites] = await Promise.all([
      this.foundationGet("/amoeba/v1/amoebas"),
      this.foundationGet("/amoeba/v1/sites")
    ]);
    const amoebaByName = new Map<string, string>();
    const amoebaIds = new Set<string>();
    for (const a of amoebas) {
      amoebaIds.add(a.amoeba_id);
      if (a.name) amoebaByName.set(this.norm(a.name), a.amoeba_id);
      amoebaByName.set(this.norm(a.amoeba_id), a.amoeba_id);
    }
    const siteByName = new Map<string, string>();
    const siteIds = new Set<string>();
    for (const s of sites) {
      siteIds.add(s.site_id);
      if (s.name) siteByName.set(this.norm(s.name), s.site_id);
      siteByName.set(this.norm(s.site_id), s.site_id);
    }
    return { amoebaByName, amoebaIds, siteByName, siteIds };
  }

  /* ------------------------------- operators -------------------------------- */

  private static readonly OPERATOR_SPEC: Record<string, string[]> = {
    display_name: ["full name", "name", "display name", "legal name", "operator name", "rider name"],
    phone: ["phone", "msisdn", "mobile", "phone number", "contact"],
    nin: ["nin", "national id"],
    email: ["email", "e mail"],
    operator_type: ["operator type", "type", "role"],
    amoeba: ["amoeba", "team"],
    site: ["site", "location", "accommodation"],
    operator_class: ["operator class", "class", "pay class"],
    start_date: ["start date", "employment date", "hire date", "joined", "date joined", "ramp start"],
    daily_revenue_target_ngn: ["target", "daily target", "revenue target"],
    vehicle_plate: ["vehicle plate", "plate", "bike plate", "assigned vehicle"],
    status: ["status", "operator status"],
    // Last, so an "Email address" or "Site address" column is claimed above.
    drivers_licence_no: ["licence", "license"],
    residential_address: ["address"]
  };

  async importOperators(body: Body, actorPersonId: string): Promise<ImportReport> {
    const dryRun = body.dry_run !== false; // default to a dry-run unless explicitly committed
    const parsed = this.readGrid(body, BatchImportService.OPERATOR_SPEC);
    const records = "records" in parsed
      ? parsed.records.map((r, i) => ({ _row: i + 2, ...r }))
      : this.toRecords(parsed.header, parsed.rows, BatchImportService.OPERATOR_SPEC, parsed.firstDataRow);

    const { amoebaByName, siteByName } = await this.resolveMaps();
    const people = await this.foundationGet("/identity/v1/people");
    const users = await this.foundationGet("/identity/v1/users");
    const existingOperators = await this.db.many<any>("SELECT operator_id, person_id, vehicle_id FROM ops_operators");
    const operatorByPerson = new Map(existingOperators.map((o) => [o.person_id, o]));
    // Vehicle assignment is deliberately NOT part of operator import — any vehicle
    // column in the sheet is ignored; bikes are assigned later from the roster.

    const findPerson = (phone?: string, nin?: string) =>
      people.find((p: any) => (phone && p.phone === phone) || (nin && p.nin && String(p.nin) === String(nin)));

    const rows: RowReport[] = [];
    for (const rec of records) {
      const rowNo = Number(rec._row);
      const label = String(rec.display_name || rec.phone || "—");
      const fail = (reason: string) => rows.push({ row: rowNo, status: "error" as Verdict, reason, label });

      const displayName = String(rec.display_name || "").trim();
      if (!displayName) { fail("missing name"); continue; }
      let phone: string | undefined;
      if (rec.phone != null && String(rec.phone).trim() !== "") {
        const normalized = this.normalizePhone(String(rec.phone));
        if (normalized.error) { fail(normalized.error); continue; }
        phone = normalized.phone;
      }
      const nin = rec.nin ? String(rec.nin).trim() : undefined;
      if (nin && !/^\d{11}$/.test(nin)) { fail("NIN must be 11 digits"); continue; }
      const email = rec.email ? String(rec.email).trim() : undefined;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { fail("invalid email"); continue; }
      const operatorType = String(rec.operator_type || "rider").trim().toLowerCase();
      // amoeba + site are optional: a row with neither imports unassigned, to be
      // placed into an amoeba later from the ops-admin roster. A value that IS
      // given must resolve; a site still needs its amoeba alongside it.
      let amoebaId: string | undefined;
      if (rec.amoeba) {
        amoebaId = amoebaByName.get(this.norm(String(rec.amoeba)));
        if (!amoebaId) { fail(`unknown amoeba '${rec.amoeba}'`); continue; }
      }
      let siteId: string | undefined;
      if (rec.site) {
        if (!amoebaId) { fail("site needs an amoeba too"); continue; }
        siteId = siteByName.get(this.norm(String(rec.site)));
        if (!siteId) { fail(`unknown site '${rec.site}'`); continue; }
      }
      let startDate: string | undefined;
      if (rec.start_date != null && String(rec.start_date).trim() !== "") {
        const nd = this.normalizeDate(String(rec.start_date));
        if (nd.error) { fail(nd.error); continue; }
        startDate = nd.date;
      }


      const existingPerson = findPerson(phone, nin);
      if (existingPerson && operatorByPerson.has(existingPerson.person_id)) {
        rows.push({ row: rowNo, status: "skip", reason: "person already has an operator record", label, person_id: existingPerson.person_id });
        continue;
      }

      // An explicit class wins, else driver→driver, else rider.
      const userClass = rec.operator_class
        ? String(rec.operator_class).trim().toLowerCase()
        : (operatorType === "driver" ? "driver" : "rider");
      const residentialAddress = rec.residential_address ? String(rec.residential_address).trim() : undefined;
      const licenceNo = rec.drivers_licence_no ? String(rec.drivers_licence_no).trim() : undefined;
      const hasUser = Boolean(existingPerson)
        && users.some((u: any) => u.person_id === existingPerson.person_id && u.status === "active");
      // HR refuses an operator login for an incomplete person. Say so in the
      // preview, before anything is written, not row by row at commit.
      if (!hasUser) {
        const missing = [
          (existingPerson ? existingPerson.residential_address : residentialAddress) ? "" : "residential address",
          (existingPerson ? existingPerson.nin : nin) ? "" : "NIN",
          (existingPerson ? existingPerson.phone : phone) ? "" : "phone",
          userClass !== "driver" || (existingPerson ? existingPerson.drivers_licence_no : licenceNo) ? "" : "driver's licence no."
        ].filter(Boolean);
        if (missing.length) {
          fail(`missing ${missing.join(", ")}${existingPerson ? " on the existing person record" : ""}`);
          continue;
        }
      }

      if (dryRun) {
        const notes = [
          existingPerson ? "existing person — will attach operator" : undefined,
          amoebaId ? undefined : "no amoeba — will import unassigned"
        ].filter(Boolean);
        rows.push({ row: rowNo, status: "create", reason: notes.join("; ") || undefined, label });
        continue;
      }

      // ---- commit ----
      try {
        let personId = existingPerson?.person_id;
        if (!personId) {
          const person = await this.foundationPost("/identity/v1/people", this.idemKey("person"), {
            display_name: displayName, legal_name: displayName, phone, email, nin,
            residential_address: residentialAddress, drivers_licence_no: licenceNo, global_status: "active"
          });
          personId = person.person_id;
          people.push(person);
        }
        let initialPin: string | undefined;
        if (!hasUser) {
          const user = await this.foundationPost("/identity/v1/users", this.idemKey("user"), {
            person_id: personId, roles: ["operator"], status: "active", operator_class: userClass
          });
          initialPin = user.initial_pin;
          users.push(user);
        }
        const operator: any = await this.ops.createOperator({
          person_id: personId,
          operator_type: operatorType,
          operator_class: rec.operator_class ? String(rec.operator_class).toLowerCase() : undefined,
          operator_status: rec.status ? String(rec.status).toLowerCase() : "active",
          amoeba_id: amoebaId,
          site_id: siteId,
          vehicle_id: null, // never assigned at import — set later from the roster
          daily_revenue_target_ngn: rec.daily_revenue_target_ngn ? Number(rec.daily_revenue_target_ngn) : null
        });
        operatorByPerson.set(personId, operator);

        // Ramp maturity: anchor a (backdated) cohort to start_date. A cohort is
        // per amoeba+class, so this only applies to an ASSIGNED operator — an
        // unassigned rider gets its ramp when it's later placed into an amoeba.
        // (Guarding here also prevents a post-create throw that would leave the
        // operator created but the row reported as an error.)
        if (startDate && amoebaId) {
          const cohort: any = await this.onboarding.createCohort(
            { start_date: startDate, operator_class: operator.operator_class, amoeba_id: amoebaId },
            actorPersonId
          );
          await this.onboarding.addCohortMembers(cohort.cohort_id, [operator.operator_id], actorPersonId);
        }

        rows.push({
          row: rowNo, status: "create", label,
          person_id: personId, operator_id: operator.operator_id, initial_pin: initialPin
        });
      } catch (error: any) {
        rows.push({ row: rowNo, status: "error", reason: String(error?.message || error).slice(0, 200), label });
      }
    }

    return this.report(dryRun, rows);
  }

  /* -------------------------------- vehicles -------------------------------- */

  private static readonly VEHICLE_SPEC: Record<string, string[]> = {
    plate: ["plate", "plate number", "reg", "registration"],
    vehicle_type: ["vehicle type", "type"],
    make_model: ["make model", "make", "model", "vehicle model"],
    color: ["color", "colour"],
    powertrain: ["powertrain", "fuel", "drive", "engine"],
    tracker_provider: ["tracker provider", "tracker", "provider"],
    vin: ["vin", "chassis", "tracker id", "device id", "tracker device"],
    amoeba: ["amoeba", "team"],
    assigned_operator: ["assigned operator", "operator", "rider", "holder", "driver"],
    status: ["status"]
  };

  async importVehicles(body: Body, actorPersonId: string): Promise<ImportReport> {
    const dryRun = body.dry_run !== false;
    const parsed = this.readGrid(body, BatchImportService.VEHICLE_SPEC);
    const records = "records" in parsed
      ? parsed.records.map((r, i) => ({ _row: i + 2, ...r }))
      : this.toRecords(parsed.header, parsed.rows, BatchImportService.VEHICLE_SPEC, parsed.firstDataRow);

    const { amoebaByName } = await this.resolveMaps();
    const vehicles = await this.ops.listVehicles({ unrestricted: true });
    // Bikes are identified by VIN (stored as tracker_device_id); plate is optional
    // and not used as the key.
    const vinSet = new Set(vehicles.map((v: any) => this.norm(v.tracker_device_id)).filter(Boolean));
    // Fleet sheets often mix battery/charger inventory lines under the same Type
    // column — those are not vehicles and are skipped (inventory lives elsewhere).
    const NON_VEHICLE_TYPES = new Set(["battery", "charger", "charging station", "swap station"]);
    const operators = await this.ops.listOperators({}, {});
    const people = await this.foundationGet("/identity/v1/people");

    const resolveOperator = (value: string): any | undefined => {
      const n = this.norm(value);
      const person = people.find((p: any) =>
        p.phone === value || (p.nin && String(p.nin) === value) || this.norm(p.display_name) === n);
      if (person) return operators.find((o: any) => o.person_id === person.person_id);
      return operators.find((o: any) => o.operator_id === value);
    };

    const rows: RowReport[] = [];
    for (const rec of records) {
      const rowNo = Number(rec._row);
      const vin = String(rec.vin || "").trim();
      const vehicleType = String(rec.vehicle_type || "").trim().toLowerCase();
      const label = vin || String(rec.vehicle_type || "—");
      const fail = (reason: string) => rows.push({ row: rowNo, status: "error" as Verdict, reason, label });

      if (!vehicleType) { fail("missing vehicle_type"); continue; }
      if (NON_VEHICLE_TYPES.has(vehicleType)) {
        rows.push({ row: rowNo, status: "skip", reason: `${vehicleType} — not a vehicle (inventory)`, label });
        continue;
      }
      if (!vin) { fail("missing VIN"); continue; }
      if (vinSet.has(this.norm(vin))) {
        rows.push({ row: rowNo, status: "skip", reason: "VIN already imported", label });
        continue;
      }
      let amoebaId: string | null = null;
      if (rec.amoeba) {
        amoebaId = amoebaByName.get(this.norm(String(rec.amoeba))) || null;
        if (!amoebaId) { fail(`unknown amoeba '${rec.amoeba}'`); continue; }
      }
      let operator: any;
      if (rec.assigned_operator) {
        operator = resolveOperator(String(rec.assigned_operator));
        if (!operator) { fail(`unknown operator '${rec.assigned_operator}'`); continue; }
      }

      if (dryRun) {
        rows.push({ row: rowNo, status: "create", reason: amoebaId ? undefined : "warehouse (unassigned)", label });
        continue;
      }

      try {
        const vehicle: any = await this.ops.createVehicle({
          plate: null, // identified by VIN; plate assigned later from the roster
          vehicle_type: vehicleType,
          make_model: rec.make_model || null,
          color: rec.color || null,
          // ice/ev is the stored vocabulary; accept friendly synonyms. A blank
          // value falls through to the provider/make heuristic in createVehicle.
          powertrain: this.powertrainWord(rec.powertrain),
          tracker_provider: rec.tracker_provider || null,
          tracker_device_id: vin, // VIN is the tracker + the vehicle's identity
          amoeba_id: amoebaId,
          status: rec.status ? String(rec.status).toLowerCase() : "active"
        });
        vinSet.add(this.norm(vin));
        // Link via the operator side so the one-active-holder guard applies.
        if (operator) {
          await this.ops.updateOperator(operator.operator_id, { vehicle_id: vehicle.vehicle_id });
        }
        rows.push({ row: rowNo, status: "create", label, vehicle_id: vehicle.vehicle_id });
      } catch (error: any) {
        rows.push({ row: rowNo, status: "error", reason: String(error?.message || error).slice(0, 200), label });
      }
    }

    return this.report(dryRun, rows);
  }

  // Map a human powertrain word to the stored ice/ev vocabulary; undefined lets
  // createVehicle fall back to its provider/make heuristic (e.g. tankvolt → ev).
  private powertrainWord(value: unknown): string | undefined {
    const n = this.norm(String(value || ""));
    if (!n) return undefined;
    if (["ev", "electric", "battery", "bev"].includes(n)) return "ev";
    if (["ice", "petrol", "fuel", "gasoline", "diesel", "combustion"].includes(n)) return "ice";
    return n; // pass through anything else; createVehicle validates
  }

  /* ------------------------------- hospitals -------------------------------- */

  // Accepts both the enriched geocoded sheet (with lat/lng/coords_quality) and
  // the raw HR sheet (Provider / Provider's Address / Provider Type / State /
  // City). Without coordinates a facility still imports — it just won't plot
  // until geocoded or hand-corrected. Upserts by name+LGA, so a refreshed sheet
  // updates in place.
  // Order matters: toRecords assigns the FIRST field whose needle matches, and
  // the broad "provider" needle for the name would otherwise swallow the
  // "Provider Type" and "Provider's Address" columns. So the specific columns are
  // listed first and the catch-all name is last.
  // Staff/personnel import: creates Identity people only (login + roles are still
  // granted by hand in the HR console). display_name is generated, never taken
  // from the sheet.
  private static readonly PERSONNEL_SPEC: Record<string, string[]> = {
    legal_name: ["full name", "name", "legal name", "staff name", "full names"],
    phone: ["phone", "msisdn", "mobile", "phone number", "contact"],
    nin: ["nin", "national id"],
    email: ["email", "e mail"],
    residential_address: ["address"] // after email, so "Email address" stays an email
  };

  // Display name = full first name + the first letter of the surname, capitalised.
  // "Nike Omese" -> "NikeO"; a single-word name -> that name, capitalised.
  private displayNameFrom(fullName: string): string {
    const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "";
    const first = parts[0];
    const firstCap = first.charAt(0).toUpperCase() + first.slice(1);
    return parts.length === 1 ? firstCap : firstCap + parts[parts.length - 1].charAt(0).toUpperCase();
  }

  async importPersonnel(body: Body, actorPersonId: string): Promise<ImportReport> {
    const dryRun = body.dry_run !== false;
    const parsed = this.readGrid(body, BatchImportService.PERSONNEL_SPEC);
    const records = "records" in parsed
      ? parsed.records.map((r, i) => ({ _row: i + 2, ...r }))
      : this.toRecords(parsed.header, parsed.rows, BatchImportService.PERSONNEL_SPEC, parsed.firstDataRow);
    const people = await this.foundationGet("/identity/v1/people");
    const findPerson = (phone?: string, nin?: string) =>
      people.find((p: any) => (phone && p.phone === phone) || (nin && p.nin && String(p.nin) === String(nin)));
    const rows: RowReport[] = [];
    for (const rec of records) {
      const rowNo = Number(rec._row);
      const legalName = String(rec.legal_name || "").trim();
      const displayName = this.displayNameFrom(legalName);
      const label = displayName || legalName || "—";
      const fail = (reason: string) => rows.push({ row: rowNo, status: "error" as Verdict, reason, label });
      if (!legalName) { fail("missing name"); continue; }
      let phone: string | undefined;
      if (rec.phone != null && String(rec.phone).trim() !== "") {
        const n = this.normalizePhone(String(rec.phone));
        if (n.error) { fail(n.error); continue; }
        phone = n.phone;
      }
      const nin = rec.nin ? String(rec.nin).trim() : undefined;
      if (nin && !/^\d{11}$/.test(nin)) { fail("NIN must be 11 digits"); continue; }
      const email = rec.email ? String(rec.email).trim().toLowerCase() : undefined;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { fail("invalid email"); continue; }
      const existing = findPerson(phone, nin);
      if (existing) {
        rows.push({ row: rowNo, status: "skip", reason: "person already exists", label, person_id: existing.person_id });
        continue;
      }
      const residentialAddress = rec.residential_address ? String(rec.residential_address).trim() : undefined;
      if (!residentialAddress) { fail("missing residential address"); continue; }
      if (dryRun) { rows.push({ row: rowNo, status: "create", reason: `display name → ${displayName}`, label }); continue; }
      try {
        const person = await this.foundationPost("/identity/v1/people", this.idemKey("person"), {
          display_name: displayName, legal_name: legalName, phone, email, nin,
          residential_address: residentialAddress, global_status: "active"
        });
        people.push(person);
        rows.push({ row: rowNo, status: "create", label, person_id: person.person_id });
      } catch (error: any) { fail(String(error?.message || error).slice(0, 200)); }
    }
    return this.report(dryRun, rows);
  }

  private static readonly HOSPITAL_SPEC: Record<string, string[]> = {
    provider_type: ["provider type", "facility type", "type", "category"],
    address: ["address"],
    state: ["state"],
    lga: ["city", "lga", "local government", "area"],
    phone: ["phone", "telephone", "mobile", "contact"],
    lat: ["latitude", "lat"],
    lng: ["longitude", "lng", "lon", "long"],
    coords_quality: ["coords quality", "coord quality", "geocode quality", "quality"],
    hmo_coverage: ["coverage", "hmo", "plan"],
    name: ["provider", "facility", "hospital", "name"]
  };

  async importHospitals(body: Body, actorPersonId: string): Promise<ImportReport> {
    const dryRun = body.dry_run !== false;
    const parsed = this.readGrid(body, BatchImportService.HOSPITAL_SPEC);
    const records: Body[] = "records" in parsed
      ? parsed.records.map((r, i) => ({ _row: i + 2, ...r }))
      : this.toRecords(parsed.header, parsed.rows, BatchImportService.HOSPITAL_SPEC, parsed.firstDataRow);

    const rows: RowReport[] = [];
    for (const rec of records) {
      const rowNo = Number(rec._row);
      const name = String(rec.name || "").trim();
      const label = name || "—";
      if (!name) { rows.push({ row: rowNo, status: "error", reason: "missing facility name", label }); continue; }

      const hasCoords = rec.lat !== undefined && rec.lat !== "" && rec.lng !== undefined && rec.lng !== "";
      if (dryRun) {
        rows.push({
          row: rowNo,
          status: "create",
          reason: hasCoords ? undefined : "no coordinates — will not plot until geocoded",
          label
        });
        continue;
      }
      try {
        const result = await this.ops.upsertHospital(rec);
        rows.push({
          row: rowNo,
          status: result.verdict === "create" ? "create" : "skip",
          reason: result.verdict === "update" ? "updated existing" : (hasCoords ? undefined : "imported without coordinates"),
          label,
          hospital_id: result.hospital_id
        });
      } catch (error: any) {
        rows.push({ row: rowNo, status: "error", reason: String(error?.message || error).slice(0, 200), label });
      }
    }
    return this.report(dryRun, rows);
  }

  /* ------------------------------- inventory -------------------------------- */

  // Batteries, chargers and spare parts — the lines the vehicle import skips. A
  // row carrying a VIN links the item to that bike. Upserts by category+identifier
  // so a refreshed stock sheet updates rather than duplicates.
  private static readonly INVENTORY_SPEC: Record<string, string[]> = {
    category: ["category", "kind", "item type", "class"],
    identifier: ["identifier", "serial number", "serial", "asset code", "asset tag", "battery serial", "battery id", "sn"],
    make_model: ["make model", "make", "model", "description", "item"],
    status: ["status", "condition"],
    vin: ["vin", "chassis", "vehicle vin", "bike vin", "assigned vehicle", "tracker id", "device id"],
    site: ["site", "location", "warehouse", "store"],
    notes: ["notes", "remarks", "remark", "comment", "comments"]
  };

  private inventoryCategory(value: string): string {
    const n = this.norm(value);
    if (!n) return "";
    const map: Record<string, string> = {
      battery: "battery", charger: "charger", "charging station": "charger", "swap station": "charger",
      part: "part", "spare part": "part", spare: "part", other: "other"
    };
    if (map[n]) return map[n];
    if (n.includes("batt")) return "battery";
    if (n.includes("charg")) return "charger";
    if (n.includes("part") || n.includes("spare")) return "part";
    return "other";
  }

  async importInventory(body: Body, actorPersonId: string): Promise<ImportReport> {
    const dryRun = body.dry_run !== false;
    const parsed = this.readGrid(body, BatchImportService.INVENTORY_SPEC);
    const records = "records" in parsed
      ? parsed.records.map((r, i) => ({ _row: i + 2, ...r }))
      : this.toRecords(parsed.header, parsed.rows, BatchImportService.INVENTORY_SPEC, parsed.firstDataRow);

    const vehicles = await this.ops.listVehicles({ unrestricted: true });
    const vinToVehicle = new Map<string, string>();
    for (const v of vehicles as any[]) {
      const vin = this.norm(v.tracker_device_id);
      if (vin) vinToVehicle.set(vin, v.vehicle_id);
    }
    const existing = await this.ops.listInventory({});
    const keySet = new Set((existing as any[]).map((i) => i.natural_key).filter(Boolean));

    const rows: RowReport[] = [];
    for (const rec of records) {
      const rowNo = Number(rec._row);
      const category = this.inventoryCategory(String(rec.category || ""));
      const identifier = rec.identifier != null ? String(rec.identifier).trim() : "";
      const label = identifier || String(rec.make_model || category || "—");
      const fail = (reason: string) => rows.push({ row: rowNo, status: "error" as Verdict, reason, label });

      if (!category) { fail("missing category (battery/charger/part/other)"); continue; }
      // Need something to identify the item — an identifier or at least a make/model.
      if (!identifier && !rec.make_model) { fail("needs an identifier or a make/model"); continue; }

      let assignedVehicleId: string | null = null;
      const vin = rec.vin != null ? String(rec.vin).trim() : "";
      if (vin) {
        assignedVehicleId = vinToVehicle.get(this.norm(vin)) || null;
        if (!assignedVehicleId) { fail(`unknown VIN '${vin}'`); continue; }
      }

      const key = identifier ? `${category}:${identifier.toLowerCase()}` : null;
      if (key && keySet.has(key)) {
        rows.push({ row: rowNo, status: "skip", reason: "already imported", label });
        continue;
      }
      // A VIN-linked item is in service unless the sheet says otherwise.
      const status = rec.status ? String(rec.status).trim().toLowerCase() : (assignedVehicleId ? "assigned" : "in_stock");

      if (dryRun) {
        rows.push({ row: rowNo, status: "create", reason: assignedVehicleId ? `${category} → linked to a bike` : category, label });
        continue;
      }
      try {
        const item: any = await this.ops.createInventoryItem({
          category, identifier: identifier || null, make_model: rec.make_model || null,
          status, assigned_vehicle_id: assignedVehicleId, assigned_site_id: rec.site || null,
          notes: rec.notes || null
        }, actorPersonId);
        if (key) keySet.add(key);
        rows.push({ row: rowNo, status: "create", label, item_id: item.item_id });
      } catch (error: any) {
        rows.push({ row: rowNo, status: "error", reason: String(error?.message || error).slice(0, 200), label });
      }
    }
    return this.report(dryRun, rows);
  }

  /* ------------------------ batch platform mapping -------------------------- */

  // Per-platform column profiles map a report's real columns onto the canonical
  // fields the matcher uses. The matcher itself is platform- and format-agnostic
  // (sheet reading is shared); adding a platform = one profile, no matcher change.
  // Canonical required fields: platform_operator_id, name, phone. email +
  // vehicle_plate are optional strong keys.
  private static readonly PLATFORM_REPORT_PROFILES: Record<string, Record<string, string[]>> = {
    bolt: {
      platform_operator_id: ["driver identifier"],
      name: ["driver", "driver name", "name"],
      phone: ["phone", "phone number", "msisdn", "mobile"],
      nin: ["nin", "national id"],
      email: ["email", "e mail"],
      vehicle_plate: ["current vehicle", "vehicle", "plate", "registration"]
    },
    // inDrive's order_list_extract ships driver_id, name, phone, nin and
    // license_plate (no email). NIN is the strong key the nightly ingest matches on.
    indrive: {
      platform_operator_id: ["driver id", "driver identifier", "driver uuid", "done driver id"],
      name: ["name", "driver name", "driver"],
      phone: ["phone", "phone number", "msisdn", "mobile"],
      nin: ["nin", "national id"],
      vehicle_plate: ["license plate", "plate", "vehicle plate"]
    },
    _default: {
      platform_operator_id: ["platform operator id", "driver identifier", "driver uuid", "driver id", "courier id", "operator id"],
      name: ["driver", "driver name", "courier", "name", "full name"],
      phone: ["phone", "phone number", "msisdn", "mobile", "contact"],
      nin: ["nin", "national id"],
      email: ["email", "e mail"],
      vehicle_plate: ["current vehicle", "vehicle", "plate", "registration", "reg"]
    }
  };

  // Bolt's "Current vehicle" is "PLATE • Make Model" — take the plate token.
  private platePart(value: unknown): string {
    const first = String(value ?? "").split(/[•|]/)[0].trim();
    return (first.split(/\s+/)[0] || first);
  }
  private normPlate(value: unknown): string {
    return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  }
  private phoneKey(raw: unknown): string {
    const n = this.normalizePhone(String(raw ?? ""));
    return n.phone || "";
  }

  // Preview-only: match each report row to an operator by phone (authoritative),
  // then by two agreeing secondary keys (email + plate). Writes nothing — returns
  // a per-row suggestion + tier for the admin to confirm/override/reject.
  async previewPlatformMapping(body: Body): Promise<any> {
    const platformAccountId = String(body.platform_account_id || "");
    const accounts = await this.ops.listPlatformAccounts() as any[];
    const account = accounts.find((a) => a.platform_account_id === platformAccountId);
    if (!account) throw new BadRequestException("Choose a platform account first.");
    const profile = BatchImportService.PLATFORM_REPORT_PROFILES[String(account.platform).toLowerCase()]
      || BatchImportService.PLATFORM_REPORT_PROFILES._default;

    // Resolve columns by EXACT normalized header match (not the fuzzy substring
    // matcher the operator/vehicle importers use): a platform report has many
    // look-alike columns ("Driver", "Driver identifier", "Average driver
    // rating"), so "driver" must not swallow them all.
    const parsed = this.readGrid(body, profile);
    let records: any[];
    if ("records" in parsed) {
      records = parsed.records.map((r, i) => ({ _row: i + 2, ...r }));
    } else {
      const nh = (s: unknown) => String(s ?? "").replace(/^﻿/, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const headerNorm = parsed.header.map(nh);
      const colOf = (aliases: string[]) => {
        const wanted = aliases.map(nh);
        for (let i = 0; i < headerNorm.length; i++) if (wanted.includes(headerNorm[i])) return i; // exact
        for (let i = 0; i < headerNorm.length; i++) if (wanted.some((w) => headerNorm[i].startsWith(w + " "))) return i; // header starts with alias
        return -1;
      };
      const cols: Record<string, number> = {};
      for (const field of Object.keys(profile)) cols[field] = colOf(profile[field]);
      if (cols.platform_operator_id < 0 || cols.name < 0 || cols.phone < 0) {
        const labels: Record<string, string> = { platform_operator_id: "driver id", name: "name", phone: "phone" };
        const missing = ["platform_operator_id", "name", "phone"].filter((f) => cols[f] < 0).map((f) => labels[f]);
        const platform = String(account.platform).toLowerCase();
        // A missing driver-id usually means the wrong tab/export was uploaded, so
        // name the right one for this platform; otherwise just state what's missing.
        const sourceHint = cols.platform_operator_id < 0
          ? (platform === "indrive"
              ? " Upload inDrive's order_list_extract tab (it has driver_id) — not the Source/roster tab."
              : platform === "bolt"
              ? " Upload Bolt's Drivers Performance export (it has Driver identifier)."
              : " Use the platform's driver export, which includes the driver-id column.")
          : "";
        throw new BadRequestException(
          `This report has no ${missing.join(", ")} column${missing.length > 1 ? "s" : ""}. `
          + `A platform report needs a driver id, a name and a phone.${sourceHint}`
          + ` To map just one or two drivers instead, use Data health → "Unmapped platform drivers".`
        );
      }
      records = parsed.rows.map((cells, i) => {
        const rec: any = { _row: parsed.firstDataRow + i };
        for (const field of Object.keys(profile)) rec[field] = cols[field] >= 0 ? cells[cols[field]] : undefined;
        return rec;
      });
    }

    // Build the operator index from active riders joined to person + plate.
    const allOperators = await this.ops.matchRoster();
    const roster = allOperators.filter((o: any) => o.operator_status === "active");
    const people = await this.foundationGet("/identity/v1/people");
    const users = await this.foundationGet("/identity/v1/users").catch(() => [] as any[]);
    const personById = new Map(people.map((p: any) => [p.person_id, p]));
    const label = (operatorId: string) => {
      const op = roster.find((o: any) => o.operator_id === operatorId);
      const p = op ? personById.get(op.person_id) : null;
      return (p && (p.display_name || p.legal_name)) || operatorId;
    };
    const ninKey = (v: unknown) => String(v ?? "").replace(/\D/g, "");
    const phoneIdx = new Map<string, string[]>();
    const ninIdx = new Map<string, string[]>();
    const emailIdx = new Map<string, string[]>();
    const plateIdx = new Map<string, string[]>();
    const add = (map: Map<string, string[]>, k: string, operatorId: string) => {
      if (!k) return; if (!map.has(k)) map.set(k, []); if (!map.get(k)!.includes(operatorId)) map.get(k)!.push(operatorId);
    };
    for (const op of roster as any[]) {
      const p: any = personById.get(op.person_id) || {};
      add(phoneIdx, this.phoneKey(p.phone), op.operator_id);
      add(ninIdx, ninKey(p.nin), op.operator_id);
      add(emailIdx, p.email ? String(p.email).trim().toLowerCase() : "", op.operator_id);
      add(plateIdx, op.vehicle_plate ? this.normPlate(op.vehicle_plate) : "", op.operator_id);
    }
    const regs = await this.ops.listPlatformRegistrations(platformAccountId) as any[];
    const regByPlatId = new Map(regs.map((r) => [r.platform_operator_id, r.operator_id]));
    const regByOp = new Map(regs.map((r) => [r.operator_id, r.platform_operator_id]));

    // Person-level indexes so a driver who matches a real PERSON who just isn't
    // on the operator roster (the "has a login but no operator record" case) is
    // explained, not shown as a blank no-match. Also track each person's operator
    // record status and whether they hold an operator login.
    const operatorStatusByPerson = new Map<string, string>();
    for (const op of allOperators as any[]) operatorStatusByPerson.set(op.person_id, op.operator_status);
    const operatorLoginPersons = new Set<string>(
      (users as any[]).filter((u) => u.status === "active" && Array.isArray(u.roles) && u.roles.includes("operator")).map((u) => u.person_id)
    );
    const personPhoneIdx = new Map<string, any>();
    const personNinIdx = new Map<string, any>();
    const personEmailIdx = new Map<string, any>();
    for (const p of people as any[]) {
      if (String(p.global_status || "active") !== "active") continue;
      const info = { person_id: p.person_id, name: p.display_name || p.legal_name || p.person_id };
      const ph = this.phoneKey(p.phone); if (ph && !personPhoneIdx.has(ph)) personPhoneIdx.set(ph, info);
      const pn = ninKey(p.nin); if (pn && !personNinIdx.has(pn)) personNinIdx.set(pn, info);
      const em = p.email ? String(p.email).trim().toLowerCase() : ""; if (em && !personEmailIdx.has(em)) personEmailIdx.set(em, info);
    }

    const single = (ids: string[] | undefined) => (ids && ids.length === 1 ? ids[0] : null);
    const rows: any[] = [];
    for (const rec of records) {
      const rowNo = Number((rec as any)._row);
      const platId = String((rec as any).platform_operator_id || "").trim();
      const name = String((rec as any).name || "").trim();
      const rawPhone = String((rec as any).phone || "").trim();
      const base: any = { row: rowNo, platform_operator_id: platId, name };
      if (!platId || !name || !rawPhone) {
        rows.push({ ...base, tier: "error", reason: `missing ${!platId ? "driver id" : !name ? "name" : "phone"}` });
        continue;
      }
      const phone = this.phoneKey(rawPhone);
      const nin = (rec as any).nin ? ninKey((rec as any).nin) : "";
      const email = (rec as any).email ? String((rec as any).email).trim().toLowerCase() : "";
      const plate = (rec as any).vehicle_plate ? this.normPlate(this.platePart((rec as any).vehicle_plate)) : "";
      const phoneOps = phone ? (phoneIdx.get(phone) || []) : [];
      const ninOps = nin ? (ninIdx.get(nin) || []) : [];
      const emailOps = email ? (emailIdx.get(email) || []) : [];
      const plateOps = plate ? (plateIdx.get(plate) || []) : [];
      const phoneOp = single(phoneOps), ninOp = single(ninOps), emailOp = single(emailOps), plateOp = single(plateOps);
      const matchedKeys: string[] = [];
      let candidate: string | null = null;
      let tier = "no_match";
      let reason = "";
      // Phone and NIN are the strong identity keys — the same pair the nightly
      // ingest and the operator/people importers match on; email + plate only
      // corroborate. NIN is a unique national id, so it maps on its own.
      if (phoneOp && ninOp && phoneOp !== ninOp) {
        candidate = ninOp; matchedKeys.push("nin");
        tier = "confirm"; reason = `NIN matches ${label(ninOp)} but phone matches ${label(phoneOp)} — confirm`;
      } else if (phoneOp || ninOp) {
        candidate = phoneOp || ninOp;
        if (phoneOp === candidate) matchedKeys.push("phone");
        if (ninOp === candidate) matchedKeys.push("nin");
        if (emailOp === candidate) matchedKeys.push("email");
        if (plateOp === candidate) matchedKeys.push("plate");
        const contra = (emailOp && emailOp !== candidate) || (plateOp && plateOp !== candidate);
        tier = contra ? "confirm" : "auto";
        reason = contra ? "a strong key matches one rider but plate/email another" : `${matchedKeys.join(" + ")} match`;
      } else if (emailOp && plateOp && emailOp === plateOp) {
        candidate = emailOp; matchedKeys.push("email", "plate"); tier = "auto"; reason = "email + plate agree";
      } else if (emailOp || plateOp) {
        candidate = emailOp || plateOp; matchedKeys.push(emailOp ? "email" : "plate"); tier = "confirm";
        reason = (phoneOps.length > 1 || ninOps.length > 1) ? "a strong key matches several riders; one secondary key" : "only one key matched (phone/NIN didn't)";
      } else if (phoneOps.length > 1 || ninOps.length > 1 || emailOps.length > 1 || plateOps.length > 1) {
        tier = "confirm"; reason = "a key matches several riders";
      } else {
        tier = "no_match"; reason = "no phone/NIN/email/plate match";
      }
      // Overlay existing-registration state.
      if (candidate) {
        const idHolder = regByPlatId.get(platId);
        const opCurrentId = regByOp.get(candidate);
        if (idHolder === candidate && opCurrentId === platId) {
          tier = "already"; reason = "already mapped";
        } else if (idHolder && idHolder !== candidate) {
          tier = "confirm"; reason = `this driver id is already mapped to ${label(idHolder)}`;
        } else if (opCurrentId && opCurrentId !== platId) {
          tier = "confirm"; reason = `${reason}; rider already mapped to a different id`;
        }
      }
      // No operator matched — but does this driver match a real PERSON who just
      // isn't on the operator roster? That's the common "login exists, operator
      // record was never created" gap; surface it instead of a blank no-match.
      let personMatch: any = null;
      if (!candidate && tier === "no_match") {
        const viaPhone = phone ? personPhoneIdx.get(phone) : null;
        const viaNin = nin ? personNinIdx.get(nin) : null;
        const viaEmail = email ? personEmailIdx.get(email) : null;
        const person = viaPhone || viaNin || viaEmail;
        if (person) {
          personMatch = person;
          matchedKeys.push(viaPhone ? "phone·person" : viaNin ? "nin·person" : "email·person");
          const opStatus = operatorStatusByPerson.get(person.person_id);
          tier = "no_operator";
          if (opStatus) {
            reason = `matches ${person.name}, whose operator record is ${opStatus} — reactivate it, then re-run`;
          } else {
            const hasLogin = operatorLoginPersons.has(person.person_id);
            reason = `matches ${person.name}${hasLogin ? " (has an operator login)" : ""} — not on the operator roster yet. Add them as an operator, then re-run.`;
          }
        }
      }
      rows.push({
        ...base, phone: rawPhone, email: email || null, plate: plate || null,
        suggested_operator_id: candidate, suggested_operator: candidate ? label(candidate) : null,
        person_match: personMatch ? personMatch.name : null,
        matched_keys: matchedKeys, tier, reason
      });
    }
    const count = (t: string) => rows.filter((r) => r.tier === t).length;
    return {
      platform: account.platform,
      platform_account_id: platformAccountId,
      summary: { total: rows.length, auto: count("auto"), confirm: count("confirm"), no_operator: count("no_operator"), no_match: count("no_match"), already: count("already"), error: count("error") },
      rows
    };
  }

  private report(dryRun: boolean, rows: RowReport[]): ImportReport {
    return {
      dry_run: dryRun,
      summary: {
        total: rows.length,
        create: rows.filter((r) => r.status === "create").length,
        skip: rows.filter((r) => r.status === "skip").length,
        error: rows.filter((r) => r.status === "error").length
      },
      rows
    };
  }
}
