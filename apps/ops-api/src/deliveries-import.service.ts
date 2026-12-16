import { BadRequestException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OpsDataScope } from "./auth.service.js";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import { parseDeliveryExport } from "./xlsx-lite.js";
import { SpeedafConnector, speedafConfigFromEnv } from "./connectors/speedaf.connector.js";
import { integrationVar } from "./integration-env.js";

type RecordBody = Record<string, unknown>;

// Speedaf's Delivery Waybill export has no API behind it, but the columns are
// stable. We ingest the parsed rows (the browser / headless connector does the
// xlsx→rows step) and fold them onto the EXISTING batch/assignment model with
// counts_source = customer_app_import. No parallel data model — the import is
// just another writer of the same counts the supervisor sees.
export type SpeedafRow = {
  waybill_no?: string;
  waybill_status?: string;
  last_scan?: string;
  last_scan_time?: string;
  site_of_last_scan?: string;
  delivery_type?: string;
  courier?: string;
  attempts?: number | string;
};

// Map Speedaf's status vocabulary onto our four count buckets. "Signed" is the
// only POD-closed state; everything still moving is "out" (not yet counted).
function classifyStatus(waybillStatus: string, lastScan: string): "delivered" | "returned" | "exception" | "out" {
  const value = `${waybillStatus} ${lastScan}`.toLowerCase();
  if (value.includes("signed") && !value.includes("abnormal")) return "delivered";
  if (value.includes("return")) return "returned";
  if (value.includes("abnormal") || value.includes("duplicate") || value.includes("self-pickup") || value.includes("self pickup")) {
    return "exception";
  }
  return "out"; // Delivering, To Deliver, In Transit, Picked Up …
}

