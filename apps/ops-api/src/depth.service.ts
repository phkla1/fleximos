import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { AuthService, type OpsActor, type OpsDataScope } from "./auth.service.js";
import { CostFiguresService } from "./cost-figures.service.js";
import { DatabaseService } from "./database.service.js";
import { DeliveriesService } from "./deliveries.service.js";
import { DocumentStoreService } from "./document-store.js";
import { NotificationService } from "./notification.service.js";
import { OpsService } from "./ops.service.js";

type RecordBody = Record<string, unknown>;

const deviationReasonCodes = [
  "network_app_issue",
  "vehicle_fault",
  "fuel_charging_problem",
  "platform_account_blocked",
  "personal_emergency",
  "other"
];

const incidentTypes: Record<string, string> = {
  accident: "high",
  police: "high",
  breakdown: "normal",
  fuel_funds: "normal",
  low_battery: "normal",
  // Supervisor-logged categories (supervisor review, Aug 2026).
  driver_misconduct: "high",
  customer_complaint: "normal",
  revenue_anomaly: "normal",
  fuel_anomaly: "normal",
  vehicle_damage: "high",
  documentation: "normal",
  safety: "high",
  other: "normal"
};

const maintenanceCategories = ["tyres", "brakes", "engine", "electrical", "body_damage", "other"];
const expenseCategories = ["fuel", "maintenance", "rent", "salaries", "utilities", "overhead", "other"];

// Operational camera captures: images + short video, small, stored on local disk.
const captureContentTypes = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4"]);
// Company documents (employment files, vehicle papers, fuel receipts): images or
// PDF scans, larger, routed to the configured document store. These are only ever
// read through the scoped /ops/v1/documents routes, never the raw /media route.
const documentContentTypes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const captureMaxBytes = 3 * 1024 * 1024;
const documentMaxBytes = 10 * 1024 * 1024;

// owner_type -> the media kind its attachments carry.
const documentOwnerKinds: Record<string, string> = {
  operator: "operator_document",
  vehicle: "vehicle_document",
  fuel_issue: "fuel_receipt",
  // Personnel documents attached to the foundation person (e.g. the guarantor PDF,
  // uploaded by HR during onboarding). HR/system-admin only.
  person: "operator_document"
};
const documentKinds = new Set(Object.values(documentOwnerKinds));

