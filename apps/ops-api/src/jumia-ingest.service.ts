import crypto from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import { DeliveriesImportService } from "./deliveries-import.service.js";
import {
  JumiaConnector, jumiaConfigFromEnv, aggregateJumia, phoneKey,
  type JumiaDay, type JumiaDriverRow, type RiderDayGross
} from "./connectors/jumia.connector.js";

// Jumia is a per-STOP delivery business, so — like Speedaf — operators earn the
// company-controlled ALLOCATED rate per delivered stop (resolved from
// ops_delivery_allocated_prices at read time), NOT the raw fee Jumia pays us.
// Jumia's actual per-stop fee is carried as the batch's contract revenue, so the
// company margin (contract − allocated) is real. Jumia therefore materializes onto
// the shared delivery batch/assignment model under this delivery customer; the old
// platform account is retired (kept inactive only as a data tag on the raw tables).
const PLATFORM_ACCOUNT_ID = "platform_jumia_lagos";
const JUMIA_CUSTOMER_ID = "dcustomer_jumia";
const JUMIA_CUSTOMER_NAME = "Jumia Logistics (Lagos)";
const JUMIA_MANIFEST_REF = "jumia-ingest";

function normNin(value: unknown): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length ? digits : null;
}

@Injectable()
export class JumiaIngestService {
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(DeliveriesImportService) private readonly deliveriesImport: DeliveriesImportService
  ) {}

  configured() {
    return jumiaConfigFromEnv() !== null;
  }

  private newId(prefix: string) {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
  }

  // NOTE: the Jumia tables live here (idempotent, created on first pull) to avoid
  // colliding with a concurrent edit to database.service.ts. Relocate this DDL into
  // DatabaseService.initDb when convenient; CREATE TABLE IF NOT EXISTS makes the move
  // a no-op. The platform-account row is a data seed into the existing accounts table.
  async ensureSchema() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS ops_jumia_packages (
        tracking_number TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL,
        stop_id TEXT NOT NULL,
        service_code TEXT, payment_method TEXT, size TEXT, zone TEXT,
        event_date DATE, node_name TEXT,
        rider_name TEXT, rider_name_norm TEXT,
        operator_id TEXT,
        raw JSONB,
        created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_pkg_stop ON ops_jumia_packages (stop_id);
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_pkg_date ON ops_jumia_packages (event_date);

      CREATE TABLE IF NOT EXISTS ops_jumia_transactions (
        transaction_number TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL,
        invoice_number TEXT, stop_id TEXT NOT NULL,
        transaction_type TEXT, type_norm TEXT, type_level TEXT,
        transaction_date DATE, total_amount_ngn NUMERIC(14,2), notes TEXT,
        is_earning BOOLEAN NOT NULL DEFAULT FALSE,
        raw JSONB,
        created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_txn_stop ON ops_jumia_transactions (stop_id);
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_txn_date ON ops_jumia_transactions (transaction_date);

      CREATE TABLE IF NOT EXISTS ops_jumia_drivers (
        jumia_driver_id TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL,
        first_name TEXT, last_name TEXT, full_name TEXT, full_name_norm TEXT,
        phone TEXT, phone_key TEXT, email TEXT,
        document_id TEXT, status TEXT, active BOOLEAN,
        operator_id TEXT,
        raw JSONB,
        created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_drivers_phone ON ops_jumia_drivers (phone_key);
      CREATE INDEX IF NOT EXISTS idx_ops_jumia_drivers_name ON ops_jumia_drivers (full_name_norm);

      -- Owner guard: a RELATED ENTITY that resolves to >1 rider is held out of the
      -- rollup and recorded here for an ops-admin alert, never silently split.
      CREATE TABLE IF NOT EXISTS ops_jumia_entity_flags (
        stop_id TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL,
        event_date DATE,
        riders JSONB,
        gross_ngn NUMERIC(14,2),
        status TEXT NOT NULL DEFAULT 'open',
        alerted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL
      );
    `);
    // The platform-account row survives only as a data tag on the raw Jumia
    // tables; it is RETIRED (inactive) so Jumia never flows through the
    // ride-platform / daily-record path again. Revenue-sources hides it.
    await this.db.exec(
      `INSERT INTO ops_platform_accounts
        (platform_account_id, platform, display_name, vehicle_type, account_subtype, credentials_key, is_active, created_at, updated_at)
       VALUES ($1, 'jumia', 'Jumia Logistics (Lagos) [retired]', 'motorbike', 'delivery', 'JUMIA_LAGOS', FALSE, NOW(), NOW())
       ON CONFLICT (platform_account_id) DO UPDATE SET is_active = FALSE, updated_at = NOW()`,
      [PLATFORM_ACCOUNT_ID]
    );
    // Jumia as a DELIVERY CUSTOMER: operators earn the allocated rate per stop;
    // contract_price_ngn is 0 because the real company revenue is the actual
    // per-stop fee carried on each assignment (ops_delivery_assignments
    // .contract_revenue_ngn), not a flat per-package price.
    await this.db.exec(
      `INSERT INTO ops_delivery_customers
        (delivery_customer_id, name, contact, notes, contract_price_ngn, status,
         integration_mode, connector_provider, created_at, updated_at)
       VALUES ($1, $2, NULL, $3, 0, 'active', 'api', 'jumia', NOW(), NOW())
       ON CONFLICT (delivery_customer_id) DO NOTHING`,
      [JUMIA_CUSTOMER_ID, JUMIA_CUSTOMER_NAME,
       "Revenue = actual Jumia per-stop fees (carried per assignment); operators earn the allocated per-stop rate."]
    );
  }

  // NIN/phone -> operator_id (exact match only; never infer identity from names).
  private async operatorIdentityIndex(): Promise<{ byNin: Map<string, string>; byPhone: Map<string, string> }> {
    const byNin = new Map<string, string>();
    const byPhone = new Map<string, string>();
    const operators = await this.db.many<any>(
      "SELECT operator_id, person_id FROM ops_operators WHERE operator_status = 'active'"
    );
    const personToOperator = new Map<string, string>(operators.map((o) => [o.person_id, o.operator_id]));
    if (!personToOperator.size) return { byNin, byPhone };
    try {
      const res = await fetch(`${this.foundationBase}/identity/v1/people`, {
        headers: { Authorization: `Bearer ${this.serviceToken}` }
      });
      if (!res.ok) return { byNin, byPhone };
      const body: any = await res.json();
      for (const person of body.data || []) {
        const operatorId = personToOperator.get(person.person_id);
        if (!operatorId) continue;
        const nin = normNin(person.nin);
        const phone = phoneKey(person.phone);
        if (nin && !byNin.has(nin)) byNin.set(nin, operatorId);
        if (phone && !byPhone.has(phone)) byPhone.set(phone, operatorId);
      }
    } catch { /* identity unreachable — everyone falls to quarantine */ }
    return { byNin, byPhone };
  }

  async pull(nominalDate?: string, opts?: { backfillFrom?: string }) {
    const config = jumiaConfigFromEnv();
    if (!config) return { received: 0, mapped: 0, unmapped: 0, auto_mapped: 0, skipped: "not_configured" as const };
    await this.ensureSchema();

    // No active-account gate: ensureSchema() deliberately RETIRES platform_jumia_lagos
    // (is_active=FALSE) — it survives only as a data tag on the raw ops_jumia_* tables.
    // Jumia-as-delivery-customer is gated by jumiaConfigFromEnv()/session above and by
    // the dcustomer_jumia customer; the old is_active check here made pull() bail on
    // every run after the first (it retired the account, then rejected it), so delivery
    // materialization was never reached. (Disable Jumia via config/session or the
    // delivery customer, not the retired account flag.)
    const eventDate = nominalDate || this.ops.lagosDate();
    const connector = new JumiaConnector(config);
    const day: JumiaDay = await connector.pullDay(eventDate, opts);
    const now = new Date().toISOString();

    // 1) Upsert the driver roster and auto-map each driver to an operator by EXACT
    //    phone (then NIN), registering the mapping keyed by the Jumia driver id so
    //    ingestDailyRecords can attribute revenue.
    const identity = await this.operatorIdentityIndex();
    let autoMapped = 0;
    const riderToDriverId = new Map<string, string>();   // rider_name_norm -> jumia_driver_id
    const driverHint = new Map<string, JumiaDriverRow>(); // jumia_driver_id -> roster row
    for (const d of day.drivers) {
      const driverId = d.jumia_driver_id || d.document_id;
      if (!driverId) continue;
      const operatorId = (d.phone_key && identity.byPhone.get(d.phone_key))
        || (d.document_id && identity.byNin.get(normNin(d.document_id)!))
        || null;
      await this.db.exec(
        `INSERT INTO ops_jumia_drivers
          (jumia_driver_id, platform_account_id, first_name, last_name, full_name, full_name_norm,
           phone, phone_key, email, document_id, status, active, operator_id, raw, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
         ON CONFLICT (jumia_driver_id) DO UPDATE SET
           first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name,
           full_name = EXCLUDED.full_name, full_name_norm = EXCLUDED.full_name_norm,
           phone = EXCLUDED.phone, phone_key = EXCLUDED.phone_key, email = EXCLUDED.email,
           document_id = EXCLUDED.document_id, status = EXCLUDED.status, active = EXCLUDED.active,
           operator_id = COALESCE(EXCLUDED.operator_id, ops_jumia_drivers.operator_id),
           raw = EXCLUDED.raw, updated_at = EXCLUDED.updated_at`,
        [driverId, PLATFORM_ACCOUNT_ID, d.first_name, d.last_name, d.full_name, d.full_name_norm,
         d.phone, d.phone_key, d.email, d.document_id, d.status, d.active, operatorId, JSON.stringify(d.raw), now]
      );
      if (d.full_name_norm) riderToDriverId.set(d.full_name_norm, driverId);
      driverHint.set(driverId, d);
      // Jumia is a delivery customer, not a ride platform: the driver->operator
      // link on ops_jumia_drivers IS the attribution (read by the delivery
      // materialization below). No ride-platform registration is created.
      if (operatorId) autoMapped++;
    }

    // 2) Upsert raw packages + transactions (idempotent on their natural keys).
    const earningTypes = connector.earningTypes;
    for (const p of day.packages) {
      if (!p.tracking_number) continue;
      const operatorId = p.rider_name_norm ? await this.operatorForDriverId(riderToDriverId.get(p.rider_name_norm)) : null;
      await this.db.exec(
        `INSERT INTO ops_jumia_packages
          (tracking_number, platform_account_id, stop_id, service_code, payment_method, size, zone,
           event_date, node_name, rider_name, rider_name_norm, operator_id, raw, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
         ON CONFLICT (tracking_number) DO UPDATE SET
           stop_id = EXCLUDED.stop_id, service_code = EXCLUDED.service_code,
           payment_method = EXCLUDED.payment_method, size = EXCLUDED.size, zone = EXCLUDED.zone,
           event_date = EXCLUDED.event_date, node_name = EXCLUDED.node_name,
           rider_name = EXCLUDED.rider_name, rider_name_norm = EXCLUDED.rider_name_norm,
           operator_id = COALESCE(EXCLUDED.operator_id, ops_jumia_packages.operator_id),
           raw = EXCLUDED.raw, updated_at = EXCLUDED.updated_at`,
        [p.tracking_number, PLATFORM_ACCOUNT_ID, p.stop_id, p.service_code, p.payment_method, p.size, p.zone,
         p.event_date, p.node_name, p.rider_name, p.rider_name_norm, operatorId, JSON.stringify(p.raw), now]
      );
    }
    for (const t of day.transactions) {
      if (!t.transaction_number) continue;
      const isEarning = !!(t.type_norm && earningTypes.has(t.type_norm));
      await this.db.exec(
        `INSERT INTO ops_jumia_transactions
          (transaction_number, platform_account_id, invoice_number, stop_id, transaction_type, type_norm,
           type_level, transaction_date, total_amount_ngn, notes, is_earning, raw, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
         ON CONFLICT (transaction_number) DO UPDATE SET
           invoice_number = EXCLUDED.invoice_number, stop_id = EXCLUDED.stop_id,
           transaction_type = EXCLUDED.transaction_type, type_norm = EXCLUDED.type_norm,
           type_level = EXCLUDED.type_level, transaction_date = EXCLUDED.transaction_date,
           total_amount_ngn = EXCLUDED.total_amount_ngn, notes = EXCLUDED.notes,
           is_earning = EXCLUDED.is_earning, raw = EXCLUDED.raw, updated_at = EXCLUDED.updated_at`,
        [t.transaction_number, PLATFORM_ACCOUNT_ID, t.invoice_number, t.stop_id, t.transaction_type, t.type_norm,
         t.type_level, t.transaction_date, t.total_amount_ngn, t.notes, isEarning, JSON.stringify(t.raw), now]
      );
    }

    // 3) Join + aggregate (pure), then act on the three signals.
    const agg = aggregateJumia(day, earningTypes);

    // 3a) Multi-rider guard: record/alert, resolve any entity no longer multi.
    const flaggedStops = new Set(agg.multiRiderEntities.map((e) => e.stop_id));
    for (const e of agg.multiRiderEntities) {
      await this.db.exec(
        `INSERT INTO ops_jumia_entity_flags
          (stop_id, platform_account_id, event_date, riders, gross_ngn, status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'open',$6,$6)
         ON CONFLICT (stop_id) DO UPDATE SET
           event_date = EXCLUDED.event_date, riders = EXCLUDED.riders, gross_ngn = EXCLUDED.gross_ngn,
           status = 'open', updated_at = EXCLUDED.updated_at`,
        [e.stop_id, PLATFORM_ACCOUNT_ID, eventDate, JSON.stringify(e.riders), e.gross_ngn, now]
      );
    }
    // Resolve any flag for this date that is no longer multi-rider. The DB layer
    // JSON-stringifies array params (so a raw JS array reaches PG as "[]" and blows
    // up ANY($1)); pass a joined string and rebuild the array with string_to_array.
    const flaggedStopIds = [...flaggedStops];
    if (flaggedStopIds.length === 0) {
      await this.db.exec(
        "UPDATE ops_jumia_entity_flags SET status='resolved', updated_at=$1 WHERE status='open' AND event_date=$2",
        [now, eventDate]
      );
    } else {
      await this.db.exec(
        "UPDATE ops_jumia_entity_flags SET status='resolved', updated_at=$1 WHERE status='open' AND event_date=$2 AND NOT (stop_id = ANY(string_to_array($3, ',')))",
        [now, eventDate, flaggedStopIds.join(",")]
      );
    }

    // 4) Materialize onto the shared delivery batch/assignment model under the
    //    Jumia delivery customer. Operators earn the ALLOCATED per-stop rate
    //    (resolved at read time, like Speedaf); each assignment carries Jumia's
    //    actual per-stop fees as contract revenue. A rider with no mapped operator
    //    stays uncredited and visible in ops_jumia_drivers (operator_id NULL).
    const mat = await this.materializeDelivery(agg.perRiderDay, "person_system");

    return {
      received: day.packages.length,
      transactions: day.transactions.length,
      drivers: day.drivers.length,
      mapped: mat.credited_operator_days,
      unmapped: mat.uncredited_rider_days,
      auto_mapped: autoMapped,
      multi_rider_entities: agg.multiRiderEntities.length,
      unknown_txn_types: agg.unknownTxnTypes.length,
      orphan_entities: agg.orphanEntities.length,
      revenue_days_rolled: mat.days
    };
  }

  private dayKey(value: unknown): string {
    const text = String(value || "");
    const m = text.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : text;
  }

  // Build per-operator, per-day delivery tallies from the Jumia aggregate and write
  // them onto the shared delivery batch/assignment model (deliveries-import). The
  // owner-chosen unit is the earning STOP (Jumia's own billing unit): assigned =
  // delivered = stop count; contractRevenue = actual summed stop fees (so company
  // margin is real). Operator attribution is the exact driver->operator link on
  // ops_jumia_drivers. Idempotent per day via materializeImportDay.
  private async materializeDelivery(perRiderDay: RiderDayGross[], actorPersonId: string) {
    const driverRows = await this.db.many<any>(
      "SELECT full_name_norm, operator_id FROM ops_jumia_drivers WHERE operator_id IS NOT NULL AND full_name_norm IS NOT NULL"
    );
    const riderToOperator = new Map<string, string>();
    for (const d of driverRows) if (!riderToOperator.has(d.full_name_norm)) riderToOperator.set(d.full_name_norm, String(d.operator_id));
    const operators = await this.db.many<any>(
      "SELECT operator_id, amoeba_id, operator_class FROM ops_operators WHERE operator_status = 'active'"
    );
    const opMeta = new Map<string, { amoebaId: string; operatorClass: string }>();
    for (const o of operators) opMeta.set(String(o.operator_id), { amoebaId: String(o.amoeba_id || ""), operatorClass: String(o.operator_class || "rider") });

    type Tally = { amoebaId: string; assigned: number; delivered: number; failed: number; returned: number; contractRevenue: number };
    const byDate = new Map<string, Map<string, Tally>>();
    const touchedDates = new Set<string>();
    let uncredited = 0;
    for (const r of perRiderDay) {
      if (r.entity_count <= 0) continue;
      const date = this.dayKey(r.event_date);
      touchedDates.add(date);
      const operatorId = r.rider_name_norm ? riderToOperator.get(r.rider_name_norm) : undefined;
      const meta = operatorId ? opMeta.get(operatorId) : undefined;
      if (!operatorId || !meta || !meta.amoebaId) { uncredited++; continue; }
      const perOp = byDate.get(date) || new Map<string, Tally>();
      const t = perOp.get(operatorId) || { amoebaId: meta.amoebaId, assigned: 0, delivered: 0, failed: 0, returned: 0, contractRevenue: 0 };
      t.assigned += r.entity_count;
      t.delivered += r.entity_count;
      t.contractRevenue += r.gross_ngn;
      perOp.set(operatorId, t);
      byDate.set(date, perOp);
    }

    let creditedOperatorDays = 0;
    for (const [date, perOp] of byDate) {
      for (const t of perOp.values()) t.contractRevenue = Math.round(t.contractRevenue * 100) / 100;
      await this.deliveriesImport.materializeImportDay(JUMIA_CUSTOMER_ID, date, JUMIA_MANIFEST_REF, perOp, actorPersonId);
      creditedOperatorDays += perOp.size;
    }
    // A date whose riders all became unmapped still needs its stale assignments
    // cleared — materialize an empty operator set for it.
    for (const date of touchedDates) {
      if (byDate.has(date)) continue;
      await this.deliveriesImport.materializeImportDay(JUMIA_CUSTOMER_ID, date, JUMIA_MANIFEST_REF, new Map(), actorPersonId);
    }
    return { days: touchedDates.size, credited_operator_days: creditedOperatorDays, uncredited_rider_days: uncredited };
  }

  // One-time, idempotent conversion of ALL stored Jumia history from the old
  // pass-through daily-record basis to the allocated delivery model: re-aggregate
  // every stored package/transaction, materialize batches/assignments for every
  // day, then delete the retired platform account's daily records so revenue is
  // never counted twice. Safe to re-run (materialization is per-day idempotent).
  async reconcileHistory() {
    await this.ensureSchema();
    const pkgs = await this.db.many<any>(
      "SELECT stop_id, rider_name, rider_name_norm, event_date FROM ops_jumia_packages WHERE platform_account_id=$1",
      [PLATFORM_ACCOUNT_ID]
    );
    const txns = await this.db.many<any>(
      "SELECT transaction_number, stop_id, transaction_type, type_norm, type_level, total_amount_ngn, transaction_date FROM ops_jumia_transactions WHERE platform_account_id=$1",
      [PLATFORM_ACCOUNT_ID]
    );
    // Rebuild a JumiaDay from the raw store (only the fields aggregateJumia reads)
    // and aggregate across every day at once (perRiderDay is keyed by rider+date).
    const day = {
      packages: pkgs.map((p) => ({
        tracking_number: "", stop_id: String(p.stop_id || ""),
        service_code: null, payment_method: null, size: null, zone: null,
        event_date: this.dayKey(p.event_date), node_name: null,
        rider_name: p.rider_name || null, rider_name_norm: p.rider_name_norm || null, raw: {}
      })),
      transactions: txns.map((t) => ({
        transaction_number: String(t.transaction_number || ""), invoice_number: null,
        stop_id: String(t.stop_id || ""), transaction_type: t.transaction_type || null,
        type_norm: t.type_norm || null, type_level: t.type_level || null,
        transaction_date: this.dayKey(t.transaction_date), total_amount_ngn: Number(t.total_amount_ngn || 0),
        notes: null, raw: {}
      })),
      drivers: []
    } as unknown as JumiaDay;
    const agg = aggregateJumia(day);
    const mat = await this.materializeDelivery(agg.perRiderDay, "person_system");
    const before = await this.db.one<any>(
      "SELECT COUNT(*)::int AS n FROM ops_platform_daily_records WHERE platform_account_id=$1",
      [PLATFORM_ACCOUNT_ID]
    );
    await this.db.exec("DELETE FROM ops_platform_daily_records WHERE platform_account_id=$1", [PLATFORM_ACCOUNT_ID]);
    return { ...mat, packages: pkgs.length, transactions: txns.length, daily_records_deleted: Number(before?.n || 0) };
  }

  private async operatorForDriverId(driverId: string | undefined): Promise<string | null> {
    if (!driverId) return null;
    const row = await this.db.one<any>(
      "SELECT operator_id FROM ops_jumia_drivers WHERE jumia_driver_id = $1", [driverId]);
    return row?.operator_id || null;
  }
}