function normaliseCourier(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normaliseSite(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return text || null;
}

// The delivery platform lumps unproven new drivers (high churn) under a shared
// catch-all courier name — "FLEXI QUTES". Those deliveries are real and stay in
// the raw store for site/finance volume, but they can NEVER be attributed to one
// operator (that would dump the whole pool on a single rider's pay). Pool names
// are recognised and skipped by attribution, and flagged in the courier summary
// so the mapper shows them as an unassigned pool rather than offering to map them.
const POOL_COURIER_NORMS = new Set(
  String(process.env.SPEEDAF_POOL_COURIERS || "flexi qutes,flexiqutes,flexi qute,flexiqute")
    .split(",").map((value) => normaliseCourier(value)).filter(Boolean)
);
function isPoolCourier(courierNorm: string): boolean {
  return POOL_COURIER_NORMS.has(courierNorm);
}

@Injectable()
export class DeliveriesImportService {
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

  private date(value: unknown, field = "batch_date") {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
      throw new BadRequestException(`${field} must be a valid YYYY-MM-DD date.`);
    }
    return text;
  }

  /* ---------------- courier aliases ---------------- */

  async listAliases(customerId?: string) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (customerId) {
      params.push(customerId);
      clauses.push(`al.delivery_customer_id = $${params.length}`);
    }
    return this.db.many(
      `SELECT al.*, o.person_id, o.amoeba_id, o.operator_class
       FROM ops_delivery_courier_aliases al
       JOIN ops_operators o ON o.operator_id = al.operator_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY al.display_seen ASC`,
      params
    );
  }

  async upsertAlias(body: RecordBody, actorPersonId: string) {
    const courierName = String(body.courier_name || body.display_seen || "").trim();
    if (!courierName) throw new BadRequestException("courier_name is required.");
    if (!body.operator_id) throw new BadRequestException("operator_id is required.");
    const courierNorm = normaliseCourier(courierName);
    // Never let a shared pool name be pinned to one rider — it would dump every
    // unproven driver's deliveries onto that person's pay.
    if (isPoolCourier(courierNorm)) {
      throw new BadRequestException(`"${courierName}" is a shared pool name for new/unnamed drivers and can't be mapped to one rider.`);
    }
    const operator = await this.db.one<any>(
      "SELECT operator_id FROM ops_operators WHERE operator_id=$1",
      [String(body.operator_id)]
    );
    if (!operator) throw new NotFoundException("Operator not found.");
    const customerId = body.delivery_customer_id ? String(body.delivery_customer_id) : null;
    // A courier name is only unique within a site, so the alias is site-scoped.
    const site = normaliseSite(body.delivery_site);
    const timestamp = this.now();
    const existing = await this.db.one<any>(
      `SELECT * FROM ops_delivery_courier_aliases
       WHERE courier_norm=$1 AND delivery_customer_id IS NOT DISTINCT FROM $2 AND delivery_site IS NOT DISTINCT FROM $3`,
      [courierNorm, customerId, site]
    );
    if (existing) {
      await this.db.exec(
        "UPDATE ops_delivery_courier_aliases SET operator_id=$2, display_seen=$3, updated_at=$4 WHERE alias_id=$1",
        [existing.alias_id, operator.operator_id, courierName, timestamp]
      );
      const updated = { ...existing, operator_id: operator.operator_id, display_seen: courierName, updated_at: timestamp };
      await this.ops.audit("delivery_courier_alias.updated", "delivery_courier_alias", existing.alias_id, existing, updated, actorPersonId);
      // Re-attribute: the raw store is recomputed for every day this courier
      // touches, which moves credit off the previous operator and onto the new.
      const backfill = await this.backfillCourier(courierNorm, site, customerId, actorPersonId);
      return { ...updated, backfill };
    }
    const record = {
      alias_id: this.id("calias"),
      delivery_customer_id: customerId,
      courier_norm: courierNorm,
      display_seen: courierName,
      operator_id: operator.operator_id,
      delivery_site: site,
      created_by_person_id: actorPersonId,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_delivery_courier_aliases
        (alias_id, delivery_customer_id, courier_norm, display_seen, operator_id, delivery_site, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      Object.values(record)
    );
    await this.ops.audit("delivery_courier_alias.created", "delivery_courier_alias", record.alias_id, null, record, actorPersonId);
    // Credit every delivery this courier already accrued before being mapped.
    const backfill = await this.backfillCourier(courierNorm, site, customerId, actorPersonId);
    return { ...record, backfill };
  }

  private async resolveOperator(customerId: string, site: string | null, courierNorm: string) {
    // A pool courier is never attributed to an operator.
    if (isPoolCourier(courierNorm)) return null;
    // Prefer the alias for this exact site, then a site-agnostic (site-null) one;
    // within that, a customer-specific alias over a global (customer-null) one.
    const row = await this.db.one<any>(
      `SELECT al.operator_id, o.amoeba_id, o.operator_class
       FROM ops_delivery_courier_aliases al
       JOIN ops_operators o ON o.operator_id = al.operator_id
       WHERE al.courier_norm=$1
         AND (al.delivery_customer_id=$2 OR al.delivery_customer_id IS NULL)
         AND (al.delivery_site=$3 OR al.delivery_site IS NULL)
       ORDER BY (al.delivery_site=$3) DESC NULLS LAST, (al.delivery_customer_id=$2) DESC NULLS LAST
       LIMIT 1`,
      [courierNorm, customerId, site]
    );
    return row || null;
  }

  /* ---------------- backfill / recompute from the raw store ----------------
     Attribution (the batch + assignment rows that feed pay / pace / Flexi
     Points via operatorScheduleForDate) is written at import time, and ONLY for
     couriers that are already mapped. A courier mapped *after* their deliveries
     were ingested would otherwise never be credited — exactly the onboarding
     case (a rider delivers for days as a free-text name before anyone maps it).
     So when an alias is created or changed we replay attribution over the raw
     waybill store (ops_speedaf_waybills) for every day that courier appears,
     rebuilding each affected day from scratch. A full per-day recompute (rather
     than an incremental add) makes it idempotent and makes re-mapping correct:
     the old operator's credit for those days falls away, the new one's appears. */

  // Which (customer, date) pairs a courier's stored waybills touch, scoped to the
  // alias's site (and customer when customer-specific). A whole day is then
  // recomputed, so this only decides which days changed.
  private async courierStoreDates(courierNorm: string, site: string | null, aliasCustomerId: string | null) {
    const params: unknown[] = [courierNorm];
    let clause = "w.courier_norm = $1";
    if (aliasCustomerId) { params.push(aliasCustomerId); clause += ` AND w.delivery_customer_id = $${params.length}`; }
    if (site) { params.push(site); clause += ` AND w.delivery_site = $${params.length}`; }
    const rows = await this.db.many<any>(
      `SELECT DISTINCT w.delivery_customer_id, w.batch_date
       FROM ops_speedaf_waybills w WHERE ${clause}`,
      params
    );
    const byCustomer = new Map<string, Set<string>>();
    for (const row of rows) {
      const set = byCustomer.get(row.delivery_customer_id) || new Set<string>();
      set.add(this.dayKey(row.batch_date));
      byCustomer.set(row.delivery_customer_id, set);
    }
    return byCustomer;
  }

  private dayKey(value: unknown): string {
    const text = String(value || "");
    const m = text.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : text;
  }

  // Rebuild the import-owned attribution for one customer on one day from the
  // raw waybill store. Returns per-operator delivered counts actually credited.
  private async reattributeDay(customerId: string, date: string, actorPersonId: string) {
    // 1. Raw tallies for the day, grouped by (courier, site) — a courier name is
    //    only unique within a site.
    const courierRows = await this.db.many<any>(
      `SELECT w.courier_norm, w.delivery_site,
        COUNT(*) AS assigned,
        SUM(CASE WHEN w.status_class='delivered' THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN w.status_class='exception' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN w.status_class='returned' THEN 1 ELSE 0 END) AS returned
       FROM ops_speedaf_waybills w
       WHERE w.delivery_customer_id=$1 AND w.batch_date=$2 AND w.courier_norm IS NOT NULL
       GROUP BY w.courier_norm, w.delivery_site`,
      [customerId, date]
    );

    // 2. Resolve each (courier, site) to one operator and sum per operator (a
    //    rider mapped at two names/sites folds together), tracking amoeba for
    //    batching. Pool couriers resolve to null and stay uncredited.
    const perOperator = new Map<string, { amoebaId: string; assigned: number; delivered: number; failed: number; returned: number; contractRevenue?: number | null }>();
    for (const row of courierRows) {
      const resolved = await this.resolveOperator(customerId, normaliseSite(row.delivery_site), row.courier_norm);
      if (!resolved) continue; // unmapped or pool — stays uncredited
      const entry = perOperator.get(String(resolved.operator_id))
        || { amoebaId: String(resolved.amoeba_id), assigned: 0, delivered: 0, failed: 0, returned: 0 };
      entry.assigned += Number(row.assigned);
      entry.delivered += Number(row.delivered);
      entry.failed += Number(row.failed);
      entry.returned += Number(row.returned);
      perOperator.set(String(resolved.operator_id), entry);
    }

    // 3-6. Materialize the resolved tallies onto the batch/assignment model
    //      (shared with the Jumia delivery bridge; idempotent per customer-day).
    return this.materializeImportDay(customerId, date, "speedaf-import", perOperator, actorPersonId);
  }

  // Shared materialization of one customer-day's attribution onto the
  // batch/assignment model from PRE-RESOLVED per-operator tallies. Used by both
  // the Speedaf waybill reattribution and the Jumia delivery bridge, so every
  // count-based delivery source earns through the same allocated-price path.
  // Idempotent: upserts the operators that belong now (exact counts) and removes
  // import-owned assignments for this manifest that no longer resolve here
  // (re-map / unmap). A tally's `contractRevenue` is the partner's actual company
  // revenue for that operator's deliveries (Jumia's real stop fees); null/omitted
  // falls back to delivered_count * flat contract price (Speedaf / manual).
  async materializeImportDay(
    customerId: string,
    date: string,
    manifestRef: string,
    perOperator: Map<string, { amoebaId: string; assigned: number; delivered: number; failed: number; returned: number; contractRevenue?: number | null }>,
    actorPersonId: string
  ) {
    const existing = await this.db.many<any>(
      `SELECT a.assignment_id, a.operator_id, a.batch_id
       FROM ops_delivery_assignments a
       JOIN ops_delivery_batches b ON b.batch_id = a.batch_id
       WHERE b.delivery_customer_id=$1 AND b.batch_date=$2 AND b.manifest_ref=$3`,
      [customerId, date, manifestRef]
    );
    const receivedByBatch = new Map<string, number>();
    const credited: Array<{ operator_id: string; delivered: number }> = [];
    for (const [operatorId, tally] of perOperator) {
      const batch = await this.importBatchFor(customerId, tally.amoebaId, date, actorPersonId, manifestRef);
      await this.upsertAssignment(batch.batch_id, operatorId, tally, actorPersonId, /* exact */ true, tally.contractRevenue ?? null);
      receivedByBatch.set(batch.batch_id, (receivedByBatch.get(batch.batch_id) || 0) + tally.assigned);
      credited.push({ operator_id: operatorId, delivered: tally.delivered });
    }
    // Remove stale import-owned assignments (an operator that lost the day).
    for (const row of existing) {
      if (perOperator.has(String(row.operator_id))) continue;
      await this.db.exec("DELETE FROM ops_delivery_assignments WHERE assignment_id=$1", [row.assignment_id]);
      await this.ops.audit("delivery_assignment.recompute_removed", "delivery_assignment", row.assignment_id, row, null, actorPersonId);
    }
    // Roll the received/sorted counts back onto each touched batch.
    for (const [batchId, received] of receivedByBatch) {
      await this.db.exec(
        `UPDATE ops_delivery_batches
         SET expected_count = GREATEST(expected_count, $2), received_count = $2,
             sorted_count = GREATEST(sorted_count, $2), updated_at = $3
         WHERE batch_id = $1`,
        [batchId, received, this.now()]
      );
    }
    return credited;
  }

  // Replay attribution for a courier across every stored day it touches, after
  // its alias is created or changed. Returns a compact summary for the UI.
  private async backfillCourier(courierNorm: string, site: string | null, aliasCustomerId: string | null, actorPersonId: string) {
    const byCustomer = await this.courierStoreDates(courierNorm, site, aliasCustomerId);
    let days = 0;
    const operators = new Set<string>();
    for (const [customerId, dates] of byCustomer) {
      for (const date of dates) {
        days += 1;
        const credited = await this.reattributeDay(customerId, date, actorPersonId);
        for (const row of credited) operators.add(row.operator_id);
      }
    }
    // This courier's OWN stored deliveries — the honest "credited" figure for
    // the UI (reattributeDay returns each operator's blended daily total, which
    // can include other couriers that share the rider).
    const ownParams: unknown[] = [courierNorm];
    let ownClause = "courier_norm = $1";
    if (aliasCustomerId) { ownParams.push(aliasCustomerId); ownClause += ` AND delivery_customer_id = $${ownParams.length}`; }
    if (site) { ownParams.push(site); ownClause += ` AND delivery_site = $${ownParams.length}`; }
    const own = await this.db.one<any>(
      `SELECT COUNT(*) FILTER (WHERE status_class='delivered') AS delivered, COUNT(*) AS waybills
       FROM ops_speedaf_waybills WHERE ${ownClause}`,
      ownParams
    );
    return {
      days_reattributed: days,
      delivered_credited: Number(own?.delivered || 0),
      waybills_seen: Number(own?.waybills || 0),
      operators_touched: operators.size
    };
  }

  /* ---------------- import ingest ---------------- */

  async listImports(filters: { date_from?: string; date_to?: string } = {}) {
    const to = this.date(filters.date_to || this.now().slice(0, 10), "date_to");
    const from = this.date(filters.date_from || to, "date_from");
    return this.db.many(
      `SELECT im.*, c.name AS customer_name
       FROM ops_delivery_imports im
       JOIN ops_delivery_customers c ON c.delivery_customer_id = im.delivery_customer_id
       WHERE im.batch_date BETWEEN $1 AND $2
       ORDER BY im.imported_at DESC`,
      [from, to]
    );
  }

  // Find (or make) the import-owned batch for a customer/amoeba/day. Import
  // batches are tagged manifest_ref='speedaf-import' so re-imports reuse them
  // and never collide with a supervisor's manual batch.
  private async importBatchFor(customerId: string, amoebaId: string, batchDate: string, actorPersonId: string, manifestRef = "speedaf-import") {
    const existing = await this.db.one<any>(
      `SELECT * FROM ops_delivery_batches
       WHERE delivery_customer_id=$1 AND amoeba_id=$2 AND batch_date=$3 AND manifest_ref=$4
       LIMIT 1`,
      [customerId, amoebaId, batchDate, manifestRef]
    );
    if (existing) return existing;
    const timestamp = this.now();
    const batch = {
      batch_id: this.id("dbatch"),
      delivery_customer_id: customerId,
      amoeba_id: amoebaId,
      batch_date: batchDate,
      manifest_ref: manifestRef,
      status: "in_progress",
      expected_count: 0,
      received_count: 0,
      sorted_count: 0,
      counts_source: "customer_app_import",
      notes: null,
      created_by_person_id: actorPersonId,
      closed_at: null,
      created_at: timestamp,
      updated_at: timestamp
    };
    await this.db.exec(
      `INSERT INTO ops_delivery_batches
        (batch_id, delivery_customer_id, amoeba_id, batch_date, manifest_ref, status,
         expected_count, received_count, sorted_count, counts_source, notes,
         created_by_person_id, closed_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      Object.values(batch)
    );
    await this.ops.audit("delivery_batch.created", "delivery_batch", batch.batch_id, null, batch, actorPersonId);
    return batch;
  }

  private async upsertAssignment(
    batchId: string,
    operatorId: string,
    counts: { assigned: number; delivered: number; failed: number; returned: number },
    actorPersonId: string,
    exact = false,
    contractRevenue: number | null = null
  ) {
    const timestamp = this.now();
    // Import is authoritative for its own batch: it sets the full count set,
    // overwriting a prior import of the same day (idempotent re-capture).
    // `exact` mode (used by the backfill recompute, where the raw waybill store
    // is the single source of truth) sets assigned_count outright instead of
    // GREATEST — so a count that legitimately shrinks (e.g. a courier was
    // re-mapped away) is reflected rather than frozen at its old high-water mark.
    await this.db.exec(
      `INSERT INTO ops_delivery_assignments
        (assignment_id, batch_id, operator_id, assigned_count, delivered_count, failed_count,
         returned_count, status, counts_source, contract_revenue_ngn, updated_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'customer_app_import',$9,$10,$11,$11)
       ON CONFLICT (batch_id, operator_id) DO UPDATE SET
        assigned_count = ${exact ? "EXCLUDED.assigned_count" : "GREATEST(EXCLUDED.assigned_count, ops_delivery_assignments.assigned_count)"},
        delivered_count = EXCLUDED.delivered_count,
        failed_count = EXCLUDED.failed_count,
        returned_count = EXCLUDED.returned_count,
        status = EXCLUDED.status,
        counts_source = 'customer_app_import',
        contract_revenue_ngn = EXCLUDED.contract_revenue_ngn,
        updated_by_person_id = EXCLUDED.updated_by_person_id,
        updated_at = EXCLUDED.updated_at`,
      [
        this.id("dassign"), batchId, operatorId,
        Math.max(counts.assigned, counts.delivered + counts.failed + counts.returned),
        counts.delivered, counts.failed, counts.returned,
        counts.delivered + counts.failed + counts.returned >= counts.assigned ? "completed" : "out_for_delivery",
        contractRevenue, actorPersonId, timestamp
      ]
    );
  }

  private parseAttempts(value: unknown): number | null {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n) : null;
  }

  // Speedaf's "Last Scan Time" is an Excel serial (e.g. 46287.43, GMT+1). Turn
  // it into an ISO timestamp; fall back to Date.parse for real date strings.
  private excelToIso(value: unknown): string | null {
    const text = String(value ?? "").trim();
    if (!text) return null;
    const serial = Number(text);
    if (Number.isFinite(serial) && serial > 1) {
      const ms = Math.round((serial - 25569) * 86400 * 1000); // Excel epoch 1899-12-30 -> Unix
      const date = new Date(ms);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }

  private async upsertRawWaybill(raw: {
    customerId: string; batchDate: string; importId: string; capturedAt: string;
    waybillNo: string; waybillStatus: string | null; statusClass: string;
    courierNorm: string | null; courierDisplay: string | null; attempts: number | null;
    lastScan: string | null; lastScanAt: string | null; siteOfLastScan: string | null;
    deliverySite: string | null;
  }) {
    await this.db.exec(
      `INSERT INTO ops_speedaf_waybills
        (waybill_row_id, delivery_customer_id, batch_date, waybill_no, waybill_status, status_class,
         courier_norm, courier_display, attempts, last_scan, last_scan_at, site_of_last_scan, delivery_site, import_id, captured_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (delivery_customer_id, batch_date, waybill_no) DO UPDATE SET
        waybill_status = EXCLUDED.waybill_status, status_class = EXCLUDED.status_class,
        courier_norm = EXCLUDED.courier_norm, courier_display = EXCLUDED.courier_display,
        attempts = EXCLUDED.attempts, last_scan = EXCLUDED.last_scan, last_scan_at = EXCLUDED.last_scan_at,
        site_of_last_scan = EXCLUDED.site_of_last_scan, delivery_site = EXCLUDED.delivery_site,
        import_id = EXCLUDED.import_id, captured_at = EXCLUDED.captured_at`,
      [
        this.id("wb"), raw.customerId, raw.batchDate, raw.waybillNo, raw.waybillStatus, raw.statusClass,
        raw.courierNorm, raw.courierDisplay, raw.attempts, raw.lastScan, raw.lastScanAt, raw.siteOfLastScan,
        raw.deliverySite, raw.importId, raw.capturedAt
      ]
    );
  }

  // Per-courier reporting straight from the raw store — works with ZERO
  // mappings. Shows every courier's delivered/attempted counts and, where a
  // mapping exists, the operator it attributes to.
  async courierSummary(filters: { date_from?: string; date_to?: string; customer_id?: string } = {}) {
    const to = this.date(filters.date_to || this.now().slice(0, 10), "date_to");
    const from = this.date(filters.date_from || to, "date_from");
    const params: unknown[] = [from, to];
    const clauses = ["w.batch_date BETWEEN $1 AND $2"];
    if (filters.customer_id) { params.push(filters.customer_id); clauses.push(`w.delivery_customer_id = $${params.length}`); }
    // Grouped per (site, courier): a name is only unique within a site, so the
    // mapper shows and maps each site's courier separately.
    const rows = await this.db.many<any>(
      `SELECT w.delivery_site, w.courier_norm, MAX(w.courier_display) AS courier_display,
        COUNT(*) AS waybills,
        SUM(CASE WHEN w.status_class='delivered' THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN w.status_class='exception' THEN 1 ELSE 0 END) AS exceptions,
        SUM(CASE WHEN w.status_class='returned' THEN 1 ELSE 0 END) AS returned,
        SUM(CASE WHEN w.status_class='out' THEN 1 ELSE 0 END) AS out_for_delivery,
        al.operator_id, o.person_id, o.amoeba_id
       FROM ops_speedaf_waybills w
       LEFT JOIN ops_delivery_courier_aliases al
         ON al.courier_norm = w.courier_norm
         AND (al.delivery_customer_id = w.delivery_customer_id OR al.delivery_customer_id IS NULL)
         AND (al.delivery_site = w.delivery_site OR al.delivery_site IS NULL)
       LEFT JOIN ops_operators o ON o.operator_id = al.operator_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY w.delivery_site, w.courier_norm, al.operator_id, o.person_id, o.amoeba_id
       ORDER BY w.delivery_site NULLS LAST, delivered DESC, waybills DESC`,
      params
    );
    // Flag the shared pool name so the mapper shows it as unassigned volume and
    // never offers to map it to one rider.
    return rows.map((row) => ({ ...row, is_pool: isPoolCourier(String(row.courier_norm || "")) }));
  }

  async importSpeedaf(body: RecordBody, actorPersonId: string, scope: OpsDataScope = {}) {
    if (!body.delivery_customer_id) throw new BadRequestException("delivery_customer_id is required.");
    const customer = await this.db.one<any>(
      "SELECT delivery_customer_id, name FROM ops_delivery_customers WHERE delivery_customer_id=$1 AND status='active'",
      [String(body.delivery_customer_id)]
    );
    if (!customer) throw new BadRequestException("Choose an active delivery customer.");
    const batchDate = this.date(body.batch_date || this.now().slice(0, 10));
    // Accept already-parsed rows, or an .xlsx as base64 (manual upload / pull).
    // An input given but parsing to zero rows is a VALID empty day (no
    // deliveries yet) — not an error; only a missing input is rejected.
    const hasInput = Array.isArray(body.rows) || body.file_base64 !== undefined;
    let rows: SpeedafRow[] = Array.isArray(body.rows) ? (body.rows as SpeedafRow[]) : [];
    if (!rows.length && body.file_base64) {
      try {
        rows = parseDeliveryExport(Buffer.from(String(body.file_base64), "base64")) as SpeedafRow[];
      } catch (error: any) {
        throw new BadRequestException(`Could not read the export file: ${String(error?.message).slice(0, 160)}`);
      }
    }
    if (!rows.length && !hasInput) throw new BadRequestException("Provide export rows or an .xlsx file (file_base64).");
    const captureSource = String(body.capture_source || "manual_upload");
    const importId = this.id("dimport");
    const capturedAt = this.now();

    // STORAGE (always): persist every waybill raw — the system of record —
    // and build per-courier tallies. This does NOT depend on any courier being
    // mapped to an operator; ingestion is separate from attribution.
    // The pull now spans a rolling window, so a row belongs to the day it was
    // actually scanned/signed — NOT the pull date. We bucket every row by its own
    // date (from Last Scan Time, falling back to the pull date when absent) so a
    // package signed today credits today even if created days ago, and so a later
    // re-pull of the same signed waybill updates the same (date, waybill) row in
    // place rather than duplicating it onto the pull date.
    const SEP = "\u0000";
    const lagosDate = (iso: string | null) => {
      if (!iso) return batchDate;
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
      const get = (t: string) => parts.find((p) => p.type === t)?.value;
      const d = `${get("year")}-${get("month")}-${get("day")}`;
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : batchDate;
    };
    type Tally = { assigned: number; delivered: number; failed: number; returned: number; display: string; site: string | null };
    const byKey = new Map<string, Tally>(); // key: `${rowDate}${SEP}${site}${SEP}${courierNorm}`
    const affectedDates = new Set<string>();
    let deliveredTotal = 0;
    let poolWaybills = 0;
    for (const row of rows as any[]) {
      const display = String(row.courier ?? "").trim();
      const norm = normaliseCourier(display);
      const site = normaliseSite(row.delivery_site ?? row.site_of_last_scan);
      // Status + date differ by report schema. The Site Delivery Overview board
      // we pull carries Collection time (= POD / signed), Delivery time and
      // "Returned or Not"; the legacy Delivery Waybill Inquiry carries a Waybill
      // Status + Last Scan. Support both, so manual uploads keep working.
      const isOverview = row.collection_time !== undefined || row.delivery_time !== undefined || row.returned_flag !== undefined;
      let bucket: "delivered" | "returned" | "exception" | "out";
      let lastScanAt: string | null;
      let waybillStatusText: string | null;
      if (isOverview) {
        const returned = /^(yes|y|true|1)$/i.test(String(row.returned_flag ?? "").trim());
        const collected = String(row.collection_time ?? "").trim();
        bucket = returned ? "returned" : collected ? "delivered" : "out";
        lastScanAt = this.excelToIso(collected || row.delivery_time);
        waybillStatusText = returned ? "Return Collection" : collected ? "Signed" : "Delivering";
      } else {
        bucket = classifyStatus(String(row.waybill_status ?? ""), String(row.last_scan ?? ""));
        lastScanAt = this.excelToIso(row.last_scan_time);
        waybillStatusText = String(row.waybill_status ?? "") || null;
      }
      if (bucket === "delivered") deliveredTotal += 1;
      const rowDate = lagosDate(lastScanAt);
      const waybillNo = String(row.waybill_no ?? "").trim();
      if (waybillNo) {
        affectedDates.add(rowDate);
        await this.upsertRawWaybill({
          customerId: customer.delivery_customer_id, batchDate: rowDate, importId, capturedAt,
          waybillNo, waybillStatus: waybillStatusText, statusClass: bucket,
          courierNorm: norm || null, courierDisplay: display || null,
          attempts: this.parseAttempts(row.attempts), lastScan: String(row.last_scan ?? "") || null,
          lastScanAt, siteOfLastScan: String(row.site_of_last_scan ?? "") || null,
          deliverySite: site
        });
      }
      if (!norm) continue;
      if (isPoolCourier(norm)) { poolWaybills += 1; continue; } // raw-stored for site/finance volume, never attributed to a person
      const key = `${rowDate}${SEP}${site ?? ""}${SEP}${norm}`;
      const tally = byKey.get(key) || { assigned: 0, delivered: 0, failed: 0, returned: 0, display, site };
      tally.assigned += 1;
      if (bucket === "delivered") tally.delivered += 1;
      else if (bucket === "exception") tally.failed += 1;
      else if (bucket === "returned") tally.returned += 1;
      byKey.set(key, tally);
    }

    // ATTRIBUTION — rebuild every affected day from the raw store. This is the
    // SAME site-aware, pool-skipping, per-operator-summing recompute the mapper's
    // backfill uses, so a fresh import and a later mapping always agree.
    for (const date of affectedDates) {
      await this.reattributeDay(customer.delivery_customer_id, date, actorPersonId);
    }

    // Summary for the import log + UI: which (site, courier) names are mapped vs
    // still unmapped. Pool names are counted separately, never as "unmapped".
    const matchedCouriers = new Set<string>();
    const unmappedBy = new Map<string, { site: string | null; courier: string; waybills: number }>();
    for (const [key, tally] of byKey) {
      const parts = key.split(SEP);
      const site = parts[1] || null;
      const norm = parts[2];
      const resolved = await this.resolveOperator(customer.delivery_customer_id, site, norm);
      if (resolved) { matchedCouriers.add(`${site ?? ""}${SEP}${norm}`); continue; }
      const uk = `${site ?? ""}${SEP}${norm}`;
      const entry = unmappedBy.get(uk) || { site, courier: tally.display, waybills: 0 };
      entry.waybills += tally.assigned;
      unmappedBy.set(uk, entry);
    }
    const unmapped = [...unmappedBy.values()];
    const matched = matchedCouriers.size;

    const importRecord = {
      import_id: importId,
      delivery_customer_id: customer.delivery_customer_id,
      batch_date: batchDate,
      capture_source: captureSource,
      file_name: body.file_name ? String(body.file_name) : null,
      row_count: rows.length,
      matched_count: matched,
      unmapped_count: unmapped.length,
      delivered_count: deliveredTotal,
      unmapped_couriers: unmapped,
      imported_by_person_id: actorPersonId,
      imported_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_delivery_imports
        (import_id, delivery_customer_id, batch_date, capture_source, file_name, row_count,
         matched_count, unmapped_count, delivered_count, unmapped_couriers, imported_by_person_id, imported_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      Object.values(importRecord)
    );
    await this.ops.audit("delivery_import.speedaf", "delivery_import", importRecord.import_id, null, importRecord, actorPersonId);

    void scope; // scope is enforced at the controller (supervisor+); import writes are amoeba-derived
    return {
      ...importRecord,
      customer_name: customer.name,
      pool_waybills: poolWaybills,
      dates: [...affectedDates]
    };
  }

  // Whether the scheduled headless pull is configured (env-gated, off by default).
  speedafConfigured() {
    return Boolean(speedafConfigFromEnv());
  }

  async speedafHealth() {
    const config = speedafConfigFromEnv();
    if (!config) return { status: "not_configured" as const, detail: "Set SPEEDAF_ACCOUNT/SPEEDAF_PASSWORD to arm the scheduled pull." };
    return new SpeedafConnector(config).healthCheck();
  }

  private async speedafCustomerId(): Promise<string | null> {
    const envCustomerId = integrationVar(process.env, "SPEEDAF_CUSTOMER_ID");
    if (envCustomerId) return envCustomerId;
    const row = await this.db.one<any>(
      "SELECT delivery_customer_id FROM ops_delivery_customers WHERE LOWER(name) LIKE '%speedaf%' AND status='active' ORDER BY created_at ASC LIMIT 1"
    );
    return row?.delivery_customer_id || null;
  }

  // Drives the portal headlessly and ingests today's export. Reuses the exact
  // importSpeedaf pipeline the manual upload uses (capture_source auto_pull).
  async pullSpeedaf(actorPersonId = "person_system", date?: string) {
    const config = speedafConfigFromEnv();
    if (!config) throw new BadRequestException("Speedaf pull is not configured (SPEEDAF_ACCOUNT/SPEEDAF_PASSWORD).");
    const customerId = await this.speedafCustomerId();
    if (!customerId) throw new BadRequestException("No active 'Speedaf' delivery customer found (set SPEEDAF_CUSTOMER_ID or create the customer).");
    // Surface the real failure (missing browser, login/selector drift, timeout)
    // instead of a bare 500 so it can be diagnosed from the API response.
    let pulled: { rows: any[]; file_name: string };
    try {
      pulled = await new SpeedafConnector(config).pullTodayRows();
    } catch (error: any) {
      const detail = String(error?.message || error).slice(0, 400);
      const hint = /Executable doesn'?t exist|install|ENOENT/i.test(detail)
        ? " — run `npx playwright install chromium` on the host."
        : "";
      throw new ServiceUnavailableException(`Speedaf pull failed: ${detail}${hint}`);
    }
    const { rows, file_name } = pulled;
    return this.importSpeedaf(
      { delivery_customer_id: customerId, batch_date: date || this.now().slice(0, 10), file_name, capture_source: "auto_pull", rows },
      actorPersonId
    );
  }
}
