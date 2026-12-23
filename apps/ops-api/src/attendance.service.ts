import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OpsDataScope } from "./auth.service.js";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";

type RecordBody = Record<string, unknown>;

const EARTH_RADIUS_M = 6_371_000;

// Fixed excuse reason codes for a late check-in (mirrors the deviation-reason
// pattern used elsewhere). Not HR-configurable in v0.1.
const EXCUSE_REASON_CODES = [
  "illness",
  "vehicle_breakdown",
  "sanctioned_errand",
  "approved_leave",
  "gps_network_failure",
  "other"
] as const;

function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

type ApprovedSite = { site_id: string; amoeba_ids: string[]; name: string; gps_lat: number | null; gps_lng: number | null; alert_radius_m: number };

// Operator daily check-in with GPS geofencing + mandatory supervisor approval
// (resumption discipline, Tunji's attendance register). Approved locations are
// the amoeba's Sites (owned by identity/foundation); we read them there rather
// than duplicate them. Approval is required even when GPS passes because an
// office-resident operator would pass the geofence from their bed.
@Injectable()
export class AttendanceService {
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";
  private siteCache: { at: number; sites: ApprovedSite[] } | null = null;

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService
  ) {}

  private id(prefix: string) {
    return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  }

  private now() {
    return new Date().toISOString();
  }

  private date(value: unknown, field = "check_in_date") {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BadRequestException(`${field} must be a valid YYYY-MM-DD date.`);
    return text;
  }

  // Approved locations come from the amoeba service; cached 60s and tolerant of
  // an outage (geofence then reports "unknown" and approval still gates).
  private async approvedSites(): Promise<ApprovedSite[]> {
    if (this.siteCache && Date.now() - this.siteCache.at < 60_000) return this.siteCache.sites;
    try {
      const response = await fetch(`${this.foundationBase}/amoeba/v1/sites`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` },
        signal: AbortSignal.timeout(3000)
      });
      if (!response.ok) throw new Error(`sites ${response.status}`);
      const payload: any = await response.json();
      const sites: ApprovedSite[] = (payload.data || payload || []).map((site: any) => ({
        site_id: site.site_id,
        // A site's amoebas are the ones based at it (M:N). Fall back to the legacy
        // single amoeba_id only if the join wasn't attached.
        amoeba_ids: (site.amoeba_ids && site.amoeba_ids.length)
          ? site.amoeba_ids
          : [site.amoeba_id].filter(Boolean),
        name: site.name,
        gps_lat: site.gps_lat ?? null,
        gps_lng: site.gps_lng ?? null,
        alert_radius_m: Number(site.alert_radius_m ?? 1000)
      }));
      this.siteCache = { at: Date.now(), sites };
      return sites;
    } catch {
      return this.siteCache?.sites || [];
    }
  }

  private geofence(amoebaId: string, lat: number | null, lng: number | null, sites: ApprovedSite[]) {
    if (lat === null || lng === null) return { matched_site_id: null, matched_site_name: null, distance_m: null, geofence_ok: null };
    let best: { site: ApprovedSite; distance: number } | null = null;
    for (const site of sites) {
      // Match the operator against every site its amoeba is based at (M:N), not a
      // single owning amoeba — so a moved or site-sharing amoeba geofences right.
      if (!site.amoeba_ids.includes(amoebaId) || site.gps_lat === null || site.gps_lng === null) continue;
      const distance = haversineMetres(lat, lng, site.gps_lat, site.gps_lng);
      if (!best || distance < best.distance) best = { site, distance };
    }
    if (!best) return { matched_site_id: null, matched_site_name: null, distance_m: null, geofence_ok: null };
    return {
      matched_site_id: best.site.site_id,
      matched_site_name: best.site.name,
      distance_m: Math.round(best.distance * 10) / 10,
      geofence_ok: best.distance <= best.site.alert_radius_m
    };
  }

  private async operatorForPerson(personId: string) {
    return this.db.one<any>(
      "SELECT * FROM ops_operators WHERE person_id=$1 AND operator_status='active'",
      [personId]
    );
  }

  async requestCheckin(body: RecordBody, actorPersonId: string, isSupervisor: boolean) {
    // Self check-in resolves the operator from the token; a supervisor may file
    // one for a named operator (source supervisor_manual).
    let operator: any;
    let source = "operator_self";
    if (body.operator_id) {
      if (!isSupervisor) throw new ForbiddenException("Only a supervisor may check in on behalf of an operator.");
      operator = await this.db.one<any>("SELECT * FROM ops_operators WHERE operator_id=$1", [String(body.operator_id)]);
      source = "supervisor_manual";
    } else {
      operator = await this.operatorForPerson(actorPersonId);
    }
    if (!operator) throw new NotFoundException("No active operator record is linked to this request.");
    // An operator can be onboarded unassigned (null amoeba_id). A check-in is
    // amoeba-scoped — it has no supervisor to approve it and nothing to scope its
    // attendance against — so block it with a clear message instead of letting the
    // null hit the NOT NULL amoeba_id column and surface as a 500.
    if (!operator.amoeba_id) {
      throw new BadRequestException(
        source === "supervisor_manual"
          ? "This operator is not assigned to an amoeba yet — assign them to a team before checking in."
          : "You are not assigned to a team yet. Your supervisor must assign you to an amoeba before you can check in."
      );
    }

    const checkInDate = this.date(body.check_in_date || this.ops.lagosDate());
    const lat = body.gps_lat === undefined || body.gps_lat === null ? null : Number(body.gps_lat);
    const lng = body.gps_lng === undefined || body.gps_lng === null ? null : Number(body.gps_lng);
    if ((lat === null) !== (lng === null)) throw new BadRequestException("Provide both gps_lat and gps_lng, or neither.");
    if (lat !== null && (Math.abs(lat) > 90 || Math.abs(lng as number) > 180)) throw new BadRequestException("gps_lat/gps_lng are out of range.");

    const fence = this.geofence(operator.amoeba_id, lat, lng, await this.approvedSites());
    const timestamp = this.now();
    // On-time stamp against the cutoff in force for this date. Computed once and
    // frozen; a later policy change never rewrites it. No policy in force (date
    // before any cutoff) → on_time NULL, excluded from on-time %.
    const policy = await this.cutoffPolicyFor(checkInDate);
    const checkinMinute = this.ops.lagosClock(new Date(timestamp)).minutes;
    const cutoffMinute = policy ? policy.cutoff_minute : null;
    const onTime = cutoffMinute === null ? null : checkinMinute <= cutoffMinute;
    const latenessMinutes = cutoffMinute === null ? null : Math.max(0, checkinMinute - cutoffMinute);
    const record = {
      checkin_id: this.id("checkin"),
      operator_id: operator.operator_id,
      person_id: operator.person_id,
      amoeba_id: operator.amoeba_id,
      check_in_date: checkInDate,
      requested_at: timestamp,
      gps_lat: lat,
      gps_lng: lng,
      matched_site_id: fence.matched_site_id,
      matched_site_name: fence.matched_site_name,
      distance_m: fence.distance_m,
      geofence_ok: fence.geofence_ok,
      status: "pending",
      decided_by_person_id: null,
      decided_at: null,
      decision_note: null,
      source,
      on_time: onTime,
      cutoff_minute_applied: cutoffMinute,
      lateness_minutes: latenessMinutes,
      created_at: timestamp,
      updated_at: timestamp
    };
    // Re-requesting replaces the day's row and resets it to a fresh pending
    // request when it is still pending OR was rejected — a rejected operator
    // must be able to fix their location and check in again, and that new
    // request has to reach the supervisor. An APPROVED row is preserved so a
    // stray retap can't silently undo an approval.
    await this.db.exec(
      `INSERT INTO ops_operator_checkins
        (checkin_id, operator_id, person_id, amoeba_id, check_in_date, requested_at, gps_lat, gps_lng,
         matched_site_id, matched_site_name, distance_m, geofence_ok, status, decided_by_person_id,
         decided_at, decision_note, source, on_time, cutoff_minute_applied, lateness_minutes,
         created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       ON CONFLICT (operator_id, check_in_date) DO UPDATE SET
         requested_at = EXCLUDED.requested_at,
         gps_lat = EXCLUDED.gps_lat, gps_lng = EXCLUDED.gps_lng,
         matched_site_id = EXCLUDED.matched_site_id, matched_site_name = EXCLUDED.matched_site_name,
         distance_m = EXCLUDED.distance_m, geofence_ok = EXCLUDED.geofence_ok,
         source = EXCLUDED.source, updated_at = EXCLUDED.updated_at,
         status = EXCLUDED.status, decided_by_person_id = EXCLUDED.decided_by_person_id,
         decided_at = EXCLUDED.decided_at, decision_note = EXCLUDED.decision_note,
         on_time = EXCLUDED.on_time, cutoff_minute_applied = EXCLUDED.cutoff_minute_applied,
         lateness_minutes = EXCLUDED.lateness_minutes
       WHERE ops_operator_checkins.status IN ('pending', 'rejected')`,
      Object.values(record)
    );
    const saved = await this.db.one<any>(
      "SELECT * FROM ops_operator_checkins WHERE operator_id=$1 AND check_in_date=$2",
      [operator.operator_id, checkInDate]
    );
    await this.ops.audit("operator_checkin.requested", "operator_checkin", saved.checkin_id, null, saved, actorPersonId);
    return saved;
  }

  async listCheckins(filters: { check_in_date?: string; date_from?: string; date_to?: string; status?: string }, scope: OpsDataScope = {}) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    // A date range (attendance register over a period) takes precedence; a single
    // check_in_date still works for the day view.
    if (filters.date_from || filters.date_to) {
      const from = this.date(filters.date_from || filters.date_to!);
      const to = this.date(filters.date_to || filters.date_from!);
      params.push(from, to);
      clauses.push(`ck.check_in_date BETWEEN $${params.length - 1} AND $${params.length}`);
    } else if (filters.check_in_date) {
      params.push(this.date(filters.check_in_date));
      clauses.push(`ck.check_in_date = $${params.length}`);
    }
    if (filters.status) { params.push(String(filters.status)); clauses.push(`ck.status = $${params.length}`); }
    if (!scope.unrestricted) {
      if (scope.person_id) {
        params.push(scope.person_id);
        clauses.push(`ck.person_id = $${params.length}`);
      } else if (scope.supervisor_person_id) {
        params.push(scope.supervisor_person_id);
        clauses.push(`o.supervisor_person_id = $${params.length}`);
      } else if (scope.amoeba_ids?.length) {
        const placeholders = scope.amoeba_ids.map((amoebaId) => { params.push(amoebaId); return `$${params.length}`; });
        clauses.push(`ck.amoeba_id IN (${placeholders.join(", ")})`);
      } else {
        clauses.push("FALSE");
      }
    }
    return this.db.many(
      `SELECT ck.*, o.operator_type, o.operator_class, o.site_id
       FROM ops_operator_checkins ck
       JOIN ops_operators o ON o.operator_id = ck.operator_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY ck.check_in_date DESC, ck.requested_at DESC`,
      params
    );
  }

  async decideCheckin(checkinId: string, body: RecordBody, actorPersonId: string) {
    const checkin = await this.db.one<any>("SELECT * FROM ops_operator_checkins WHERE checkin_id=$1", [checkinId]);
    if (!checkin) throw new NotFoundException("Check-in not found.");
    const decision = String(body.decision || "");
    if (!["approve", "reject"].includes(decision)) throw new BadRequestException("decision must be approve or reject.");
    const status = decision === "approve" ? "approved" : "rejected";
    const timestamp = this.now();

    // Excuse: only meaningful when APPROVING a check-in that was stamped late
    // (on_time = false). An excuse restores it to on-time-for-pay and requires a
    // reason code + note so the decision is accountable and the excuse rate is
    // auditable. Rejecting, or approving an already-on-time check-in, clears any
    // excuse. A null excuse on approve leaves a late check-in late.
    const wantsExcuse = decision === "approve" && body.excuse !== undefined && body.excuse !== null;
    let lateExcused = false;
    let reasonCode: string | null = null;
    let excuseNote: string | null = null;
    if (wantsExcuse) {
      if (checkin.on_time !== false) {
        throw new BadRequestException("An excuse applies only to a late check-in.");
      }
      const excuse = body.excuse as Record<string, unknown>;
      reasonCode = String(excuse.reason_code || "");
      if (!(EXCUSE_REASON_CODES as readonly string[]).includes(reasonCode)) {
        throw new BadRequestException(`excuse.reason_code must be one of: ${EXCUSE_REASON_CODES.join(", ")}.`);
      }
      excuseNote = excuse.note ? String(excuse.note) : null;
      if (!excuseNote) throw new BadRequestException("excuse.note is required when excusing a late check-in.");
      lateExcused = true;
    }

    await this.db.exec(
      `UPDATE ops_operator_checkins SET
         status=$2, decided_by_person_id=$3, decided_at=$4, decision_note=$5, updated_at=$4,
         late_excused=$6, excuse_reason_code=$7, excuse_note=$8,
         excused_by_person_id=$9, excused_at=$10
       WHERE checkin_id=$1`,
      [
        checkinId, status, actorPersonId, timestamp,
        body.decision_note ? String(body.decision_note) : null,
        lateExcused, reasonCode, excuseNote,
        lateExcused ? actorPersonId : null, lateExcused ? timestamp : null
      ]
    );
    await this.ops.audit(
      `operator_checkin.${status}`,
      "operator_checkin",
      checkinId,
      checkin,
      { status, decided_by_person_id: actorPersonId, late_excused: lateExcused, excuse_reason_code: reasonCode },
      actorPersonId
    );
    return {
      ...checkin,
      status,
      decided_by_person_id: actorPersonId,
      decided_at: timestamp,
      late_excused: lateExcused,
      excuse_reason_code: reasonCode,
      excuse_note: excuseNote,
      excused_by_person_id: lateExcused ? actorPersonId : null,
      excused_at: lateExcused ? timestamp : null
    };
  }

  // ---- Attendance policy (HR-owned, effective-dated) ----

  // The policy in force for a date: the latest row whose effective_from is on or
  // before it. Null if the date predates every policy row.
  async cutoffPolicyFor(date: string): Promise<{ cutoff_minute: number; excuse_rate_soft_cap: number } | null> {
    const row = await this.db.one<any>(
      `SELECT cutoff_minute, excuse_rate_soft_cap FROM ops_attendance_policy
       WHERE effective_from <= $1 ORDER BY effective_from DESC LIMIT 1`,
      [date]
    );
    if (!row) return null;
    return { cutoff_minute: Number(row.cutoff_minute), excuse_rate_soft_cap: Number(row.excuse_rate_soft_cap) };
  }

  async listAttendancePolicy() {
    const rows = await this.db.many<any>(
      "SELECT * FROM ops_attendance_policy ORDER BY effective_from DESC"
    );
    const current = rows.length ? rows[0] : null;
    return { current, history: rows, reason_codes: EXCUSE_REASON_CODES };
  }

  async setAttendancePolicy(body: RecordBody, actorPersonId: string) {
    const cutoffMinute = Number(body.cutoff_minute);
    if (!Number.isInteger(cutoffMinute) || cutoffMinute < 0 || cutoffMinute > 24 * 60 - 1) {
      throw new BadRequestException("cutoff_minute must be an integer 0..1439 (minutes since Lagos midnight).");
    }
    const softCap = Number(body.excuse_rate_soft_cap);
    if (!(softCap >= 0 && softCap <= 1)) {
      throw new BadRequestException("excuse_rate_soft_cap must be a ratio between 0 and 1.");
    }
    const effectiveFrom = this.date(body.effective_from || this.ops.lagosDate(), "effective_from");
    const timestamp = this.now();
    await this.db.exec(
      `INSERT INTO ops_attendance_policy (policy_id, cutoff_minute, excuse_rate_soft_cap, effective_from, set_by_person_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (effective_from) DO UPDATE SET
         cutoff_minute = EXCLUDED.cutoff_minute,
         excuse_rate_soft_cap = EXCLUDED.excuse_rate_soft_cap,
         set_by_person_id = EXCLUDED.set_by_person_id,
         created_at = EXCLUDED.created_at`,
      [this.id("attpol"), cutoffMinute, softCap, effectiveFrom, actorPersonId, timestamp]
    );
    await this.ops.audit("attendance_policy.set", "attendance_policy", effectiveFrom,
      null, { cutoff_minute: cutoffMinute, excuse_rate_soft_cap: softCap, effective_from: effectiveFrom }, actorPersonId);
    return this.listAttendancePolicy();
  }

  // ---- Attendance summary (comp input + abuse surfacing) ----

  // Per-operator over a period: total check-ins (with a cutoff in force), on-time
  // %, excused-late %. Plus a per-supervisor roll-up carrying the excuse rate
  // (excused-late / late) and a soft-cap flag. Everything else the consoles show
  // derives from these. Scoped exactly like listCheckins.
  async attendanceSummary(
    filters: { date_from?: string; date_to?: string; amoeba_id?: string },
    scope: OpsDataScope = {}
  ) {
    const from = this.date(filters.date_from || filters.date_to || this.ops.lagosDate(), "date_from");
    const to = this.date(filters.date_to || filters.date_from || this.ops.lagosDate(), "date_to");
    const params: unknown[] = [from, to];
    const clauses: string[] = [
      "ck.check_in_date BETWEEN $1 AND $2",
      // Only approved attendance with a cutoff in force counts toward the comp
      // input; pending/rejected and pre-cutoff (on_time NULL) rows are excluded.
      "ck.status = 'approved'",
      "ck.on_time IS NOT NULL"
    ];
    if (filters.amoeba_id) { params.push(filters.amoeba_id); clauses.push(`ck.amoeba_id = $${params.length}`); }
    if (!scope.unrestricted) {
      if (scope.person_id) {
        params.push(scope.person_id);
        clauses.push(`ck.person_id = $${params.length}`);
      } else if (scope.supervisor_person_id) {
        params.push(scope.supervisor_person_id);
        clauses.push(`o.supervisor_person_id = $${params.length}`);
      } else if (scope.amoeba_ids?.length) {
        const placeholders = scope.amoeba_ids.map((amoebaId) => { params.push(amoebaId); return `$${params.length}`; });
        clauses.push(`ck.amoeba_id IN (${placeholders.join(", ")})`);
      } else {
        clauses.push("FALSE");
      }
    }
    const rows = await this.db.many<any>(
      `SELECT ck.operator_id, ck.amoeba_id, o.supervisor_person_id,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE ck.on_time)::int AS on_time,
              COUNT(*) FILTER (WHERE NOT ck.on_time AND ck.late_excused)::int AS excused_late,
              COUNT(*) FILTER (WHERE NOT ck.on_time AND NOT ck.late_excused)::int AS unexcused_late
       FROM ops_operator_checkins ck
       JOIN ops_operators o ON o.operator_id = ck.operator_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY ck.operator_id, ck.amoeba_id, o.supervisor_person_id
       ORDER BY ck.operator_id`,
      params
    );
    const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
    const operators = rows.map((r: any) => ({
      operator_id: r.operator_id,
      amoeba_id: r.amoeba_id,
      supervisor_person_id: r.supervisor_person_id,
      total: r.total,
      on_time_pct: pct(r.on_time, r.total),
      excused_late_pct: pct(r.excused_late, r.total)
    }));

    const softCapRow = await this.cutoffPolicyFor(to);
    const softCap = softCapRow ? softCapRow.excuse_rate_soft_cap : null;
    const bySup = new Map<string, { supervisor_person_id: string; total: number; on_time: number; excused_late: number; late: number }>();
    for (const r of rows as any[]) {
      const key = r.supervisor_person_id || "unassigned";
      const agg = bySup.get(key) || { supervisor_person_id: r.supervisor_person_id || null as any, total: 0, on_time: 0, excused_late: 0, late: 0 };
      agg.total += r.total;
      agg.on_time += r.on_time;
      agg.excused_late += r.excused_late;
      agg.late += r.excused_late + r.unexcused_late;
      bySup.set(key, agg);
    }
    const supervisors = [...bySup.values()].map((s) => {
      const excuseRate = s.late > 0 ? Math.round((s.excused_late / s.late) * 1000) / 1000 : null;
      return {
        supervisor_person_id: s.supervisor_person_id,
        total: s.total,
        on_time_pct: pct(s.on_time, s.total),
        excused_late_pct: pct(s.excused_late, s.total),
        excuse_rate: excuseRate,
        over_soft_cap: softCap !== null && excuseRate !== null && excuseRate > softCap
      };
    });
    return { operators, supervisors, soft_cap: softCap, date_from: from, date_to: to };
  }
}
