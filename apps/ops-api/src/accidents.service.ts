import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OpsActor, OpsDataScope } from "./auth.service.js";
import { DatabaseService } from "./database.service.js";
import { NotificationService } from "./notification.service.js";
import { OpsService } from "./ops.service.js";

// Accident tracking & the accident-free KPI (docs/Accident-Tracking-Spec.md).
//
// An accident is a first-class record with a fault lifecycle, not an incident
// subtype. A supervisor decides fault; a manager can overrule; only an effective
// AT-FAULT result scores severity points against the rider's month. SOS lives
// here too, but deliberately creates no accident and no incident: it is only a
// notification to the supervisor and an acknowledgement back.

type RecordBody = Record<string, unknown>;

const accidentSeverities = ["minor", "moderate", "major"];
const accidentFaults = ["at_fault", "not_at_fault", "undetermined"];
const accidentInjuries = ["none", "rider", "third_party", "both"];
const reporterRoles = ["operator", "supervisor", "technician", "other"];

export type AccidentConfig = {
  points_minor: number;
  points_moderate: number;
  points_major: number;
  warn_points: number;
  forfeit_points: number;
  major_forfeits_outright: boolean;
};

type ScorableAccident = { fault?: string | null; final_fault?: string | null; severity: string };

// The one value the KPI reads: a manager's overrule wins over the supervisor.
export function effectiveFault(accident: { fault?: string | null; final_fault?: string | null }): string | null {
  return accident.final_fault ?? accident.fault ?? null;
}

// Points one accident contributes. Undecided, not-at-fault and undetermined all
// score zero — nothing docks a rider's pay without an at-fault decision.
export function accidentPoints(accident: ScorableAccident, cfg: AccidentConfig): number {
  if (effectiveFault(accident) !== "at_fault") return 0;
  if (accident.severity === "major") return Number(cfg.points_major);
  if (accident.severity === "moderate") return Number(cfg.points_moderate);
  return Number(cfg.points_minor);
}

// Roll a month's accidents into the KPI. It is never "secured" mid-month — a
// clean rider could still crash tomorrow — so it is held, at risk, lost, or
// (once the month has closed) earned.
export function scoreAccidentMonth(accidents: ScorableAccident[], cfg: AccidentConfig, monthClosed: boolean) {
  const atFault = accidents.filter((item) => effectiveFault(item) === "at_fault");
  const points = atFault.reduce((sum, item) => sum + accidentPoints(item, cfg), 0);
  const majorOutright = Boolean(cfg.major_forfeits_outright) && atFault.some((item) => item.severity === "major");
  const forfeited = majorOutright || points >= Number(cfg.forfeit_points);
  const state = forfeited ? "forfeited"
    : monthClosed ? "earned"
      : points >= Number(cfg.warn_points) ? "at_risk"
        : "on_track";
  return {
    state,
    points,
    warn_points: Number(cfg.warn_points),
    forfeit_points: Number(cfg.forfeit_points),
    at_fault_count: atFault.length,
    undecided_count: accidents.filter((item) => effectiveFault(item) === null).length
  };
}

