import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, forwardRef } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import type { OpsDataScope } from "./auth.service.js";
import { AccommodationService } from "./accommodation.service.js";
import { DatabaseService } from "./database.service.js";
import { DeliveriesService } from "./deliveries.service.js";
import { OnboardingService } from "./onboarding.service.js";

type RecordBody = Record<string, unknown>;

@Injectable()
export class OpsService {
  private readonly paymentsBase = process.env.PAYMENTS_API_BASE || "http://127.0.0.1:4040";
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";
  // Each amoeba has exactly one supervisor (owned by foundation). An operator's
  // supervisor IS their amoeba's supervisor — we mirror it onto ops_operators so
  // all the existing scope/report SQL keeps working, and keep the mirror in step
  // with foundation. Cached briefly to avoid hammering the amoeba service.
  private amoebaSupervisorCache: { at: number; map: Map<string, string | null> } | null = null;
  private amoebaSiteCache: { at: number; map: Map<string, string> } | null = null;

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
    @Inject(AccommodationService) private readonly accommodation: AccommodationService,
    @Inject(forwardRef(() => DeliveriesService)) private readonly deliveries: DeliveriesService
  ) {}

  private id(prefix: string) {
    return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  }

  private now() {
    return new Date().toISOString();
  }

  // amoeba_id -> supervisor_person_id, read from foundation and cached 60s.
  private async amoebaSupervisorMap(): Promise<Map<string, string | null>> {
    const ttl = Number(process.env.FLEXI_AMOEBA_SUPERVISOR_CACHE_MS ?? 60_000);
    if (this.amoebaSupervisorCache && Date.now() - this.amoebaSupervisorCache.at < ttl) {
      return this.amoebaSupervisorCache.map;
    }
    try {
      const response = await fetch(`${this.foundationBase}/amoeba/v1/amoebas`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` },
        signal: AbortSignal.timeout(3000)
      });
      if (!response.ok) throw new Error(`amoebas ${response.status}`);
      const payload: any = await response.json();
      const map = new Map<string, string | null>();
      for (const amoeba of payload.data || payload || []) {
        map.set(amoeba.amoeba_id, amoeba.supervisor_person_id || null);
      }
      this.amoebaSupervisorCache = { at: Date.now(), map };
      return map;
    } catch {
      return this.amoebaSupervisorCache?.map || new Map();
    }
  }

  private async supervisorForAmoeba(amoebaId: unknown): Promise<string | null> {
    if (!amoebaId) return null;
    return (await this.amoebaSupervisorMap()).get(String(amoebaId)) ?? null;
  }

  // amoeba_id -> its primary site_id, read from foundation and cached 60s. Used so
  // an operator placed in an amoeba inherits that amoeba's site automatically
  // (no need to set a site per operator) — the primary site when one is flagged,
  // otherwise any active site linked to the amoeba.
  private async amoebaSiteMap(): Promise<Map<string, string>> {
    const ttl = Number(process.env.FLEXI_AMOEBA_SITE_CACHE_MS ?? 60_000);
    if (this.amoebaSiteCache && Date.now() - this.amoebaSiteCache.at < ttl) {
      return this.amoebaSiteCache.map;
    }
    try {
      const response = await fetch(`${this.foundationBase}/amoeba/v1/sites`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` },
        signal: AbortSignal.timeout(3000)
      });
      if (!response.ok) throw new Error(`sites ${response.status}`);
      const payload: any = await response.json();
      const map = new Map<string, string>();
      for (const site of payload.data || payload || []) {
        if (String(site.status || "active") !== "active") continue;
        const amoebaIds: string[] = (site.amoeba_ids && site.amoeba_ids.length) ? site.amoeba_ids : [site.amoeba_id].filter(Boolean);
        for (const aid of amoebaIds) {
          // Primary site wins; otherwise keep the first seen for the amoeba.
          if (site.is_primary || !map.has(aid)) map.set(aid, site.site_id);
        }
      }
      this.amoebaSiteCache = { at: Date.now(), map };
      return map;
    } catch {
      return this.amoebaSiteCache?.map || new Map();
    }
  }

  // Display names for an operator's site and amoeba, so the rider app never shows raw ids.
  async placeNames(operator: { site_id?: string | null; amoeba_id?: string | null }) {
    const nameOf = async (resource: "sites" | "amoebas", key: "site_id" | "amoeba_id") => {
      const id = operator[key];
      if (!id) return null;
      try {
        const response = await fetch(`${this.foundationBase}/amoeba/v1/${resource}/${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${this.serviceToken}` },
          signal: AbortSignal.timeout(3000)
        });
        return response.ok ? ((await response.json()) as any).name || null : null;
      } catch {
        return null;
      }
    };
    const [site_name, amoeba_name] = await Promise.all([nameOf("sites", "site_id"), nameOf("amoebas", "amoeba_id")]);
    return { site_name, amoeba_name };
  }

  private async siteForAmoeba(amoebaId: unknown): Promise<string | null> {
    if (!amoebaId) return null;
    return (await this.amoebaSiteMap()).get(String(amoebaId)) ?? null;
  }

  // Bring every operator's mirrored supervisor in line with its amoeba's. Cheap
  // (one UPDATE per amoeba, touching only mismatched rows); called on reads that
  // depend on supervisor grouping/scoping.
  private async syncOperatorSupervisors() {
    const map = await this.amoebaSupervisorMap();
    const timestamp = this.now();
    for (const [amoebaId, supervisor] of map) {
      await this.db.exec(
        `UPDATE ops_operators SET supervisor_person_id = $1, updated_at = $2
         WHERE amoeba_id = $3 AND COALESCE(supervisor_person_id, '') <> COALESCE($1, '')`,
        [supervisor, timestamp, amoebaId]
      );
    }
    // Backfill a missing site from the operator's amoeba (only when the operator
    // has no site of its own — never overrides a deliberately chosen site). Lets an
    // operator inherit the amoeba's site without HR setting it per operator.
    const siteMap = await this.amoebaSiteMap();
    for (const [amoebaId, siteId] of siteMap) {
      await this.db.exec(
        `UPDATE ops_operators SET site_id = $1, updated_at = $2
         WHERE amoeba_id = $3 AND site_id IS NULL`,
        [siteId, timestamp, amoebaId]
      );
    }
  }

  lagosDate(date = new Date()) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(date);
  }

  // Lagos wall clock: today's date plus minutes-since-midnight. Shared by the
  // pace/pacing engines so every "expected by now" reads the same clock.
  lagosClock(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date);
    const minutes = Number(parts.find((part) => part.type === "hour")?.value) * 60
      + Number(parts.find((part) => part.type === "minute")?.value);
    return { today: this.lagosDate(date), minutes };
  }

  // The working day a closeout belongs to. An evening window that runs past
  // midnight (18:00–04:00) is still closing the day that just ended.
  closeoutDay(today: string, hour: number, startHour: number, endHour: number) {
    if (startHour <= endHour || hour >= endHour) return today;
    return new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  }

  // Pay class for delivery attribution. Explicit wins; otherwise a "driver"
  // operator_type maps to driver, everything else (riders on bikes) to rider.
  private operatorClassOf(explicit: unknown, operatorType: unknown): "rider" | "driver" {
    const value = String(explicit || "").toLowerCase();
    if (value === "rider" || value === "driver") return value;
    return String(operatorType || "").toLowerCase() === "driver" ? "driver" : "rider";
  }

  // HR owns the rider/driver determination (users.operator_class in identity,
  // set at onboarding). Ops never chooses it — this looks it up so an ops
  // record can't drift from HR. Returns null when HR has no class on file.
  private async hrOperatorClassFor(personId: string): Promise<"rider" | "driver" | null> {
    try {
      const response = await fetch(`${this.foundationBase}/identity/v1/users`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` }
      });
      if (!response.ok) return null;
      const body: any = await response.json();
      const user = (body.data || []).find((u: any) => u.person_id === personId);
      const cls = String(user?.operator_class || "").toLowerCase();
      return cls === "rider" || cls === "driver" ? cls : null;
    } catch {
      return null;
    }
  }

  private date(value: unknown) {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
      throw new BadRequestException("record_date must be a valid YYYY-MM-DD date.");
    }
    return text;
  }

  private number(value: unknown, field: string, nullable = false) {
    if ((value === null || value === undefined || value === "") && nullable) return null;
    const result = Number(value ?? 0);
    if (!Number.isFinite(result) || result < 0) throw new BadRequestException(`${field} must be a non-negative number.`);
    return result;
  }

  // Normalise a DATE column (the DB driver may hand it back as a JS Date) to a
  // plain YYYY-MM-DD string for safe comparison against our date strings.
  private dateOnly(value: unknown): string | null {
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
  }

  // Accommodated daily target: blank/null means "same as the standard target".
  private accommodatedTarget(value: unknown) {
    if (value === null || value === undefined || value === "") return null;
    return this.number(value, "daily_target_accommodated_ngn");
  }

  private signedNumber(value: unknown, field: string) {
    const result = Number(value ?? 0);
    if (!Number.isFinite(result)) throw new BadRequestException(`${field} must be a number.`);
    return result;
  }

  private checkpoints(value: unknown) {
    if (!Array.isArray(value) || value.length < 2) throw new BadRequestException("checkpoints must contain at least two entries.");
    return value.map((item: any) => {
      if (!/^\d{2}:\d{2}$/.test(String(item?.time || ""))) throw new BadRequestException("Each checkpoint requires time in HH:MM format.");
      const expectedPct = Number(this.number(item.expected_pct, "expected_pct"));
      if (expectedPct > 100) throw new BadRequestException("expected_pct cannot exceed 100.");
      return { time: item.time, expected_pct: expectedPct };
    }).sort((a, b) => a.time.localeCompare(b.time));
  }

  // Resolves a from/to operating-date range. A single record_date (legacy
  // callers) collapses to a one-day range; both bounds default to today in
  // Lagos. Reversed bounds are swapped, and ranges are capped at 92 days.
  dateRange(filters: { record_date?: string; date_from?: string; date_to?: string }) {
    const single = filters.record_date;
    let from = this.date(filters.date_from || single || this.lagosDate());
    let to = this.date(filters.date_to || single || this.lagosDate());
    if (from > to) [from, to] = [to, from];
    const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
    if (days > 92) throw new BadRequestException("Date range cannot exceed 92 days.");
    return { from, to, days };
  }

  private rangeDays(from: string, days: number) {
    return Array.from({ length: days }, (_, index) => {
      const date = new Date(`${from}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
  }

  expectedPct(checkpoints: any[], recordDate: string) {
    const today = this.lagosDate();
    if (recordDate < today) return 100;
    if (recordDate > today) return 0;
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date());
    const currentMinutes = Number(parts.find((part) => part.type === "hour")?.value) * 60
      + Number(parts.find((part) => part.type === "minute")?.value);
    const points = checkpoints.map((item) => {
      const [hour, minute] = item.time.split(":").map(Number);
      return { minutes: hour * 60 + minute, pct: Number(item.expected_pct) };
    });
    if (currentMinutes <= points[0].minutes) return points[0].pct * currentMinutes / Math.max(1, points[0].minutes);
    for (let index = 1; index < points.length; index++) {
      if (currentMinutes <= points[index].minutes) {
        const previous = points[index - 1];
        const current = points[index];
        const ratio = (currentMinutes - previous.minutes) / (current.minutes - previous.minutes);
        return previous.pct + ((current.pct - previous.pct) * ratio);
      }
    }
    return 100;
  }

  // Sum per-day targets across a date range. Each day carries its own ramp step and
  // its own intraday share; days before the operator went live (started=false)
  // contribute nothing, and an off-path (unmapped) operator sums to zero. Pure except
  // for expectedPct, which keys off "today" — every past day is a full 100%.
  operatorRangeTarget(
    baseTarget: number,
    dates: string[],
    rampFor: (date: string) => { started: boolean; multiplier: number; info: any | null },
    checkpoints: any[] | null,
    onPath = true
  ): { fullTarget: number; expected: number; expectedPct: number; lastDaily: number; lastRampInfo: any | null; activeDays: number } {
    let fullTarget = 0, expected = 0, lastDaily = 0, activeDays = 0;
    let lastRampInfo: any | null = null;
    if (onPath && baseTarget > 0) {
      for (const d of dates) {
        const ramp = rampFor(d);
        if (!ramp.started) continue; // not live yet on this day
        const dailyTarget = Math.round(ramp.multiplier * baseTarget);
        const pct = checkpoints ? this.expectedPct(checkpoints, d) : 100;
        fullTarget += dailyTarget;
        expected += dailyTarget * pct / 100;
        lastDaily = dailyTarget;
        lastRampInfo = ramp.info;
        activeDays += 1;
      }
    }
    const expectedPct = fullTarget > 0 ? (expected / fullTarget) * 100 : 100;
    return { fullTarget, expected, expectedPct, lastDaily, lastRampInfo, activeDays };
  }

  paceStatus(actual: number, expected: number, target: number, warning: number, critical: number) {
    if (!target || expected <= 0) return { pace_status: "not_available", pace_variance_pct: null };
    const variance = ((actual - expected) / expected) * 100;
    const status = variance >= 5 ? "ahead" : variance >= -warning ? "on_track" : variance >= -critical ? "behind" : "at_risk";
    return { pace_status: status, pace_variance_pct: Math.round(variance * 10) / 10 };
  }

  async cached(key: string) {
    return this.db.one<{ status: number; body: RecordBody }>(
      "SELECT status, body FROM ops_idempotency_records WHERE idempotency_key = $1",
      [key]
    );
  }

  async remember(key: string, status: number, body: RecordBody) {
    await this.db.exec(
      "INSERT INTO ops_idempotency_records (idempotency_key, status, body, created_at) VALUES ($1, $2, $3, $4)",
      [key, status, body, this.now()]
    );
  }

  async audit(action: string, entityType: string, entityId: string, before: unknown, after: unknown, actorPersonId = "person_system") {
    await this.db.exec(
      `INSERT INTO ops_audit_entries
        (audit_id, actor_person_id, actor_type, action, entity_type, entity_id, before_state, after_state, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [this.id("audit"), actorPersonId, actorPersonId === "person_system" ? "service" : "human", action, entityType, entityId, before, after, this.now()]
    );
  }

  private async isAccountingPeriodClosed(recordDate: string) {
    try {
      const response = await fetch(`${this.paymentsBase}/payments/v1/accounting-period-closes`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` },
        signal: AbortSignal.timeout(1200)
      });
      if (!response.ok) return false;
      const body: any = await response.json();
      return (body.data || []).some((close: any) => {
        const parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Africa/Lagos",
          year: "numeric",
          month: "2-digit",
          day: "2-digit"
        }).format(new Date(close.period_start));
        return parts === recordDate;
      });
    } catch {
      return false;
    }
  }

  private addScope(clauses: string[], params: unknown[], scope: OpsDataScope, alias = "o") {
    if (scope.unrestricted) return;
    const visible: string[] = [];
    if (scope.person_id) {
      params.push(scope.person_id);
      visible.push(`${alias}.person_id = $${params.length}`);
    }
    if (scope.supervisor_person_id) {
      params.push(scope.supervisor_person_id);
      visible.push(`${alias}.supervisor_person_id = $${params.length}`);
    }
    if (scope.amoeba_ids?.length) {
      const placeholders = scope.amoeba_ids.map((id) => {
        params.push(id);
        return `$${params.length}`;
      });
      visible.push(`${alias}.amoeba_id IN (${placeholders.join(", ")})`);
    }
    if (scope.site_ids?.length) {
      const placeholders = scope.site_ids.map((id) => {
        params.push(id);
        return `$${params.length}`;
      });
      visible.push(`${alias}.site_id IN (${placeholders.join(", ")})`);
    }
    if (scope.supervisor_person_ids?.length) {
      const placeholders = scope.supervisor_person_ids.map((id) => {
        params.push(id);
        return `$${params.length}`;
      });
      visible.push(`${alias}.supervisor_person_id IN (${placeholders.join(", ")})`);
    }
    if (visible.length) clauses.push(`(${visible.join(" OR ")})`);
  }

  async listOperators(filters: { status?: string; amoeba_id?: string }, scope: OpsDataScope = {}) {
    await this.syncOperatorSupervisors();
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`o.operator_status = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT o.*, v.plate AS vehicle_plate,
        COALESCE(json_agg(json_build_object(
          'registration_id', r.registration_id,
          'platform_account_id', r.platform_account_id,
          'platform', pa.platform,
          'platform_display_name', pa.display_name,
          'platform_operator_id', r.platform_operator_id,
          'registration_status', r.registration_status
        )) FILTER (WHERE r.registration_id IS NOT NULL), '[]') AS platform_registrations
       FROM ops_operators o
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       LEFT JOIN ops_operator_platform_accounts r ON r.operator_id = o.operator_id
       LEFT JOIN ops_platform_accounts pa ON pa.platform_account_id = r.platform_account_id
       ${where}
       GROUP BY o.operator_id, v.plate
       ORDER BY o.created_at ASC`,
      params
    );
  }

  async getOperator(operatorId: string, scope: OpsDataScope = {}) {
    const rows = await this.listOperators({}, scope);
    const operator = rows.find((item: any) => item.operator_id === operatorId);
    if (!operator) throw new NotFoundException("Operator not found.");
    return operator;
  }

  // Reset an operator's sign-in PIN. Authorization is by data scope: a
  // supervisor can only act on operators in the amoebas they supervise
  // (getOperator throws otherwise); the identity service issues the new PIN.
  async resetOperatorPin(operatorId: string, scope: OpsDataScope, actorPersonId: string) {
    const operator: any = await this.getOperator(operatorId, scope);
    const usersResponse = await fetch(`${this.foundationBase}/identity/v1/users`, {
      headers: { Authorization: `Bearer ${this.serviceToken}` }
    });
    if (!usersResponse.ok) throw new BadRequestException("Could not reach the identity service to reset the PIN.");
    const usersBody: any = await usersResponse.json();
    const user = (usersBody.data || []).find((item: any) => item.person_id === operator.person_id && item.status === "active");
    if (!user) throw new BadRequestException("This operator has no active login account yet — create one in the HR console first.");
    const resetResponse = await fetch(`${this.foundationBase}/identity/v1/users/${user.user_id}/reset-pin`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.serviceToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": this.id("pinreset")
      },
      body: JSON.stringify({ reset_by: actorPersonId })
    });
    if (!resetResponse.ok) throw new BadRequestException("The identity service rejected the PIN reset.");
    const resetBody: any = await resetResponse.json();
    return { operator_id: operatorId, person_id: operator.person_id, pin: resetBody.pin };
  }

  // Active owner/admin/manager persons, for company-level escalations (e.g. a
  // missing closeout). Read from the identity service; empty on any failure.
  async managementRecipients(): Promise<string[]> {
    try {
      const response = await fetch(`${this.foundationBase}/identity/v1/users`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` }
      });
      if (!response.ok) return [];
      const body: any = await response.json();
      return (body.data || [])
        .filter((user: any) => user.status === "active" && (user.roles || []).some((role: string) => ["owner", "admin", "manager"].includes(role)))
        .map((user: any) => user.person_id);
    } catch {
      return [];
    }
  }

  // Unmapped platform drivers with retained (quarantined) revenue, grouped per
  // driver. The ops-admin/HR work queue — onboard + map these so their data (held
  // here) can be replayed. status defaults to 'pending'.
  async listUnmatchedDrivers(filters: { status?: string } = {}) {
    const status = filters.status || "pending";
    return this.db.many<any>(
      `SELECT platform, platform_account_id, platform_operator_id,
        max(driver_name) AS driver_name, max(driver_phone) AS driver_phone, max(vehicle_plate) AS vehicle_plate,
        count(*) AS days, sum(occurrences) AS occurrences,
        min(record_date)::text AS first_date, max(record_date)::text AS last_date,
        round(sum(COALESCE((payload->>'net_earnings_ngn')::numeric, 0))) AS net_ngn,
        bool_or(alerted_at IS NOT NULL) AS alerted
       FROM ops_unmatched_platform_records
       WHERE status = $1
       GROUP BY platform, platform_account_id, platform_operator_id
       ORDER BY last_date DESC, occurrences DESC`,
      [status]
    );
  }

  // Every operator↔platform registration (ride platforms), with the operator's
  // amoeba and the last day we saw activity on that platform. Powers the Mapping
  // surface's registry, coverage tiles and wrong-platform detection. Ops-admin/HR.
  async listAllPlatformRegistrations() {
    return this.db.many<any>(
      `SELECT r.registration_id, r.operator_id, r.platform_account_id, r.platform_operator_id,
         r.registration_status, pa.platform, pa.display_name AS platform_name,
         o.person_id, o.amoeba_id, o.operator_status,
         (SELECT max(d.record_date)::text FROM ops_platform_daily_records d
            WHERE d.operator_id = r.operator_id AND d.platform_account_id = r.platform_account_id) AS last_activity
       FROM ops_operator_platform_accounts r
       JOIN ops_platform_accounts pa ON pa.platform_account_id = r.platform_account_id
       JOIN ops_operators o ON o.operator_id = r.operator_id
       ORDER BY pa.platform, r.operator_id`
    );
  }

  // Explicitly drop a quarantined driver's retained revenue (not our rider, test
  // noise, duplicate) WITH a reason and an audit entry — instead of silently
  // "resolving" it to nobody, which loses revenue without a trace.
  async dismissUnmatchedDriver(body: RecordBody, actorPersonId: string) {
    const platformAccountId = String(body.platform_account_id || "");
    const platformOperatorId = String(body.platform_operator_id || "");
    const reason = String(body.reason || "").trim();
    if (!platformAccountId || !platformOperatorId) {
      throw new BadRequestException("platform_account_id and platform_operator_id are required.");
    }
    if (!reason) throw new BadRequestException("A reason is required to dismiss quarantined revenue.");
    const pending = await this.db.many<any>(
      "SELECT unmatched_id FROM ops_unmatched_platform_records WHERE platform_account_id = $1 AND platform_operator_id = $2 AND status = 'pending'",
      [platformAccountId, platformOperatorId]
    );
    if (!pending.length) throw new BadRequestException("No pending quarantined records for that driver.");
    const now = this.now();
    await this.db.exec(
      "UPDATE ops_unmatched_platform_records SET status = 'dismissed', resolved_at = $3, updated_at = $3 WHERE platform_account_id = $1 AND platform_operator_id = $2 AND status = 'pending'",
      [platformAccountId, platformOperatorId, now]
    );
    await this.audit(
      "unmatched_driver.dismissed", "unmatched_platform_record", `${platformAccountId}:${platformOperatorId}`,
      { pending: pending.length }, { reason }, actorPersonId
    );
    return { dismissed: pending.length, reason };
  }

  // Active owner/admin persons — the ops-admin + HR tier (both consoles are run by
  // the admin roles; there is no separate 'hr' role). Used to alert on things only
  // they can resolve, e.g. an unmapped platform driver whose amoeba is unknown.
  async adminRecipients(): Promise<string[]> {
    try {
      const response = await fetch(`${this.foundationBase}/identity/v1/users`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` }
      });
      if (!response.ok) return [];
      const body: any = await response.json();
      return (body.data || [])
        .filter((user: any) => user.status === "active" && (user.roles || []).some((role: string) => ["owner", "admin"].includes(role)))
        .map((user: any) => user.person_id);
    } catch {
      return [];
    }
  }

  async createOperator(body: RecordBody) {
    // amoeba_id / site_id are optional: an operator can be onboarded unassigned
    // and placed into an amoeba later from the ops-admin roster.
    if (!body.person_id) throw new BadRequestException("person_id is required.");
    if (await this.db.one("SELECT operator_id FROM ops_operators WHERE person_id = $1", [body.person_id])) {
      throw new ConflictException("This person already has an Ops operator record.");
    }
    // Rider vs driver is HR's determination (users.operator_class, set at
    // onboarding) — ops never picks it, so the record can't drift from HR.
    // Use HR's live value; fall back to an explicit class from a trusted internal
    // caller (contract approval / importer) only when identity is unreachable.
    const hrClass = await this.hrOperatorClassFor(String(body.person_id));
    const provided = body.operator_class != null || body.operator_type != null;
    const operatorClass = hrClass || (provided ? this.operatorClassOf(body.operator_class, body.operator_type) : null);
    if (!operatorClass) {
      throw new BadRequestException(
        "This person has no rider/driver classification in HR. Set it in the HR console (grant or edit the Operator role) before adding them to an amoeba."
      );
    }
    const timestamp = this.now();
    const operator = {
      operator_id: this.id("operator"),
      person_id: body.person_id,
      // operator_type mirrors the HR class (no separate ops-chosen type).
      operator_type: operatorClass,
      operator_class: operatorClass,
      operator_status: body.operator_status || "pending_activation",
      amoeba_id: body.amoeba_id || null,
      // Inherit the amoeba's site when none is given explicitly.
      site_id: body.site_id || (body.amoeba_id ? await this.siteForAmoeba(body.amoeba_id) : null),
      supervisor_person_id: await this.supervisorForAmoeba(body.amoeba_id),
      vehicle_id: body.vehicle_id || null,
      daily_revenue_target_ngn: body.daily_revenue_target_ngn ?? null,
      activated_at: body.operator_status === "active" ? timestamp : null,
      // Immutable first-activation anchor for the once-in-a-lifetime ramp (see
      // ramp_anchor_date in database.service). Set the same as activated_at here;
      // updateOperator sets it on first activation and never overwrites it after.
      ramp_anchor_date: body.operator_status === "active" ? timestamp : null,
      deactivated_at: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    if (operator.vehicle_id) await this.assertVehicleAssignable(operator.vehicle_id as string | null, null);
    await this.db.exec(
      `INSERT INTO ops_operators
        (operator_id, person_id, operator_type, operator_class, operator_status, amoeba_id, site_id,
         supervisor_person_id, vehicle_id, daily_revenue_target_ngn, activated_at,
         ramp_anchor_date, deactivated_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      Object.values(operator)
    );
    await this.audit("operator.created", "operator", operator.operator_id, null, operator);
    // Active-with-vehicle operators are auto-placed into their week's cohort.
    await this.onboarding.ensureCohortForOperator(operator.operator_id, this.lagosDate());
    return this.getOperator(operator.operator_id);
  }

  // A vehicle can be held by only one active operator at a time. Blocks assigning
  // a vehicle another active operator already holds (excluding the operator being
  // saved). Operators leaving active status don't contend for the vehicle.
  private async assertVehicleAssignable(vehicleId: string | null, operatorId: string | null) {
    if (!vehicleId) return;
    // A warehouse (unassigned) vehicle has no amoeba and cannot be given to an
    // operator until it has been allocated to one.
    const vehicle: any = await this.db.one("SELECT amoeba_id FROM ops_vehicles WHERE vehicle_id = $1", [vehicleId]);
    if (vehicle && !vehicle.amoeba_id) {
      throw new ConflictException("That vehicle is unassigned (in the warehouse). Allocate it to an amoeba before assigning it to an operator.");
    }
    const holder: any = operatorId
      ? await this.db.one("SELECT operator_id FROM ops_operators WHERE vehicle_id = $1 AND operator_status = 'active' AND operator_id <> $2", [vehicleId, operatorId])
      : await this.db.one("SELECT operator_id FROM ops_operators WHERE vehicle_id = $1 AND operator_status = 'active'", [vehicleId]);
    if (holder) throw new ConflictException("That vehicle is already assigned to another active operator.");
  }

  async updateOperator(operatorId: string, body: RecordBody) {
    const current: any = await this.getOperator(operatorId);
    // operator_type / operator_class are deliberately NOT editable here: the
    // rider/driver class is HR's call (users.operator_class) and is set once at
    // creation, so ops can never change it after the fact.
    const allowed = ["operator_status", "amoeba_id", "site_id", "vehicle_id", "daily_revenue_target_ngn"];
    const updated: any = { ...current };
    for (const key of allowed) if (key in body) updated[key] = body[key];
    // amoeba_id / site_id / vehicle_id are nullable — treat an empty string as "unassign".
    for (const key of ["amoeba_id", "site_id", "vehicle_id"]) if (updated[key] === "") updated[key] = null;
    // A site belongs to an amoeba, so unassigning the amoeba clears the site too.
    if (!updated.amoeba_id) updated.site_id = null;
    // Inherit the amoeba's site when the operator is in an amoeba but has no site
    // set — so HR needn't pick a site per operator once the amoeba has one.
    if (updated.amoeba_id && !updated.site_id) updated.site_id = await this.siteForAmoeba(updated.amoeba_id);
    // Supervisor is derived from the amoeba, never set per operator.
    updated.supervisor_person_id = await this.supervisorForAmoeba(updated.amoeba_id);
    updated.updated_at = this.now();
    if (updated.operator_status === "active" && current.operator_status !== "active") {
      // Activation is gated by the contract: an operator in the contract flow goes
      // live only via manager approval (approveContract), which enforces accepted
      // contract + guarantor + approver≠creator. It can't be done by flipping the
      // status here. Grandfathered/legacy operators (no contract row) are unaffected.
      const contract = await this.contractRow(current.person_id);
      if (contract && contract.status !== "accepted") {
        throw new ConflictException("This operator's contract isn't approved yet — they go live when a manager approves them in the approvals queue, not from the roster.");
      }
      updated.activated_at = updated.updated_at;
      // The ramp anchor is set ONCE, on first activation, and never moved again —
      // reactivation must not restart a once-in-a-lifetime ramp.
      if (!updated.ramp_anchor_date) updated.ramp_anchor_date = updated.updated_at;
    }
    if (["inactive", "suspended"].includes(updated.operator_status) && !["inactive", "suspended"].includes(current.operator_status)) {
      updated.deactivated_at = updated.updated_at;
    }
    // Housing now lives on the site: an operator is simply "accommodated", capped
    // by their site's beds. Leaving active status frees the bed; toggling it, or
    // moving an accommodated operator to another site, is capacity-checked (hard
    // block). The legacy unit pointer is cleared on any accommodation change.
    if (["inactive", "suspended"].includes(updated.operator_status)) {
      updated.accommodated = false;
      updated.accommodation_unit_id = null;
      // Deactivation removes the operator from their amoeba (and site/supervisor) so
      // they no longer appear as a team member anywhere; reactivation re-assigns them.
      // Remember the amoeba they are leaving so their dated revenue still credits that
      // team in historical reports (see last_amoeba_id / amoebaDailyRollup).
      if (current.amoeba_id) updated.last_amoeba_id = current.amoeba_id;
      updated.amoeba_id = null;
      updated.site_id = null;
      updated.supervisor_person_id = null;
    } else if ("accommodated" in body) {
      updated.accommodated = await this.accommodation.assertCanHouse(operatorId, updated.site_id, Boolean(body.accommodated));
      updated.accommodation_unit_id = null;
    } else if ("site_id" in body && updated.accommodated && body.site_id !== current.site_id) {
      await this.accommodation.assertCanHouse(operatorId, updated.site_id, true);
    }
    if ("vehicle_id" in body && updated.vehicle_id) {
      await this.assertVehicleAssignable(updated.vehicle_id, operatorId);
    }
    await this.db.exec(
      `UPDATE ops_operators SET
        operator_type = $2, operator_status = $3, amoeba_id = $4, site_id = $5,
        supervisor_person_id = $6, vehicle_id = $7, daily_revenue_target_ngn = $8,
        activated_at = $9, deactivated_at = $10, operator_class = $12,
        accommodation_unit_id = $13, accommodated = $14, last_amoeba_id = $15,
        ramp_anchor_date = $16,
        updated_at = $11
       WHERE operator_id = $1`,
      [
        operatorId,
        updated.operator_type,
        updated.operator_status,
        updated.amoeba_id,
        updated.site_id,
        updated.supervisor_person_id,
        updated.vehicle_id,
        updated.daily_revenue_target_ngn,
        updated.activated_at,
        updated.deactivated_at,
        updated.updated_at,
        updated.operator_class || "rider",
        updated.accommodation_unit_id ?? null,
        !!updated.accommodated,
        updated.last_amoeba_id ?? null,
        updated.ramp_anchor_date ?? null
      ]
    );
    await this.audit("operator.updated", "operator", operatorId, current, body);
    // Auto-place into the week's cohort once active-with-vehicle (idempotent).
    await this.onboarding.ensureCohortForOperator(operatorId, this.lagosDate());
    return this.getOperator(operatorId);
  }

  // ---- Operator contract gating & activation (spec: docs/operator-contract-activation-spec.md) ----

  private async allPeople(): Promise<any[]> {
    try {
      const res = await fetch(`${this.foundationBase}/identity/v1/people`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` }
      });
      if (!res.ok) return [];
      const body: any = await res.json();
      return body.data || [];
    } catch {
      return [];
    }
  }

  private async fetchPerson(personId: string): Promise<any | null> {
    return (await this.allPeople()).find((p: any) => p.person_id === personId) || null;
  }

  // What the operator PWA should show post-login. operator_status stays the live/
  // not-live authority; the guarantor PDF is the first hard precondition (GATE 1).
  private async activeTemplateFor(operatorClass: string): Promise<any | null> {
    return this.db.one(
      `SELECT * FROM ops_contract_templates WHERE operator_class = $1 AND status = 'active' ORDER BY version DESC LIMIT 1`,
      [operatorClass]
    );
  }

  // Fill {{merge}} placeholders from the foundation person (all merge fields, incl.
  // address + licence, live on the person). Unknown placeholders are left intact so a
  // template typo is visible, not silently blanked.
  private renderContractBody(body: string, person: any, operatorClass: string): string {
    const map: Record<string, string> = {
      legal_name: person?.legal_name || person?.display_name || "",
      residential_address: person?.residential_address || "",
      nin: person?.nin || "",
      drivers_licence_no: person?.drivers_licence_no || "",
      phone: person?.phone || "",
      effective_date: this.lagosDate(),
      operator_class: operatorClass || ""
    };
    return String(body || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (k in map ? map[k] : `{{${k}}}`));
  }

  private async allUsers(): Promise<any[]> {
    try {
      const res = await fetch(`${this.foundationBase}/identity/v1/users`, { headers: { Authorization: `Bearer ${this.serviceToken}` } });
      if (!res.ok) return [];
      const body: any = await res.json();
      return body.data || [];
    } catch {
      return [];
    }
  }

  private async fetchUser(personId: string): Promise<any | null> {
    return (await this.allUsers()).find((u: any) => u.person_id === personId && u.status === "active") || null;
  }

  // Guarantor PDF now attaches to the PERSON (uploadable by HR any time); it blocks approval.
  private async guarantorPresent(personId: string): Promise<boolean> {
    const row = await this.db.one(
      `SELECT 1 AS ok FROM ops_document_links WHERE owner_type = 'person' AND owner_id = $1 AND doc_type = 'guarantor_form' AND active LIMIT 1`,
      [personId]
    );
    return !!row;
  }

  private async contractRow(personId: string): Promise<any | null> {
    return this.db.one(`SELECT * FROM ops_operator_contracts WHERE person_id = $1`, [personId]);
  }

  // The PWA contract screen, keyed on the signed-in operator (person+user) — NOT on an
  // ops_operators record (which doesn't exist until approval). A user is "in the flow"
  // when they hold the operator role AND have an operator_class set (new operators);
  // existing operators have no class and are ungated.
  async myContract(actor: any) {
    const isOperator = (actor.roles || []).includes("operator")
      || (actor.role_assignments || []).some((a: any) => a.role === "operator");
    const operatorClass = actor.operator_class || null;
    if (!isOperator || !operatorClass) return { gate: { state: "active", message: null }, contract: null };
    const row = await this.contractRow(actor.person_id);
    if (row?.status === "accepted") return { gate: { state: "active", message: null }, contract: null };
    if (row?.status === "rejected") return { gate: { state: "blocked", message: "Your onboarding was not approved. Please contact HR." }, contract: null };
    if (row?.status === "awaiting_approval") return { gate: { state: "awaiting_approval", message: "Your contract is accepted and awaiting final approval." }, contract: null };
    const tpl: any = await this.activeTemplateFor(operatorClass);
    if (!tpl) return { gate: { state: "no_template", message: "Your agreement is not ready yet. Please contact HR." }, contract: null };
    const person = await this.fetchPerson(actor.person_id);
    return {
      gate: { state: "awaiting_acceptance", message: null },
      contract: { template_id: tpl.template_id, version: tpl.version, title: tpl.title, rendered_body: this.renderContractBody(tpl.body, person, operatorClass) }
    };
  }

  // The operator accepts their own agreement (no assisted acceptance). Creates the
  // immutable contract row (frozen rendered text + hash) and moves to awaiting_approval.
  async acceptMyContract(actor: any, ip: string | null, device: string | null) {
    const isOperator = (actor.roles || []).includes("operator");
    const operatorClass = actor.operator_class || null;
    if (!isOperator || !operatorClass) throw new BadRequestException("No contract is pending for this account.");
    const existing = await this.contractRow(actor.person_id);
    if (existing?.status === "rejected") throw new BadRequestException("Your onboarding was not approved.");
    if (existing) throw new BadRequestException("Your contract is not awaiting acceptance.");
    const tpl: any = await this.activeTemplateFor(operatorClass);
    if (!tpl) throw new BadRequestException("Your agreement is not ready yet. Please contact HR.");
    const person = await this.fetchPerson(actor.person_id);
    const rendered = this.renderContractBody(tpl.body, person, operatorClass);
    const hash = createHash("sha256").update(rendered).digest("hex");
    const timestamp = this.now();
    const user = await this.fetchUser(actor.person_id);
    const row = {
      contract_id: this.id("ctr"),
      person_id: actor.person_id,
      operator_class: operatorClass,
      status: "awaiting_approval",
      template_id: tpl.template_id,
      template_version: tpl.version,
      template_hash: hash,
      rendered_body: rendered,
      accepted_at: timestamp,
      accepted_ip: ip,
      accepted_device: device,
      created_by: user?.created_by || null,
      approved_by: null,
      approved_at: null,
      rejected_by: null,
      rejected_at: null,
      rejection_reason: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_operator_contracts
        (contract_id, person_id, operator_class, status, template_id, template_version, template_hash, rendered_body,
         accepted_at, accepted_ip, accepted_device, created_by, approved_by, approved_at, rejected_by, rejected_at,
         rejection_reason, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      Object.values(row)
    );
    await this.audit("operator.contract_accepted", "operator_contract", row.contract_id, null,
      { operator_class: operatorClass, template_id: tpl.template_id, version: tpl.version }, actor.person_id);
    return { ok: true, status: "awaiting_approval" };
  }

  // Final approver activates. Requires guarantor on the person + approver ≠ creator.
  // On approval the operational (unassigned, active) operator record is created so the
  // operator can use the app; the ops-supervisor assigns amoeba/vehicle afterwards.
  async approveContract(personId: string, actorPersonId: string, actorIsSystemAdmin = false) {
    const row: any = await this.contractRow(personId);
    if (!row) throw new BadRequestException("This operator has not accepted a contract yet.");
    if (row.status === "rejected") throw new BadRequestException("This operator was rejected and cannot be approved.");
    if (row.status === "accepted") throw new BadRequestException("This operator is already approved.");
    if (row.status !== "awaiting_approval") throw new BadRequestException("This operator is not awaiting approval.");
    if (!(await this.guarantorPresent(personId))) {
      throw new BadRequestException("Guarantor documentation is incomplete — upload it on the person record before approving.");
    }
    // Separation-of-duties: a normal approver can't approve an operator they created.
    // Owner/root (system admin) overrides this — they override every onboarding guard
    // except the guarantor-on-file requirement (owner decision 26 Nov 2026).
    if (!actorIsSystemAdmin && row.created_by && row.created_by === actorPersonId) {
      throw new ForbiddenException("You created this operator, so someone else holding operator:approve must approve it.");
    }
    const timestamp = this.now();
    await this.db.exec(
      `UPDATE ops_operator_contracts SET status = 'accepted', approved_by = $2, approved_at = $3, updated_at = $3 WHERE person_id = $1`,
      [personId, actorPersonId, timestamp]
    );
    const existingOp: any = await this.db.one("SELECT operator_id, operator_status FROM ops_operators WHERE person_id = $1", [personId]);
    if (!existingOp) {
      await this.createOperator({ person_id: personId, operator_type: row.operator_class, operator_class: row.operator_class, operator_status: "active" });
    } else if (existingOp.operator_status !== "active") {
      // A pending record already exists (onboarded with a prospective amoeba so this
      // approver could see it). Approval is what makes it live — activate it now.
      // The contract was just set to 'accepted' above, so the activation gate passes.
      await this.updateOperator(existingOp.operator_id, { operator_status: "active" });
    }
    await this.audit("operator.contract_approved", "operator_contract", row.contract_id, { status: row.status },
      { approved_by: actorPersonId }, actorPersonId);
    return { ok: true, status: "accepted" };
  }

  // Rejection is terminal.
  async rejectContract(personId: string, actorPersonId: string, reason: string | null) {
    const row: any = await this.contractRow(personId);
    if (!row) throw new BadRequestException("This operator has not accepted a contract yet.");
    if (row.status === "accepted") throw new BadRequestException("An approved operator cannot be rejected here.");
    if (row.status === "rejected") throw new BadRequestException("This operator is already rejected.");
    const timestamp = this.now();
    await this.db.exec(
      `UPDATE ops_operator_contracts SET status = 'rejected', rejected_by = $2, rejected_at = $3, rejection_reason = $4, updated_at = $3 WHERE person_id = $1`,
      [personId, actorPersonId, timestamp, reason ? String(reason).slice(0, 500) : null]
    );
    await this.audit("operator.contract_rejected", "operator_contract", row.contract_id, { status: row.status },
      { rejected_by: actorPersonId, reason }, actorPersonId);
    return { ok: true, status: "rejected" };
  }

  // Approvals queue — operators who accepted and await approval. Visible to owner + any
  // operator:approve holder (no amoeba scoping). Carries the guarantor flag.
  async listContractApprovals() {
    const rows = await this.db.many<any>(`SELECT * FROM ops_operator_contracts WHERE status = 'awaiting_approval' ORDER BY accepted_at ASC`);
    const people = await this.allPeople();
    const nameOf = (pid: string) => {
      const p = people.find((x: any) => x.person_id === pid);
      return p ? (p.display_name || p.legal_name || pid) : pid;
    };
    const out: any[] = [];
    for (const r of rows) {
      out.push({
        person_id: r.person_id,
        name: nameOf(r.person_id),
        operator_class: r.operator_class,
        accepted_at: r.accepted_at,
        guarantor_present: await this.guarantorPresent(r.person_id)
      });
    }
    return out;
  }

  // Contract status per person — for HR's inline status column on the Users list.
  async listContractStatuses() {
    return this.db.many<any>(`SELECT person_id, operator_class, status, accepted_at, approved_at, rejected_at FROM ops_operator_contracts`);
  }

  // Guarantor PDF is attached to the PERSON (owner_type='person', doc_type='guarantor_form').
  // One row per person who has an active guarantor on file, carrying the link_id so the
  // HR People list can both flag "on file" and link straight to the document.
  async listGuarantorStatus() {
    return this.db.many<any>(
      `SELECT DISTINCT ON (l.owner_id)
              l.owner_id AS person_id, l.link_id, l.label,
              l.created_at AS uploaded_at, m.content_type
         FROM ops_document_links l
         JOIN ops_media_files m ON m.media_id = l.media_id
        WHERE l.owner_type = 'person' AND l.doc_type = 'guarantor_form' AND l.active
        ORDER BY l.owner_id, l.created_at DESC`
    );
  }

  async listContractTemplates() {
    return this.db.many(`SELECT template_id, operator_class, version, title, status, effective_from, created_by, created_at, updated_at
       FROM ops_contract_templates ORDER BY operator_class ASC, version DESC`);
  }

  // System-admin uploads/publishes a master. A new create activates by default and
  // retires the previous active version for that class (one active per class).
  async createContractTemplate(body: RecordBody, actorPersonId: string) {
    const operatorClass = String(body.operator_class || "").toLowerCase();
    if (!["rider", "driver"].includes(operatorClass)) throw new BadRequestException("operator_class must be rider or driver.");
    const tplBody = String(body.body || "").trim();
    if (!tplBody) throw new BadRequestException("Template body is required.");
    const timestamp = this.now();
    const last: any = await this.db.one(`SELECT max(version) AS v FROM ops_contract_templates WHERE operator_class = $1`, [operatorClass]);
    const version = (Number(last?.v) || 0) + 1;
    const activate = body.activate !== false;
    const tpl = {
      template_id: this.id("ctpl"),
      operator_class: operatorClass,
      version,
      title: body.title ? String(body.title).slice(0, 160) : null,
      body: tplBody,
      document_link_id: null,
      status: activate ? "active" : "draft",
      effective_from: activate ? timestamp : null,
      created_by: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    if (activate) {
      await this.db.exec(`UPDATE ops_contract_templates SET status = 'retired', updated_at = $2 WHERE operator_class = $1 AND status = 'active'`, [operatorClass, timestamp]);
    }
    await this.db.exec(
      `INSERT INTO ops_contract_templates
        (template_id, operator_class, version, title, body, document_link_id, status, effective_from, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      Object.values(tpl)
    );
    await this.audit("contract_template.created", "contract_template", tpl.template_id, null,
      { operator_class: operatorClass, version, status: tpl.status }, actorPersonId);
    return tpl;
  }

  async activateContractTemplate(templateId: string, actorPersonId: string) {
    const tpl: any = await this.db.one(`SELECT * FROM ops_contract_templates WHERE template_id = $1`, [templateId]);
    if (!tpl) throw new NotFoundException("Template not found.");
    const timestamp = this.now();
    await this.db.exec(`UPDATE ops_contract_templates SET status = 'retired', updated_at = $2 WHERE operator_class = $1 AND status = 'active'`, [tpl.operator_class, timestamp]);
    await this.db.exec(`UPDATE ops_contract_templates SET status = 'active', effective_from = COALESCE(effective_from, $2), updated_at = $2 WHERE template_id = $1`, [templateId, timestamp]);
    await this.audit("contract_template.activated", "contract_template", templateId, null,
      { operator_class: tpl.operator_class, version: tpl.version }, actorPersonId);
    return this.db.one(`SELECT * FROM ops_contract_templates WHERE template_id = $1`, [templateId]);
  }

  async assignMonnifyAccount(operatorId: string, body: RecordBody) {
    const accountNumber = String(body.monnify_account_number || "").trim();
    if (!accountNumber) throw new BadRequestException("monnify_account_number is required.");
    const current: any = await this.getOperator(operatorId);
    const existing = await this.db.one<any>(
      "SELECT operator_id FROM ops_operators WHERE monnify_reserved_account = $1 AND operator_id <> $2",
      [accountNumber, operatorId]
    );
    if (existing) throw new ConflictException("This Monnify account is already assigned to another operator.");
    await this.db.exec(
      "UPDATE ops_operators SET monnify_reserved_account = $2, updated_at = $3 WHERE operator_id = $1",
      [operatorId, accountNumber, this.now()]
    );
    const updated = await this.getOperator(operatorId);
    await this.audit("operator.monnify_account_assigned", "operator", operatorId, current, updated);
    return updated;
  }

  async createCashTransaction(body: RecordBody) {
    for (const field of ["operator_id", "amount_ngn", "transaction_ref", "paid_at", "monnify_account_number"]) {
      if (!body[field]) throw new BadRequestException(`${field} is required.`);
    }
    const amount = Number(this.number(body.amount_ngn, "amount_ngn"));
    if (amount <= 0) throw new BadRequestException("amount_ngn must be greater than zero.");
    const operator: any = await this.getOperator(String(body.operator_id));
    if (operator.monnify_reserved_account !== body.monnify_account_number) {
      throw new ConflictException("Monnify account does not match the operator account mapping.");
    }
    const existing = await this.db.one<any>(
      "SELECT * FROM ops_cash_transactions WHERE transaction_ref = $1",
      [body.transaction_ref]
    );
    if (existing) return existing;
    const paidAt = new Date(String(body.paid_at));
    if (Number.isNaN(paidAt.getTime())) throw new BadRequestException("paid_at must be a valid date-time.");
    const transaction = {
      cash_transaction_id: this.id("cash"),
      operator_id: body.operator_id,
      amount_ngn: amount,
      transaction_ref: body.transaction_ref,
      paid_at: paidAt.toISOString(),
      monnify_account_number: body.monnify_account_number,
      reconciliation_status: body.reconciliation_status || "matched",
      provider_payload: body.provider_payload || null,
      created_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_cash_transactions
       (cash_transaction_id, operator_id, amount_ngn, transaction_ref, paid_at,
        monnify_account_number, reconciliation_status, provider_payload, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      Object.values(transaction)
    );
    await this.audit("cash_transaction.recorded", "cash_transaction", transaction.cash_transaction_id, null, transaction);
    return transaction;
  }

  async listCashTransactions(
    filters: { operator_id?: string; date?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`c.operator_id = $${params.length}`);
    }
    if (filters.date) {
      params.push(filters.date);
      clauses.push(`(c.paid_at AT TIME ZONE 'Africa/Lagos')::date = $${params.length}::date`);
    }
    this.addScope(clauses, params, scope, "o");
    return this.db.many(
      `SELECT c.*, o.amoeba_id, o.site_id, o.person_id, o.supervisor_person_id
       FROM ops_cash_transactions c
       JOIN ops_operators o ON o.operator_id = c.operator_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY c.paid_at DESC`,
      params
    );
  }

  async operatorCashPosition(operatorId: string, scope: OpsDataScope = {}) {
    await this.getOperator(operatorId, scope);
    const transactions: any[] = await this.listCashTransactions({ operator_id: operatorId }, scope);
    const total = transactions.reduce((sum: number, item: any) => sum + Number(item.amount_ngn), 0);
    return {
      operator_id: operatorId,
      total_remitted_ngn: Math.round(total * 100) / 100,
      transaction_count: transactions.length,
      latest_paid_at: transactions[0]?.paid_at || null,
      transactions
    };
  }

  async listCashAdjustments(
    filters: { operator_id?: string; adjustment_date?: string; date_from?: string; date_to?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`a.operator_id = $${params.length}`);
    }
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`a.adjustment_date BETWEEN $${params.length - 1}::date AND $${params.length}::date`);
    } else if (filters.adjustment_date) {
      params.push(this.date(filters.adjustment_date));
      clauses.push(`a.adjustment_date = $${params.length}::date`);
    }
    this.addScope(clauses, params, scope, "o");
    return this.db.many(
      `SELECT a.*, o.person_id, o.amoeba_id, o.site_id, o.supervisor_person_id
       FROM ops_cash_adjustments a
       JOIN ops_operators o ON o.operator_id = a.operator_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY a.adjustment_date DESC, a.created_at DESC`,
      params
    );
  }

  async cashStatus(
    filters: { record_date?: string; date_from?: string; date_to?: string; operator_id?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const { from, to } = this.dateRange(filters);
    const params: unknown[] = [from, to];
    const clauses = ["o.operator_status = 'active'", "o.is_test = false"];
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`o.operator_id = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope);
    const rows = await this.db.many<any>(
      `SELECT o.operator_id, o.person_id, o.amoeba_id, o.site_id, o.supervisor_person_id,
        v.plate AS vehicle_plate, v.vehicle_type, v.powertrain,
        COALESCE(d.trips_completed, 0) AS trips_completed,
        COALESCE(d.cash_trips, 0) AS cash_trips,
        COALESCE(d.ride_revenue_ngn, 0) AS ride_revenue_ngn,
        COALESCE(d.expected_cash_ngn, 0) AS expected_cash_ngn,
        COALESCE(pr.payment_report_cash_ngn, 0) AS payment_report_cash_ngn,
        COALESCE(pf.performance_report_cash_ngn, 0) AS performance_report_cash_ngn,
        COALESCE(t.remitted_cash_ngn, 0) AS remitted_cash_ngn,
        COALESCE(t.transaction_count, 0) AS transaction_count,
        t.latest_paid_at,
        COALESCE(a.adjustment_ngn, 0) AS adjustment_ngn,
        COALESCE(a.adjustment_count, 0) AS adjustment_count
       FROM ops_operators o
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       LEFT JOIN (
         SELECT operator_id,
          SUM(trips_completed) AS trips_completed,
          SUM(cash_trips) AS cash_trips,
          SUM(ride_revenue_ngn) AS ride_revenue_ngn,
          SUM(
            CASE
              WHEN cash_trips > 0 AND trips_completed > 0
                THEN ride_revenue_ngn * cash_trips / trips_completed
              ELSE 0
            END
          ) AS expected_cash_ngn
         FROM ops_platform_daily_records
         WHERE record_date BETWEEN $1 AND $2
         GROUP BY operator_id
       ) d ON d.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, SUM(amount_ngn) AS remitted_cash_ngn,
          COUNT(*) AS transaction_count, MAX(paid_at) AS latest_paid_at
         FROM ops_cash_transactions
         WHERE (paid_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN $1::date AND $2::date
         GROUP BY operator_id
       ) t ON t.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, SUM(amount_ngn) AS payment_report_cash_ngn
         FROM ops_platform_payment_records
         WHERE record_date BETWEEN $1 AND $2
         GROUP BY operator_id
       ) pr ON pr.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, SUM(amount_ngn) AS performance_report_cash_ngn
         FROM ops_performance_cash_records
         WHERE period_start >= $1 AND period_end <= $2
         GROUP BY operator_id
       ) pf ON pf.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, SUM(amount_ngn) AS adjustment_ngn, COUNT(*) AS adjustment_count
         FROM ops_cash_adjustments
         WHERE adjustment_date BETWEEN $1 AND $2
         GROUP BY operator_id
       ) a ON a.operator_id = o.operator_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY COALESCE(d.expected_cash_ngn, 0) - COALESCE(t.remitted_cash_ngn, 0) - COALESCE(a.adjustment_ngn, 0) DESC,
        o.created_at ASC`,
      params
    );
    return rows.map((row) => {
      // Dual-source rule (finance, 11 Aug 2026): where a platform payment
      // report exists for the day, expected cash is the HIGHER of the
      // performance-derived cash earnings and the payment-report total;
      // the gap between the two sources is flagged for finance review.
      // The performance side is derived from ingested cash-trip share, but
      // an imported Uber performance report covering days inside the range
      // is authoritative — take the higher so a partial import never
      // understates the range.
      const derivedCash = Number(row.expected_cash_ngn || 0);
      const performanceReportCash = Number(row.performance_report_cash_ngn || 0);
      const performanceCash = Math.max(derivedCash, performanceReportCash);
      const paymentReportCash = Number(row.payment_report_cash_ngn || 0);
      const expected = paymentReportCash > 0 ? Math.max(performanceCash, paymentReportCash) : performanceCash;
      const sourceVariance = paymentReportCash > 0 ? Math.abs(performanceCash - paymentReportCash) : 0;
      const remitted = Number(row.remitted_cash_ngn || 0);
      const adjustment = Number(row.adjustment_ngn || 0);
      const net = remitted + adjustment - expected;
      const status = expected === 0 && remitted === 0 && adjustment === 0
        ? "no_expected_cash"
        : Math.abs(net) <= 100 ? "balanced" : net > 0 ? "in_credit" : "shortfall";
      return {
        ...row,
        record_date: to,
        date_from: from,
        date_to: to,
        expected_cash_ngn: Math.round(expected * 100) / 100,
        performance_cash_ngn: Math.round(performanceCash * 100) / 100,
        performance_report_cash_ngn: Math.round(performanceReportCash * 100) / 100,
        payment_report_cash_ngn: Math.round(paymentReportCash * 100) / 100,
        source_variance_ngn: Math.round(sourceVariance * 100) / 100,
        cash_basis: paymentReportCash > performanceCash ? "payment_report" : "performance",
        remitted_cash_ngn: Math.round(remitted * 100) / 100,
        adjustment_ngn: Math.round(adjustment * 100) / 100,
        net_position_ngn: Math.round(net * 100) / 100,
        cash_status: status,
        expected_cash_basis: performanceReportCash > derivedCash ? "performance_report_import" : "cash_trip_revenue_share"
      };
    });
  }

  async listPaymentRecords(
    filters: { record_date?: string; date_from?: string; date_to?: string; operator_id?: string },
    scope: OpsDataScope = {}
  ) {
    const { from, to } = this.dateRange(filters);
    const params: unknown[] = [from, to];
    const clauses = ["p.record_date BETWEEN $1 AND $2"];
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`p.operator_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope, "o");
    return this.db.many(
      `SELECT p.*, o.person_id, pa.display_name AS platform_display_name
       FROM ops_platform_payment_records p
       JOIN ops_operators o ON o.operator_id = p.operator_id
       JOIN ops_platform_accounts pa ON pa.platform_account_id = p.platform_account_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY p.record_date DESC`,
      params
    );
  }

  // One payment-report total per operator/platform/day, upserted so a
  // corrected import simply replaces the figure.
  async upsertPaymentRecord(body: RecordBody, actorPersonId: string) {
    for (const field of ["operator_id", "platform_account_id", "record_date", "amount_ngn"]) {
      if (body[field] === undefined || body[field] === "") throw new BadRequestException(`${field} is required.`);
    }
    const amount = Number(body.amount_ngn);
    if (!(amount >= 0)) throw new BadRequestException("amount_ngn must be zero or positive.");
    const timestamp = this.now();
    const record = {
      payment_record_id: this.id("payrec"),
      operator_id: String(body.operator_id),
      platform_account_id: String(body.platform_account_id),
      record_date: this.date(body.record_date),
      amount_ngn: amount,
      transaction_count: body.transaction_count === undefined || body.transaction_count === null ? null : Number(body.transaction_count),
      source: ["manual", "import", "api"].includes(String(body.source)) ? String(body.source) : "manual",
      notes: body.notes ? String(body.notes) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_platform_payment_records
        (payment_record_id, operator_id, platform_account_id, record_date, amount_ngn,
         transaction_count, source, notes, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (operator_id, platform_account_id, record_date) DO UPDATE SET
        amount_ngn = EXCLUDED.amount_ngn,
        transaction_count = EXCLUDED.transaction_count,
        source = EXCLUDED.source,
        notes = EXCLUDED.notes,
        created_by_person_id = EXCLUDED.created_by_person_id,
        updated_at = EXCLUDED.updated_at`,
      Object.values(record)
    );
    const saved = await this.db.one<any>(
      "SELECT * FROM ops_platform_payment_records WHERE operator_id=$1 AND platform_account_id=$2 AND record_date=$3",
      [record.operator_id, record.platform_account_id, record.record_date]
    );
    await this.audit("platform_payment_record.saved", "platform_payment_record", saved.payment_record_id, null, saved, actorPersonId);
    return saved;
  }

  async listPerformanceCashRecords(
    filters: { date_from?: string; date_to?: string; operator_id?: string },
    scope: OpsDataScope = {}
  ) {
    const { from, to } = this.dateRange(filters);
    const params: unknown[] = [from, to];
    const clauses = ["p.period_end >= $1", "p.period_start <= $2"];
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`p.operator_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope, "o");
    return this.db.many(
      `SELECT p.*, o.person_id, pa.display_name AS platform_display_name
       FROM ops_performance_cash_records p
       JOIN ops_operators o ON o.operator_id = p.operator_id
       JOIN ops_platform_accounts pa ON pa.platform_account_id = p.platform_account_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY p.period_end DESC`,
      params
    );
  }

  // The Uber performance export carries no dates, so every saved figure must
  // declare the period it covers; one total per operator/platform/period,
  // upserted so a corrected import replaces the figure.
  async upsertPerformanceCashRecord(body: RecordBody, actorPersonId: string) {
    for (const field of ["operator_id", "platform_account_id", "period_start", "period_end", "amount_ngn"]) {
      if (body[field] === undefined || body[field] === "") throw new BadRequestException(`${field} is required.`);
    }
    const amount = Number(body.amount_ngn);
    if (!(amount >= 0)) throw new BadRequestException("amount_ngn must be zero or positive.");
    const periodStart = this.date(body.period_start);
    const periodEnd = this.date(body.period_end);
    if (periodStart > periodEnd) throw new BadRequestException("period_start must not be after period_end.");
    if ((new Date(periodEnd).getTime() - new Date(periodStart).getTime()) / 86400000 > 92) {
      throw new BadRequestException("The covered period may span at most 92 days.");
    }
    const timestamp = this.now();
    const record = {
      performance_record_id: this.id("perfrec"),
      operator_id: String(body.operator_id),
      platform_account_id: String(body.platform_account_id),
      period_start: periodStart,
      period_end: periodEnd,
      amount_ngn: amount,
      source: ["manual", "import"].includes(String(body.source)) ? String(body.source) : "import",
      notes: body.notes ? String(body.notes) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_performance_cash_records
        (performance_record_id, operator_id, platform_account_id, period_start, period_end,
         amount_ngn, source, notes, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (operator_id, platform_account_id, period_start, period_end) DO UPDATE SET
        amount_ngn = EXCLUDED.amount_ngn,
        source = EXCLUDED.source,
        notes = EXCLUDED.notes,
        created_by_person_id = EXCLUDED.created_by_person_id,
        updated_at = EXCLUDED.updated_at`,
      Object.values(record)
    );
    const saved = await this.db.one<any>(
      "SELECT * FROM ops_performance_cash_records WHERE operator_id=$1 AND platform_account_id=$2 AND period_start=$3 AND period_end=$4",
      [record.operator_id, record.platform_account_id, record.period_start, record.period_end]
    );
    await this.audit("performance_cash_record.saved", "performance_cash_record", saved.performance_record_id, null, saved, actorPersonId);
    return saved;
  }

  async createCashAdjustment(body: RecordBody, actorPersonId: string, scope: OpsDataScope = {}) {
    for (const field of ["operator_id", "adjustment_date", "amount_ngn", "adjustment_type", "reason"]) {
      if (body[field] === undefined || body[field] === "") throw new BadRequestException(`${field} is required.`);
    }
    if (!["credit", "debit", "reversal"].includes(String(body.adjustment_type))) {
      throw new BadRequestException("adjustment_type must be credit, debit, or reversal.");
    }
    await this.getOperator(String(body.operator_id), scope);
    const adjustmentDate = this.date(body.adjustment_date);
    if (await this.isAccountingPeriodClosed(adjustmentDate)) {
      throw new ForbiddenException("This accounting period is closed. Cash adjustments are locked.");
    }
    const timestamp = this.now();
    const adjustment = {
      cash_adjustment_id: this.id("cashadj"),
      operator_id: body.operator_id,
      adjustment_date: adjustmentDate,
      amount_ngn: this.signedNumber(body.amount_ngn, "amount_ngn"),
      adjustment_type: body.adjustment_type,
      reason: String(body.reason),
      related_transaction_ref: body.related_transaction_ref || null,
      notes: body.notes || null,
      evidence_reference: body.evidence_reference || null,
      created_by_person_id: actorPersonId,
      created_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_cash_adjustments
       (cash_adjustment_id, operator_id, adjustment_date, amount_ngn, adjustment_type,
        reason, related_transaction_ref, notes, evidence_reference, created_by_person_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      Object.values(adjustment)
    );
    await this.audit("cash_adjustment.created", "cash_adjustment", adjustment.cash_adjustment_id, null, adjustment, actorPersonId);
    return adjustment;
  }

  async listDailyCloseouts(
    filters: { record_date?: string; date_from?: string; date_to?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`c.record_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.record_date) {
      params.push(this.date(filters.record_date));
      clauses.push(`c.record_date = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`c.amoeba_id = $${params.length}`);
    }
    if (!scope.unrestricted) {
      const scoped: string[] = [];
      if (scope.supervisor_person_id) {
        params.push(scope.supervisor_person_id);
        scoped.push(`c.supervisor_person_id = $${params.length}`);
      }
      if (scope.amoeba_ids?.length) {
        const placeholders = scope.amoeba_ids.map((id) => {
          params.push(id);
          return `$${params.length}`;
        });
        scoped.push(`c.amoeba_id IN (${placeholders.join(", ")})`);
      }
      if (scope.supervisor_person_ids?.length) {
        const placeholders = scope.supervisor_person_ids.map((id) => {
          params.push(id);
          return `$${params.length}`;
        });
        scoped.push(`c.supervisor_person_id IN (${placeholders.join(", ")})`);
      }
      if (scoped.length) clauses.push(`(${scoped.join(" OR ")})`);
      else clauses.push("FALSE");
    }
    return this.db.many(
      `SELECT c.* FROM ops_daily_closeouts c
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY c.record_date DESC, c.submitted_at DESC`,
      params
    );
  }

  async createDailyCloseout(body: RecordBody, actorPersonId: string, scope: OpsDataScope = {}) {
    for (const field of ["record_date", "amoeba_id"]) {
      if (!body[field]) throw new BadRequestException(`${field} is required.`);
    }
    // Closeout is only open in the configured Lagos-time window (default
    // 18:00–04:00). Admins/service (unrestricted scope) may close out any time
    // for corrections; supervisors are held to the window.
    if (!scope.unrestricted) {
      // Without this, a closeout for someone else's amoeba saves an empty cash
      // summary and hides that amoeba's real missing closeout.
      const scopeClauses = ["o.amoeba_id = $1"];
      const scopeParams: unknown[] = [String(body.amoeba_id)];
      this.addScope(scopeClauses, scopeParams, scope);
      if (!(await this.db.one(`SELECT o.operator_id FROM ops_operators o WHERE ${scopeClauses.join(" AND ")} LIMIT 1`, scopeParams))) {
        throw new ForbiddenException("You can only close out an amoeba you supervise.");
      }
      const policy: any = await this.db.one(
        "SELECT closeout_window_start_hour, closeout_window_end_hour FROM ops_fleet_policy ORDER BY updated_at DESC LIMIT 1");
      const startHour = policy ? Number(policy.closeout_window_start_hour) : 18;
      const endHour = policy ? Number(policy.closeout_window_end_hour) : 4;
      const clock = this.lagosClock();
      const hour = Math.floor(clock.minutes / 60);
      const open = startHour <= endHour ? (hour >= startHour && hour < endHour) : (hour >= startHour || hour < endHour);
      if (!open) {
        throw new BadRequestException(
          `Closeout is open ${String(startHour).padStart(2, "0")}:00–${String(endHour).padStart(2, "0")}:00 (Lagos). It is not open yet.`);
      }
      const closing = this.closeoutDay(clock.today, hour, startHour, endHour);
      if (this.date(body.record_date) > closing) {
        throw new BadRequestException(`That day has not ended yet. The day to close out now is ${closing}.`);
      }
    }
    const recordDate = this.date(body.record_date);
    const amoebaId = String(body.amoeba_id);
    const supervisorPersonId = String(body.supervisor_person_id || actorPersonId);
    const cashRows = await this.cashStatus({ record_date: recordDate, amoeba_id: amoebaId }, scope);
    const summary = cashRows.reduce((totals: any, row: any) => {
      totals.operator_count++;
      totals.expected_cash_ngn += Number(row.expected_cash_ngn || 0);
      totals.remitted_cash_ngn += Number(row.remitted_cash_ngn || 0);
      totals.adjustment_ngn += Number(row.adjustment_ngn || 0);
      totals.shortfall_count += row.cash_status === "shortfall" ? 1 : 0;
      totals.in_credit_count += row.cash_status === "in_credit" ? 1 : 0;
      return totals;
    }, { operator_count: 0, expected_cash_ngn: 0, remitted_cash_ngn: 0, adjustment_ngn: 0, shortfall_count: 0, in_credit_count: 0 });
    summary.net_position_ngn = summary.remitted_cash_ngn + summary.adjustment_ngn - summary.expected_cash_ngn;
    for (const key of ["expected_cash_ngn", "remitted_cash_ngn", "adjustment_ngn", "net_position_ngn"]) {
      summary[key] = Math.round(summary[key] * 100) / 100;
    }
    const timestamp = this.now();
    const closeout = {
      closeout_id: this.id("closeout"),
      record_date: recordDate,
      amoeba_id: amoebaId,
      supervisor_person_id: supervisorPersonId,
      status: body.status || (summary.shortfall_count ? "submitted_with_exceptions" : "submitted"),
      unresolved_alert_count: Number(this.number(body.unresolved_alert_count ?? 0, "unresolved_alert_count")),
      cash_summary: summary,
      notes: body.notes || null,
      submitted_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_daily_closeouts
       (closeout_id, record_date, amoeba_id, supervisor_person_id, status,
        unresolved_alert_count, cash_summary, notes, submitted_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT(record_date, amoeba_id, supervisor_person_id) DO UPDATE SET
        status=EXCLUDED.status, unresolved_alert_count=EXCLUDED.unresolved_alert_count,
        cash_summary=EXCLUDED.cash_summary, notes=EXCLUDED.notes,
        submitted_at=EXCLUDED.submitted_at, updated_at=EXCLUDED.updated_at
       RETURNING *`,
      Object.values(closeout)
    );
    const saved = await this.db.one<any>(
      "SELECT * FROM ops_daily_closeouts WHERE record_date=$1 AND amoeba_id=$2 AND supervisor_person_id=$3",
      [recordDate, amoebaId, supervisorPersonId]
    );
    await this.audit("daily_closeout.submitted", "daily_closeout", saved.closeout_id, null, saved, actorPersonId);
    return saved;
  }

  async listVehicles(scope: OpsDataScope = {}) {
    if (scope.unrestricted) return this.db.many("SELECT * FROM ops_vehicles ORDER BY created_at ASC");
    const clauses: string[] = [];
    const params: unknown[] = [];
    const visible: string[] = [];
    if (scope.amoeba_ids?.length) {
      const placeholders = scope.amoeba_ids.map((id) => {
        params.push(id);
        return `$${params.length}`;
      });
      visible.push(`v.amoeba_id IN (${placeholders.join(", ")})`);
    }
    const operatorScope: OpsDataScope = {
      person_id: scope.person_id,
      supervisor_person_id: scope.supervisor_person_id,
      site_ids: scope.site_ids,
      supervisor_person_ids: scope.supervisor_person_ids
    };
    const operatorClauses: string[] = [];
    this.addScope(operatorClauses, params, operatorScope, "o");
    if (operatorClauses.length) {
      visible.push(`EXISTS (
        SELECT 1 FROM ops_operators o
        WHERE (o.vehicle_id = v.vehicle_id OR o.operator_id = v.assigned_operator_id)
          AND ${operatorClauses.join(" AND ")}
      )`);
    }
    if (visible.length) clauses.push(`(${visible.join(" OR ")})`);
    return this.db.many(
      `SELECT v.* FROM ops_vehicles v
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : "WHERE FALSE"}
       ORDER BY v.created_at ASC`,
      params
    );
  }

  async createVehicle(body: RecordBody) {
    if (!body.vehicle_type) throw new BadRequestException("vehicle_type is required.");
    // plate is optional: VIN-tracked fleets (e.g. Tankvolt bikes) may have no
    // plate yet. amoeba_id is optional too (NULL = warehouse/unassigned).
    if (body.plate && await this.db.one("SELECT vehicle_id FROM ops_vehicles WHERE lower(plate) = lower($1)", [body.plate])) {
      throw new ConflictException("Vehicle plate already exists.");
    }
    const timestamp = this.now();
    const vehicle = {
      vehicle_id: this.id("vehicle"),
      plate: body.plate ? String(body.plate).toUpperCase() : null,
      vehicle_type: body.vehicle_type,
      amoeba_id: body.amoeba_id || null,
      make_model: body.make_model || null,
      color: body.color || null,
      status: body.status || "active",
      assigned_operator_id: body.assigned_operator_id || null,
      tracker_device_id: body.tracker_device_id || null,
      tracker_provider: body.tracker_provider || null,
      powertrain: this.powertrainOf(body),
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_vehicles
        (vehicle_id, plate, vehicle_type, amoeba_id, make_model, color, status,
         assigned_operator_id, tracker_device_id, tracker_provider, powertrain, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      Object.values(vehicle)
    );
    await this.audit("vehicle.created", "vehicle", vehicle.vehicle_id, null, vehicle);
    return vehicle;
  }

  // A bike is ICE or EV, derived from its source, never blindly defaulted:
  // Tankvolt/Orbit = EV; everything else (Gamma/GigMile/Q-Link…) = ICE. An
  // explicit powertrain on the request always wins.
  powertrainOf(body: RecordBody): "ice" | "ev" {
    const explicit = String(body.powertrain || "").toLowerCase();
    if (explicit === "ice" || explicit === "ev") return explicit;
    const provider = String(body.tracker_provider || "").toLowerCase();
    const make = String(body.make_model || "").toLowerCase();
    if (["tankvolt", "orbit"].includes(provider) || make.includes("tankvolt") || make.includes("orbit")) return "ev";
    return "ice";
  }

  async updateVehicle(vehicleId: string, body: RecordBody) {
    const current = await this.db.one<any>("SELECT * FROM ops_vehicles WHERE vehicle_id = $1", [vehicleId]);
    if (!current) throw new NotFoundException("Vehicle not found.");
    const allowed = ["plate", "vehicle_type", "amoeba_id", "make_model", "color", "status", "assigned_operator_id", "tracker_device_id", "tracker_provider", "powertrain"];
    const updated = { ...current };
    for (const key of allowed) if (key in body) updated[key] = body[key];
    updated.amoeba_id = updated.amoeba_id || null;
    // Returning a vehicle to the warehouse (clearing its amoeba) is blocked while
    // an active operator still holds it — unassign the operator first.
    if (current.amoeba_id && !updated.amoeba_id) {
      const holder: any = await this.db.one(
        "SELECT operator_id FROM ops_operators WHERE vehicle_id = $1 AND operator_status = 'active'", [vehicleId]);
      if (holder) throw new ConflictException("Unassign this vehicle from its operator before returning it to the warehouse.");
    }
    updated.updated_at = this.now();
    await this.db.exec(
      `UPDATE ops_vehicles SET plate = $2, vehicle_type = $3, amoeba_id = $4,
       make_model = $5, color = $6, status = $7, assigned_operator_id = $8,
       tracker_device_id = $9, tracker_provider = $10, updated_at = $11 WHERE vehicle_id = $1`,
      [vehicleId, updated.plate, updated.vehicle_type, updated.amoeba_id, updated.make_model,
       updated.color, updated.status, updated.assigned_operator_id, updated.tracker_device_id || null,
       updated.tracker_provider || null, updated.updated_at]
    );
    await this.audit("vehicle.updated", "vehicle", vehicleId, current, updated);
    return updated;
  }

  /* ------------------------------- inventory -------------------------------- */

  private static readonly INVENTORY_CATEGORIES = ["battery", "charger", "part", "other"];
  private static readonly INVENTORY_STATUSES = ["in_stock", "assigned", "faulty", "retired"];

  private inventoryKey(category: string, identifier: string | null): string | null {
    const id = String(identifier || "").trim().toLowerCase();
    return id ? `${String(category).toLowerCase()}:${id}` : null;
  }

  async listInventory(filters: { category?: string; status?: string; q?: string } = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.category) { params.push(String(filters.category).toLowerCase()); clauses.push(`i.category = $${params.length}`); }
    if (filters.status) { params.push(String(filters.status).toLowerCase()); clauses.push(`i.status = $${params.length}`); }
    if (filters.q) {
      params.push(`%${String(filters.q).toLowerCase()}%`);
      clauses.push(`(lower(COALESCE(i.identifier,'')) LIKE $${params.length} OR lower(COALESCE(i.make_model,'')) LIKE $${params.length} OR lower(COALESCE(i.notes,'')) LIKE $${params.length})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    // Join the linked vehicle so the UI can show the bike (VIN/plate) a battery
    // or part is fitted to without a second round-trip.
    return this.db.many(
      `SELECT i.*, v.tracker_device_id AS vehicle_vin, v.plate AS vehicle_plate
       FROM ops_inventory_items i
       LEFT JOIN ops_vehicles v ON v.vehicle_id = i.assigned_vehicle_id
       ${where}
       ORDER BY i.category, i.status, i.created_at ASC`,
      params
    );
  }

  async inventorySummary() {
    return this.db.many(
      `SELECT category, status, COUNT(*)::int AS n FROM ops_inventory_items GROUP BY category, status ORDER BY category, status`
    );
  }

  async createInventoryItem(body: RecordBody, actorPersonId = "person_system") {
    const category = String(body.category || "").trim().toLowerCase();
    if (!OpsService.INVENTORY_CATEGORIES.includes(category)) {
      throw new BadRequestException(`category must be one of: ${OpsService.INVENTORY_CATEGORIES.join(", ")}.`);
    }
    const status = body.status ? String(body.status).trim().toLowerCase() : "in_stock";
    if (!OpsService.INVENTORY_STATUSES.includes(status)) {
      throw new BadRequestException(`status must be one of: ${OpsService.INVENTORY_STATUSES.join(", ")}.`);
    }
    const identifier = body.identifier ? String(body.identifier).trim() : null;
    const key = this.inventoryKey(category, identifier);
    if (key && await this.db.one("SELECT item_id FROM ops_inventory_items WHERE natural_key = $1", [key])) {
      throw new ConflictException(`A ${category} with identifier "${identifier}" already exists.`);
    }
    if (body.assigned_vehicle_id && !await this.db.one("SELECT vehicle_id FROM ops_vehicles WHERE vehicle_id = $1", [body.assigned_vehicle_id])) {
      throw new BadRequestException("assigned_vehicle_id does not match a known vehicle.");
    }
    const timestamp = this.now();
    const item = {
      item_id: this.id("inv"),
      category,
      identifier,
      make_model: body.make_model ? String(body.make_model).trim() : null,
      status,
      assigned_vehicle_id: body.assigned_vehicle_id || null,
      assigned_site_id: body.assigned_site_id || null,
      notes: body.notes ? String(body.notes).trim() : null,
      natural_key: key,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_inventory_items
        (item_id, category, identifier, make_model, status, assigned_vehicle_id,
         assigned_site_id, notes, natural_key, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      Object.values(item)
    );
    await this.audit("inventory.created", "inventory_item", item.item_id, null, item, actorPersonId);
    return item;
  }

  async updateInventoryItem(itemId: string, body: RecordBody, actorPersonId = "person_system") {
    const current = await this.db.one<any>("SELECT * FROM ops_inventory_items WHERE item_id = $1", [itemId]);
    if (!current) throw new NotFoundException("Inventory item not found.");
    const updated = { ...current };
    for (const key of ["make_model", "status", "assigned_vehicle_id", "assigned_site_id", "notes", "identifier"]) {
      if (key in body) updated[key] = body[key] === "" ? null : body[key];
    }
    if (updated.status && !OpsService.INVENTORY_STATUSES.includes(String(updated.status).toLowerCase())) {
      throw new BadRequestException(`status must be one of: ${OpsService.INVENTORY_STATUSES.join(", ")}.`);
    }
    if (updated.assigned_vehicle_id && !await this.db.one("SELECT vehicle_id FROM ops_vehicles WHERE vehicle_id = $1", [updated.assigned_vehicle_id])) {
      throw new BadRequestException("assigned_vehicle_id does not match a known vehicle.");
    }
    // Keep the dedup key in step if the identifier changed.
    if ("identifier" in body) {
      const key = this.inventoryKey(current.category, updated.identifier);
      if (key && key !== current.natural_key && await this.db.one("SELECT item_id FROM ops_inventory_items WHERE natural_key = $1 AND item_id <> $2", [key, itemId])) {
        throw new ConflictException(`A ${current.category} with identifier "${updated.identifier}" already exists.`);
      }
      updated.natural_key = key;
    }
    updated.status = String(updated.status).toLowerCase();
    updated.updated_at = this.now();
    await this.db.exec(
      `UPDATE ops_inventory_items SET identifier = $2, make_model = $3, status = $4,
        assigned_vehicle_id = $5, assigned_site_id = $6, notes = $7, natural_key = $8, updated_at = $9
       WHERE item_id = $1`,
      [itemId, updated.identifier, updated.make_model, updated.status, updated.assigned_vehicle_id || null,
       updated.assigned_site_id || null, updated.notes, updated.natural_key, updated.updated_at]
    );
    await this.audit("inventory.updated", "inventory_item", itemId, current, updated, actorPersonId);
    return updated;
  }

  async listPlatformAccounts() {
    return this.db.many("SELECT * FROM ops_platform_accounts ORDER BY created_at ASC");
  }

  async listRevenuePaceProfiles() {
    return this.db.many("SELECT * FROM ops_revenue_pace_profiles ORDER BY vehicle_type, effective_from DESC");
  }

  async createRevenuePaceProfile(body: RecordBody, actorPersonId: string) {
    if (!["car", "motorbike", "other"].includes(String(body.vehicle_type))) throw new BadRequestException("vehicle_type is invalid.");
    const timestamp = this.now();
    // Same-version saves correct in place rather than stacking duplicates.
    const existing = await this.db.one<any>(
      `SELECT * FROM ops_revenue_pace_profiles
       WHERE vehicle_type=$1 AND day_type=$2 AND effective_from=$3`,
      [String(body.vehicle_type), String(body.day_type || "all"), this.date(body.effective_from || this.lagosDate())]
    );
    if (existing) {
      const updated = {
        daily_target_ngn: this.number(body.daily_target_ngn, "daily_target_ngn"),
        daily_target_accommodated_ngn: this.accommodatedTarget(body.daily_target_accommodated_ngn),
        checkpoints: this.checkpoints(body.checkpoints),
        warning_tolerance_pct: this.number(body.warning_tolerance_pct ?? 10, "warning_tolerance_pct"),
        critical_tolerance_pct: this.number(body.critical_tolerance_pct ?? 20, "critical_tolerance_pct"),
        delivery_parcels_per_hour: this.number(body.delivery_parcels_per_hour ?? existing.delivery_parcels_per_hour ?? 5, "delivery_parcels_per_hour"),
        delivery_journey_buffer_hours: this.number(body.delivery_journey_buffer_hours ?? existing.delivery_journey_buffer_hours ?? 1, "delivery_journey_buffer_hours"),
        effective_to: body.effective_to ? this.date(body.effective_to) : null
      };
      await this.db.exec(
        `UPDATE ops_revenue_pace_profiles SET daily_target_ngn=$2, daily_target_accommodated_ngn=$3, checkpoints=$4,
          warning_tolerance_pct=$5, critical_tolerance_pct=$6, delivery_parcels_per_hour=$7,
          delivery_journey_buffer_hours=$8, effective_to=$9, updated_at=$10
         WHERE pace_profile_id=$1`,
        [existing.pace_profile_id, ...Object.values(updated), timestamp]
      );
      const saved = await this.db.one<any>(
        "SELECT * FROM ops_revenue_pace_profiles WHERE pace_profile_id=$1",
        [existing.pace_profile_id]
      );
      await this.audit("revenue_pace_profile.updated", "revenue_pace_profile", existing.pace_profile_id, existing, saved, actorPersonId);
      return saved;
    }
    const profile = {
      pace_profile_id: this.id("pace"),
      vehicle_type: body.vehicle_type,
      day_type: body.day_type || "all",
      daily_target_ngn: this.number(body.daily_target_ngn, "daily_target_ngn"),
      daily_target_accommodated_ngn: this.accommodatedTarget(body.daily_target_accommodated_ngn),
      checkpoints: this.checkpoints(body.checkpoints),
      warning_tolerance_pct: this.number(body.warning_tolerance_pct ?? 10, "warning_tolerance_pct"),
      critical_tolerance_pct: this.number(body.critical_tolerance_pct ?? 20, "critical_tolerance_pct"),
      delivery_parcels_per_hour: this.number(body.delivery_parcels_per_hour ?? 5, "delivery_parcels_per_hour"),
      delivery_journey_buffer_hours: this.number(body.delivery_journey_buffer_hours ?? 1, "delivery_journey_buffer_hours"),
      effective_from: this.date(body.effective_from || this.lagosDate()),
      effective_to: body.effective_to ? this.date(body.effective_to) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_revenue_pace_profiles
       (pace_profile_id, vehicle_type, day_type, daily_target_ngn, daily_target_accommodated_ngn, checkpoints,
        warning_tolerance_pct, critical_tolerance_pct, delivery_parcels_per_hour,
        delivery_journey_buffer_hours, effective_from, effective_to,
        created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      Object.values(profile)
    );
    await this.audit("revenue_pace_profile.created", "revenue_pace_profile", profile.pace_profile_id, null, profile, actorPersonId);
    return profile;
  }

  async updateRevenuePaceProfile(profileId: string, body: RecordBody, actorPersonId: string) {
    const current = await this.db.one<any>("SELECT * FROM ops_revenue_pace_profiles WHERE pace_profile_id = $1", [profileId]);
    if (!current) throw new NotFoundException("Revenue pace profile not found.");
    const updated = {
      ...current,
      daily_target_ngn: body.daily_target_ngn === undefined ? current.daily_target_ngn : this.number(body.daily_target_ngn, "daily_target_ngn"),
      checkpoints: body.checkpoints === undefined ? current.checkpoints : this.checkpoints(body.checkpoints),
      warning_tolerance_pct: body.warning_tolerance_pct === undefined ? current.warning_tolerance_pct : this.number(body.warning_tolerance_pct, "warning_tolerance_pct"),
      critical_tolerance_pct: body.critical_tolerance_pct === undefined ? current.critical_tolerance_pct : this.number(body.critical_tolerance_pct, "critical_tolerance_pct"),
      delivery_parcels_per_hour: body.delivery_parcels_per_hour === undefined ? current.delivery_parcels_per_hour : this.number(body.delivery_parcels_per_hour, "delivery_parcels_per_hour"),
      delivery_journey_buffer_hours: body.delivery_journey_buffer_hours === undefined ? current.delivery_journey_buffer_hours : this.number(body.delivery_journey_buffer_hours, "delivery_journey_buffer_hours"),
      effective_to: body.effective_to === undefined ? current.effective_to : (body.effective_to ? this.date(body.effective_to) : null),
      updated_at: this.now()
    };
    await this.db.exec(
      `UPDATE ops_revenue_pace_profiles SET daily_target_ngn=$2, checkpoints=$3,
       warning_tolerance_pct=$4, critical_tolerance_pct=$5, delivery_parcels_per_hour=$6,
       delivery_journey_buffer_hours=$7, effective_to=$8, updated_at=$9
       WHERE pace_profile_id=$1`,
      [profileId, updated.daily_target_ngn, updated.checkpoints, updated.warning_tolerance_pct,
       updated.critical_tolerance_pct, updated.delivery_parcels_per_hour,
       updated.delivery_journey_buffer_hours, updated.effective_to, updated.updated_at]
    );
    await this.audit("revenue_pace_profile.updated", "revenue_pace_profile", profileId, current, updated, actorPersonId);
    return updated;
  }

  async listEconomicsPolicies() {
    return this.db.many("SELECT * FROM ops_economics_policies ORDER BY effective_from DESC, created_at DESC");
  }

  async createEconomicsPolicy(body: RecordBody, actorPersonId: string) {
    const timestamp = this.now();
    const effectiveFrom = this.date(body.effective_from || this.lagosDate());
    const inForce = await this.db.one<any>(
      "SELECT expected_hours_per_operator FROM ops_economics_policies WHERE effective_from <= $1 ORDER BY effective_from DESC, created_at DESC LIMIT 1",
      [effectiveFrom]
    );
    const policy = {
      economics_policy_id: this.id("economics"),
      policy_name: body.policy_name || "Default economics policy",
      admin_staff_daily_cost_ngn: this.number(body.admin_staff_daily_cost_ngn ?? 0, "admin_staff_daily_cost_ngn"),
      operator_labour_share_pct: this.number(body.operator_labour_share_pct ?? 0, "operator_labour_share_pct"),
      daily_overhead_ngn: this.number(body.daily_overhead_ngn ?? 0, "daily_overhead_ngn"),
      driver_monthly_pay_ngn: this.number(body.driver_monthly_pay_ngn ?? 0, "driver_monthly_pay_ngn"),
      expected_hours_per_operator: this.number(body.expected_hours_per_operator ?? inForce?.expected_hours_per_operator ?? 10, "expected_hours_per_operator"),
      effective_from: effectiveFrom,
      effective_to: body.effective_to ? this.date(body.effective_to) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    if (Number(policy.operator_labour_share_pct) > 100) throw new BadRequestException("operator_labour_share_pct cannot exceed 100.");
    await this.db.exec(
      `INSERT INTO ops_economics_policies
       (economics_policy_id, policy_name, admin_staff_daily_cost_ngn,
        operator_labour_share_pct, daily_overhead_ngn, driver_monthly_pay_ngn, expected_hours_per_operator,
        effective_from, effective_to, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      Object.values(policy)
    );
    await this.audit("economics_policy.created", "economics_policy", policy.economics_policy_id, null, policy, actorPersonId);
    return policy;
  }

  async listEfficiencyPolicies() {
    return this.db.many("SELECT * FROM ops_vehicle_efficiency_policies ORDER BY vehicle_type, effective_from DESC");
  }

  async createEfficiencyPolicy(body: RecordBody, actorPersonId: string) {
    if (!body.vehicle_type) throw new BadRequestException("vehicle_type is required.");
    const timestamp = this.now();
    // Saving the same vehicle type + make/model + effective date again
    // corrects that version in place — it must not stack duplicates.
    const existing = await this.db.one<any>(
      `SELECT * FROM ops_vehicle_efficiency_policies
       WHERE vehicle_type=$1 AND COALESCE(make_model,'')=COALESCE($2,'') AND effective_from=$3`,
      [String(body.vehicle_type), body.make_model || null, this.date(body.effective_from || this.lagosDate())]
    );
    if (existing) {
      const updated = {
        fuel_type: body.fuel_type || existing.fuel_type,
        standard_daily_fuel_quantity: this.number(body.standard_daily_fuel_quantity, "standard_daily_fuel_quantity"),
        fuel_unit: body.fuel_unit || existing.fuel_unit,
        expected_distance_km: this.number(body.expected_distance_km, "expected_distance_km"),
        allowed_variance_pct: this.number(body.allowed_variance_pct ?? 10, "allowed_variance_pct"),
        price_per_unit_ngn: body.price_per_unit_ngn === undefined || body.price_per_unit_ngn === null || body.price_per_unit_ngn === ""
          ? null
          : this.number(body.price_per_unit_ngn, "price_per_unit_ngn"),
        fuel_price_variance_pct: body.fuel_price_variance_pct === undefined || body.fuel_price_variance_pct === null || body.fuel_price_variance_pct === ""
          ? (existing.fuel_price_variance_pct ?? null)
          : this.number(body.fuel_price_variance_pct, "fuel_price_variance_pct"),
        effective_to: body.effective_to ? this.date(body.effective_to) : null
      };
      await this.db.exec(
        `UPDATE ops_vehicle_efficiency_policies SET fuel_type=$2,
          standard_daily_fuel_quantity=$3, fuel_unit=$4, expected_distance_km=$5,
          allowed_variance_pct=$6, price_per_unit_ngn=$7, fuel_price_variance_pct=$8, effective_to=$9, updated_at=$10
         WHERE efficiency_policy_id=$1`,
        [existing.efficiency_policy_id, ...Object.values(updated), timestamp]
      );
      const saved = await this.db.one<any>(
        "SELECT * FROM ops_vehicle_efficiency_policies WHERE efficiency_policy_id=$1",
        [existing.efficiency_policy_id]
      );
      await this.audit("vehicle_efficiency_policy.updated", "vehicle_efficiency_policy", existing.efficiency_policy_id, existing, saved, actorPersonId);
      return saved;
    }
    const policy = {
      efficiency_policy_id: this.id("efficiency"),
      vehicle_type: body.vehicle_type,
      make_model: body.make_model || null,
      fuel_type: body.fuel_type || "petrol",
      standard_daily_fuel_quantity: this.number(body.standard_daily_fuel_quantity, "standard_daily_fuel_quantity"),
      fuel_unit: body.fuel_unit || "litres",
      expected_distance_km: this.number(body.expected_distance_km, "expected_distance_km"),
      allowed_variance_pct: this.number(body.allowed_variance_pct ?? 10, "allowed_variance_pct"),
      price_per_unit_ngn: body.price_per_unit_ngn === undefined || body.price_per_unit_ngn === null || body.price_per_unit_ngn === ""
        ? null
        : this.number(body.price_per_unit_ngn, "price_per_unit_ngn"),
      fuel_price_variance_pct: body.fuel_price_variance_pct === undefined || body.fuel_price_variance_pct === null || body.fuel_price_variance_pct === ""
        ? null
        : this.number(body.fuel_price_variance_pct, "fuel_price_variance_pct"),
      effective_from: this.date(body.effective_from || this.lagosDate()),
      effective_to: body.effective_to ? this.date(body.effective_to) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp,
      powertrain: ["ice", "ev"].includes(String(body.powertrain)) ? String(body.powertrain) : null
    };
    await this.db.exec(
      `INSERT INTO ops_vehicle_efficiency_policies
       (efficiency_policy_id, vehicle_type, make_model, fuel_type,
        standard_daily_fuel_quantity, fuel_unit, expected_distance_km,
        allowed_variance_pct, price_per_unit_ngn, fuel_price_variance_pct, effective_from, effective_to,
        created_by_person_id, created_at, updated_at, powertrain)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      Object.values(policy)
    );
    await this.audit("vehicle_efficiency_policy.created", "vehicle_efficiency_policy", policy.efficiency_policy_id, null, policy, actorPersonId);
    return policy;
  }

  async listFuelIssues(
    filters: { operating_date?: string; date_from?: string; date_to?: string; operator_id?: string },
    scope: OpsDataScope = {}
  ) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`f.operating_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.operating_date) { params.push(this.date(filters.operating_date)); clauses.push(`f.operating_date = $${params.length}`); }
    if (filters.operator_id) { params.push(filters.operator_id); clauses.push(`f.operator_id = $${params.length}`); }
    this.addScope(clauses, params, scope);
    const rows = await this.db.many<any>(
      `SELECT f.*, o.person_id, v.plate, v.vehicle_type,
        p.price_per_unit_ngn AS policy_price_per_unit_ngn, p.fuel_price_variance_pct
       FROM ops_fuel_issues f JOIN ops_operators o ON o.operator_id=f.operator_id
       JOIN ops_vehicles v ON v.vehicle_id=f.vehicle_id
       LEFT JOIN LATERAL (
         SELECT price_per_unit_ngn, fuel_price_variance_pct FROM ops_vehicle_efficiency_policies p
         WHERE p.vehicle_type=v.vehicle_type AND (p.make_model IS NULL OR p.make_model=v.make_model)
           AND (p.powertrain IS NULL OR p.powertrain=v.powertrain)
           AND p.effective_from <= f.operating_date AND (p.effective_to IS NULL OR p.effective_to >= f.operating_date)
         ORDER BY (p.powertrain IS NOT NULL) DESC, (p.make_model IS NOT NULL) DESC, p.effective_from DESC LIMIT 1
       ) p ON TRUE
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY f.operating_date DESC, f.issued_at DESC`,
      params
    );
    // Attach the display-only actual-vs-policy comparison to each row.
    return rows.map((row) => {
      const actual = row.price_per_unit_ngn === null || row.price_per_unit_ngn === undefined ? null : Number(row.price_per_unit_ngn);
      return { ...row, price_comparison: this.fuelPriceComparison(actual, row) };
    });
  }

  // Either the per-unit price or the total is entered; derive the other from the
  // dispensed quantity. Both null stays null (a fuel issue may precede its receipt).
  private fuelCostFromBody(quantity: number, body: RecordBody): { price_per_unit_ngn: number | null; total_cost_ngn: number | null } {
    // this.number already rejects negatives; nullable passthrough keeps "unset".
    const parse = (value: unknown, field: string) => this.number(value, field, true);
    let ppu = parse(body.price_per_unit_ngn, "price_per_unit_ngn");
    let total = parse(body.total_cost_ngn, "total_cost_ngn");
    if (ppu === null && total !== null && quantity > 0) ppu = Math.round((total / quantity) * 100) / 100;
    if (total === null && ppu !== null && quantity > 0) total = Math.round(ppu * quantity * 100) / 100;
    return { price_per_unit_ngn: ppu, total_cost_ngn: total };
  }

  // The applicable efficiency policy's expected price + overspend threshold for a
  // vehicle on a date (powertrain/make/effective-window aware, like the recon).
  private async fuelPolicyFor(vehicleId: string, operatingDate: string) {
    return this.db.one<any>(
      `SELECT p.price_per_unit_ngn, p.fuel_price_variance_pct
       FROM ops_vehicles v
       LEFT JOIN LATERAL (
         SELECT price_per_unit_ngn, fuel_price_variance_pct FROM ops_vehicle_efficiency_policies p
         WHERE p.vehicle_type=v.vehicle_type AND (p.make_model IS NULL OR p.make_model=v.make_model)
           AND (p.powertrain IS NULL OR p.powertrain=v.powertrain)
           AND p.effective_from <= $2 AND (p.effective_to IS NULL OR p.effective_to >= $2)
         ORDER BY (p.powertrain IS NOT NULL) DESC, (p.make_model IS NOT NULL) DESC, p.effective_from DESC LIMIT 1
       ) p ON TRUE
       WHERE v.vehicle_id=$1`,
      [vehicleId, operatingDate]
    );
  }

  // Display-only: actual ₦/unit vs the policy's expected ₦/unit. status is over /
  // under / within the policy's overspend threshold (default 15%), or unknown when
  // either price is missing.
  private fuelPriceComparison(actualPpu: number | null, policy: any) {
    const policyPpu = policy?.policy_price_per_unit_ngn ?? policy?.price_per_unit_ngn;
    const expected = policyPpu === null || policyPpu === undefined ? null : Number(policyPpu);
    const threshold = policy?.fuel_price_variance_pct === null || policy?.fuel_price_variance_pct === undefined ? 15 : Number(policy.fuel_price_variance_pct);
    if (actualPpu === null || expected === null || expected <= 0) {
      return { policy_price_per_unit_ngn: expected, variance_pct: null, status: "unknown" as const, threshold_pct: threshold };
    }
    const variance = Math.round(((actualPpu - expected) / expected) * 1000) / 10;
    const status = variance > threshold ? "over" : variance < -threshold ? "under" : "within";
    return { policy_price_per_unit_ngn: expected, variance_pct: variance, status, threshold_pct: threshold };
  }

  // A fuel price over the policy threshold raises a SOFT (tier 0) alert — a visible
  // indicator that does not block anything. ensureAlert notifies the supervisor.
  private async flagFuelOverspend(issue: any, comparison: ReturnType<OpsService["fuelPriceComparison"]>) {
    if (comparison.status !== "over") return;
    const operatingDate = String(issue.operating_date).slice(0, 10);
    await this.ensureAlert({
      operator_id: issue.operator_id,
      platform_account_id: null,
      alert_type: "fuel_price_overspend",
      alert_date: operatingDate,
      tier: 0,
      episode_key: `${operatingDate}:fuel_price`,
      metadata: {
        generated_by: "fuel_receipt",
        fuel_issue_id: issue.fuel_issue_id,
        price_per_unit_ngn: issue.price_per_unit_ngn,
        policy_price_per_unit_ngn: comparison.policy_price_per_unit_ngn,
        variance_pct: comparison.variance_pct,
        threshold_pct: comparison.threshold_pct
      }
    });
  }

  async createFuelIssue(body: RecordBody, actorPersonId: string) {
    for (const field of ["operator_id", "vehicle_id", "operating_date", "quantity", "unit"]) {
      if (body[field] === undefined || body[field] === "") throw new BadRequestException(`${field} is required.`);
    }
    const timestamp = this.now();
    const quantity = this.number(body.quantity, "quantity") as number;
    const cost = this.fuelCostFromBody(quantity, body);
    const issue = {
      fuel_issue_id: this.id("fuel"),
      operator_id: body.operator_id,
      vehicle_id: body.vehicle_id,
      operating_date: this.date(body.operating_date),
      quantity,
      unit: body.unit,
      issued_at: body.issued_at || timestamp,
      confirmed_by_person_id: actorPersonId,
      notes: body.notes || null,
      price_per_unit_ngn: cost.price_per_unit_ngn,
      total_cost_ngn: cost.total_cost_ngn,
      created_at: timestamp,
      updated_at: timestamp
    };
    try {
      await this.db.exec(
        `INSERT INTO ops_fuel_issues
         (fuel_issue_id, operator_id, vehicle_id, operating_date, quantity, unit,
          issued_at, confirmed_by_person_id, notes, price_per_unit_ngn, total_cost_ngn, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        Object.values(issue)
      );
    } catch {
      throw new ConflictException("Fuel has already been confirmed for this operator, vehicle, and date.");
    }
    await this.audit("fuel_issue.created", "fuel_issue", issue.fuel_issue_id, null, issue, actorPersonId);
    if (cost.price_per_unit_ngn !== null) {
      const policy = await this.fuelPolicyFor(String(issue.vehicle_id), issue.operating_date);
      await this.flagFuelOverspend(issue, this.fuelPriceComparison(cost.price_per_unit_ngn, policy));
    }
    return issue;
  }

  // Record (or revise) the actual cost a receipt substantiates. Scoped to the
  // operator's supervisor; recomputes the derived field and re-evaluates overspend.
  async updateFuelIssue(fuelIssueId: string, body: RecordBody, scope: OpsDataScope, actorPersonId: string) {
    const params: unknown[] = [fuelIssueId];
    const clauses = ["f.fuel_issue_id = $1"];
    this.addScope(clauses, params, scope);
    const issue = await this.db.one<any>(
      `SELECT f.fuel_issue_id, f.operator_id, f.vehicle_id, f.quantity, f.operating_date::text AS operating_date
       FROM ops_fuel_issues f JOIN ops_operators o ON o.operator_id=f.operator_id
       WHERE ${clauses.join(" AND ")}`,
      params
    );
    if (!issue) throw new NotFoundException("Fuel issue not found.");
    const cost = this.fuelCostFromBody(Number(issue.quantity), body);
    const timestamp = this.now();
    await this.db.exec(
      "UPDATE ops_fuel_issues SET price_per_unit_ngn=$2, total_cost_ngn=$3, updated_at=$4 WHERE fuel_issue_id=$1",
      [fuelIssueId, cost.price_per_unit_ngn, cost.total_cost_ngn, timestamp]
    );
    const updated = { ...issue, ...cost, updated_at: timestamp };
    await this.audit("fuel_issue.cost_updated", "fuel_issue", fuelIssueId, issue, updated, actorPersonId);
    const policy = await this.fuelPolicyFor(String(issue.vehicle_id), String(issue.operating_date).slice(0, 10));
    const comparison = this.fuelPriceComparison(cost.price_per_unit_ngn, policy);
    await this.flagFuelOverspend(updated, comparison);
    return { ...updated, price_comparison: comparison };
  }

  /* ------------------------------- hospitals -------------------------------- */

  // Stable natural key for upsert: name + LGA, normalised. Lets a refreshed
  // monthly sheet update a facility in place rather than duplicating it.
  private hospitalKey(name: string, lga: string): string {
    const n = (s: string) => String(s || "").toLowerCase().replace(/[\s_]+/g, " ").trim();
    return `${n(name)}|${n(lga)}`;
  }

  async listHospitals(filters: { active?: string; provider_type?: string; mapped_only?: string } = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.active !== undefined && filters.active !== "") {
      params.push(String(filters.active) === "true");
      clauses.push(`active = $${params.length}`);
    }
    if (filters.provider_type) {
      params.push(String(filters.provider_type));
      clauses.push(`provider_type = $${params.length}`);
    }
    if (String(filters.mapped_only) === "true") {
      clauses.push("lat IS NOT NULL AND lng IS NOT NULL");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT hospital_id, name, provider_type, address, state, lga, phone,
              lat, lng, coords_quality, hmo_coverage, active, notes
       FROM ops_hospitals ${where}
       ORDER BY provider_type NULLS LAST, name`,
      params
    );
  }

  // Upsert one facility by its natural key. Coordinates are supplied already
  // geocoded (offline); a row with no lat/lng is kept but flagged 'failed' and
  // excluded from the map until corrected. Returns "create" | "update".
  async upsertHospital(record: RecordBody): Promise<{ verdict: "create" | "update"; hospital_id: string }> {
    const name = String(record.name || "").trim();
    if (!name) throw new BadRequestException("A facility name is required.");
    const lga = String(record.lga || "").trim();
    const key = this.hospitalKey(name, lga);
    const lat = record.lat === undefined || record.lat === null || record.lat === "" ? null : Number(record.lat);
    const lng = record.lng === undefined || record.lng === null || record.lng === "" ? null : Number(record.lng);
    const quality = record.coords_quality
      ? String(record.coords_quality)
      : lat !== null && lng !== null ? "street" : "failed";
    const timestamp = this.now();
    const existing = await this.db.one<any>("SELECT hospital_id FROM ops_hospitals WHERE natural_key = $1", [key]);
    const fields = {
      name,
      provider_type: record.provider_type ? String(record.provider_type).trim() : null,
      address: record.address ? String(record.address).trim() : null,
      state: record.state ? String(record.state).trim() : "Lagos",
      lga: lga || null,
      phone: record.phone ? String(record.phone).trim() : null,
      lat,
      lng,
      coords_quality: quality,
      hmo_coverage: record.hmo_coverage ? String(record.hmo_coverage).trim() : null
    };
    if (existing) {
      await this.db.exec(
        `UPDATE ops_hospitals SET name=$2, provider_type=$3, address=$4, state=$5, lga=$6,
           phone=$7, lat=$8, lng=$9, coords_quality=$10, hmo_coverage=$11, updated_at=$12
         WHERE hospital_id=$1`,
        [existing.hospital_id, fields.name, fields.provider_type, fields.address, fields.state,
         fields.lga, fields.phone, fields.lat, fields.lng, fields.coords_quality, fields.hmo_coverage, timestamp]
      );
      return { verdict: "update", hospital_id: existing.hospital_id };
    }
    const hospitalId = this.id("hospital");
    await this.db.exec(
      `INSERT INTO ops_hospitals
        (hospital_id, name, provider_type, address, state, lga, phone, lat, lng,
         coords_quality, hmo_coverage, active, natural_key, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12,$13,$13)`,
      [hospitalId, fields.name, fields.provider_type, fields.address, fields.state, fields.lga,
       fields.phone, fields.lat, fields.lng, fields.coords_quality, fields.hmo_coverage, key, timestamp]
    );
    return { verdict: "create", hospital_id: hospitalId };
  }

  async updateHospital(hospitalId: string, body: RecordBody, actorPersonId: string) {
    const existing = await this.db.one<any>("SELECT * FROM ops_hospitals WHERE hospital_id = $1", [hospitalId]);
    if (!existing) throw new NotFoundException("Hospital not found.");
    const allowed = ["name", "provider_type", "address", "state", "lga", "phone", "hmo_coverage", "active", "notes", "lat", "lng", "coords_quality"];
    const sets: string[] = [];
    const params: unknown[] = [hospitalId];
    for (const field of allowed) {
      if (!(field in body)) continue;
      let value: unknown = body[field];
      if (field === "active") value = Boolean(value);
      if ((field === "lat" || field === "lng") && value !== null) value = value === "" ? null : Number(value);
      params.push(value);
      sets.push(`${field} = $${params.length}`);
    }
    // A hand-entered coordinate fix is an authoritative correction, unless the
    // caller set coords_quality explicitly in the same call.
    if (("lat" in body || "lng" in body) && !("coords_quality" in body)) {
      params.push("authoritative");
      sets.push(`coords_quality = $${params.length}`);
    }
    if (!sets.length) return existing;
    params.push(this.now());
    sets.push(`updated_at = $${params.length}`);
    await this.db.exec(`UPDATE ops_hospitals SET ${sets.join(", ")} WHERE hospital_id = $1`, params);
    const updated = await this.db.one<any>("SELECT * FROM ops_hospitals WHERE hospital_id = $1", [hospitalId]);
    await this.audit("hospital.updated", "hospital", hospitalId, existing, updated, actorPersonId);
    return updated;
  }

  // How many active facilities still have no coordinate and would be geocoded.
  async pendingGeocodeCount(): Promise<number> {
    const row = await this.db.one<any>(
      "SELECT COUNT(*)::int AS n FROM ops_hospitals WHERE active = TRUE AND (lat IS NULL OR lng IS NULL)"
    );
    return Number(row?.n || 0);
  }

  // Background geocoder: resolve coordinates for ungeocoded active facilities via
  // OpenStreetMap Nominatim. Deliberately polite — one request at a time, >=1s
  // apart (Nominatim's usage policy), a generic User-Agent carrying no personal
  // data, and a small per-run cap so a daily slot drains the backlog gradually
  // rather than hammering the service. A lookup that fails or finds nothing
  // leaves the row untouched (coords_quality 'failed') for a later retry or a
  // hand-correction; a single failure never aborts the batch.
  async geocodePendingHospitals(limit = Number(process.env.FLEXI_GEOCODE_BATCH || 25)):
    Promise<{ received: number; upserted: number; rejected: number }> {
    if (String(process.env.FLEXI_GEOCODE_ENABLED ?? "true") === "false") {
      return { received: 0, upserted: 0, rejected: 0 };
    }
    const base = process.env.FLEXI_GEOCODE_URL || "https://nominatim.openstreetmap.org/search";
    const candidates = await this.db.many<any>(
      `SELECT hospital_id, name, address, lga, state FROM ops_hospitals
       WHERE active = TRUE AND (lat IS NULL OR lng IS NULL)
       ORDER BY updated_at ASC LIMIT $1`,
      [Math.max(1, Math.min(Number(limit) || 25, 100))]
    );
    let requests = 0;
    // One Nominatim freeform lookup. Every network call waits >=1.1s behind the
    // previous one (the service's usage policy), counted across the whole batch
    // so two-tier lookups stay polite too.
    const lookup = async (query: string): Promise<any | null> => {
      if (requests > 0) await new Promise((resolve) => setTimeout(resolve, 1100));
      requests++;
      const url = `${base}?format=jsonv2&limit=1&countrycodes=ng&q=${encodeURIComponent(query)}`;
      const response = await fetch(url, {
        headers: { "User-Agent": "FleximOS/1.0 (ops facilities geocoder)", "Accept": "application/json" },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) return null;
      const hits: any[] = await response.json();
      return Array.isArray(hits) && hits[0] ? hits[0] : null;
    };
    // Label the match by what OSM actually returned: an administrative boundary
    // is an area (LGA centroid), a road/building/amenity is street-level.
    const qualityOf = (hit: any): string => {
      const cat = String(hit.category || hit.class || "").toLowerCase();
      const type = String(hit.addresstype || hit.type || "").toLowerCase();
      if (cat === "boundary" || ["administrative", "state", "county", "city", "town", "suburb", "village"].includes(type)) {
        return "lga_centroid";
      }
      return "street";
    };
    let upserted = 0;
    let rejected = 0;
    for (const row of candidates) {
      const lga = String(row.lga || "").trim();
      const state = String(row.state || "Lagos").trim();
      const address = String(row.address || "").trim();
      try {
        let hit: any = null;
        // Tier 1: the full street address (best precision, often misses on messy
        // Nigerian address lines). Tier 2: the LGA area centroid, which almost
        // always resolves — same fallback the offline geocoder used.
        if (address && lga) hit = await lookup([address, lga, state, "Nigeria"].join(", "));
        if (!hit && lga) hit = await lookup([lga, state, "Nigeria"].join(", "));
        const lat = hit ? Number(hit.lat) : NaN;
        const lng = hit ? Number(hit.lon) : NaN;
        if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) { rejected++; continue; }
        await this.updateHospital(
          row.hospital_id,
          { lat, lng, coords_quality: qualityOf(hit) },
          "person_system"
        );
        upserted++;
      } catch {
        rejected++;
      }
    }
    return { received: candidates.length, upserted, rejected };
  }

  async mileageReconciliationsRange(
    filters: { record_date?: string; date_from?: string; date_to?: string },
    scope: OpsDataScope = {}
  ) {
    const { from, days } = this.dateRange(filters);
    const results = [];
    for (const day of this.rangeDays(from, days)) {
      const rows = await this.mileageReconciliations(day, scope);
      results.push(...rows.map((row: any) => ({ ...row, operating_date: day })));
    }
    return results;
  }

  async mileageReconciliations(recordDate?: string, scope: OpsDataScope = {}) {
    const date = this.date(recordDate || this.lagosDate());
    const params: unknown[] = [date];
    const clauses = ["o.operator_status='active'"];
    this.addScope(clauses, params, scope);
    const rows = await this.db.many<any>(
      `SELECT o.operator_id, o.person_id, v.vehicle_id, v.plate, v.vehicle_type, v.make_model,
        f.fuel_issue_id, f.quantity AS fuel_quantity, f.unit AS fuel_unit,
        f.total_cost_ngn AS fuel_paid_ngn,
        d.official_distance_km,
        t.actual_distance_km AS tracker_distance_km,
        p.standard_daily_fuel_quantity, p.expected_distance_km, p.allowed_variance_pct,
        p.price_per_unit_ngn
       FROM ops_operators o JOIN ops_vehicles v ON v.vehicle_id=o.vehicle_id
       LEFT JOIN ops_fuel_issues f ON f.operator_id=o.operator_id AND f.vehicle_id=v.vehicle_id AND f.operating_date=$1
       LEFT JOIN (
         SELECT operator_id, SUM(official_distance_km) AS official_distance_km
         FROM ops_platform_daily_records WHERE record_date=$1 GROUP BY operator_id
       ) d ON d.operator_id=o.operator_id
       LEFT JOIN ops_tracker_daily_records t ON t.vehicle_id=v.vehicle_id AND t.record_date=$1
       LEFT JOIN LATERAL (
         SELECT * FROM ops_vehicle_efficiency_policies p
         WHERE p.vehicle_type=v.vehicle_type AND (p.make_model IS NULL OR p.make_model=v.make_model)
           AND (p.powertrain IS NULL OR p.powertrain=v.powertrain)
           AND p.effective_from <= $1 AND (p.effective_to IS NULL OR p.effective_to >= $1)
         ORDER BY (p.powertrain IS NOT NULL) DESC, (p.make_model IS NOT NULL) DESC, p.effective_from DESC LIMIT 1
       ) p ON TRUE
       WHERE ${clauses.join(" AND ")}`,
      params
    );
    return rows.map((row) => {
      const expected = row.fuel_quantity && row.standard_daily_fuel_quantity
        ? Number(row.expected_distance_km) * Number(row.fuel_quantity) / Number(row.standard_daily_fuel_quantity)
        : null;
      const official = row.official_distance_km === null ? null : Number(row.official_distance_km);
      const tracker = row.tracker_distance_km === null ? null : Number(row.tracker_distance_km);
      const tolerance = Number(row.allowed_variance_pct || 10);
      const fuelVariance = expected && official !== null ? ((official - expected) / expected) * 100 : null;
      const trackerVariance = official !== null && official > 0 && tracker !== null ? ((tracker - official) / official) * 100 : null;
      const pricePerUnit = row.price_per_unit_ngn === null || row.price_per_unit_ngn === undefined
        ? null : Number(row.price_per_unit_ngn);
      // Fuel/charge cost is a MILEAGE-derived estimate: the day's distance —
      // tracker distance preferred, platform distance as the fallback — divided
      // by the policy's km-per-unit and priced at the policy unit rate. The same
      // path serves petrol (₦/litre) and EV charge (₦/kWh) because the policy
      // lookup above is powertrain-aware. The supervisor-entered dispensed
      // quantity is NOT the cost basis; it drives the variance and actual ₦/km.
      const distanceForCost = tracker !== null ? tracker : official;
      const kmPerUnit = Number(row.expected_distance_km) > 0 && Number(row.standard_daily_fuel_quantity) > 0
        ? Number(row.expected_distance_km) / Number(row.standard_daily_fuel_quantity) : null;
      const fuelCost = pricePerUnit !== null && kmPerUnit && distanceForCost !== null && distanceForCost > 0
        ? Math.round((distanceForCost / kmPerUnit) * pricePerUnit * 100) / 100 : null;
      // Actual dispensed cost powers the real ₦/km efficiency signal: what the
      // receipt says was paid, else what was issued × the policy unit price.
      const actualFuelCost = row.fuel_paid_ngn !== null && row.fuel_paid_ngn !== undefined
        ? Number(row.fuel_paid_ngn)
        : pricePerUnit !== null && row.fuel_quantity
        ? Math.round(Number(row.fuel_quantity) * pricePerUnit * 100) / 100 : null;
      return {
        ...row,
        record_date: date,
        fuel_cost_ngn: fuelCost,
        actual_fuel_cost_ngn: actualFuelCost,
        fuel_cost_per_km_ngn: actualFuelCost !== null && distanceForCost ? Math.round((actualFuelCost / distanceForCost) * 100) / 100 : null,
        expected_distance_km: expected === null ? null : Math.round(expected * 10) / 10,
        fuel_efficiency_variance_pct: fuelVariance === null ? null : Math.round(fuelVariance * 10) / 10,
        official_distance_status: expected === null || official === null ? "not_available" : Math.abs(fuelVariance!) <= tolerance ? "acceptable" : "exception",
        unexplained_distance_km: tracker === null || official === null ? null : Math.round((tracker - official) * 10) / 10,
        unexplained_distance_pct: trackerVariance === null ? null : Math.round(trackerVariance * 10) / 10,
        tracker_variance_status: row.vehicle_type === "motorbike" && tracker === null
          ? "tracker_unavailable"
          : tracker === null ? "no_tracker_data" : Math.abs(trackerVariance!) <= tolerance ? "acceptable" : "exception"
      };
    });
  }

  async createPlatformAccount(body: RecordBody) {
    const mode = body.integration_mode ? String(body.integration_mode) : "api";
    if (!["api", "headless", "file", "manual"].includes(mode)) {
      throw new BadRequestException("integration_mode must be api, headless, file or manual.");
    }
    // Setup guard: a platform account is a RIDE platform (operators earn the actual
    // net fare). A per-package DELIVERY source must be a delivery customer so its
    // operator earnings flow through the allocated-price model — never a pass-through
    // of the partner's amount. This closes the gap that let Jumia bypass allocation.
    if (String(body.account_subtype || "").toLowerCase() === "delivery") {
      throw new BadRequestException(
        "A delivery source cannot be a ride-platform account — create it as a delivery customer (Finance console) so operator pay uses the allocated per-package price."
      );
    }
    // A connector key only matters for the automated modes (api/headless); a
    // file/manual platform has no server credentials, so don't force one.
    const automated = mode === "api" || mode === "headless";
    const required = automated
      ? ["platform", "display_name", "vehicle_type", "account_subtype", "credentials_key"]
      : ["platform", "display_name", "vehicle_type", "account_subtype"];
    for (const field of required) {
      if (!body[field]) throw new BadRequestException(`${field} is required.`);
    }
    const timestamp = this.now();
    const account = {
      platform_account_id: this.id("platform"),
      platform: body.platform,
      display_name: body.display_name,
      vehicle_type: body.vehicle_type,
      account_subtype: body.account_subtype,
      credentials_key: body.credentials_key || String(body.platform).toUpperCase(),
      external_account_id: body.external_account_id || null,
      is_active: body.is_active ?? true,
      integration_mode: mode,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_platform_accounts
        (platform_account_id, platform, display_name, vehicle_type, account_subtype,
         credentials_key, external_account_id, is_active, integration_mode, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      Object.values(account)
    );
    await this.audit("platform_account.created", "platform_account", account.platform_account_id, null, account);
    return account;
  }

  async updatePlatformAccount(platformAccountId: string, body: RecordBody) {
    const existing = await this.db.one<any>("SELECT * FROM ops_platform_accounts WHERE platform_account_id = $1", [platformAccountId]);
    if (!existing) throw new NotFoundException("Platform account not found.");
    const mode = body.integration_mode !== undefined ? String(body.integration_mode) : (existing.integration_mode || "api");
    if (!["api", "headless", "file", "manual"].includes(mode)) {
      throw new BadRequestException("integration_mode must be api, headless, file or manual.");
    }
    const updated = {
      ...existing,
      display_name: body.display_name !== undefined ? String(body.display_name) : existing.display_name,
      is_active: body.is_active !== undefined ? Boolean(body.is_active) : existing.is_active,
      integration_mode: mode,
      external_account_id: body.external_account_id !== undefined ? (body.external_account_id ? String(body.external_account_id) : null) : existing.external_account_id,
      updated_at: this.now()
    };
    await this.db.exec(
      `UPDATE ops_platform_accounts SET display_name = $2, is_active = $3, integration_mode = $4,
         external_account_id = $5, updated_at = $6
       WHERE platform_account_id = $1`,
      [platformAccountId, updated.display_name, updated.is_active, updated.integration_mode, updated.external_account_id, updated.updated_at]
    );
    await this.audit("platform_account.updated", "platform_account", platformAccountId, existing, updated);
    return updated;
  }

  async registerPlatform(operatorId: string, body: RecordBody) {
    await this.getOperator(operatorId);
    if (!body.platform_account_id || !body.platform_operator_id) {
      throw new BadRequestException("platform_account_id and platform_operator_id are required.");
    }
    if (!(await this.db.one("SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = $1", [body.platform_account_id]))) {
      throw new BadRequestException("platform_account_id does not exist.");
    }
    const timestamp = this.now();
    const registration = {
      registration_id: this.id("registration"),
      operator_id: operatorId,
      platform_account_id: body.platform_account_id,
      platform_operator_id: body.platform_operator_id,
      registration_status: body.registration_status || "registered",
      activated_at: body.registration_status === "active" ? timestamp : null,
      deactivated_at: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    try {
      await this.db.exec(
        `INSERT INTO ops_operator_platform_accounts
          (registration_id, operator_id, platform_account_id, platform_operator_id,
           registration_status, activated_at, deactivated_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        Object.values(registration)
      );
    } catch {
      throw new ConflictException("Operator already has a registration for this platform account.");
    }
    await this.audit("operator.platform_registered", "operator", operatorId, null, registration);
    return registration;
  }

  // Resolve a quarantined (unmapped) driver: map them to an operator, then REPLAY
  // every retained record for that driver into the real daily records so nothing
  // is lost. Returns the dates touched so the caller can recompute them.
  async resolveUnmatchedDriver(body: RecordBody, actorPersonId: string) {
    const platformAccountId = String(body.platform_account_id || "");
    const platformOperatorId = String(body.platform_operator_id || "");
    const operatorId = String(body.operator_id || "");
    if (!platformAccountId || !platformOperatorId || !operatorId) {
      throw new BadRequestException("platform_account_id, platform_operator_id and operator_id are required.");
    }
    await this.getOperator(operatorId); // 404s if the operator doesn't exist
    const account = await this.db.one<any>(
      "SELECT platform_account_id, platform, integration_mode FROM ops_platform_accounts WHERE platform_account_id = $1 AND is_active = TRUE",
      [platformAccountId]
    );
    if (!account) throw new BadRequestException("platform_account_id does not identify an active platform account.");
    // An operator holds one driver id per platform account. If they already hold a
    // different one, nothing can be mapped or replayed — say so, never report success.
    const held = await this.db.one<any>(
      "SELECT platform_operator_id FROM ops_operator_platform_accounts WHERE operator_id = $1 AND platform_account_id = $2",
      [operatorId, platformAccountId]
    );
    if (held && String(held.platform_operator_id) !== platformOperatorId) {
      throw new ConflictException(
        `Not mapped: this operator is already linked to driver ID ${held.platform_operator_id} on this platform account. Choose another operator, or correct the existing link first.`);
    }
    // Ensure the mapping exists; an existing registration for the same id is fine.
    try {
      await this.registerPlatform(operatorId, {
        platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, registration_status: "active"
      });
    } catch (error: unknown) {
      if (!(error instanceof ConflictException)) throw error;
    }

    // File-mode sources (e.g. inDrive) do NOT retain a replayable daily record in
    // the quarantine — only an identity stub ({ source, order_uuid }). The real
    // revenue lives in the source's own order store (ops_indrive_orders) and is
    // reconstructed by its operational ingest, which heals operator_id on the
    // retained orders, rolls them up into daily records, and marks these
    // quarantine rows resolved. Replaying the stub through ingestDailyRecords here
    // rejects every row (no platform_operator_id, no earnings) yet used to clear
    // the queue and report a false "replayed" count. So for a file-mode account we
    // create the mapping and hand off to that ingest instead of replaying.
    if (String(account.integration_mode || "api") === "file") {
      const jobName = `${account.platform}-operational-ingest`;
      const job = await this.db.one<any>(
        "SELECT job_name FROM ops_scheduled_jobs WHERE job_name = $1 AND is_active = TRUE",
        [jobName]
      );
      const pendingRow = await this.db.one<any>(
        "SELECT COUNT(*)::int AS n FROM ops_unmatched_platform_records WHERE platform_account_id=$1 AND platform_operator_id=$2 AND status='pending'",
        [platformAccountId, platformOperatorId]
      );
      let queuedRunId: string | null = null;
      if (job) {
        const run: any = await this.enqueueScheduledJob(jobName, {}, actorPersonId);
        queuedRunId = String(run?.scheduled_job_run_id || "") || null;
      }
      await this.audit("unmatched_driver.resolved", "operator", operatorId, null,
        { platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, mode: "file",
          delegated_to: job ? jobName : null, queued_run_id: queuedRunId }, actorPersonId);
      // replayed stays 0 here: the handed-off ingest does the backfill (and resolves
      // the quarantine rows) asynchronously; pending reflects what it will clear.
      return {
        operator_id: operatorId, platform_account_id: platformAccountId, platform_operator_id: platformOperatorId,
        replayed: 0, pending: pendingRow?.n ?? 0, delegated_to: job ? jobName : null, queued_run_id: queuedRunId, dates: []
      };
    }

    const rows = await this.db.many<any>(
      // record_date::text — PGlite returns DATE as a JS Date otherwise, which the
      // ingest's YYYY-MM-DD validation rejects.
      "SELECT unmatched_id, payload, record_date::text AS record_date FROM ops_unmatched_platform_records WHERE platform_account_id=$1 AND platform_operator_id=$2 AND status='pending' ORDER BY record_date",
      [platformAccountId, platformOperatorId]
    );
    const dates = new Set<string>();
    const resolvedIds: string[] = [];
    for (const row of rows) {
      const recordDate = String(row.record_date).slice(0, 10);
      // PGlite returns JSONB as a string; real Postgres returns a parsed object.
      const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      try {
        const run: any = await this.ingestDailyRecords(
          { platform_account_id: platformAccountId, record_date: recordDate, source: "live", records: [payload] },
          actorPersonId
        );
        // Only treat a row as resolved when the replay ACTUALLY upserted it. A
        // record the ingest rejected (counted in records_rejected, not thrown)
        // must stay pending — never silently cleared, which would lose the
        // revenue and report a false success.
        if (Number(run?.records_upserted || 0) > 0) {
          dates.add(recordDate);
          resolvedIds.push(row.unmatched_id);
        }
      } catch { /* leave this row pending if its replay throws; others still proceed */ }
    }
    if (resolvedIds.length) {
      const placeholders = resolvedIds.map((_, i) => `$${i + 3}`).join(",");
      await this.db.exec(
        `UPDATE ops_unmatched_platform_records SET status='resolved', resolved_operator_id=$1, resolved_at=$2
         WHERE unmatched_id IN (${placeholders})`,
        [operatorId, this.now(), ...resolvedIds]
      );
    }
    // Only call it resolved if the retained days actually landed.
    const action = rows.length && !resolvedIds.length ? "unmatched_driver.replay_failed" : "unmatched_driver.resolved";
    await this.audit(action, "operator", operatorId, null,
      { platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, replayed: resolvedIds.length, pending: rows.length - resolvedIds.length, dates: [...dates] }, actorPersonId);
    return { operator_id: operatorId, platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, replayed: resolvedIds.length, pending: rows.length - resolvedIds.length, dates: [...dates] };
  }

  /* ----------------------- batch platform mapping --------------------------- */

  // Lean operator roster for identity matching: id, person, status, and the
  // plate of the vehicle they hold (for plate-based matching).
  async matchRoster() {
    return this.db.many<any>(
      `SELECT o.operator_id, o.person_id, o.operator_status, v.plate AS vehicle_plate
       FROM ops_operators o LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id`
    );
  }

  async listPlatformRegistrations(platformAccountId: string) {
    return this.db.many<any>(
      "SELECT operator_id, platform_operator_id, registration_status FROM ops_operator_platform_accounts WHERE platform_account_id = $1",
      [platformAccountId]
    );
  }

  // Map (or re-map) a platform driver id to an operator, then replay any
  // quarantined records for that id so past revenue lands. Keeps one id per
  // operator per platform (UNIQUE) AND one operator per id (so re-mapping an id
  // that sat on another operator moves it). Used by the batch mapping tool.
  async mapDriverToOperator(platformAccountId: string, platformOperatorId: string, operatorId: string, actorPersonId: string) {
    await this.getOperator(operatorId); // 404s if missing
    if (!(await this.db.one("SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = $1", [platformAccountId]))) {
      throw new BadRequestException("platform_account_id does not exist.");
    }
    // Move the id off any other operator so a driver id is never double-claimed.
    await this.db.exec(
      "DELETE FROM ops_operator_platform_accounts WHERE platform_account_id = $1 AND platform_operator_id = $2 AND operator_id <> $3",
      [platformAccountId, platformOperatorId, operatorId]
    );
    const timestamp = this.now();
    // Upsert this operator's registration for the account (reassign the id if it
    // changed). UNIQUE(operator_id, platform_account_id) drives the conflict.
    await this.db.exec(
      `INSERT INTO ops_operator_platform_accounts
        (registration_id, operator_id, platform_account_id, platform_operator_id, registration_status, activated_at, deactivated_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,'active',$5,NULL,$5,$5)
       ON CONFLICT (operator_id, platform_account_id) DO UPDATE SET
         platform_operator_id = EXCLUDED.platform_operator_id,
         registration_status = 'active',
         deactivated_at = NULL,
         updated_at = EXCLUDED.updated_at`,
      [this.id("registration"), operatorId, platformAccountId, platformOperatorId, timestamp]
    );
    // Replay quarantined records for this driver id (same as the single-driver
    // resolve path), so historical revenue is recovered.
    const quarantined = await this.db.many<any>(
      "SELECT unmatched_id, payload, record_date::text AS record_date FROM ops_unmatched_platform_records WHERE platform_account_id=$1 AND platform_operator_id=$2 AND status='pending' ORDER BY record_date",
      [platformAccountId, platformOperatorId]
    );
    const dates = new Set<string>();
    const resolvedIds: string[] = [];
    for (const row of quarantined) {
      const recordDate = String(row.record_date).slice(0, 10);
      const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      try {
        const run: any = await this.ingestDailyRecords(
          { platform_account_id: platformAccountId, record_date: recordDate, source: "live", records: [payload] },
          actorPersonId
        );
        // A rejected record is counted, not thrown: keep it pending so its revenue is not lost.
        if (Number(run?.records_upserted || 0) > 0) {
          dates.add(recordDate);
          resolvedIds.push(row.unmatched_id);
        }
      } catch { /* leave pending on failure; others still proceed */ }
    }
    if (resolvedIds.length) {
      const placeholders = resolvedIds.map((_, i) => `$${i + 3}`).join(",");
      await this.db.exec(
        `UPDATE ops_unmatched_platform_records SET status='resolved', resolved_operator_id=$1, resolved_at=$2 WHERE unmatched_id IN (${placeholders})`,
        [operatorId, this.now(), ...resolvedIds]
      );
    }
    await this.audit("operator.platform_mapped", "operator", operatorId, null,
      { platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, replayed: resolvedIds.length, dates: [...dates] }, actorPersonId);
    return { operator_id: operatorId, platform_account_id: platformAccountId, platform_operator_id: platformOperatorId, replayed: resolvedIds.length, dates: [...dates] };
  }

  // Commit a batch of confirmed {platform_operator_id, operator_id} decisions.
  async commitPlatformMapping(body: RecordBody, actorPersonId: string) {
    const platformAccountId = String(body.platform_account_id || "");
    if (!(await this.db.one("SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = $1", [platformAccountId]))) {
      throw new BadRequestException("platform_account_id does not exist.");
    }
    const mappings = Array.isArray(body.mappings) ? body.mappings : [];
    const results: any[] = [];
    for (const m of mappings as any[]) {
      const platId = String(m.platform_operator_id || "").trim();
      const opId = String(m.operator_id || "").trim();
      if (!platId || !opId) { results.push({ platform_operator_id: platId, operator_id: opId, status: "error", reason: "platform_operator_id and operator_id are required" }); continue; }
      try {
        const r = await this.mapDriverToOperator(platformAccountId, platId, opId, actorPersonId);
        results.push({ platform_operator_id: platId, operator_id: opId, status: "mapped", replayed: r.replayed });
      } catch (error: any) {
        results.push({ platform_operator_id: platId, operator_id: opId, status: "error", reason: String(error?.message || error).slice(0, 200) });
      }
    }
    return {
      platform_account_id: platformAccountId,
      total: mappings.length,
      mapped: results.filter((r) => r.status === "mapped").length,
      errors: results.filter((r) => r.status === "error").length,
      results
    };
  }

  async listIngestionRuns(recordDate?: string, dateFrom?: string, dateTo?: string) {
    if (dateFrom || dateTo) {
      const { from, to } = this.dateRange({ date_from: dateFrom, date_to: dateTo });
      return this.db.many(
        `SELECT r.*, pa.platform, pa.display_name AS platform_display_name
         FROM ops_ingestion_runs r
         JOIN ops_platform_accounts pa ON pa.platform_account_id = r.platform_account_id
         WHERE r.record_date BETWEEN $1 AND $2
         ORDER BY r.started_at DESC
         LIMIT 100`,
        [from, to]
      );
    }
    return this.db.many(
      `SELECT r.*, pa.platform, pa.display_name AS platform_display_name
       FROM ops_ingestion_runs r
       JOIN ops_platform_accounts pa ON pa.platform_account_id = r.platform_account_id
       ${recordDate ? "WHERE r.record_date = $1" : ""}
       ORDER BY r.started_at DESC
       LIMIT 100`,
      recordDate ? [this.date(recordDate)] : []
    );
  }

  async ingestDailyRecords(body: RecordBody, actorPersonId: string) {
    const platformAccountId = String(body.platform_account_id || "");
    if (!platformAccountId) throw new BadRequestException("platform_account_id is required.");
    const account = await this.db.one<any>(
      "SELECT * FROM ops_platform_accounts WHERE platform_account_id = $1 AND is_active = TRUE",
      [platformAccountId]
    );
    if (!account) throw new BadRequestException("platform_account_id does not identify an active platform account.");

    const recordDate = this.date(body.record_date || this.lagosDate());
    const records = Array.isArray(body.records) ? body.records as RecordBody[] : null;
    if (!records?.length) throw new BadRequestException("records must be a non-empty array.");
    const source = String(body.source || "live");
    if (!["live", "migration", "manual_correction", "connector_test"].includes(source)) {
      throw new BadRequestException("source must be live, migration, manual_correction, or connector_test.");
    }
    // Only the human console path ("manual_correction") is gated and
    // history-logged. Automated/system writes — live syncs, migrations and
    // connector tests — always flow straight through.
    const isManual = source === "manual_correction";
    const override = body.override === true;
    const overrideReason = body.override_reason ? String(body.override_reason).trim() : "";

    const timestamp = this.now();
    const runId = this.id("ingestion");
    await this.db.exec(
      `INSERT INTO ops_ingestion_runs
       (ingestion_run_id, platform_account_id, record_date, source, status,
        records_received, started_at, requested_by_person_id)
       VALUES ($1,$2,$3,$4,'running',$5,$6,$7)`,
      [runId, platformAccountId, recordDate, source, records.length, timestamp, actorPersonId]
    );

    const errors: Array<Record<string, unknown>> = [];
    let upserted = 0;
    for (const [index, record] of records.entries()) {
      try {
        const platformOperatorId = String(record.platform_operator_id || "");
        if (!platformOperatorId) throw new Error("platform_operator_id is required.");
        const registration = await this.db.one<any>(
          `SELECT r.operator_id, r.registration_id
           FROM ops_operator_platform_accounts r
           WHERE r.platform_account_id = $1 AND r.platform_operator_id = $2
             AND r.registration_status IN ('registered', 'active')`,
          [platformAccountId, platformOperatorId]
        );
        if (!registration) {
          // Don't discard the revenue — quarantine it with identity hints so it can
          // be replayed once the driver is mapped, and so ops-admin/HR get alerted.
          // One row per (account, driver, day); re-ingest bumps occurrences.
          await this.db.exec(
            `INSERT INTO ops_unmatched_platform_records
              (unmatched_id, platform_account_id, platform, platform_operator_id, record_date,
               driver_name, driver_phone, vehicle_plate, payload, status, occurrences,
               first_seen_at, last_seen_at, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',1,$10,$10,$10,$10)
             ON CONFLICT (platform_account_id, platform_operator_id, record_date) DO UPDATE SET
               payload = EXCLUDED.payload,
               occurrences = ops_unmatched_platform_records.occurrences + 1,
               driver_name = COALESCE(EXCLUDED.driver_name, ops_unmatched_platform_records.driver_name),
               driver_phone = COALESCE(EXCLUDED.driver_phone, ops_unmatched_platform_records.driver_phone),
               vehicle_plate = COALESCE(EXCLUDED.vehicle_plate, ops_unmatched_platform_records.vehicle_plate),
               last_seen_at = EXCLUDED.last_seen_at,
               updated_at = EXCLUDED.updated_at`,
            [this.id("unmatched"), platformAccountId, account.platform || null, platformOperatorId, recordDate,
             (record as any).driver_name || null, (record as any).driver_phone || null, (record as any).vehicle_plate || null,
             record, timestamp]
          );
          throw new Error("No active or registered operator mapping exists for this platform_operator_id — record quarantined.");
        }

        const existing = await this.db.one<any>(
          `SELECT * FROM ops_platform_daily_records
           WHERE operator_id = $1 AND platform_account_id = $2 AND record_date = $3`,
          [registration.operator_id, platformAccountId, recordDate]
        );
        const existingAuthoritative = !!existing && existing.data_quality === "authoritative";

        // Option 1 — never let a manual correction silently clobber an
        // authoritative record; require an explicit override (with a reason).
        if (isManual && existingAuthoritative && !override) {
          throw new Error(
            `Refusing to overwrite an authoritative ${account.platform || "platform"} record for ${recordDate}. Resubmit with override to proceed.`
          );
        }
        if (isManual && existingAuthoritative && override && !overrideReason) {
          throw new Error("override_reason is required when overriding an authoritative record.");
        }

        // Option 2 — field-level merge: on a manual correction of an existing
        // row, a field the caller did not supply keeps its prior value instead
        // of being reset to a default. Automated 'live' syncs always supply
        // every field, so their behaviour is unchanged.
        const provided = (field: string) => {
          const value = (record as any)[field];
          return value !== undefined && value !== null && value !== "";
        };
        const num = (field: string, nullable = false) =>
          !provided(field) && existing ? existing[field] : this.number((record as any)[field], field, nullable);
        const keep = (field: string, fallback: unknown) =>
          provided(field) ? (record as any)[field] : existing ? existing[field] : fallback;

        const total = num("trips_total");
        const completed = num("trips_completed");
        const cancelled = num("trips_cancelled");
        const noResponse = num("trips_no_response");
        const rejected = num("trips_rejected");
        const acceptance = num("acceptance_pct", true);
        const cancellation = num("cancellation_pct", true);
        const completion = num("completion_pct", true);
        for (const [field, value] of [["acceptance_pct", acceptance], ["cancellation_pct", cancellation], ["completion_pct", completion]] as const) {
          if (value !== null && value > 100) throw new Error(`${field} cannot exceed 100.`);
        }
        const status = String(keep("current_status", "unknown"));
        if (!["online", "offline", "not_seen_today", "checked_out", "unknown"].includes(status)) {
          throw new Error("current_status is invalid.");
        }
        // A manual correction that doesn't state a quality is derived (a human
        // touched it); an automated write defaults to authoritative.
        const quality = provided("data_quality")
          ? String(record.data_quality)
          : isManual ? "derived" : existing ? String(existing.data_quality) : "authoritative";
        // authoritative/derived/estimated come from feeds and manual entry;
        // "stale"/"missing" are reserved for automated/system writes.
        if (!["authoritative", "derived", "estimated", "stale", "missing"].includes(quality)) {
          throw new Error("data_quality is invalid.");
        }

        // Option 3 — snapshot the prior row before a manual correction
        // overwrites it, so the before-image is always recoverable.
        if (isManual && existing) {
          await this.db.exec(
            `INSERT INTO ops_daily_record_overrides
             (override_id, daily_record_id, operator_id, platform_account_id, record_date,
              prior_row, prior_data_quality, new_source, new_data_quality, forced,
              override_reason, overridden_by, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              this.id("override"), existing.daily_record_id, registration.operator_id,
              platformAccountId, recordDate, existing, existing.data_quality ?? null,
              source, quality, existingAuthoritative && override,
              overrideReason || null, actorPersonId, timestamp
            ]
          );
        }

        const values = [
          existing ? existing.daily_record_id : this.id("daily"),
          registration.operator_id, platformAccountId, runId, recordDate,
          total, completed, cancelled, noResponse, rejected,
          num("ride_revenue_ngn"), num("net_earnings_ngn"), num("booking_fees_ngn"),
          num("cash_trips"), num("card_trips"),
          acceptance, cancellation, completion,
          num("hours_online"), num("official_distance_km", true),
          keep("last_seen_at", null), status, source, quality,
          keep("provenance", {}), record.raw_payload || record, timestamp, timestamp
        ];
        await this.db.exec(
          `INSERT INTO ops_platform_daily_records
           (daily_record_id, operator_id, platform_account_id, ingestion_run_id, record_date,
            trips_total, trips_completed, trips_cancelled, trips_no_response, trips_rejected,
            ride_revenue_ngn, net_earnings_ngn, booking_fees_ngn, cash_trips, card_trips,
            acceptance_pct, cancellation_pct, completion_pct, hours_online, official_distance_km, last_seen_at,
            current_status, source, data_quality, provenance, raw_payload, ingested_at, updated_at)
           VALUES (${values.map((_, i) => `$${i + 1}`).join(",")})
           ON CONFLICT (operator_id, platform_account_id, record_date) DO UPDATE SET
            ingestion_run_id = EXCLUDED.ingestion_run_id,
            trips_total = EXCLUDED.trips_total, trips_completed = EXCLUDED.trips_completed,
            trips_cancelled = EXCLUDED.trips_cancelled, trips_no_response = EXCLUDED.trips_no_response,
            trips_rejected = EXCLUDED.trips_rejected, ride_revenue_ngn = EXCLUDED.ride_revenue_ngn,
            net_earnings_ngn = EXCLUDED.net_earnings_ngn, booking_fees_ngn = EXCLUDED.booking_fees_ngn,
            cash_trips = EXCLUDED.cash_trips, card_trips = EXCLUDED.card_trips,
            acceptance_pct = EXCLUDED.acceptance_pct, cancellation_pct = EXCLUDED.cancellation_pct,
            completion_pct = EXCLUDED.completion_pct, hours_online = EXCLUDED.hours_online,
            official_distance_km = EXCLUDED.official_distance_km,
            last_seen_at = EXCLUDED.last_seen_at, current_status = EXCLUDED.current_status,
            source = EXCLUDED.source, data_quality = EXCLUDED.data_quality,
            provenance = EXCLUDED.provenance, raw_payload = EXCLUDED.raw_payload,
            ingested_at = EXCLUDED.ingested_at, updated_at = EXCLUDED.updated_at`,
          values
        );
        upserted++;
      } catch (error: any) {
        errors.push({
          index,
          platform_operator_id: record.platform_operator_id || null,
          message: error?.message || "Record rejected."
        });
      }
    }

    const completedAt = this.now();
    const status = upserted === records.length ? "completed" : upserted ? "completed_with_errors" : "failed";
    await this.db.exec(
      `UPDATE ops_ingestion_runs SET status = $2, records_upserted = $3,
       records_rejected = $4, errors = $5, completed_at = $6
       WHERE ingestion_run_id = $1`,
      [runId, status, upserted, errors.length, errors, completedAt]
    );
    const result = await this.db.one<any>("SELECT * FROM ops_ingestion_runs WHERE ingestion_run_id = $1", [runId]);
    await this.audit("ingestion.completed", "ingestion_run", runId, null, result, actorPersonId);
    return result;
  }

  async listDailyPerformance(
    filters: { record_date?: string; date_from?: string; date_to?: string; operator_id?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`d.record_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.record_date) {
      params.push(this.date(filters.record_date));
      clauses.push(`d.record_date = $${params.length}`);
    }
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`d.operator_id = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    // Test/non-production operators never count toward analytics.
    clauses.push("o.is_test = false");
    this.addScope(clauses, params, scope);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT d.*, o.person_id, o.amoeba_id, o.site_id, o.daily_revenue_target_ngn,
        v.plate AS vehicle_plate, v.vehicle_type,
        pa.platform, pa.display_name AS platform_display_name,
        pa.vehicle_type AS platform_vehicle_type,
        pa.account_subtype AS platform_account_subtype
       FROM ops_platform_daily_records d
       JOIN ops_operators o ON o.operator_id = d.operator_id
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       JOIN ops_platform_accounts pa ON pa.platform_account_id = d.platform_account_id
       ${where}
       ORDER BY d.record_date DESC, d.ride_revenue_ngn DESC`,
      params
    );
  }

  // Override history: the before-image of each daily record a manual correction
  // overwrote. Scoped like the other ops reads.
  async listRecordOverrides(
    filters: { operator_id?: string; record_date?: string; date_from?: string; date_to?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`ovr.record_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.record_date) {
      params.push(this.date(filters.record_date));
      clauses.push(`ovr.record_date = $${params.length}`);
    }
    if (filters.operator_id) {
      params.push(filters.operator_id);
      clauses.push(`ovr.operator_id = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT ovr.*, o.person_id, o.amoeba_id,
        pa.platform, pa.display_name AS platform_display_name
       FROM ops_daily_record_overrides ovr
       JOIN ops_operators o ON o.operator_id = ovr.operator_id
       JOIN ops_platform_accounts pa ON pa.platform_account_id = ovr.platform_account_id
       ${where}
       ORDER BY ovr.created_at DESC`,
      params
    );
  }

  // Per-(amoeba, date) rollup of the headline metrics over a range — a small
  // GROUP BY so the cross-amoeba comparison scales without shipping every row.
  async amoebaDailyRollup(
    filters: { date_from?: string; date_to?: string },
    scope: OpsDataScope = {}
  ) {
    const { from, to } = this.dateRange(filters);
    const params: unknown[] = [from, to];
    const clauses = [`d.record_date BETWEEN $1 AND $2`];
    this.addScope(clauses, params, scope);
    // Attribute each dated record to the operator's amoeba, falling back to the
    // amoeba they were in when deactivated. A departed rider's records are dated, so
    // they only appear for the days he actually worked (the window does the rest);
    // without the fallback his revenue would drop into a null/"unassigned" bucket the
    // moment he left, silently stripping it from the team he earned it for.
    return this.db.many(
      `SELECT COALESCE(o.amoeba_id, o.last_amoeba_id) AS amoeba_id, d.record_date::text AS record_date,
        SUM(d.ride_revenue_ngn) AS ride_revenue_ngn,
        SUM(d.net_earnings_ngn) AS net_earnings_ngn,
        SUM(d.trips_completed) AS trips_completed,
        SUM(d.hours_online) AS hours_online
       FROM ops_platform_daily_records d
       JOIN ops_operators o ON o.operator_id = d.operator_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY COALESCE(o.amoeba_id, o.last_amoeba_id), d.record_date
       ORDER BY d.record_date ASC`,
      params
    );
  }

  async teamBoard(
    filters: { record_date?: string; date_from?: string; date_to?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    await this.syncOperatorSupervisors();
    const { from, to, days } = this.dateRange(filters);
    const params: unknown[] = [from, to];
    // Test/non-production operators never count toward the board or its denominators.
    const clauses = ["o.operator_status = 'active'", "o.is_test = false"];
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    this.addScope(clauses, params, scope);
    const rows = await this.db.many<any>(
      `SELECT o.operator_id, o.person_id, o.amoeba_id, o.site_id, o.operator_status,
        o.daily_revenue_target_ngn, o.accommodated, o.operator_class,
        v.plate AS vehicle_plate, v.vehicle_type,
        (EXISTS (SELECT 1 FROM ops_operator_platform_accounts m WHERE m.operator_id = o.operator_id)
         OR EXISTS (SELECT 1 FROM ops_delivery_courier_aliases c WHERE c.operator_id = o.operator_id)) AS mapped,
        COALESCE(d.trips_total, 0) AS trips_total,
        COALESCE(d.trips_completed, 0) AS trips_completed,
        COALESCE(d.ride_revenue_ngn, 0) AS ride_revenue_ngn,
        COALESCE(d.net_earnings_ngn, 0) AS net_earnings_ngn,
        COALESCE(d.hours_online, 0) AS hours_online,
        d.last_seen_at,
        COALESCE(d.current_status, 'not_seen_today') AS current_status,
        COALESCE(d.platforms, '[]') AS platforms,
        COALESCE(a.open_alerts, 0) AS open_alerts,
        COALESCE(ci.checked_in, FALSE) AS checked_in
       FROM ops_operators o
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       LEFT JOIN (
         SELECT records.operator_id,
          SUM(records.trips_total) AS trips_total,
          SUM(records.trips_completed) AS trips_completed,
          SUM(records.ride_revenue_ngn) AS ride_revenue_ngn,
          SUM(records.net_earnings_ngn) AS net_earnings_ngn,
          SUM(records.hours_online) AS hours_online,
          MAX(records.last_seen_at) AS last_seen_at,
          (ARRAY_AGG(records.current_status ORDER BY records.last_seen_at DESC NULLS LAST))[1] AS current_status,
          json_agg(jsonb_build_object(
            'platform_account_id', pa.platform_account_id,
            'platform', pa.platform,
            'display_name', pa.display_name,
            'vehicle_type', pa.vehicle_type,
            'account_subtype', pa.account_subtype,
            'data_quality', records.data_quality
          )) AS platforms
         FROM ops_platform_daily_records records
         JOIN ops_platform_accounts pa ON pa.platform_account_id = records.platform_account_id
         WHERE records.record_date BETWEEN $1 AND $2
         GROUP BY records.operator_id
       ) d ON d.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, COUNT(*) AS open_alerts
         FROM ops_alerts
         WHERE alert_date BETWEEN $1 AND $2 AND resolution_status IN ('open', 'escalated')
         GROUP BY operator_id
       ) a ON a.operator_id = o.operator_id
       LEFT JOIN (
         SELECT operator_id, TRUE AS checked_in
         FROM ops_operator_checkins
         WHERE status = 'approved' AND check_in_date = $2
       ) ci ON ci.operator_id = o.operator_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY COALESCE(a.open_alerts, 0) DESC, COALESCE(d.ride_revenue_ngn, 0) ASC`,
      params
    );
    const profiles = await this.listRevenuePaceProfiles();
    // Per-(operator, day) ramp resolver — the target is summed day by day so each day
    // carries its own ramp step (no end-of-range approximation) and days before the
    // operator went live contribute nothing.
    const rampFn = await this.onboarding.rampResolver();
    const dates = this.rangeDays(from, days);
    // Attributed delivery earnings (allocated ₦/parcel) per operator over the
    // same range, so the board's Net earnings embodies ALL of the day's work —
    // ride-hailing AND delivery (Speedaf, Jumia, …) — in one figure, not a
    // separate column per platform. Keyed off the same allocated-price model as
    // pacing and analytics, so the three surfaces agree.
    const deliveryTotals = await this.deliveries.operatorDeliveryTotals(from, to);
    const deliveryByOperator = new Map(
      (deliveryTotals as any[]).map((d) => [d.operator_id, d])
    );
    return rows.map((row) => {
      // Rate is ALWAYS resolvable: a registered vehicle's type, else the operator's
      // class (rider ⇒ bike, driver ⇒ car). HR does not assign an operator without a
      // vehicle, so a missing registration never collapses the target to ₦0 any more.
      const classType = row.operator_class === "driver" ? "car" : "motorbike";
      const vehicleType = row.vehicle_type || classType;
      const rateBasis = row.vehicle_type ? "vehicle" : "class";
      const profile: any = profiles.find((item: any) =>
        item.vehicle_type === vehicleType
        && (this.dateOnly(item.effective_from) ?? "0000-00-00") <= to
        && (!item.effective_to || (this.dateOnly(item.effective_to) ?? "9999-99-99") >= to)
      );
      // Steady-state target = a per-operator override if set, else the pace profile
      // default for the vehicle type and housing status.
      const override = Number(row.daily_revenue_target_ngn || 0);
      const accommodatedDefault = profile?.daily_target_accommodated_ngn;
      const defaultTarget = (row.accommodated && accommodatedDefault != null)
        ? Number(accommodatedDefault)
        : Number(profile?.daily_target_ngn || 0);
      const baseTarget = override > 0 ? override : defaultTarget;
      // Mapping is the ONLY gate. An unmapped operator is held off the revenue path
      // (no target, so no false shortfall) and flagged. Mapping is evaluated as of
      // now, so completing a mapping retrospectively restores the target for the past
      // days the operator was live — in lockstep with the backfilled revenue.
      const onPath = !!row.mapped;
      const span = this.operatorRangeTarget(
        baseTarget, dates, (d) => rampFn.multiplierFor(row.operator_id, d), profile?.checkpoints ?? null, onPath);
      // Fold attributed delivery earnings into net. ride_net_earnings_ngn keeps
      // the ride-only value the pacing engine needs for its online/scheduled
      // split; net_earnings_ngn (the headline, and what pace judges) is the
      // combined take-home across ride-hailing and delivery.
      const rideNet = Number(row.net_earnings_ngn || 0);
      const del: any = deliveryByOperator.get(row.operator_id);
      const deliveryNet = del ? Math.round(Number(del.allocated || 0) * 100) / 100 : 0;
      const deliveryParcels = del ? Number(del.delivered || 0) : 0;
      const combinedNet = Math.round((rideNet + deliveryNet) * 100) / 100;
      return {
        ...row,
        mapped: onPath,
        on_revenue_path: onPath,
        pending_mapping: !onPath,
        rate_basis: rateBasis,
        accommodated: !!row.accommodated,
        accommodation_name: row.accommodated ? "Company housing" : null,
        vehicle_type: vehicleType,
        date_from: from,
        date_to: to,
        day_count: days,
        active_target_days: span.activeDays,
        daily_revenue_target_ngn: span.lastDaily,
        steady_state_target_ngn: baseTarget,
        onboarding_ramp: span.lastRampInfo,
        range_revenue_target_ngn: Math.round(span.fullTarget * 100) / 100,
        expected_revenue_pct: Math.round(span.expectedPct * 10) / 10,
        expected_revenue_ngn: Math.round(span.expected * 100) / 100,
        ride_net_earnings_ngn: Math.round(rideNet * 100) / 100,
        delivery_net_earnings_ngn: deliveryNet,
        delivery_parcels: deliveryParcels,
        net_earnings_ngn: combinedNet,
        // The daily target (25k/28k etc.) is NET earnings, so pace judges net
        // earnings — the combined ride + delivery take-home — against it.
        ...this.paceStatus(combinedNet, span.expected, span.fullTarget,
          Number(profile?.warning_tolerance_pct || 10), Number(profile?.critical_tolerance_pct || 20))
      };
    });
  }

  async listAlerts(
    filters: { resolution_status?: string; operator_id?: string; date_from?: string; date_to?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const { date_from, date_to, ...exactFilters } = filters;
    if (date_from || date_to) {
      const { from, to } = this.dateRange({ date_from, date_to });
      params.push(from, to);
      clauses.push(`a.alert_date BETWEEN $${params.length - 1} AND $${params.length}`);
    }
    for (const [key, value] of Object.entries(exactFilters)) {
      if (!value) continue;
      params.push(value);
      clauses.push(`a.${key} = $${params.length}`);
    }
    this.addScope(clauses, params, scope);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT a.*, o.person_id, o.amoeba_id, o.site_id, pa.platform, pa.display_name AS platform_display_name
       FROM ops_alerts a
       JOIN ops_operators o ON o.operator_id = a.operator_id
       LEFT JOIN ops_platform_accounts pa ON pa.platform_account_id = a.platform_account_id
       ${where}
       ORDER BY a.fired_at DESC`,
      params
    );
  }

  async ensureAlert(body: RecordBody) {
    const existing = await this.db.one<any>(
      `SELECT alert_id FROM ops_alerts
       WHERE operator_id=$1 AND alert_type=$2 AND alert_date=$3
         AND COALESCE(episode_key, '')=COALESCE($4, '') AND tier=$5`,
      [body.operator_id, body.alert_type, body.alert_date, body.episode_key || null, Number(body.tier || 0)]
    );
    if (existing) return null;
    const alert = {
      alert_id: this.id("alert"),
      operator_id: String(body.operator_id),
      platform_account_id: body.platform_account_id || null,
      alert_type: String(body.alert_type),
      alert_date: this.date(body.alert_date),
      tier: Number(body.tier || 0),
      episode_key: body.episode_key || null,
      fired_at: this.now(),
      resolution_status: "open",
      metadata: body.metadata || {}
    };
    await this.db.exec(
      `INSERT INTO ops_alerts
       (alert_id, operator_id, platform_account_id, alert_type, alert_date, tier,
        episode_key, fired_at, resolution_status, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      Object.values(alert)
    );
    const operator = await this.db.one<any>(
      "SELECT person_id, supervisor_person_id FROM ops_operators WHERE operator_id=$1",
      [alert.operator_id]
    );
    const recipientPersonId = operator?.supervisor_person_id || operator?.person_id;
    if (recipientPersonId) {
      const timestamp = this.now();
      await this.db.exec(
        `INSERT INTO ops_notification_deliveries
         (notification_delivery_id, alert_id, recipient_person_id, channel, payload,
          status, attempt, created_at, updated_at)
         VALUES ($1,$2,$3,'in_app',$4,'pending',0,$5,$5)
         ON CONFLICT (alert_id, recipient_person_id, channel) DO NOTHING`,
        [
          this.id("notification"),
          alert.alert_id,
          recipientPersonId,
          {
            event_type: "ops.alert.created",
            alert_id: alert.alert_id,
            operator_id: alert.operator_id,
            alert_type: alert.alert_type,
            tier: alert.tier,
            alert_date: alert.alert_date,
            metadata: alert.metadata
          },
          timestamp
        ]
      );
    }
    await this.audit("alert.created", "alert", alert.alert_id, null, alert);
    return alert;
  }

  async listNotificationDeliveries() {
    return this.db.many(
      `SELECT * FROM ops_notification_deliveries
       ORDER BY created_at DESC LIMIT 200`
    );
  }

  async getAlert(alertId: string) {
    const alert = await this.db.one<any>("SELECT * FROM ops_alerts WHERE alert_id = $1", [alertId]);
    if (!alert) throw new NotFoundException("Alert not found.");
    return alert;
  }

  async acknowledgeAlert(alertId: string, body: RecordBody, actorPersonId: string) {
    const current = await this.getAlert(alertId);
    if (!["open", "snoozed", "escalated"].includes(current.resolution_status)) {
      throw new ConflictException("Only an open, snoozed, or escalated alert can be acknowledged.");
    }
    const timestamp = this.now();
    await this.db.exec(
      `UPDATE ops_alerts SET resolution_status = 'acknowledged',
       acknowledged_at = $2, acknowledged_by_person_id = $3,
       resolution_notes = COALESCE($4, resolution_notes)
       WHERE alert_id = $1`,
      [alertId, timestamp, actorPersonId, body.note || null]
    );
    const updated = await this.getAlert(alertId);
    await this.audit("alert.acknowledged", "alert", alertId, current, updated, actorPersonId);
    return updated;
  }

  async resolveAlert(alertId: string, body: RecordBody, actorPersonId: string) {
    if (!body.resolution_notes) throw new BadRequestException("resolution_notes is required.");
    const current = await this.getAlert(alertId);
    const timestamp = this.now();
    await this.db.exec(
      `UPDATE ops_alerts SET resolution_status = 'resolved',
       resolved_at = $2, resolved_by_person_id = $3, resolution_notes = $4
       WHERE alert_id = $1`,
      [alertId, timestamp, actorPersonId, body.resolution_notes]
    );
    const updated = await this.getAlert(alertId);
    await this.audit("alert.resolved", "alert", alertId, current, updated, actorPersonId);
    return updated;
  }

  async listDailyReports(
    filters: { record_date?: string; date_from?: string; date_to?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.date_from || filters.date_to) {
      const { from, to } = this.dateRange(filters);
      params.push(from, to);
      clauses.push(`r.record_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.record_date) {
      params.push(this.date(filters.record_date));
      clauses.push(`r.record_date = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`r.amoeba_id = $${params.length}`);
    }
    if (!scope.unrestricted) {
      const visible: string[] = [];
      if (scope.amoeba_ids?.length) {
        const placeholders = scope.amoeba_ids.map((id) => {
          params.push(id);
          return `$${params.length}`;
        });
        visible.push(`r.amoeba_id IN (${placeholders.join(", ")})`);
      }
      const operatorScope: OpsDataScope = {
        person_id: scope.person_id,
        supervisor_person_id: scope.supervisor_person_id,
        site_ids: scope.site_ids,
        supervisor_person_ids: scope.supervisor_person_ids
      };
      const operatorClauses: string[] = [];
      this.addScope(operatorClauses, params, operatorScope, "o");
      if (operatorClauses.length) {
        visible.push(`EXISTS (
          SELECT 1 FROM ops_operators o
          WHERE o.amoeba_id = r.amoeba_id AND ${operatorClauses.join(" AND ")}
        )`);
      }
      clauses.push(visible.length ? `(r.amoeba_id IS NOT NULL AND (${visible.join(" OR ")}))` : "FALSE");
    }
    return this.db.many(
      `SELECT report_id, record_date, amoeba_id, revision, status, summary,
        generated_by_person_id, generated_at
       FROM ops_daily_report_snapshots r
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY record_date DESC, revision DESC`,
      params
    );
  }

  async getDailyReport(reportId: string, scope: OpsDataScope = {}) {
    const report = await this.db.one<any>("SELECT * FROM ops_daily_report_snapshots WHERE report_id = $1", [reportId]);
    if (!report) throw new NotFoundException("Daily report not found.");
    if (Object.keys(scope).length) {
      const visible = await this.listDailyReports({}, scope);
      if (!visible.some((item: any) => item.report_id === reportId)) throw new NotFoundException("Daily report not found.");
    }
    return report;
  }

  async deleteDailyReport(reportId: string, actorPersonId: string) {
    const report = await this.db.one<any>("SELECT * FROM ops_daily_report_snapshots WHERE report_id = $1", [reportId]);
    if (!report) throw new NotFoundException("Daily report not found.");
    await this.db.exec("DELETE FROM ops_daily_report_snapshots WHERE report_id = $1", [reportId]);
    await this.audit("daily_report.deleted", "daily_report", reportId, report, null, actorPersonId);
    return { report_id: reportId, deleted: true };
  }

  async generateDailyReport(body: RecordBody, actorPersonId: string) {
    const recordDate = this.date(body.record_date || this.lagosDate());
    const amoebaId = body.amoeba_id ? String(body.amoeba_id) : null;
    const rawRows = await this.listDailyPerformance({ record_date: recordDate, amoeba_id: amoebaId || undefined });
    const board = await this.teamBoard({ record_date: recordDate, amoeba_id: amoebaId || undefined });
    // Stamp each report row with accommodation status so the spooled report
    // shows whether a rider is housed (the ₦30k target assumes accommodation).
    const housing = new Map((board as any[]).map((b) => [b.operator_id, { accommodated: !!b.accommodated, accommodation_name: b.accommodation_name || null }]));
    const rows = (rawRows as any[]).map((row) => ({
      ...row,
      accommodated: housing.get(row.operator_id)?.accommodated ?? false,
      accommodation_name: housing.get(row.operator_id)?.accommodation_name ?? null
    }));
    const alerts = await this.listAlerts({});
    const relevantAlerts = alerts.filter((alert: any) =>
      String(alert.alert_date).slice(0, 10) === recordDate && (!amoebaId || alert.amoeba_id === amoebaId)
    );
    // Track BOTH gross ride price (GMV / business volume) and net earnings
    // (take-home after the platform's commission). Everything operators and
    // supervisors are measured on is NET, so the snapshot leads with net and
    // keeps gross as an explicitly-named GMV figure for business-volume views.
    const revenue = (rows as any[]).reduce<{
      grossTotal: number; grossCar: number; grossMotorbike: number;
      netTotal: number; netCar: number; netMotorbike: number;
    }>((totals, row) => {
      const type = row.platform_vehicle_type || row.vehicle_type || "unknown";
      const gross = Number(row.ride_revenue_ngn || 0);
      const net = Number(row.net_earnings_ngn || 0);
      totals.grossTotal += gross;
      totals.netTotal += net;
      if (type === "car") { totals.grossCar += gross; totals.netCar += net; }
      if (type === "motorbike") { totals.grossMotorbike += gross; totals.netMotorbike += net; }
      return totals;
    }, { grossTotal: 0, grossCar: 0, grossMotorbike: 0, netTotal: 0, netCar: 0, netMotorbike: 0 });
    const money2 = (value: number) => Math.round(value * 100) / 100;
    const summary = {
      active_operators: board.length,
      live_operators: board.filter((item: any) => !["offline", "not_seen_today"].includes(item.current_status)).length,
      trips_total: rows.reduce((sum: number, row: any) => sum + Number(row.trips_total || 0), 0),
      hours_online: Math.round(rows.reduce((sum: number, row: any) => sum + Number(row.hours_online || 0), 0) * 100) / 100,
      // Net earnings (take-home) — what the console labels "Net Earnings".
      net_earnings_total_ngn: money2(revenue.netTotal),
      car_net_earnings_ngn: money2(revenue.netCar),
      motorbike_net_earnings_ngn: money2(revenue.netMotorbike),
      // Gross ride price (GMV) — business volume, before platform commission.
      gross_revenue_total_ngn: money2(revenue.grossTotal),
      car_gross_revenue_ngn: money2(revenue.grossCar),
      motorbike_gross_revenue_ngn: money2(revenue.grossMotorbike),
      // Back-compat aliases for older snapshots/consumers (these were gross).
      revenue_total_ngn: money2(revenue.grossTotal),
      car_revenue_ngn: money2(revenue.grossCar),
      motorbike_revenue_ngn: money2(revenue.grossMotorbike),
      open_alerts: relevantAlerts.filter((alert: any) => alert.resolution_status !== "resolved").length,
      source_rows: rows.length
    };
    const previous = await this.db.one<any>(
      `SELECT COALESCE(MAX(revision), 0) AS revision
       FROM ops_daily_report_snapshots
       WHERE record_date = $1 AND amoeba_id IS NOT DISTINCT FROM $2`,
      [recordDate, amoebaId]
    );
    const report = {
      report_id: this.id("report"),
      record_date: recordDate,
      amoeba_id: amoebaId,
      revision: Number(previous?.revision || 0) + 1,
      status: "generated",
      summary,
      rows,
      generated_by_person_id: actorPersonId,
      generated_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_daily_report_snapshots
       (report_id, record_date, amoeba_id, revision, status, summary, rows,
        generated_by_person_id, generated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      Object.values(report)
    );
    await this.audit("daily_report.generated", "daily_report", report.report_id, null, {
      ...report,
      rows: { count: rows.length }
    }, actorPersonId);
    return report;
  }

  async scheduledJobHealth() {
    const jobs = await this.db.many<any>(
      `SELECT j.*,
        success.completed_at AS last_success_at,
        failure.completed_at AS last_failure_at,
        latest.status AS latest_status,
        latest.attempt AS latest_attempt,
        latest.next_retry_at,
        latest.error_summary,
        latest.created_at AS latest_created_at
       FROM ops_scheduled_jobs j
       LEFT JOIN LATERAL (
         SELECT completed_at FROM ops_scheduled_job_runs r
         WHERE r.job_name=j.job_name AND r.status='completed'
         ORDER BY completed_at DESC NULLS LAST LIMIT 1
       ) success ON TRUE
       LEFT JOIN LATERAL (
         SELECT completed_at FROM ops_scheduled_job_runs r
         WHERE r.job_name=j.job_name AND r.status='failed'
         ORDER BY completed_at DESC NULLS LAST LIMIT 1
       ) failure ON TRUE
       LEFT JOIN LATERAL (
         SELECT status, attempt, next_retry_at, error_summary, created_at
         FROM ops_scheduled_job_runs r WHERE r.job_name=j.job_name
         ORDER BY created_at DESC LIMIT 1
       ) latest ON TRUE
       WHERE j.is_active=TRUE
       ORDER BY j.job_name ASC`
    );
    const now = Date.now();
    return jobs.map((job) => {
      const lastSuccess = job.last_success_at ? new Date(job.last_success_at).getTime() : null;
      const lagMinutes = lastSuccess === null ? null : Math.max(0, Math.round((now - lastSuccess) / 60000));
      let freshness_status = job.source_finality === "pending_source" ? "pending_source" : "stale";
      if (job.latest_status === "failed") freshness_status = "failed";
      else if (lastSuccess !== null && lagMinutes! <= Number(job.freshness_sla_minutes)) {
        freshness_status = job.source_finality;
      }
      return {
        ...job,
        freshness_status,
        current_lag_minutes: lagMinutes,
        next_expected_at: lastSuccess === null
          ? null
          : new Date(lastSuccess + Number(job.freshness_sla_minutes) * 60000).toISOString()
      };
    });
  }

  async listScheduledJobRuns(jobName?: string) {
    return this.db.many(
      `SELECT * FROM ops_scheduled_job_runs
       ${jobName ? "WHERE job_name=$1" : ""}
       ORDER BY created_at DESC LIMIT 200`,
      jobName ? [jobName] : []
    );
  }

  async enqueueScheduledJob(jobName: string, body: RecordBody, actorPersonId: string) {
    const job = await this.db.one<any>("SELECT * FROM ops_scheduled_jobs WHERE job_name=$1 AND is_active=TRUE", [jobName]);
    if (!job) throw new NotFoundException("Scheduled job is not registered.");
    const schedulerTriggerId = String(body.scheduler_trigger_id || `manual_${actorPersonId}_${Date.now()}`);
    const existing = await this.db.one<any>(
      `SELECT * FROM ops_scheduled_job_runs
       WHERE job_name=$1 AND scheduler_trigger_id=$2
       ORDER BY created_at DESC LIMIT 1`,
      [jobName, schedulerTriggerId]
    );
    if (existing) return existing;
    const timestamp = this.now();
    const windowStart = body.requested_window_start || null;
    const windowEnd = body.requested_window_end || null;
    const run = {
      scheduled_job_run_id: this.id("jobrun"),
      job_name: jobName,
      requested_window_start: windowStart,
      requested_window_end: windowEnd,
      scheduler_trigger_id: schedulerTriggerId,
      queue_job_id: this.id("queue"),
      status: "queued",
      attempt: 1,
      records_received: 0,
      records_upserted: 0,
      records_rejected: 0,
      requested_by_person_id: actorPersonId,
      started_at: null,
      completed_at: null,
      error_summary: null,
      next_retry_at: null,
      created_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_scheduled_job_runs
       (scheduled_job_run_id, job_name, requested_window_start, requested_window_end,
        scheduler_trigger_id, queue_job_id, status, attempt, records_received,
        records_upserted, records_rejected, requested_by_person_id, started_at,
        completed_at, error_summary, next_retry_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      Object.values(run)
    );
    await this.audit("scheduled_job.enqueued", "scheduled_job_run", run.scheduled_job_run_id, null, run, actorPersonId);
    return run;
  }

  async completeScheduledJobRun(runId: string, body: RecordBody, actorPersonId: string) {
    const current = await this.db.one<any>(
      `SELECT r.*, j.max_attempts, j.backoff_seconds
       FROM ops_scheduled_job_runs r
       JOIN ops_scheduled_jobs j ON j.job_name=r.job_name
       WHERE r.scheduled_job_run_id=$1`,
      [runId]
    );
    if (!current) throw new NotFoundException("Scheduled job run not found.");
    const requestedStatus = String(body.status || "");
    if (!["completed", "failed"].includes(requestedStatus)) throw new BadRequestException("status must be completed or failed.");
    const completedAt = this.now();
    const shouldRetry = requestedStatus === "failed" && Number(current.attempt) < Number(current.max_attempts);
    const status = shouldRetry ? "retrying" : requestedStatus;
    const nextRetryAt = shouldRetry
      ? new Date(Date.now() + Number(body.backoff_seconds || current.backoff_seconds) * 1000).toISOString()
      : null;
    await this.db.exec(
      `UPDATE ops_scheduled_job_runs SET status=$2, started_at=COALESCE(started_at,$3),
       completed_at=$3, records_received=$4, records_upserted=$5, records_rejected=$6,
       error_summary=$7, next_retry_at=$8, attempt=$9 WHERE scheduled_job_run_id=$1`,
      [
        runId, status, completedAt, Number(body.records_received || 0),
        Number(body.records_upserted || 0), Number(body.records_rejected || 0),
        body.error_summary || null, nextRetryAt,
        shouldRetry ? Number(current.attempt) + 1 : Number(current.attempt)
      ]
    );
    const updated = await this.db.one<any>("SELECT * FROM ops_scheduled_job_runs WHERE scheduled_job_run_id=$1", [runId]);
    await this.audit(`scheduled_job.${status}`, "scheduled_job_run", runId, current, updated, actorPersonId);
    return updated;
  }

  async serviceHealth() {
    const jobs = await this.scheduledJobHealth();
    const queueDepths = await this.db.many<any>(
      `SELECT j.queue_name, COUNT(r.*)::int AS depth
       FROM ops_scheduled_jobs j
       LEFT JOIN ops_scheduled_job_runs r ON r.job_name=j.job_name AND r.status IN ('queued','running','retrying')
       GROUP BY j.queue_name ORDER BY j.queue_name`
    );
    const lastIngest = await this.db.one<any>(
      "SELECT MAX(completed_at) AS completed_at FROM ops_ingestion_runs WHERE status IN ('completed','completed_with_errors')"
    );
    const failing = jobs.filter((job) => ["failed", "stale"].includes(job.freshness_status)).length;
    return {
      status: failing ? "degraded" : "ok",
      service: "ops-api",
      database: "ok",
      queue_backend: process.env.REDIS_URL ? "configured" : "development_database_queue",
      queue_depths: Object.fromEntries(queueDepths.map((item) => [item.queue_name, Number(item.depth)])),
      last_ingest_at: lastIngest?.completed_at || null,
      scheduled_jobs: {
        total: jobs.length,
        healthy: jobs.length - failing,
        attention_required: failing
      }
    };
  }

  async listAudit() {
    return this.db.many("SELECT * FROM ops_audit_entries ORDER BY occurred_at DESC LIMIT 200");
  }
}