@Injectable()
export class DepthService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(DeliveriesService) private readonly deliveries: DeliveriesService,
    @Inject(DocumentStoreService) private readonly store: DocumentStoreService,
    @Inject(AuthService) private readonly identity: AuthService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(CostFiguresService) private readonly costs: CostFiguresService
  ) {}

  // Queue a web push and attempt it immediately (SOS is time-critical, so it must
  // not wait for the 5-minute dispatch batch). The queued row is the retry safety
  // net; the immediate send is best-effort and never fails the caller's action.
  private async pushNow(recipientPersonId: string, payload: Record<string, unknown>) {
    const deliveryId = this.id("notification");
    try {
      await this.notifications.queue(recipientPersonId, "web_push", payload, deliveryId);
      void this.notifications.deliverNow(deliveryId).catch(() => {});
    } catch {
      // Never let a notification problem block the incident write itself.
    }
  }

  private id(prefix: string) {
    return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  }

  private now() {
    return new Date().toISOString();
  }

  private date(value: unknown, field = "record_date") {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
      throw new BadRequestException(`${field} must be a valid YYYY-MM-DD date.`);
    }
    return text;
  }

  // Normalise a DB date (Date or string) to a YYYY-MM-DD key, matching how the
  // deliveries rollup keys its per-day sets so the two can be compared.
  private dayKey(value: unknown): string {
    if (value instanceof Date) {
      const pad = (part: number) => String(part).padStart(2, "0");
      return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }
    return String(value).slice(0, 10);
  }

  private amount(value: unknown, field: string) {
    const result = Number(value ?? NaN);
    if (!Number.isFinite(result) || result < 0) throw new BadRequestException(`${field} must be a non-negative number.`);
    return result;
  }

  private operatorScopeClause(clauses: string[], params: unknown[], scope: OpsDataScope, alias = "o") {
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
    for (const [field, values] of [
      ["amoeba_id", scope.amoeba_ids],
      ["site_id", scope.site_ids],
      ["supervisor_person_id", scope.supervisor_person_ids]
    ] as const) {
      if (values?.length) {
        const placeholders = values.map((value) => {
          params.push(value);
          return `$${params.length}`;
        });
        visible.push(`${alias}.${field} IN (${placeholders.join(", ")})`);
      }
    }
    clauses.push(visible.length ? `(${visible.join(" OR ")})` : "FALSE");
  }

  private amoebaScopeClause(clauses: string[], params: unknown[], scope: OpsDataScope, column: string) {
    if (scope.unrestricted) return;
    if (scope.amoeba_ids?.length) {
      const placeholders = scope.amoeba_ids.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      clauses.push(`${column} IN (${placeholders.join(", ")})`);
      return;
    }
    if (scope.supervisor_person_id || scope.supervisor_person_ids?.length || scope.site_ids?.length || scope.person_id) {
      const inner: string[] = [];
      this.operatorScopeClause(inner, params, scope, "so");
      clauses.push(`${column} IN (SELECT so.amoeba_id FROM ops_operators so WHERE ${inner.join(" AND ") || "TRUE"})`);
      return;
    }
    clauses.push("FALSE");
  }

  // ---------------------------------------------------------------- media

  // Persist an uploaded file to the right backend and register it in
  // ops_media_files. Shared by operational camera captures (POST /media) and
  // company documents (POST /documents); `isDocument` relaxes the camera-only
  // capture rules (capture-time drift, GPS) that don't apply to a scan.
  private async persistMedia(
    body: RecordBody,
    actorPersonId: string,
    opts: { isDocument: boolean; storageKey?: string }
  ) {
    const kind = String(body.kind || "evidence");
    const contentType = String(body.content_type || "");
    const allowed = opts.isDocument ? documentContentTypes : captureContentTypes;
    if (!allowed.has(contentType)) {
      throw new BadRequestException(`content_type must be one of: ${[...allowed].join(", ")}.`);
    }
    const base64 = String(body.content_base64 || "");
    if (!base64) throw new BadRequestException("content_base64 is required.");
    let bytes: Buffer;
    try {
      bytes = Buffer.from(base64, "base64");
    } catch {
      throw new BadRequestException("content_base64 is not valid base64.");
    }
    if (!bytes.length) throw new BadRequestException("content_base64 decodes to an empty file.");
    const maxBytes = opts.isDocument ? documentMaxBytes : captureMaxBytes;
    if (bytes.length > maxBytes) {
      throw new BadRequestException(`${opts.isDocument ? "Documents" : "Media files"} are limited to ${Math.round(maxBytes / (1024 * 1024))}MB.`);
    }

    // A document scan is uploaded whenever it is scanned, so capture-time and GPS
    // are optional; a camera capture must carry a valid capture time and may be
    // held to a drift window / GPS when the strict flags are on.
    const capturedAt = body.captured_at ? new Date(String(body.captured_at)) : new Date();
    if (Number.isNaN(capturedAt.getTime())) throw new BadRequestException("captured_at must be a valid timestamp.");
    if (!opts.isDocument) {
      if (!body.captured_at) throw new BadRequestException("captured_at must be a valid timestamp.");
      const toleranceMinutes = Number(process.env.MEDIA_CAPTURE_TOLERANCE_MINUTES || 5);
      const driftMinutes = Math.abs(Date.now() - capturedAt.getTime()) / 60000;
      if (process.env.MEDIA_STRICT_CAPTURE === "true" && driftMinutes > toleranceMinutes) {
        throw new BadRequestException(
          `captured_at is ${Math.round(driftMinutes)} minutes from server time; camera captures must be uploaded within ${toleranceMinutes} minutes.`
        );
      }
    }

    const gpsLat = body.gps_lat === undefined || body.gps_lat === null || body.gps_lat === "" ? null : Number(body.gps_lat);
    const gpsLng = body.gps_lng === undefined || body.gps_lng === null || body.gps_lng === "" ? null : Number(body.gps_lng);
    if (!opts.isDocument && process.env.MEDIA_REQUIRE_GPS === "true" && (gpsLat === null || gpsLng === null)) {
      throw new BadRequestException("GPS coordinates are required for camera captures.");
    }

    const mediaId = this.id("media");
    const extension = contentType === "video/mp4" ? "mp4" : contentType === "application/pdf" ? "pdf" : contentType.split("/")[1];
    const backend = this.store.backendFor(kind);
    // Local disk stores by bare filename; a remote document store namespaces by a
    // caller-supplied key so files are browsable by owner. storage_path is opaque.
    const key = backend === "local" ? `${mediaId}.${extension}` : (opts.storageKey ? `${opts.storageKey}/${mediaId}.${extension}` : `/misc/${mediaId}.${extension}`);
    const storagePath = await this.store.put(backend, key, bytes, contentType);

    const record = {
      media_id: mediaId,
      kind,
      content_type: contentType,
      byte_size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      captured_at: capturedAt.toISOString(),
      gps_lat: gpsLat,
      gps_lng: gpsLng,
      storage_path: storagePath,
      uploaded_by_person_id: actorPersonId,
      created_at: this.now(),
      storage_backend: backend
    };
    await this.db.exec(
      `INSERT INTO ops_media_files
       (media_id, kind, content_type, byte_size, sha256, captured_at, gps_lat, gps_lng,
        storage_path, uploaded_by_person_id, created_at, storage_backend)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      Object.values(record)
    );
    await this.ops.audit("media.uploaded", "media", mediaId, null, { ...record, storage_path: undefined }, actorPersonId);
    const { storage_path: _path, ...visible } = record;
    return visible;
  }

  async createMedia(body: RecordBody, actorPersonId: string) {
    // The raw media route is for operational camera captures only; company
    // documents must go through the scoped documents route so their access
    // control is applied.
    if (documentKinds.has(String(body.kind || ""))) {
      throw new BadRequestException("Document kinds must be uploaded via POST /ops/v1/documents.");
    }
    return this.persistMedia(body, actorPersonId, { isDocument: false });
  }

  // Internal load — no access control, used by validators and the scoped routes.
  private async loadMedia(mediaId: string) {
    const media = await this.db.one<any>("SELECT * FROM ops_media_files WHERE media_id = $1", [mediaId]);
    if (!media) throw new NotFoundException("Media file not found.");
    return media;
  }

  async getMedia(mediaId: string) {
    const media = await this.loadMedia(mediaId);
    if (documentKinds.has(media.kind)) {
      throw new ForbiddenException("This is a document; read it via GET /ops/v1/documents/:linkId/content.");
    }
    return media;
  }

  async readMediaContent(mediaId: string) {
    const media = await this.getMedia(mediaId);
    try {
      return { media, bytes: await this.store.get(media.storage_backend || "local", media.storage_path) };
    } catch {
      throw new NotFoundException("Media content is missing from storage.");
    }
  }

  private async mediaIds(value: unknown) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new BadRequestException("media_ids must be an array of media IDs.");
    for (const mediaId of value) await this.loadMedia(String(mediaId));
    return value.map(String);
  }

  // ------------------------------------------------------------ documents

  // Resolve a document owner to the facts access control needs: does it exist,
  // which rider owns it (operator), and which amoeba it belongs to.
  private async resolveDocumentOwner(ownerType: string, ownerId: string) {
    if (ownerType === "operator") {
      const row = await this.db.one<any>("SELECT operator_id, person_id, amoeba_id FROM ops_operators WHERE operator_id = $1", [ownerId]);
      if (!row) throw new NotFoundException("Operator not found.");
      return { person_id: row.person_id as string | null, amoeba_id: row.amoeba_id as string | null };
    }
    if (ownerType === "person") {
      // The person lives in foundation; we only record the link here. HR/system-admin
      // only (no amoeba → supervisors get no access via the fallthrough check).
      return { person_id: ownerId, amoeba_id: null };
    }
    if (ownerType === "vehicle") {
      const row = await this.db.one<any>("SELECT vehicle_id, amoeba_id FROM ops_vehicles WHERE vehicle_id = $1", [ownerId]);
      if (!row) throw new NotFoundException("Vehicle not found.");
      return { person_id: null, amoeba_id: row.amoeba_id as string | null };
    }
    if (ownerType === "fuel_issue") {
      const row = await this.db.one<any>(
        `SELECT f.fuel_issue_id, o.amoeba_id
           FROM ops_fuel_issues f JOIN ops_operators o ON o.operator_id = f.operator_id
          WHERE f.fuel_issue_id = $1`,
        [ownerId]
      );
      if (!row) throw new NotFoundException("Fuel issue not found.");
      return { person_id: null, amoeba_id: row.amoeba_id as string | null };
    }
    throw new BadRequestException(`owner_type must be one of: ${Object.keys(documentOwnerKinds).join(", ")}.`);
  }

  // Is the actor the recorded supervisor of this amoeba? (Supervisors are mirrored
  // onto the operators of the amoebas they run.)
  private async actorSupervisesAmoeba(actor: OpsActor, amoebaId: string | null) {
    if (!amoebaId) return false;
    const row = await this.db.one<any>(
      "SELECT 1 AS ok FROM ops_operators WHERE amoeba_id = $1 AND supervisor_person_id = $2 LIMIT 1",
      [amoebaId, actor.person_id]
    );
    return Boolean(row);
  }

  // Access model (Phase A): HR/admin (system admin) can read and write every
  // document. An operator's own documents are additionally readable by that rider.
  // Vehicle papers and fuel receipts are additionally read/writable by the amoeba's
  // supervisor (operational). Employment/ID docs are never exposed to supervisors.
  private async documentAccess(actor: OpsActor, ownerType: string, owner: { person_id: string | null; amoeba_id: string | null }) {
    if (this.identity.isSystemAdmin(actor)) return { read: true, write: true };
    if (ownerType === "operator") {
      const isOwner = owner.person_id != null && owner.person_id === actor.person_id;
      return { read: isOwner, write: false };
    }
    const supervises = await this.actorSupervisesAmoeba(actor, owner.amoeba_id);
    return { read: supervises, write: supervises };
  }

  async createDocument(body: RecordBody, actor: OpsActor) {
    const ownerType = String(body.owner_type || "");
    const ownerId = String(body.owner_id || "");
    const docType = String(body.doc_type || "").trim();
    if (!ownerId) throw new BadRequestException("owner_id is required.");
    if (!docType) throw new BadRequestException("doc_type is required.");
    const kind = documentOwnerKinds[ownerType];
    if (!kind) throw new BadRequestException(`owner_type must be one of: ${Object.keys(documentOwnerKinds).join(", ")}.`);

    const owner = await this.resolveDocumentOwner(ownerType, ownerId);
    const access = await this.documentAccess(actor, ownerType, owner);
    if (!access.write) throw new ForbiddenException("You are not allowed to attach documents to this record.");

    const media = await this.persistMedia(
      { ...body, kind },
      actor.person_id,
      { isDocument: true, storageKey: `/${ownerType}/${ownerId}/${docType}` }
    );

    const link = {
      link_id: this.id("doclink"),
      owner_type: ownerType,
      owner_id: ownerId,
      doc_type: docType,
      label: body.label ? String(body.label).slice(0, 140) : null,
      media_id: media.media_id,
      active: true,
      created_by_person_id: actor.person_id,
      created_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_document_links
       (link_id, owner_type, owner_id, doc_type, label, media_id, active, created_by_person_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      Object.values(link)
    );
    await this.ops.audit("document.attached", "document_link", link.link_id, null, link, actor.person_id);
    return { ...link, media };
  }

  async listDocuments(ownerType: string, ownerId: string, actor: OpsActor) {
    const kind = documentOwnerKinds[ownerType];
    if (!kind) throw new BadRequestException(`owner_type must be one of: ${Object.keys(documentOwnerKinds).join(", ")}.`);
    const owner = await this.resolveDocumentOwner(ownerType, ownerId);
    const access = await this.documentAccess(actor, ownerType, owner);
    if (!access.read) throw new ForbiddenException("You are not allowed to view this record's documents.");
    const rows = await this.db.many<any>(
      `SELECT l.link_id, l.owner_type, l.owner_id, l.doc_type, l.label, l.created_at,
              m.media_id, m.content_type, m.byte_size, m.created_at AS uploaded_at
         FROM ops_document_links l JOIN ops_media_files m ON m.media_id = l.media_id
        WHERE l.owner_type = $1 AND l.owner_id = $2 AND l.active
        ORDER BY l.created_at DESC`,
      [ownerType, ownerId]
    );
    return { data: rows, can_edit: access.write };
  }

  private async loadLink(linkId: string) {
    const link = await this.db.one<any>("SELECT * FROM ops_document_links WHERE link_id = $1 AND active", [linkId]);
    if (!link) throw new NotFoundException("Document not found.");
    return link;
  }

  async readDocumentContent(linkId: string, actor: OpsActor) {
    const link = await this.loadLink(linkId);
    const owner = await this.resolveDocumentOwner(link.owner_type, link.owner_id);
    const access = await this.documentAccess(actor, link.owner_type, owner);
    if (!access.read) throw new ForbiddenException("You are not allowed to view this document.");
    const media = await this.loadMedia(link.media_id);
    try {
      return { media, bytes: await this.store.get(media.storage_backend || "local", media.storage_path) };
    } catch {
      throw new NotFoundException("Document content is missing from storage.");
    }
  }

  async deleteDocument(linkId: string, actor: OpsActor) {
    const link = await this.loadLink(linkId);
    const owner = await this.resolveDocumentOwner(link.owner_type, link.owner_id);
    const access = await this.documentAccess(actor, link.owner_type, owner);
    if (!access.write) throw new ForbiddenException("You are not allowed to remove this document.");
    await this.db.exec("UPDATE ops_document_links SET active = FALSE WHERE link_id = $1", [linkId]);
    await this.ops.audit("document.removed", "document_link", linkId, link, { ...link, active: false }, actor.person_id);
    return { link_id: linkId, removed: true };
  }

  // ------------------------------------------------- deviation workflows

  deviationReasonCodes() {
    return deviationReasonCodes;
  }

  async submitDeviationReason(alertId: string, body: RecordBody, actorPersonId: string) {
    const alert = await this.ops.getAlert(alertId);
    if (alert.resolution_status === "resolved") {
      throw new ConflictException("A resolved alert can no longer receive a deviation reason.");
    }
    const code = String(body.reason_code || "");
    if (!deviationReasonCodes.includes(code)) {
      throw new BadRequestException(`reason_code must be one of: ${deviationReasonCodes.join(", ")}.`);
    }
    const note = body.note ? String(body.note).slice(0, 140) : null;
    if (code === "other" && !note) throw new BadRequestException("A short note is required when reason_code is 'other'.");
    await this.db.exec(
      `UPDATE ops_alerts SET
         deviation_reason_code = $2, deviation_reason_note = $3,
         deviation_submitted_at = $4, deviation_submitted_by_person_id = $5,
         deviation_review_status = 'pending',
         deviation_reviewed_at = NULL, deviation_reviewed_by_person_id = NULL, deviation_review_note = NULL
       WHERE alert_id = $1`,
      [alertId, code, note, this.now(), actorPersonId]
    );
    const updated = await this.ops.getAlert(alertId);
    await this.ops.audit("alert.deviation_reason_submitted", "alert", alertId, alert, updated, actorPersonId);
    return updated;
  }

  async reviewDeviationReason(alertId: string, body: RecordBody, actorPersonId: string) {
    const alert = await this.ops.getAlert(alertId);
    if (!alert.deviation_reason_code || alert.deviation_review_status !== "pending") {
      throw new ConflictException("This alert has no pending deviation reason to review.");
    }
    const decision = String(body.decision || "");
    if (!["accepted", "rejected"].includes(decision)) {
      throw new BadRequestException("decision must be 'accepted' or 'rejected'.");
    }
    await this.db.exec(
      `UPDATE ops_alerts SET deviation_review_status = $2,
         deviation_reviewed_at = $3, deviation_reviewed_by_person_id = $4, deviation_review_note = $5
       WHERE alert_id = $1`,
      [alertId, decision, this.now(), actorPersonId, body.note ? String(body.note) : null]
    );
    const updated = await this.ops.getAlert(alertId);
    await this.ops.audit(`alert.deviation_reason_${decision}`, "alert", alertId, alert, updated, actorPersonId);
    return updated;
  }

  async escalateAlert(alertId: string, body: RecordBody, actorPersonId: string) {
    const alert = await this.ops.getAlert(alertId);
    if (alert.resolution_status === "resolved") throw new ConflictException("A resolved alert cannot be escalated.");
    await this.db.exec(
      `UPDATE ops_alerts SET resolution_status = 'escalated',
         escalated_at = $2, escalated_by_person_id = $3, escalation_note = $4
       WHERE alert_id = $1`,
      [alertId, this.now(), actorPersonId, body.note ? String(body.note) : null]
    );
    const updated = await this.ops.getAlert(alertId);
    await this.ops.audit("alert.escalated", "alert", alertId, alert, updated, actorPersonId);
    return updated;
  }

  // ------------------------------------------------------------ incidents

  async listIncidents(filters: { status?: string; operator_id?: string; incident_type?: string }, scope: OpsDataScope = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(filters)) {
      if (!value) continue;
      params.push(value);
      clauses.push(`i.${key} = $${params.length}`);
    }
    this.operatorScopeClause(clauses, params, scope);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT i.*, o.person_id, o.amoeba_id, o.site_id, o.supervisor_person_id, v.plate AS vehicle_plate
       FROM ops_incidents i
       JOIN ops_operators o ON o.operator_id = i.operator_id
       LEFT JOIN ops_vehicles v ON v.vehicle_id = i.vehicle_id
       ${where}
       ORDER BY i.occurred_at DESC
       LIMIT 300`,
      params
    );
  }

  async createIncident(body: RecordBody, actorPersonId: string, scope: OpsDataScope = {}) {
    const operator: any = await this.ops.getOperator(String(body.operator_id || ""), scope);
    const incidentType = String(body.incident_type || "");
    if (!(incidentType in incidentTypes)) {
      throw new BadRequestException(`incident_type must be one of: ${Object.keys(incidentTypes).join(", ")}.`);
    }
    const mediaIds = await this.mediaIds(body.media_ids);
    if (incidentType === "accident" && !mediaIds.length && process.env.MEDIA_STRICT_CAPTURE === "true") {
      throw new BadRequestException("Accident reports require at least one camera capture.");
    }
    const timestamp = this.now();
    const incident = {
      incident_id: this.id("incident"),
      operator_id: operator.operator_id,
      vehicle_id: body.vehicle_id ? String(body.vehicle_id) : operator.vehicle_id || null,
      incident_type: incidentType,
      severity: incidentTypes[incidentType],
      description: body.description ? String(body.description).slice(0, 500) : null,
      gps_lat: body.gps_lat === undefined || body.gps_lat === null || body.gps_lat === "" ? null : Number(body.gps_lat),
      gps_lng: body.gps_lng === undefined || body.gps_lng === null || body.gps_lng === "" ? null : Number(body.gps_lng),
      media_ids: mediaIds,
      status: "open",
      reported_by_person_id: actorPersonId,
      occurred_at: body.occurred_at ? new Date(String(body.occurred_at)).toISOString() : timestamp,
      required_action: body.required_action ? String(body.required_action).slice(0, 300) : null,
      cost_implication_ngn: body.cost_implication_ngn === undefined || body.cost_implication_ngn === null || body.cost_implication_ngn === ""
        ? null : Number(body.cost_implication_ngn),
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_incidents
       (incident_id, operator_id, vehicle_id, incident_type, severity, description,
        gps_lat, gps_lng, media_ids, status, reported_by_person_id, occurred_at,
        required_action, cost_implication_ngn, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      Object.values(incident)
    );
    if (operator.supervisor_person_id) {
      await this.db.exec(
        `INSERT INTO ops_notification_deliveries
         (notification_delivery_id, alert_id, recipient_person_id, channel, payload, status, attempt, created_at, updated_at)
         VALUES ($1, NULL, $2, 'in_app', $3, 'pending', 0, $4, $4)`,
        [
          this.id("notification"),
          operator.supervisor_person_id,
          {
            event_type: "ops.incident.created",
            incident_id: incident.incident_id,
            operator_id: incident.operator_id,
            incident_type: incident.incident_type,
            severity: incident.severity
          },
          timestamp
        ]
      );
      // Real-time SOS: push to the supervisor's browsers straight away.
      await this.pushNow(operator.supervisor_person_id, {
        event_type: "ops.incident.created",
        incident_id: incident.incident_id,
        operator_id: incident.operator_id,
        incident_type: incident.incident_type,
        severity: incident.severity
      });
    }
    await this.ops.audit("incident.created", "incident", incident.incident_id, null, incident, actorPersonId);
    return incident;
  }

  private async getIncident(incidentId: string) {
    const incident = await this.db.one<any>("SELECT * FROM ops_incidents WHERE incident_id = $1", [incidentId]);
    if (!incident) throw new NotFoundException("Incident not found.");
    return incident;
  }

  async acknowledgeIncident(incidentId: string, actorPersonId: string) {
    const incident = await this.getIncident(incidentId);
    if (incident.status !== "open") throw new ConflictException("Only an open incident can be acknowledged.");
    await this.db.exec(
      `UPDATE ops_incidents SET status = 'acknowledged',
         acknowledged_at = $2, acknowledged_by_person_id = $3,
         owner_person_id = COALESCE(owner_person_id, $3), updated_at = $2
       WHERE incident_id = $1`,
      [incidentId, this.now(), actorPersonId]
    );
    const updated = await this.getIncident(incidentId);
    // Close the SOS loop: tell the operator help is coming, on their own device.
    const operator = await this.db.one<{ person_id: string }>(
      "SELECT person_id FROM ops_operators WHERE operator_id = $1",
      [incident.operator_id]
    );
    if (operator?.person_id) {
      await this.pushNow(operator.person_id, {
        event_type: "ops.incident.acknowledged",
        incident_id: incidentId,
        incident_type: incident.incident_type
      });
    }
    await this.ops.audit("incident.acknowledged", "incident", incidentId, incident, updated, actorPersonId);
    return updated;
  }

  async updateIncidentDetails(incidentId: string, body: RecordBody, actorPersonId: string) {
    const incident = await this.getIncident(incidentId);
    const owner = body.owner_person_id === undefined ? incident.owner_person_id : (body.owner_person_id ? String(body.owner_person_id) : null);
    const requiredAction = body.required_action === undefined ? incident.required_action : (body.required_action ? String(body.required_action).slice(0, 300) : null);
    const cost = body.cost_implication_ngn === undefined
      ? incident.cost_implication_ngn
      : (body.cost_implication_ngn === null || body.cost_implication_ngn === "" ? null : Number(body.cost_implication_ngn));
    await this.db.exec(
      `UPDATE ops_incidents SET owner_person_id=$2, required_action=$3, cost_implication_ngn=$4, updated_at=$5
       WHERE incident_id=$1`,
      [incidentId, owner, requiredAction, cost, this.now()]
    );
    const updated = await this.getIncident(incidentId);
    await this.ops.audit("incident.details_updated", "incident", incidentId, incident, updated, actorPersonId);
    return updated;
  }

  async resolveIncident(incidentId: string, body: RecordBody, actorPersonId: string) {
    if (!body.resolution_notes) throw new BadRequestException("resolution_notes is required.");
    const incident = await this.getIncident(incidentId);
    if (incident.status === "resolved") throw new ConflictException("Incident is already resolved.");
    const cost = body.cost_implication_ngn === undefined || body.cost_implication_ngn === null || body.cost_implication_ngn === ""
      ? incident.cost_implication_ngn : Number(body.cost_implication_ngn);
    await this.db.exec(
      `UPDATE ops_incidents SET status = 'resolved',
         resolved_at = $2, resolved_by_person_id = $3, resolution_notes = $4,
         cost_implication_ngn = $5, updated_at = $2
       WHERE incident_id = $1`,
      [incidentId, this.now(), actorPersonId, String(body.resolution_notes), cost]
    );
    const updated = await this.getIncident(incidentId);
    await this.ops.audit("incident.resolved", "incident", incidentId, incident, updated, actorPersonId);
    return updated;
  }

  // ---------------------------------------------------------- inspections

  async listInspections(filters: { vehicle_id?: string; review_status?: string }, scope: OpsDataScope = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(filters)) {
      if (!value) continue;
      params.push(value);
      clauses.push(`n.${key} = $${params.length}`);
    }
    this.amoebaScopeClause(clauses, params, scope, "n.amoeba_id");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT n.*, v.plate AS vehicle_plate, v.vehicle_type
       FROM ops_vehicle_inspections n
       JOIN ops_vehicles v ON v.vehicle_id = n.vehicle_id
       ${where}
       ORDER BY n.inspected_at DESC
       LIMIT 300`,
      params
    );
  }

  async createInspection(body: RecordBody, actorPersonId: string) {
    const vehicle = await this.db.one<any>("SELECT * FROM ops_vehicles WHERE vehicle_id = $1", [String(body.vehicle_id || "")]);
    if (!vehicle) throw new NotFoundException("Vehicle not found.");
    const condition = String(body.condition || "");
    if (!["ok", "minor_issues", "needs_repair"].includes(condition)) {
      throw new BadRequestException("condition must be 'ok', 'minor_issues', or 'needs_repair'.");
    }
    if (condition === "needs_repair" && !body.notes && !Array.isArray(body.issue_categories)) {
      throw new BadRequestException("A needs_repair inspection requires issue_categories or notes.");
    }
    const timestamp = this.now();
    const inspection = {
      inspection_id: this.id("inspection"),
      vehicle_id: vehicle.vehicle_id,
      amoeba_id: vehicle.amoeba_id,
      inspected_by_person_id: actorPersonId,
      odometer_km: body.odometer_km === undefined || body.odometer_km === null || body.odometer_km === "" ? null : this.amount(body.odometer_km, "odometer_km"),
      fuel_level_pct: body.fuel_level_pct === undefined || body.fuel_level_pct === null || body.fuel_level_pct === "" ? null : this.amount(body.fuel_level_pct, "fuel_level_pct"),
      condition,
      issue_categories: Array.isArray(body.issue_categories) ? body.issue_categories.map(String) : [],
      notes: body.notes ? String(body.notes).slice(0, 500) : null,
      media_ids: await this.mediaIds(body.media_ids),
      review_status: condition === "ok" ? "not_required" : "pending",
      inspected_at: timestamp,
      created_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_vehicle_inspections
       (inspection_id, vehicle_id, amoeba_id, inspected_by_person_id, odometer_km, fuel_level_pct,
        condition, issue_categories, notes, media_ids, review_status, inspected_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      Object.values(inspection)
    );
    await this.ops.audit("inspection.submitted", "inspection", inspection.inspection_id, null, inspection, actorPersonId);
    return inspection;
  }

  async reviewInspection(inspectionId: string, body: RecordBody, actorPersonId: string) {
    const inspection = await this.db.one<any>(
      "SELECT * FROM ops_vehicle_inspections WHERE inspection_id = $1",
      [inspectionId]
    );
    if (!inspection) throw new NotFoundException("Inspection not found.");
    if (inspection.review_status !== "pending") throw new ConflictException("This inspection has no pending review.");
    const decision = String(body.decision || "");
    if (!["approved", "follow_up"].includes(decision)) {
      throw new BadRequestException("decision must be 'approved' or 'follow_up'.");
    }
    await this.db.exec(
      `UPDATE ops_vehicle_inspections SET review_status = $2,
         reviewed_at = $3, reviewed_by_person_id = $4, review_note = $5
       WHERE inspection_id = $1`,
      [inspectionId, decision, this.now(), actorPersonId, body.note ? String(body.note) : null]
    );
    const updated = await this.db.one<any>("SELECT * FROM ops_vehicle_inspections WHERE inspection_id = $1", [inspectionId]);
    await this.ops.audit(`inspection.${decision}`, "inspection", inspectionId, inspection, updated, actorPersonId);
    return updated;
  }

  async inspectionCompliance(scope: OpsDataScope = {}) {
    const clauses: string[] = ["v.status = 'active'"];
    const params: unknown[] = [];
    this.amoebaScopeClause(clauses, params, scope, "v.amoeba_id");
    const rows = await this.db.many<any>(
      `SELECT v.vehicle_id, v.plate, v.vehicle_type, v.amoeba_id, v.assigned_operator_id,
              MAX(n.inspected_at) AS last_inspected_at
       FROM ops_vehicles v
       LEFT JOIN ops_vehicle_inspections n ON n.vehicle_id = v.vehicle_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY v.vehicle_id, v.plate, v.vehicle_type, v.amoeba_id, v.assigned_operator_id
       ORDER BY MAX(n.inspected_at) ASC NULLS FIRST`,
      params
    );
    const policy = await this.fleetPolicy();
    const intervalHours = Number(policy?.inspection_interval_hours || 48);
    const cutoff = Date.now() - intervalHours * 3600 * 1000;
    const vehicles = rows.map((row) => ({
      ...row,
      inspection_status: !row.last_inspected_at
        ? "never_inspected"
        : new Date(row.last_inspected_at).getTime() < cutoff
          ? "overdue"
          : "current"
    }));
    const current = vehicles.filter((row) => row.inspection_status === "current").length;
    return {
      total_active_vehicles: vehicles.length,
      current,
      overdue: vehicles.length - current,
      compliance_pct: vehicles.length ? Math.round((current / vehicles.length) * 1000) / 10 : null,
      inspection_interval_hours: intervalHours,
      service_interval_days: Number(policy?.service_interval_days || 14),
      vehicles
    };
  }

  // ---------------------------------------------------------- maintenance

  async listMaintenanceReports(filters: { status?: string; vehicle_id?: string; operator_id?: string }, scope: OpsDataScope = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(filters)) {
      if (!value) continue;
      params.push(value);
      clauses.push(`m.${key} = $${params.length}`);
    }
    this.amoebaScopeClause(clauses, params, scope, "v.amoeba_id");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT m.*, v.plate AS vehicle_plate, v.amoeba_id, o.person_id
       FROM ops_maintenance_reports m
       JOIN ops_vehicles v ON v.vehicle_id = m.vehicle_id
       LEFT JOIN ops_operators o ON o.operator_id = m.operator_id
       ${where}
       ORDER BY m.created_at DESC
       LIMIT 300`,
      params
    );
  }

  async createMaintenanceReport(body: RecordBody, actorPersonId: string) {
    const vehicle = await this.db.one<any>("SELECT * FROM ops_vehicles WHERE vehicle_id = $1", [String(body.vehicle_id || "")]);
    if (!vehicle) throw new NotFoundException("Vehicle not found.");
    const category = String(body.category || "");
    if (!maintenanceCategories.includes(category)) {
      throw new BadRequestException(`category must be one of: ${maintenanceCategories.join(", ")}.`);
    }
    const timestamp = this.now();
    const report = {
      maintenance_id: this.id("maintenance"),
      operator_id: body.operator_id ? String(body.operator_id) : vehicle.assigned_operator_id || null,
      vehicle_id: vehicle.vehicle_id,
      category,
      description: body.description ? String(body.description).slice(0, 200) : null,
      media_ids: await this.mediaIds(body.media_ids),
      status: "open",
      cost_ngn: null,
      resolution_notes: null,
      reported_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_maintenance_reports
       (maintenance_id, operator_id, vehicle_id, category, description, media_ids, status,
        cost_ngn, resolution_notes, reported_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        report.maintenance_id, report.operator_id, report.vehicle_id, report.category,
        report.description, report.media_ids, report.status, report.cost_ngn,
        report.resolution_notes, report.reported_by_person_id, report.created_at, report.updated_at
      ]
    );
    await this.ops.audit("maintenance.reported", "maintenance", report.maintenance_id, null, report, actorPersonId);
    return report;
  }

  async updateMaintenanceStatus(maintenanceId: string, body: RecordBody, actorPersonId: string) {
    const report = await this.db.one<any>("SELECT * FROM ops_maintenance_reports WHERE maintenance_id = $1", [maintenanceId]);
    if (!report) throw new NotFoundException("Maintenance report not found.");
    const status = String(body.status || "");
    if (!["open", "in_repair", "resolved"].includes(status)) {
      throw new BadRequestException("status must be 'open', 'in_repair', or 'resolved'.");
    }
    const timestamp = this.now();
    const cost = body.cost_ngn === undefined || body.cost_ngn === null || body.cost_ngn === ""
      ? report.cost_ngn
      : this.amount(body.cost_ngn, "cost_ngn");
    await this.db.exec(
      `UPDATE ops_maintenance_reports SET status = $2, cost_ngn = $3,
         resolution_notes = COALESCE($4, resolution_notes),
         resolved_at = CASE WHEN $2 = 'resolved' THEN $5::timestamptz ELSE resolved_at END,
         resolved_by_person_id = CASE WHEN $2 = 'resolved' THEN $6 ELSE resolved_by_person_id END,
         updated_at = $5
       WHERE maintenance_id = $1`,
      [maintenanceId, status, cost, body.resolution_notes ? String(body.resolution_notes) : null, timestamp, actorPersonId]
    );
    const updated = await this.db.one<any>("SELECT * FROM ops_maintenance_reports WHERE maintenance_id = $1", [maintenanceId]);
    await this.ops.audit("maintenance.status_changed", "maintenance", maintenanceId, report, updated, actorPersonId);
    return updated;
  }

  // ------------------------------------------------------------- expenses

  async listExpenses(filters: { period_start?: string; period_end?: string; amoeba_id?: string; category?: string }, scope: OpsDataScope = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.period_start) {
      params.push(this.date(filters.period_start, "period_start"));
      clauses.push(`e.expense_date >= $${params.length}`);
    }
    if (filters.period_end) {
      params.push(this.date(filters.period_end, "period_end"));
      clauses.push(`e.expense_date <= $${params.length}`);
    }
    if (filters.category) {
      params.push(filters.category);
      clauses.push(`e.category = $${params.length}`);
    }
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`e.amoeba_id = $${params.length}`);
    }
    if (!scope.unrestricted) {
      const inner: string[] = [];
      this.amoebaScopeClause(inner, params, scope, "e.amoeba_id");
      clauses.push(`(e.amoeba_id IS NULL OR ${inner.join(" AND ") || "TRUE"})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(
      `SELECT e.* FROM ops_expenses e ${where} ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 500`,
      params
    );
  }

  async createExpense(body: RecordBody, actorPersonId: string) {
    const category = String(body.category || "");
    if (!expenseCategories.includes(category)) {
      throw new BadRequestException(`category must be one of: ${expenseCategories.join(", ")}.`);
    }
    const allocation = String(body.allocation || (body.amoeba_id ? "direct" : "central"));
    if (!["direct", "central"].includes(allocation)) throw new BadRequestException("allocation must be 'direct' or 'central'.");
    if (allocation === "direct" && !body.amoeba_id) throw new BadRequestException("A direct expense requires amoeba_id.");
    if (allocation === "central") {
      const covered = await this.costs.duplicateOf(category, this.date(body.expense_date, "expense_date"));
      if (covered) {
        throw new BadRequestException(`${covered} already covers company-wide ${category} on this date, so this would be counted twice. Raise that figure instead, charge the expense to one amoeba, or use the category "other" for a one-off.`);
      }
    }
    const timestamp = this.now();
    const expense = {
      expense_id: this.id("expense"),
      expense_date: this.date(body.expense_date, "expense_date"),
      amoeba_id: allocation === "central" ? null : String(body.amoeba_id),
      category,
      description: body.description ? String(body.description).slice(0, 300) : null,
      amount_ngn: this.amount(body.amount_ngn, "amount_ngn"),
      allocation,
      evidence_reference: body.evidence_reference ? String(body.evidence_reference) : null,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_expenses
       (expense_id, expense_date, amoeba_id, category, description, amount_ngn, allocation,
        evidence_reference, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      Object.values(expense)
    );
    await this.ops.audit("expense.recorded", "expense", expense.expense_id, null, expense, actorPersonId);
    return expense;
  }

  // ------------------------------------------------ transfer price events

  async listTransferPriceEvents(filters: { period_start?: string; period_end?: string }, scope: OpsDataScope = {}) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.period_start) {
      params.push(this.date(filters.period_start, "period_start"));
      clauses.push(`t.event_date >= $${params.length}`);
    }
    if (filters.period_end) {
      params.push(this.date(filters.period_end, "period_end"));
      clauses.push(`t.event_date <= $${params.length}`);
    }
    if (!scope.unrestricted) {
      const inner: string[] = [];
      this.amoebaScopeClause(inner, params, scope, "t.from_amoeba_id");
      const fromClause = inner.pop();
      const inner2: string[] = [];
      this.amoebaScopeClause(inner2, params, scope, "t.to_amoeba_id");
      const toClause = inner2.pop();
      clauses.push(`(${fromClause || "FALSE"} OR ${toClause || "FALSE"})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.many(`SELECT t.* FROM ops_transfer_price_events t ${where} ORDER BY t.event_date DESC LIMIT 500`, params);
  }

  async createTransferPriceEvent(body: RecordBody, actorPersonId: string) {
    for (const field of ["event_date", "from_amoeba_id", "to_amoeba_id", "amount_ngn"]) {
      if (body[field] === undefined || body[field] === null || body[field] === "") {
        throw new BadRequestException(`${field} is required.`);
      }
    }
    if (body.from_amoeba_id === body.to_amoeba_id) {
      throw new BadRequestException("from_amoeba_id and to_amoeba_id must differ.");
    }
    if (body.external_event_id) {
      const existing = await this.db.one<any>(
        "SELECT * FROM ops_transfer_price_events WHERE external_event_id = $1",
        [String(body.external_event_id)]
      );
      if (existing) return existing;
    }
    const event = {
      transfer_price_event_id: this.id("transfer"),
      external_event_id: body.external_event_id ? String(body.external_event_id) : null,
      event_date: this.date(body.event_date, "event_date"),
      from_amoeba_id: String(body.from_amoeba_id),
      to_amoeba_id: String(body.to_amoeba_id),
      amount_ngn: this.amount(body.amount_ngn, "amount_ngn"),
      description: body.description ? String(body.description).slice(0, 300) : null,
      source_system: String(body.source_system || "tms"),
      recorded_by_person_id: actorPersonId,
      created_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_transfer_price_events
       (transfer_price_event_id, external_event_id, event_date, from_amoeba_id, to_amoeba_id,
        amount_ngn, description, source_system, recorded_by_person_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      Object.values(event)
    );
    await this.ops.audit("transfer_price_event.recorded", "transfer_price_event", event.transfer_price_event_id, null, event, actorPersonId);
    return event;
  }

  // ------------------------------------------------------------------ P&L

  async profitAndLoss(filters: { period_start?: string; period_end?: string; amoeba_id?: string }, scope: OpsDataScope = {}) {
    const periodEnd = filters.period_end ? this.date(filters.period_end, "period_end") : this.ops.lagosDate();
    const periodStart = filters.period_start ? this.date(filters.period_start, "period_start") : periodEnd;
    if (periodStart > periodEnd) throw new BadRequestException("period_start must not be after period_end.");

    const perfClauses: string[] = ["r.record_date BETWEEN $1 AND $2", "o.is_test = false"];
    const perfParams: unknown[] = [periodStart, periodEnd];
    if (filters.amoeba_id) {
      perfParams.push(filters.amoeba_id);
      perfClauses.push(`o.amoeba_id = $${perfParams.length}`);
    }
    this.operatorScopeClause(perfClauses, perfParams, scope);
    const performance = await this.db.many<any>(
      `SELECT o.amoeba_id,
              SUM(r.net_earnings_ngn) AS net_earnings_ngn,
              SUM(r.ride_revenue_ngn) AS ride_revenue_ngn,
              SUM(r.hours_online) AS hours_online,
              SUM(r.trips_completed) AS trips_completed,
              COUNT(DISTINCT r.operator_id) AS operators_with_activity,
              COUNT(DISTINCT r.record_date) AS active_days
       FROM ops_platform_daily_records r
       JOIN ops_operators o ON o.operator_id = r.operator_id
       WHERE ${perfClauses.join(" AND ")}
       GROUP BY o.amoeba_id`,
      perfParams
    );

    const headcount = await this.db.many<any>(
      `SELECT amoeba_id, COUNT(*) AS active_operators
       FROM ops_operators WHERE operator_status = 'active' AND is_test = false GROUP BY amoeba_id`
    );

    const targetRows = await this.db.many<any>(
      `SELECT o.amoeba_id, SUM(o.daily_revenue_target_ngn) AS daily_target_ngn
       FROM ops_operators o WHERE o.operator_status = 'active' AND o.is_test = false GROUP BY o.amoeba_id`
    );

    const directExpenses = await this.db.many<any>(
      `SELECT amoeba_id, category, SUM(amount_ngn) AS amount_ngn
       FROM ops_expenses
       WHERE expense_date BETWEEN $1 AND $2 AND amoeba_id IS NOT NULL
       GROUP BY amoeba_id, category`,
      [periodStart, periodEnd]
    );

    const centralExpenses = await this.db.many<any>(
      `SELECT category, expense_date, amount_ngn
       FROM ops_expenses
       WHERE expense_date BETWEEN $1 AND $2 AND (amoeba_id IS NULL OR allocation = 'central')`,
      [periodStart, periodEnd]
    );
    const figures = await this.costs.forPeriod(periodStart, periodEnd);

    const maintenanceCosts = await this.db.many<any>(
      `SELECT v.amoeba_id, SUM(m.cost_ngn) AS amount_ngn
       FROM ops_maintenance_reports m
       JOIN ops_vehicles v ON v.vehicle_id = m.vehicle_id
       WHERE m.status = 'resolved' AND m.cost_ngn IS NOT NULL
         AND m.resolved_at::date BETWEEN $1 AND $2
       GROUP BY v.amoeba_id`,
      [periodStart, periodEnd]
    );

    // Incident cost enters P&L on the same footing as maintenance: only a
    // resolved incident with a recorded cost, dated by resolved_at — the
    // cost lands when the matter is closed, not while it is still open.
    const incidentCosts = await this.db.many<any>(
      `SELECT o.amoeba_id, SUM(i.cost_implication_ngn) AS amount_ngn
       FROM ops_incidents i
       JOIN ops_operators o ON o.operator_id = i.operator_id
       WHERE i.status = 'resolved' AND i.cost_implication_ngn IS NOT NULL
         AND i.resolved_at::date BETWEEN $1 AND $2
       GROUP BY o.amoeba_id`,
      [periodStart, periodEnd]
    );
    // Accidents are their own record but the same kind of cost, on the same
    // footing: a closed accident's vehicle damage, dated by when it was closed.
    const accidentCosts = await this.db.many<any>(
      `SELECT o.amoeba_id, SUM(a.vehicle_damage_cost_ngn) AS amount_ngn
       FROM ops_accidents a
       JOIN ops_operators o ON o.operator_id = a.operator_id
       WHERE a.status = 'closed' AND a.vehicle_damage_cost_ngn IS NOT NULL
         AND a.closed_at::date BETWEEN $1 AND $2
       GROUP BY o.amoeba_id`,
      [periodStart, periodEnd]
    );

    const transferEvents = await this.db.many<any>(
      `SELECT from_amoeba_id, to_amoeba_id, SUM(amount_ngn) AS amount_ngn
       FROM ops_transfer_price_events
       WHERE event_date BETWEEN $1 AND $2
       GROUP BY from_amoeba_id, to_amoeba_id`,
      [periodStart, periodEnd]
    );

    const totalHeadcount = headcount.reduce((sum, row) => sum + Number(row.active_operators), 0);
    // An expense typed in before its daily figure existed is not charged again.
    let centralTotal = 0;
    let alreadyCovered = 0;
    for (const row of centralExpenses) {
      if (figures.covers(row.category, row.expense_date)) alreadyCovered += Number(row.amount_ngn);
      else centralTotal += Number(row.amount_ngn);
    }

    const amoebaIds = new Set<string>([
      ...performance.map((row) => row.amoeba_id),
      ...headcount.map((row) => row.amoeba_id),
      ...([...figures.by_amoeba.keys()] as string[])
    ]);
    if (filters.amoeba_id) {
      for (const id of [...amoebaIds]) if (id !== filters.amoeba_id) amoebaIds.delete(id);
    }

    const dayCount = Math.round((Date.parse(`${periodEnd}T00:00:00Z`) - Date.parse(`${periodStart}T00:00:00Z`)) / 86400000) + 1;

    const deliveryByAmoeba = await this.deliveries.amoebaDeliveryTotals(periodStart, periodEnd);
    for (const amoebaId of deliveryByAmoeba.keys()) {
      if (!filters.amoeba_id || amoebaId === filters.amoeba_id) amoebaIds.add(amoebaId);
    }
    // A manager limited to some amoebas sees only those: rows now carry pay.
    if (!scope.unrestricted) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      this.operatorScopeClause(clauses, params, scope);
      const visible = new Set<string>([
        ...(scope.amoeba_ids || []),
        ...(await this.db.many<any>(`SELECT DISTINCT o.amoeba_id FROM ops_operators o WHERE ${clauses.join(" AND ")}`, params)).map((row) => row.amoeba_id)
      ]);
      for (const id of [...amoebaIds]) if (!visible.has(id)) amoebaIds.delete(id);
    }

    const rows = [...amoebaIds].sort().map((amoebaId) => {
      const perf = performance.find((row) => row.amoeba_id === amoebaId);
      const operators = Number(headcount.find((row) => row.amoeba_id === amoebaId)?.active_operators || 0);
      const netEarnings = Number(perf?.net_earnings_ngn || 0);
      const hours = Number(perf?.hours_online || 0);
      const expenseBreakdown = directExpenses
        .filter((row) => row.amoeba_id === amoebaId)
        .map((row) => ({ category: row.category, amount_ngn: Number(row.amount_ngn) }));
      const directTotal = expenseBreakdown.reduce((sum, row) => sum + row.amount_ngn, 0);
      const maintenance = Number(maintenanceCosts.find((row) => row.amoeba_id === amoebaId)?.amount_ngn || 0);
      const incident = Number(incidentCosts.find((row) => row.amoeba_id === amoebaId)?.amount_ngn || 0)
        + Number(accidentCosts.find((row) => row.amoeba_id === amoebaId)?.amount_ngn || 0);
      const headcountShare = totalHeadcount ? operators / totalHeadcount : 0;
      const centralAllocation = centralTotal * headcountShare;
      const overhead = figures.overhead_ngn * headcountShare;
      const adminStaff = figures.admin_staff_ngn * headcountShare;
      const pay = figures.by_amoeba.get(amoebaId) || { rider_pay_ngn: 0, driver_pay_ngn: 0, daily_bonuses_ngn: 0, accrued_monthly_pay_ngn: 0 };
      const transferCredits = transferEvents
        .filter((row) => row.from_amoeba_id === amoebaId)
        .reduce((sum, row) => sum + Number(row.amount_ngn), 0);
      const transferCharges = transferEvents
        .filter((row) => row.to_amoeba_id === amoebaId)
        .reduce((sum, row) => sum + Number(row.amount_ngn), 0);
      const delivery = deliveryByAmoeba.get(amoebaId) || { contract: 0, allocated: 0, delivered: 0 };
      // Delivery revenue enters P&L at contract price; the allocated value is
      // the operator-facing figure, and the spread is company margin.
      const grossPnl = netEarnings + delivery.contract - directTotal - maintenance - incident - centralAllocation
        - overhead - adminStaff - pay.rider_pay_ngn - pay.driver_pay_ngn - pay.daily_bonuses_ngn + transferCredits - transferCharges;
      const dailyTarget = Number(targetRows.find((row) => row.amoeba_id === amoebaId)?.daily_target_ngn || 0);
      const periodTarget = dailyTarget * dayCount;
      return {
        amoeba_id: amoebaId,
        period_start: periodStart,
        period_end: periodEnd,
        active_operators: operators,
        operators_with_activity: Number(perf?.operators_with_activity || 0),
        trips_completed: Number(perf?.trips_completed || 0),
        hours_online: Math.round(hours * 100) / 100,
        ride_revenue_ngn: Math.round(Number(perf?.ride_revenue_ngn || 0) * 100) / 100,
        net_earnings_ngn: Math.round(netEarnings * 100) / 100,
        delivery_contract_revenue_ngn: Math.round(delivery.contract * 100) / 100,
        delivery_allocated_value_ngn: Math.round(delivery.allocated * 100) / 100,
        delivery_margin_ngn: Math.round((delivery.contract - delivery.allocated) * 100) / 100,
        packages_delivered: delivery.delivered,
        direct_expenses_ngn: Math.round(directTotal * 100) / 100,
        expense_breakdown: expenseBreakdown,
        maintenance_costs_ngn: Math.round(maintenance * 100) / 100,
        incident_costs_ngn: Math.round(incident * 100) / 100,
        central_allocation_ngn: Math.round(centralAllocation * 100) / 100,
        daily_overhead_ngn: Math.round(overhead * 100) / 100,
        admin_staff_ngn: Math.round(adminStaff * 100) / 100,
        rider_pay_ngn: Math.round(pay.rider_pay_ngn * 100) / 100,
        driver_pay_ngn: Math.round(pay.driver_pay_ngn * 100) / 100,
        daily_bonuses_ngn: Math.round(pay.daily_bonuses_ngn * 100) / 100,
        accrued_monthly_pay_ngn: Math.round(pay.accrued_monthly_pay_ngn * 100) / 100,
        transfer_price_credits_ngn: Math.round(transferCredits * 100) / 100,
        transfer_price_charges_ngn: Math.round(transferCharges * 100) / 100,
        gross_pnl_ngn: Math.round(grossPnl * 100) / 100,
        hourly_pnl_ngn: hours ? Math.round((grossPnl / hours) * 100) / 100 : null,
        period_target_ngn: Math.round(periodTarget * 100) / 100,
        target_attainment_pct: periodTarget ? Math.round((netEarnings / periodTarget) * 1000) / 10 : null
      };
    });

    const totals = rows.reduce(
      (accumulator, row) => ({
        net_earnings_ngn: accumulator.net_earnings_ngn + row.net_earnings_ngn,
        delivery_contract_revenue_ngn: accumulator.delivery_contract_revenue_ngn + row.delivery_contract_revenue_ngn,
        delivery_margin_ngn: accumulator.delivery_margin_ngn + row.delivery_margin_ngn,
        direct_expenses_ngn: accumulator.direct_expenses_ngn + row.direct_expenses_ngn,
        maintenance_costs_ngn: accumulator.maintenance_costs_ngn + row.maintenance_costs_ngn,
        incident_costs_ngn: accumulator.incident_costs_ngn + row.incident_costs_ngn,
        central_allocation_ngn: accumulator.central_allocation_ngn + row.central_allocation_ngn,
        gross_pnl_ngn: accumulator.gross_pnl_ngn + row.gross_pnl_ngn,
        hours_online: accumulator.hours_online + row.hours_online
      }),
      { net_earnings_ngn: 0, delivery_contract_revenue_ngn: 0, delivery_margin_ngn: 0, direct_expenses_ngn: 0, maintenance_costs_ngn: 0, incident_costs_ngn: 0, central_allocation_ngn: 0, gross_pnl_ngn: 0, hours_online: 0 }
    );

    const costTotal = (field: "daily_overhead_ngn" | "admin_staff_ngn" | "rider_pay_ngn" | "driver_pay_ngn" | "daily_bonuses_ngn" | "accrued_monthly_pay_ngn") =>
      Math.round(rows.reduce((sum, row) => sum + row[field], 0) * 100) / 100;

    return {
      period_start: periodStart,
      period_end: periodEnd,
      // False while a figure nobody has entered makes profit look better than it is.
      complete: figures.missing.length === 0,
      missing_costs: figures.missing,
      monthly_pay: figures.monthly_pay,
      central_expenses_ngn: Math.round(centralTotal * 100) / 100,
      central_expenses_already_covered_ngn: Math.round(alreadyCovered * 100) / 100,
      allocation_basis: "active_operator_headcount",
      totals: {
        ...totals,
        net_earnings_ngn: Math.round(totals.net_earnings_ngn * 100) / 100,
        daily_overhead_ngn: costTotal("daily_overhead_ngn"),
        admin_staff_ngn: costTotal("admin_staff_ngn"),
        rider_pay_ngn: costTotal("rider_pay_ngn"),
        driver_pay_ngn: costTotal("driver_pay_ngn"),
        daily_bonuses_ngn: costTotal("daily_bonuses_ngn"),
        accrued_monthly_pay_ngn: costTotal("accrued_monthly_pay_ngn"),
        gross_pnl_ngn: Math.round(totals.gross_pnl_ngn * 100) / 100,
        hourly_pnl_ngn: totals.hours_online ? Math.round((totals.gross_pnl_ngn / totals.hours_online) * 100) / 100 : null
      },
      amoebas: rows
    };
  }

  // ------------------------------------------------------------ leaderboard

  async fleetPolicy() {
    return this.db.one<any>("SELECT * FROM ops_fleet_policy ORDER BY updated_at DESC LIMIT 1");
  }

  async updateFleetPolicy(body: RecordBody, actorPersonId: string) {
    const current = await this.fleetPolicy();
    const next = {
      inspection_interval_hours: Number(body.inspection_interval_hours ?? current.inspection_interval_hours),
      service_interval_days: Number(body.service_interval_days ?? current.service_interval_days)
    };
    if (!(next.inspection_interval_hours >= 1 && next.inspection_interval_hours <= 720)) {
      throw new BadRequestException("inspection_interval_hours must be between 1 and 720.");
    }
    if (!(next.service_interval_days >= 1 && next.service_interval_days <= 365)) {
      throw new BadRequestException("service_interval_days must be between 1 and 365.");
    }
    await this.db.exec(
      `UPDATE ops_fleet_policy SET
        inspection_interval_hours = $2, service_interval_days = $3,
        updated_by_person_id = $4, updated_at = $5
       WHERE policy_id = $1`,
      [current.policy_id, next.inspection_interval_hours, next.service_interval_days, actorPersonId, this.now()]
    );
    const updated = await this.fleetPolicy();
    await this.ops.audit("fleet_policy.updated", "fleet_policy", current.policy_id, current, updated, actorPersonId);
    return updated;
  }

  async leaderboardConfig() {
    return this.db.one<any>("SELECT * FROM ops_leaderboard_config ORDER BY updated_at DESC LIMIT 1");
  }

  async updateLeaderboardConfig(body: RecordBody, actorPersonId: string) {
    const current = await this.leaderboardConfig();
    const weights = {
      acceptance_weight: Number(body.acceptance_weight ?? current.acceptance_weight),
      online_weight: Number(body.online_weight ?? current.online_weight),
      cash_weight: Number(body.cash_weight ?? current.cash_weight),
      revenue_weight: Number(body.revenue_weight ?? current.revenue_weight)
    };
    for (const [field, value] of Object.entries(weights)) {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new BadRequestException(`${field} must be between 0 and 1.`);
    }
    const sum = Object.values(weights).reduce((total, value) => total + value, 0);
    if (Math.abs(sum - 1) > 0.001) throw new BadRequestException("Leaderboard weights must sum to 1.0.");
    await this.db.exec(
      `UPDATE ops_leaderboard_config SET
         acceptance_weight = $2, online_weight = $3, cash_weight = $4, revenue_weight = $5,
         default_timeline = $6, company_wide_visible = $7, updated_by_person_id = $8, updated_at = $9
       WHERE config_id = $1`,
      [
        current.config_id,
        weights.acceptance_weight,
        weights.online_weight,
        weights.cash_weight,
        weights.revenue_weight,
        String(body.default_timeline ?? current.default_timeline),
        body.company_wide_visible === undefined ? current.company_wide_visible : Boolean(body.company_wide_visible),
        actorPersonId,
        this.now()
      ]
    );
    const updated = await this.leaderboardConfig();
    await this.ops.audit("leaderboard_config.updated", "leaderboard_config", current.config_id, current, updated, actorPersonId);
    return updated;
  }

  async leaderboard(
    filters: { period_start?: string; period_end?: string; amoeba_id?: string; sort?: string },
    scope: OpsDataScope = {},
    options: { hideRevenueComponent?: boolean } = {}
  ) {
    const periodEnd = filters.period_end ? this.date(filters.period_end, "period_end") : this.ops.lagosDate();
    const periodStart = filters.period_start ? this.date(filters.period_start, "period_start") : periodEnd;
    if (periodStart > periodEnd) throw new BadRequestException("period_start must not be after period_end.");

    const config = await this.leaderboardConfig();
    const policy = await this.db.one<any>(
      `SELECT expected_hours_per_operator FROM ops_economics_policies
       WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to >= $1)
       ORDER BY effective_from DESC LIMIT 1`,
      [periodEnd]
    );
    const expectedHours = Number(policy?.expected_hours_per_operator || 10);

    const clauses: string[] = ["r.record_date BETWEEN $1 AND $2"];
    const params: unknown[] = [periodStart, periodEnd];
    if (filters.amoeba_id) {
      params.push(filters.amoeba_id);
      clauses.push(`o.amoeba_id = $${params.length}`);
    }
    const visibilityScope = config?.company_wide_visible ? { unrestricted: true } : scope;
    this.operatorScopeClause(clauses, params, visibilityScope);

    const rows = await this.db.many<any>(
      `SELECT o.operator_id, o.person_id, o.amoeba_id, o.operator_type, o.daily_revenue_target_ngn,
              v.plate AS vehicle_plate,
              COUNT(DISTINCT r.record_date) FILTER (WHERE r.trips_total > 0 OR r.hours_online > 0) AS days_worked,
              SUM(r.net_earnings_ngn) AS net_earnings_ngn,
              SUM(r.trips_completed) AS trips_completed,
              SUM(r.hours_online) AS hours_online,
              AVG(r.acceptance_pct) AS acceptance_pct,
              COUNT(*) FILTER (WHERE r.acceptance_pct IS NOT NULL) AS acceptance_samples,
              SUM(CASE WHEN r.trips_completed > 0
                    THEN r.ride_revenue_ngn * r.cash_trips / GREATEST(r.trips_completed, 1)
                    ELSE 0 END) AS expected_cash_ngn
       FROM ops_platform_daily_records r
       JOIN ops_operators o ON o.operator_id = r.operator_id
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY o.operator_id, o.person_id, o.amoeba_id, o.operator_type, o.daily_revenue_target_ngn, v.plate
       HAVING COUNT(DISTINCT r.record_date) FILTER (WHERE r.trips_total > 0 OR r.hours_online > 0) > 0`,
      params
    );

    const remittances = await this.db.many<any>(
      `SELECT operator_id, SUM(amount_ngn) AS remitted_ngn
       FROM ops_cash_transactions
       WHERE paid_at::date BETWEEN $1 AND $2
       GROUP BY operator_id`,
      [periodStart, periodEnd]
    );

    const deliveryTotals = await this.deliveries.operatorAllocatedTotals(periodStart, periodEnd);
    // Delivery-only operators (no platform rows in the window) still belong
    // on the board: synthesize zero platform rows for them.
    for (const [operatorId, delivery] of deliveryTotals) {
      if (rows.some((row: any) => row.operator_id === operatorId)) continue;
      const operator = await this.db.one<any>(
        `SELECT o.operator_id, o.person_id, o.amoeba_id, o.operator_type, o.daily_revenue_target_ngn,
           v.plate AS vehicle_plate
         FROM ops_operators o LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
         WHERE o.operator_id = $1`,
        [operatorId]
      );
      if (!operator) continue;
      rows.push({
        ...operator,
        days_worked: delivery.days.size,
        net_earnings_ngn: 0, trips_completed: 0, hours_online: 0,
        acceptance_pct: null, acceptance_samples: 0, expected_cash_ngn: 0,
        // No platform row in the window: the on-demand (ride-hailing) signal is
        // absent, not zero. Whether that's legitimate (delivery-only day) or a
        // dead feed is something only a supervisor can confirm.
        has_ride_signal: false
      });
    }

    // Supervisor confirmations of "no on-demand this date" for the window. An
    // operator whose every worked (delivery) day is confirmed has their absent
    // ride signal treated as legitimately not-applicable; otherwise it stays
    // flagged as unconfirmed for the manager and supervisor to resolve.
    const confirmationRows = await this.db.many<any>(
      `SELECT operator_id, record_date FROM ops_on_demand_confirmations
       WHERE record_date BETWEEN $1 AND $2`,
      [periodStart, periodEnd]
    );
    const confirmedDays = new Map<string, Set<string>>();
    for (const row of confirmationRows) {
      const key = String(row.operator_id);
      const set = confirmedDays.get(key) || new Set<string>();
      set.add(this.dayKey(row.record_date));
      confirmedDays.set(key, set);
    }

    const round1 = (value: number | null) => value === null ? null : Math.round(value * 10) / 10;
    const entries = rows.map((row) => {
      const daysWorked = Number(row.days_worked);
      const delivery = deliveryTotals.get(row.operator_id);

      // Each component carries a STATE, not just a score:
      //   measured        — real data; scored.
      //   data_gap        — the metric applies (ride activity happened) but its
      //                     figure never arrived; scored 0 and left in the blend
      //                     (a genuine data problem that shouldn't be hidden) and
      //                     flagged for the feed/supervisor to fix.
      //   not_applicable  — the metric genuinely doesn't exist for this window
      //                     (no cash trips, or a supervisor-confirmed delivery-
      //                     only day); held out of the blend, no flag.
      //   unconfirmed     — no on-demand data flowed at all and no supervisor has
      //                     said whether that's real; held out of the blend but
      //                     flagged, because we can't tell delivery-only from a
      //                     dead feed without a human.
      // "No on-demand signal" is NOT a rider type — riders mix on-demand and
      // scheduled, even in one day — so it is decided per window from the data,
      // never from a fixed "delivery rider" flag.
      const hasRideSignal = row.has_ride_signal !== false;
      const confirmed = confirmedDays.get(String(row.operator_id)) || new Set<string>();
      const deliveryDayKeys = delivery ? [...delivery.days] : [];
      const allDeliveryDaysConfirmed = deliveryDayKeys.length > 0
        && deliveryDayKeys.every((day) => confirmed.has(day));
      // State shared by the two on-demand-only components (acceptance, cash) when
      // the ride signal is entirely absent.
      const absentOnDemandState = allDeliveryDaysConfirmed ? "not_applicable" : "unconfirmed";

      // Acceptance — a ride-hailing metric.
      const acceptanceSamples = Number(row.acceptance_samples || 0);
      let acceptanceState: string;
      let acceptanceScore: number | null;
      if (!hasRideSignal) {
        acceptanceState = absentOnDemandState;
        acceptanceScore = null;
      } else if (acceptanceSamples === 0) {
        acceptanceState = "data_gap";
        acceptanceScore = 0;
      } else {
        acceptanceState = "measured";
        acceptanceScore = Math.min(100, Math.max(0, Number(row.acceptance_pct || 0)));
      }

      // Time online — applies to anyone who worked; a low value is a real low.
      const onlineState = daysWorked > 0 ? "measured" : "not_applicable";
      const onlineScore = onlineState === "measured"
        ? Math.min(100, (Number(row.hours_online || 0) / Math.max(1, expectedHours * daysWorked)) * 100)
        : null;

      // Cash receipting — only exists when cash was actually handled.
      const expectedCash = Number(row.expected_cash_ngn || 0);
      const remitted = Number(remittances.find((item) => item.operator_id === row.operator_id)?.remitted_ngn || 0);
      const shortfall = Math.max(0, expectedCash - remitted);
      let cashState: string;
      let cashScore: number | null;
      if (!hasRideSignal) {
        cashState = absentOnDemandState;
        cashScore = null;
      } else if (expectedCash > 0) {
        cashState = "measured";
        cashScore = Math.max(0, 100 * (1 - shortfall / expectedCash));
      } else {
        // Ride activity but no cash trips — nothing to receipt; not a data gap.
        cashState = "not_applicable";
        cashScore = null;
      }

      // Revenue vs target — there is always a target (25/28k + any delivery
      // target), so this component always applies to an operator on the board.
      const dailyTarget = Number(row.daily_revenue_target_ngn || 0);
      const combinedEarnings = Number(row.net_earnings_ngn || 0) + (delivery?.earned || 0);
      const combinedTarget = dailyTarget * daysWorked + (delivery?.target || 0);
      const revenueState = combinedTarget > 0 ? "measured" : "not_applicable";
      const revenueScore = revenueState === "measured" ? Math.min(100, (combinedEarnings / combinedTarget) * 100) : null;

      // Blend measured + data_gap components (data_gap counts its 0 so a real
      // gap drags the score down); hold out not_applicable and unconfirmed and
      // renormalise the remaining weights.
      const scored = (state: string) => state === "measured" || state === "data_gap";
      const parts = [
        { score: acceptanceScore, state: acceptanceState, weight: Number(config.acceptance_weight) },
        { score: onlineScore, state: onlineState, weight: Number(config.online_weight) },
        { score: cashScore, state: cashState, weight: Number(config.cash_weight) },
        { score: revenueScore, state: revenueState, weight: Number(config.revenue_weight) }
      ].filter((part) => scored(part.state) && part.weight > 0) as { score: number; weight: number }[];
      const weightSum = parts.reduce((sum, part) => sum + part.weight, 0);
      const performanceScore = weightSum > 0
        ? parts.reduce((sum, part) => sum + part.weight * part.score, 0) / weightSum
        : 0;

      // Consolidate the honest-to-flag issues for this operator.
      const issues: { component: string; state: string; reason: string }[] = [];
      if (acceptanceState === "data_gap") {
        issues.push({ component: "acceptance", state: "missing", reason: "Ran trips but the acceptance % never imported." });
      }
      if (absentOnDemandState === "unconfirmed" && !hasRideSignal) {
        issues.push({
          component: "on_demand",
          state: "unconfirmed",
          reason: deliveryDayKeys.length
            ? "No on-demand data this period — looks delivery-only; confirm that, or enter the figures."
            : "No on-demand data this period — confirm it, or enter the figures."
        });
      }

      return {
        operator_id: row.operator_id,
        person_id: row.person_id,
        amoeba_id: row.amoeba_id,
        operator_type: row.operator_type,
        vehicle_plate: row.vehicle_plate,
        days_worked: daysWorked,
        net_earnings_ngn: Math.round(Number(row.net_earnings_ngn || 0) * 100) / 100,
        delivery_earnings_allocated_ngn: Math.round((delivery?.earned || 0) * 100) / 100,
        delivery_target_allocated_ngn: Math.round((delivery?.target || 0) * 100) / 100,
        trips_completed: Number(row.trips_completed || 0),
        hours_online: Math.round(Number(row.hours_online || 0) * 100) / 100,
        acceptance_pct: round1(acceptanceScore),
        expected_cash_ngn: Math.round(expectedCash * 100) / 100,
        remitted_ngn: Math.round(remitted * 100) / 100,
        cash_shortfall_ngn: Math.round(shortfall * 100) / 100,
        performance_score: Math.round(performanceScore * 10) / 10,
        components: {
          acceptance_score: round1(acceptanceScore),
          time_online_score: round1(onlineScore),
          cash_receipt_score: round1(cashScore),
          revenue_score: options.hideRevenueComponent ? null : round1(revenueScore)
        },
        component_states: {
          acceptance: acceptanceState,
          time_online: onlineState,
          cash_receipt: cashState,
          revenue: options.hideRevenueComponent ? null : revenueState
        },
        data_quality: {
          confidence: issues.length ? "partial" : "ok",
          has_ride_signal: hasRideSignal,
          issues
        }
      };
    });

    const sortKeys: Record<string, (entry: any) => number> = {
      score: (entry) => entry.performance_score,
      net_earnings: (entry) => entry.net_earnings_ngn,
      acceptance: (entry) => entry.acceptance_pct ?? -1,
      trips: (entry) => entry.trips_completed,
      online: (entry) => entry.hours_online,
      cash: (entry) => entry.components.cash_receipt_score ?? -1
    };
    const sortKey = sortKeys[filters.sort || "score"] ? filters.sort || "score" : "score";
    entries.sort((a, b) => sortKeys[sortKey](b) - sortKeys[sortKey](a));
    const badges = ["gold", "silver", "bronze"];
    entries.forEach((entry: any, index) => {
      entry.rank = index + 1;
      entry.badge = index < 3 ? badges[index] : null;
    });

    // Fleet-wide consolidation so a manager sees the data-quality picture in one
    // place instead of hunting row by row, and knows how much of the board to
    // trust before reading the ranks.
    const summaryRow = (entry: any) => ({
      operator_id: entry.operator_id,
      person_id: entry.person_id,
      amoeba_id: entry.amoeba_id,
      days_worked: entry.days_worked,
      issues: entry.data_quality.issues
    });
    const pipelineGaps = entries.filter((entry: any) =>
      entry.data_quality.issues.some((issue: any) => issue.state === "missing")).map(summaryRow);
    const unconfirmedOnDemand = entries.filter((entry: any) =>
      entry.data_quality.issues.some((issue: any) => issue.state === "unconfirmed")).map(summaryRow);
    const completeOperators = entries.filter((entry: any) => entry.data_quality.confidence === "ok").length;
    const dataQualitySummary = {
      total_operators: entries.length,
      complete_operators: completeOperators,
      completeness_pct: entries.length ? Math.round((completeOperators / entries.length) * 100) : 100,
      pipeline_gaps: pipelineGaps,
      unconfirmed_on_demand: unconfirmedOnDemand
    };

    return {
      period_start: periodStart,
      period_end: periodEnd,
      sort: sortKey,
      expected_hours_per_operator: expectedHours,
      weights: {
        acceptance_weight: Number(config.acceptance_weight),
        online_weight: Number(config.online_weight),
        cash_weight: Number(config.cash_weight),
        revenue_weight: Number(config.revenue_weight)
      },
      company_wide_visible: Boolean(config.company_wide_visible),
      data_quality_summary: dataQualitySummary,
      entries
    };
  }

  // Supervisor confirms an operator had no on-demand (ride-hailing) work on a
  // date — i.e. the absent ride signal is legitimate (delivery-only), not a dead
  // feed. This clears the leaderboard's "unconfirmed" flag for that day. Called
  // from the ops controller; idempotent per (operator, date).
  async confirmNoOnDemand(
    body: { operator_id?: unknown; record_date?: unknown; note?: unknown },
    actorPersonId: string
  ) {
    const operatorId = String(body.operator_id || "");
    if (!operatorId) throw new BadRequestException("operator_id is required.");
    const recordDate = this.date(body.record_date, "record_date");
    const note = body.note == null ? null : String(body.note).slice(0, 500);
    const timestamp = this.now();
    const existing = await this.db.one<any>(
      "SELECT confirmation_id FROM ops_on_demand_confirmations WHERE operator_id = $1 AND record_date = $2",
      [operatorId, recordDate]
    );
    const confirmationId = existing?.confirmation_id || `odc_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
    await this.db.exec(
      `INSERT INTO ops_on_demand_confirmations
         (confirmation_id, operator_id, record_date, status, note, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, 'no_on_demand', $4, $5, $6)
       ON CONFLICT (operator_id, record_date) DO UPDATE
         SET status = 'no_on_demand', note = EXCLUDED.note,
             confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at`,
      [confirmationId, operatorId, recordDate, note, actorPersonId, timestamp]
    );
    await this.ops.audit(
      "on_demand.confirmed_none", "operator", operatorId,
      existing || null, { record_date: recordDate, status: "no_on_demand" }, actorPersonId
    );
    return { confirmation_id: confirmationId, operator_id: operatorId, record_date: recordDate, status: "no_on_demand", confirmed_by: actorPersonId, confirmed_at: timestamp };
  }

  // ------------------------------------------------------------ escalations

  async escalationQueue(scope: OpsDataScope = {}) {
    const alertClauses: string[] = [
      "a.resolution_status IN ('open', 'acknowledged', 'snoozed', 'escalated')",
      "(a.tier >= 2 OR a.escalated_at IS NOT NULL)"
    ];
    const alertParams: unknown[] = [];
    this.operatorScopeClause(alertClauses, alertParams, scope);
    const alerts = await this.db.many<any>(
      `SELECT a.alert_id, a.alert_type, a.tier, a.fired_at, a.resolution_status, a.escalated_at,
              a.escalation_note, a.deviation_reason_code, a.deviation_review_status,
              o.operator_id, o.person_id, o.amoeba_id, o.supervisor_person_id
       FROM ops_alerts a
       JOIN ops_operators o ON o.operator_id = a.operator_id
       WHERE ${alertClauses.join(" AND ")}
       ORDER BY a.fired_at DESC LIMIT 100`,
      alertParams
    );

    const incidentClauses: string[] = ["i.status = 'open'"];
    const incidentParams: unknown[] = [];
    this.operatorScopeClause(incidentClauses, incidentParams, scope);
    const incidents = await this.db.many<any>(
      `SELECT i.incident_id, i.incident_type, i.severity, i.status, i.occurred_at,
              o.operator_id, o.person_id, o.amoeba_id, o.supervisor_person_id
       FROM ops_incidents i
       JOIN ops_operators o ON o.operator_id = i.operator_id
       WHERE ${incidentClauses.join(" AND ")}
       ORDER BY i.occurred_at DESC LIMIT 100`,
      incidentParams
    );
    const escalationMinutes = Number(process.env.INCIDENT_ESCALATION_MINUTES || 30);
    const overdueIncidents = incidents.filter((incident) =>
      incident.severity === "high"
      && Date.now() - new Date(incident.occurred_at).getTime() > escalationMinutes * 60000
    );

    const compliance = await this.inspectionCompliance(scope);
    const overdueInspections = compliance.vehicles.filter((vehicle: any) => vehicle.inspection_status !== "current");

    const today = this.ops.lagosDate();
    const closeoutClauses: string[] = ["o.operator_status = 'active'"];
    const closeoutParams: unknown[] = [today];
    this.operatorScopeClause(closeoutClauses, closeoutParams, scope);
    const missingCloseouts = await this.db.many<any>(
      `SELECT o.amoeba_id, COUNT(*) AS active_operators
       FROM ops_operators o
       WHERE ${closeoutClauses.join(" AND ")}
         AND o.amoeba_id NOT IN (
           SELECT amoeba_id FROM ops_daily_closeouts WHERE record_date = $1
         )
       GROUP BY o.amoeba_id`,
      closeoutParams
    );

    const maintenanceClauses: string[] = ["m.status = 'open'"];
    const maintenanceParams: unknown[] = [];
    this.amoebaScopeClause(maintenanceClauses, maintenanceParams, scope, "v.amoeba_id");
    const openMaintenance = await this.db.many<any>(
      `SELECT m.maintenance_id, m.category, m.created_at, m.media_ids, v.plate AS vehicle_plate, v.amoeba_id
       FROM ops_maintenance_reports m
       JOIN ops_vehicles v ON v.vehicle_id = m.vehicle_id
       WHERE ${maintenanceClauses.join(" AND ")}
       ORDER BY m.created_at ASC LIMIT 100`,
      maintenanceParams
    );

    const inspectionReviewClauses: string[] = ["n.review_status = 'pending'"];
    const inspectionReviewParams: unknown[] = [];
    this.amoebaScopeClause(inspectionReviewClauses, inspectionReviewParams, scope, "n.amoeba_id");
    const pendingInspectionReviews = await this.db.many<any>(
      `SELECT n.inspection_id, n.condition, n.issue_categories, n.notes, n.media_ids,
              n.inspected_at, n.amoeba_id, v.plate AS vehicle_plate
       FROM ops_vehicle_inspections n
       JOIN ops_vehicles v ON v.vehicle_id = n.vehicle_id
       WHERE ${inspectionReviewClauses.join(" AND ")}
       ORDER BY n.inspected_at DESC LIMIT 50`,
      inspectionReviewParams
    );

    return {
      generated_at: this.now(),
      escalated_alerts: alerts,
      high_severity_incidents_unacknowledged: overdueIncidents,
      open_incidents: incidents,
      overdue_inspections: overdueInspections,
      pending_inspection_reviews: pendingInspectionReviews,
      missing_closeouts_today: missingCloseouts,
      open_maintenance_reports: openMaintenance,
      counts: {
        escalated_alerts: alerts.length,
        high_severity_incidents_unacknowledged: overdueIncidents.length,
        open_incidents: incidents.length,
        overdue_inspections: overdueInspections.length,
        missing_closeouts_today: missingCloseouts.length,
        open_maintenance_reports: openMaintenance.length
      }
    };
  }
}