@Injectable()
export class AccidentsService {
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(NotificationService) private readonly notifications: NotificationService
  ) {}

  private id(prefix: string) {
    return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  }

  private now() {
    return new Date().toISOString();
  }

  // ------------------------------------------------------------ validation

  private oneOf(value: unknown, allowed: string[], field: string) {
    const text = String(value ?? "");
    if (!allowed.includes(text)) throw new BadRequestException(`${field} must be one of: ${allowed.join(", ")}.`);
    return text;
  }

  private text(value: unknown, max: number) {
    const text = String(value ?? "").trim();
    return text ? text.slice(0, max) : null;
  }

  private reason(value: unknown, field: string) {
    const text = this.text(value, 500);
    if (!text) throw new BadRequestException(`${field} is required.`);
    return text;
  }

  private number(value: unknown, field: string, min: number, max: number) {
    if (value === undefined || value === null || value === "") return null;
    const result = Number(value);
    if (!Number.isFinite(result) || result < min || result > max) throw new BadRequestException(`${field} is not valid.`);
    return result;
  }

  // An accident's month decides which month's bonus it touches, so a date in the
  // future is refused (five minutes' grace for a phone clock running fast).
  private occurredAt(value: unknown) {
    if (value === undefined || value === null || value === "") return this.now();
    const time = Date.parse(String(value));
    if (Number.isNaN(time)) throw new BadRequestException("occurred_at must be a valid date and time.");
    if (time > Date.now() + 5 * 60000) throw new BadRequestException("occurred_at cannot be in the future.");
    return new Date(time).toISOString();
  }

  private async mediaIds(value: unknown) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new BadRequestException("media_ids must be an array of media IDs.");
    const ids = value.map(String);
    for (const mediaId of ids) {
      const media = await this.db.one("SELECT media_id FROM ops_media_files WHERE media_id = $1", [mediaId]);
      if (!media) throw new NotFoundException("Media file not found.");
    }
    return ids;
  }

  // Lagos is UTC+1 all year, so a month's bounds are fixed offsets.
  private monthBounds(periodYm: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodYm)) throw new BadRequestException("period must be YYYY-MM.");
    const [year, month] = periodYm.split("-").map(Number);
    const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
    return { from: `${periodYm}-01T00:00:00+01:00`, to: `${next}-01T00:00:00+01:00` };
  }

  // ------------------------------------------------------------ notifications

  // Queue a push and try it now. A notification problem never fails the write
  // that caused it; the queued row is the retry.
  private async pushNow(recipientPersonId: string | null | undefined, payload: RecordBody) {
    if (!recipientPersonId) return;
    const deliveryId = this.id("notification");
    try {
      await this.notifications.queue(recipientPersonId, "web_push", payload, deliveryId);
      void this.notifications.deliverNow(deliveryId).catch(() => {});
    } catch { /* the accident record itself is already saved */ }
  }

  // ------------------------------------------------------------ records

  private present(row: any, cfg: AccidentConfig) {
    return { ...row, effective_fault: effectiveFault(row), points: accidentPoints(row, cfg) };
  }

  private readonly selectSql = `
    SELECT a.*, o.person_id, o.amoeba_id, o.site_id, o.supervisor_person_id, v.plate AS vehicle_plate
    FROM ops_accidents a
    JOIN ops_operators o ON o.operator_id = a.operator_id
    LEFT JOIN ops_vehicles v ON v.vehicle_id = a.vehicle_id`;

  // Scope through the operator list, the same rule every other surface uses.
  private async visibleOperatorIds(scope: OpsDataScope) {
    const operators = await this.ops.listOperators({}, scope) as any[];
    return new Set(operators.map((item) => item.operator_id));
  }

  async list(
    filters: { status?: string; review_status?: string; fault?: string; operator_id?: string; period?: string },
    scope: OpsDataScope = {}
  ) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const field of ["status", "review_status", "operator_id"] as const) {
      if (!filters[field]) continue;
      params.push(filters[field]);
      clauses.push(`a.${field} = $${params.length}`);
    }
    if (filters.fault) {
      params.push(this.oneOf(filters.fault, accidentFaults, "fault"));
      clauses.push(`COALESCE(a.final_fault, a.fault) = $${params.length}`);
    }
    if (filters.period) {
      const { from, to } = this.monthBounds(filters.period);
      params.push(from, to);
      clauses.push(`a.occurred_at >= $${params.length - 1} AND a.occurred_at < $${params.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const visible = await this.visibleOperatorIds(scope);
    const rows = await this.db.many<any>(`${this.selectSql} ${where} ORDER BY a.occurred_at DESC`, params);
    const cfg = await this.config();
    return rows.filter((row) => visible.has(row.operator_id)).slice(0, 300).map((row) => this.present(row, cfg));
  }

  async get(accidentId: string, scope: OpsDataScope = {}) {
    const row = await this.db.one<any>(`${this.selectSql} WHERE a.accident_id = $1`, [accidentId]);
    if (!row) throw new NotFoundException("Accident not found.");
    if (!scope.unrestricted && !(await this.visibleOperatorIds(scope)).has(row.operator_id)) {
      throw new NotFoundException("Accident not found.");
    }
    return this.present(row, await this.config());
  }

  async create(body: RecordBody, actor: OpsActor, scope: OpsDataScope = {}) {
    const operator: any = await this.ops.getOperator(String(body.operator_id || ""), scope);
    // Who is reporting is worked out from the session, not taken on trust: a rider
    // filing about themselves is always "operator", and nobody else can claim to be.
    const human = actor.actor_type === "human";
    const claimed = this.oneOf(body.reporter_role ?? "supervisor", reporterRoles, "reporter_role");
    const reporterRole = human && actor.person_id === operator.person_id ? "operator"
      : human && claimed === "operator" ? "other"
        : claimed;
    const mediaIds = await this.mediaIds(body.media_ids);
    if (reporterRole === "operator" && !mediaIds.length && process.env.MEDIA_STRICT_CAPTURE === "true") {
      throw new BadRequestException("Accident reports require at least one camera capture.");
    }
    const linkedIncidentId = this.text(body.linked_incident_id, 80);
    if (linkedIncidentId) {
      const incident = await this.db.one(
        "SELECT incident_id FROM ops_incidents WHERE incident_id = $1 AND operator_id = $2",
        [linkedIncidentId, operator.operator_id]
      );
      if (!incident) throw new BadRequestException("linked_incident_id does not match an incident for this operator.");
    }
    const timestamp = this.now();
    const injuries = this.oneOf(body.injuries ?? "none", accidentInjuries, "injuries");
    const accident: Record<string, unknown> = {
      accident_id: this.id("accident"),
      operator_id: operator.operator_id,
      vehicle_id: body.vehicle_id ? String(body.vehicle_id) : operator.vehicle_id || null,
      occurred_at: this.occurredAt(body.occurred_at),
      reported_at: timestamp,
      reported_by_person_id: actor.person_id,
      reporter_role: reporterRole,
      location_desc: this.text(body.location_desc, 300),
      gps_lat: this.number(body.gps_lat, "gps_lat", -90, 90),
      gps_lng: this.number(body.gps_lng, "gps_lng", -180, 180),
      severity: this.oneOf(body.severity ?? "minor", accidentSeverities, "severity"),
      injuries,
      third_party_involved: body.third_party_involved === true || injuries === "third_party" || injuries === "both",
      police_report_ref: this.text(body.police_report_ref, 120),
      vehicle_damage_cost_ngn: this.number(body.vehicle_damage_cost_ngn, "vehicle_damage_cost_ngn", 0, 1e9),
      description: this.text(body.description, 1000),
      media_ids: mediaIds,
      linked_incident_id: linkedIncidentId,
      created_at: timestamp,
      updated_at: timestamp
    };
    const accidentId = String(accident.accident_id);
    const columns = Object.keys(accident);
    await this.db.exec(
      `INSERT INTO ops_accidents (${columns.join(", ")})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      Object.values(accident)
    );
    await this.ops.audit("accident.reported", "accident", accidentId, null, accident, actor.person_id);
    if (operator.supervisor_person_id !== actor.person_id) {
      await this.pushNow(operator.supervisor_person_id, {
        event_type: "ops.accident.reported",
        accident_id: accidentId,
        operator_id: operator.operator_id,
        severity: accident.severity
      });
    }
    return this.get(accidentId, { unrestricted: true });
  }

  // Nobody rules on their own accident, whatever roles they also hold.
  private refuseOwnCase(accident: any, actor: OpsActor) {
    if (actor.actor_type === "human" && actor.person_id === accident.person_id) {
      throw new ForbiddenException("You cannot decide your own accident.");
    }
  }

  private async tellOperator(accident: any) {
    await this.pushNow(accident.person_id, { event_type: "ops.accident.decided", accident_id: accident.accident_id });
  }

  // Supervisor: decide fault (reason required) and, if needed, correct severity.
  // A decision can be revised until a manager has overruled it.
  async decideFault(accidentId: string, body: RecordBody, actor: OpsActor, scope: OpsDataScope) {
    const before = await this.get(accidentId, scope);
    this.refuseOwnCase(before, actor);
    if (before.final_fault) throw new ConflictException("A manager has overruled this decision; it can no longer be changed here.");
    if (before.status === "closed") throw new ConflictException("This accident is closed.");
    const fault = this.oneOf(body.fault, accidentFaults, "fault");
    const reason = this.reason(body.fault_reason, "fault_reason");
    const severity = this.oneOf(body.severity ?? before.severity, accidentSeverities, "severity");
    await this.db.exec(
      `UPDATE ops_accidents SET fault = $2, fault_reason = $3, severity = $4, review_status = 'decided',
         fault_decided_by_person_id = $5, fault_decided_at = $6, updated_at = $6
       WHERE accident_id = $1`,
      [accidentId, fault, reason, severity, actor.person_id, this.now()]
    );
    const after = await this.get(accidentId, { unrestricted: true });
    await this.ops.audit("accident.fault_decided", "accident", accidentId, before, after, actor.person_id);
    await this.tellOperator(after);
    return after;
  }

  // Manager: overrule at any time, including after the case is closed. The
  // supervisor's own decision stays on the record beside it.
  async override(accidentId: string, body: RecordBody, actor: OpsActor, scope: OpsDataScope) {
    const before = await this.get(accidentId, scope);
    this.refuseOwnCase(before, actor);
    const finalFault = this.oneOf(body.final_fault, accidentFaults, "final_fault");
    const reason = this.reason(body.override_reason, "override_reason");
    await this.db.exec(
      `UPDATE ops_accidents SET final_fault = $2, override_reason = $3, override_by_person_id = $4,
         override_at = $5, review_status = 'decided', updated_at = $5
       WHERE accident_id = $1`,
      [accidentId, finalFault, reason, actor.person_id, this.now()]
    );
    const after = await this.get(accidentId, { unrestricted: true });
    await this.ops.audit("accident.fault_overruled", "accident", accidentId, before, after, actor.person_id);
    await this.tellOperator(after);
    return after;
  }

  // Details, evidence, "I've opened this", and closing. Fault and severity are
  // refused here so they can only move through a decision with a reason.
  async update(accidentId: string, body: RecordBody, actor: OpsActor, scope: OpsDataScope) {
    const before = await this.get(accidentId, scope);
    this.refuseOwnCase(before, actor);
    for (const field of ["fault", "final_fault", "severity"]) {
      if (body[field] !== undefined) throw new BadRequestException(`${field} can only be changed through a fault decision.`);
    }
    const next: Record<string, unknown> = {};
    if (body.occurred_at !== undefined) next.occurred_at = this.occurredAt(body.occurred_at);
    if (body.location_desc !== undefined) next.location_desc = this.text(body.location_desc, 300);
    if (body.description !== undefined) next.description = this.text(body.description, 1000);
    if (body.police_report_ref !== undefined) next.police_report_ref = this.text(body.police_report_ref, 120);
    if (body.injuries !== undefined) next.injuries = this.oneOf(body.injuries, accidentInjuries, "injuries");
    if (body.third_party_involved !== undefined) next.third_party_involved = body.third_party_involved === true;
    if (body.vehicle_damage_cost_ngn !== undefined) {
      next.vehicle_damage_cost_ngn = this.number(body.vehicle_damage_cost_ngn, "vehicle_damage_cost_ngn", 0, 1e9);
    }
    if (body.media_ids !== undefined) next.media_ids = await this.mediaIds(body.media_ids);
    if (body.review_status !== undefined) {
      if (body.review_status !== "under_review") throw new BadRequestException("review_status can only be set to under_review here.");
      if (before.review_status === "reported") next.review_status = "under_review";
    }
    if (body.status !== undefined) {
      const status = this.oneOf(body.status, ["open", "closed"], "status");
      if (status === "closed" && before.review_status !== "decided") {
        throw new ConflictException("Decide fault before closing this accident.");
      }
      if (status !== before.status) {
        next.status = status;
        next.closed_at = status === "closed" ? this.now() : null;
      }
    }
    const fields = Object.keys(next);
    if (!fields.length) return before;
    await this.db.exec(
      `UPDATE ops_accidents
       SET ${fields.map((field, index) => `${field} = $${index + 2}`).join(", ")}, updated_at = $${fields.length + 2}
       WHERE accident_id = $1`,
      [accidentId, ...Object.values(next), this.now()]
    );
    const after = await this.get(accidentId, { unrestricted: true });
    await this.ops.audit("accident.updated", "accident", accidentId, before, after, actor.person_id);
    return after;
  }

  // ------------------------------------------------------------ KPI + policy

  // One rider's accident-free standing for a Lagos calendar month. Always read
  // live, so a decision or an overrule shows up straight away.
  async monthStanding(operatorId: string, periodYm: string, monthClosed: boolean) {
    const { from, to } = this.monthBounds(periodYm);
    const rows = await this.db.many<any>(
      `SELECT fault, final_fault, severity FROM ops_accidents
       WHERE operator_id = $1 AND occurred_at >= $2 AND occurred_at < $3`,
      [operatorId, from, to]
    );
    return scoreAccidentMonth(rows, await this.config(), monthClosed);
  }

  async config() {
    const cfg = await this.db.one<any>("SELECT * FROM ops_accident_config WHERE singleton = TRUE");
    if (!cfg) throw new NotFoundException("Accident configuration is not initialised.");
    return cfg;
  }

  async updateConfig(body: RecordBody, actorPersonId: string) {
    const current = await this.config();
    const whole = (field: string, min: number) => {
      if (body[field] === undefined) return Number(current[field]);
      const value = body[field] === "" || body[field] === null ? NaN : Number(body[field]);
      if (!Number.isInteger(value) || value < min || value > 1000) {
        throw new BadRequestException(`${field} must be a whole number of at least ${min}.`);
      }
      return value;
    };
    if (body.major_forfeits_outright !== undefined && typeof body.major_forfeits_outright !== "boolean") {
      throw new BadRequestException("major_forfeits_outright must be true or false.");
    }
    const next = {
      points_minor: whole("points_minor", 0),
      points_moderate: whole("points_moderate", 0),
      points_major: whole("points_major", 1),
      warn_points: whole("warn_points", 1),
      forfeit_points: whole("forfeit_points", 1),
      major_forfeits_outright: body.major_forfeits_outright ?? current.major_forfeits_outright
    };
    if (next.points_minor > next.points_moderate || next.points_moderate > next.points_major) {
      throw new BadRequestException("A more serious accident cannot carry fewer points than a lighter one.");
    }
    if (next.warn_points > next.forfeit_points) {
      throw new BadRequestException("The warning level cannot be higher than the level that loses the bonus.");
    }
    await this.db.exec(
      `UPDATE ops_accident_config SET points_minor = $1, points_moderate = $2, points_major = $3,
         warn_points = $4, forfeit_points = $5, major_forfeits_outright = $6,
         updated_by_person_id = $7, updated_at = $8
       WHERE singleton = TRUE`,
      [...Object.values(next), actorPersonId, this.now()]
    );
    const updated = await this.config();
    await this.ops.audit("accident_config.updated", "accident_config", "singleton", current, updated, actorPersonId);
    return updated;
  }

  // ------------------------------------------------------------ SOS

  private async personContact(personId: string): Promise<{ name: string | null; phone: string | null }> {
    try {
      const response = await fetch(`${this.foundationBase}/identity/v1/people`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` },
        signal: AbortSignal.timeout(3000)
      });
      const page: any = response.ok ? await response.json() : { data: [] };
      const person = (page.data || []).find((item: any) => item.person_id === personId);
      return { name: person?.display_name || null, phone: person?.phone || null };
    } catch {
      return { name: null, phone: null };
    }
  }

  // Raise a distress signal. The only trace is the notification itself. The reply
  // says how many of the supervisor's devices actually took the push and gives a
  // number to call, so a rider is never told "help is coming" when nobody was
  // reached.
  async raiseSos(body: RecordBody, actor: OpsActor, scope: OpsDataScope) {
    const operator: any = await this.ops.getOperator(String(body.operator_id || ""), scope);
    const supervisorId: string | null = operator.supervisor_person_id || null;
    const sosId = this.id("sos");
    const payload = {
      event_type: "ops.sos.raised",
      sos_id: sosId,
      operator_id: operator.operator_id,
      raised_by_person_id: actor.person_id,
      gps_lat: this.number(body.gps_lat, "gps_lat", -90, 90),
      gps_lng: this.number(body.gps_lng, "gps_lng", -180, 180)
    };
    // With no supervisor the signal is still queued, so a manager can see it.
    await this.notifications.queue(supervisorId || "person_system", "web_push", payload, sosId);
    const delivery: any = await Promise.race([
      this.notifications.deliverNow(sosId).catch(() => null),
      new Promise((resolve) => { setTimeout(() => resolve(null), 8000).unref(); })
    ]);
    const sent = /^webpush_(\d+)_/.exec(String(delivery?.provider_message_id || ""));
    const devicesReached = sent ? Number(sent[1]) : 0;
    const contact = supervisorId ? await this.personContact(supervisorId) : { name: null, phone: null };
    await this.ops.audit("sos.raised", "sos", sosId, null, { ...payload, devices_reached: devicesReached }, actor.person_id);
    return {
      sos_id: sosId,
      raised_at: this.now(),
      devices_reached: devicesReached,
      supervisor_name: contact.name,
      supervisor_phone: contact.phone
    };
  }

  private sosRows(condition: string, param: string) {
    return this.db.many<any>(
      `SELECT n.notification_delivery_id AS sos_id, n.payload, n.created_at AS raised_at,
              k.created_at AS acknowledged_at, k.payload AS ack_payload,
              o.operator_id, o.person_id, o.amoeba_id, o.supervisor_person_id, v.plate AS vehicle_plate
       FROM ops_notification_deliveries n
       JOIN ops_operators o ON o.operator_id = n.payload->>'operator_id'
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       LEFT JOIN ops_notification_deliveries k ON k.notification_delivery_id = 'ack_' || n.notification_delivery_id
       WHERE n.payload->>'event_type' = 'ops.sos.raised' AND ${condition}
       ORDER BY n.created_at DESC LIMIT 200`,
      [param]
    );
  }

  // Unanswered signals (however old) plus everything from the last 24 hours.
  async listSos(scope: OpsDataScope = {}) {
    const visible = await this.visibleOperatorIds(scope);
    const since = new Date(Date.now() - 24 * 3600000).toISOString();
    const rows = await this.sosRows("(k.created_at IS NULL OR n.created_at > $1)", since);
    return rows.filter((row) => visible.has(row.operator_id)).map((row) => ({
      sos_id: row.sos_id,
      operator_id: row.operator_id,
      person_id: row.person_id,
      amoeba_id: row.amoeba_id,
      supervisor_person_id: row.supervisor_person_id,
      vehicle_plate: row.vehicle_plate,
      gps_lat: row.payload?.gps_lat ?? null,
      gps_lng: row.payload?.gps_lng ?? null,
      raised_at: row.raised_at,
      acknowledged_at: row.acknowledged_at,
      acknowledged_by_person_id: row.ack_payload?.acknowledged_by_person_id ?? null
    }));
  }

  async getSos(sosId: string, scope: OpsDataScope) {
    const row = (await this.sosRows("n.notification_delivery_id = $1", sosId))[0];
    if (!row || !(await this.visibleOperatorIds(scope)).has(row.operator_id)) throw new NotFoundException("SOS not found.");
    return row;
  }

  // Answer an SOS: the acknowledgement is itself just a push back to the rider.
  async acknowledgeSos(sosId: string, actor: OpsActor, scope: OpsDataScope) {
    const signal = await this.getSos(sosId, scope);
    if (signal.acknowledged_at) throw new ConflictException("This SOS has already been answered.");
    const ackId = `ack_${sosId}`;
    await this.notifications.queue(signal.person_id, "web_push", {
      event_type: "ops.sos.acknowledged",
      sos_id: sosId,
      acknowledged_by_person_id: actor.person_id
    }, ackId);
    void this.notifications.deliverNow(ackId).catch(() => {});
    await this.ops.audit("sos.acknowledged", "sos", sosId, null, { sos_id: sosId }, actor.person_id);
    return { sos_id: sosId, acknowledged: true };
  }
}
