import crypto from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import {
  JumiaConnector, jumiaConfigFromEnv, aggregateJumia, phoneKey,
  type JumiaDay, type JumiaDriverRow
} from "./connectors/jumia.connector.js";

const PLATFORM_ACCOUNT_ID = "platform_jumia_lagos";
// Jumia figures are the actual gross delivery fee Jumia pays for a stop. We apply no
// Jumia-specific payout model (owner: "actual gross… doesn't change the generic amount
// we allocate for driver performance"). Net = gross until a standard allocation is set;
// this single constant is the only thing to change if a commission is confirmed.
const COMMISSION_RATE = 0;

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
    @Inject(OpsService) private readonly ops: OpsService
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
    await this.db.exec(
      `INSERT INTO ops_platform_accounts
        (platform_account_id, platform, display_name, vehicle_type, account_subtype, credentials_key, is_active, created_at, updated_at)
       VALUES ($1, 'jumia', 'Jumia Logistics (Lagos)', 'motorbike', 'delivery', 'JUMIA_LAGOS', TRUE, NOW(), NOW())
       ON CONFLICT (platform_account_id) DO NOTHING`,
      [PLATFORM_ACCOUNT_ID]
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

    const account = await this.db.one<any>(
      "SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = $1 AND is_active = TRUE",
      [PLATFORM_ACCOUNT_ID]
    );
    if (!account) return { received: 0, mapped: 0, unmapped: 0, auto_mapped: 0, skipped: "no_active_account" as const };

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
      if (operatorId) {
        try {
          await this.ops.registerPlatform(operatorId, {
            platform_account_id: PLATFORM_ACCOUNT_ID,
            platform_operator_id: driverId,
            registration_status: "active"
          });
          autoMapped++;
        } catch { /* existing/conflicting registration is fine */ }
      }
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

    // 4) Rollup: one record per rider/day keyed by the Jumia driver id, so
    //    ingestDailyRecords resolves the operator (or quarantines + alerts) exactly as
    //    Bolt/inDrive do. Unknown fee types are excluded by the aggregate, not here.
    const byDate = new Map<string, any[]>();
    for (const r of agg.perRiderDay) {
      if (r.gross_ngn <= 0) continue;
      const driverId = riderToDriverId.get(r.rider_name_norm) || r.rider_name; // name hop within Jumia
      const hint = driverHint.get(driverId);
      const gross = Math.round(r.gross_ngn * 100) / 100;
      const net = Math.round(gross * (1 - COMMISSION_RATE) * 100) / 100;
      const record = {
        platform_operator_id: driverId,
        driver_name: hint?.full_name || r.rider_name,
        driver_phone: hint?.phone || null,
        trips_total: r.entity_count,
        trips_completed: r.entity_count,
        trips_cancelled: 0, trips_no_response: 0, trips_rejected: 0,
        ride_revenue_ngn: gross,
        net_earnings_ngn: net,
        booking_fees_ngn: Math.round((gross - net) * 100) / 100,
        cash_trips: 0, card_trips: 0,
        acceptance_pct: null, cancellation_pct: null, completion_pct: 100,
        hours_online: 0, last_seen_at: null, current_status: "checked_out",
        data_quality: "derived",
        provenance: { connector: "jumia", source: "partner_portal", commission_rate: COMMISSION_RATE },
        raw_payload: { rider_name: r.rider_name, stops: r.entity_count, gross, stop_ids: r.stop_ids }
      };
      if (!byDate.has(r.event_date)) byDate.set(r.event_date, []);
      byDate.get(r.event_date)!.push(record);
    }
    // Attribution (operator mapped vs quarantined) is decided inside
    // ingestDailyRecords against the registration table, so take the counts from its
    // result rather than re-guessing them here.
    let mapped = 0, unmapped = 0, revenueDays = 0;
    for (const [recordDate, records] of byDate) {
      try {
        const res: any = await this.ops.ingestDailyRecords(
          { platform_account_id: PLATFORM_ACCOUNT_ID, record_date: recordDate, source: "live", records },
          "person_system"
        );
        mapped += Number(res.records_upserted || 0);
        unmapped += Number(res.records_rejected || 0);
        revenueDays++;
      } catch { /* one bad date shouldn't sink the rest */ }
    }

    return {
      received: day.packages.length,
      transactions: day.transactions.length,
      drivers: day.drivers.length,
      mapped,
      unmapped,
      auto_mapped: autoMapped,
      multi_rider_entities: agg.multiRiderEntities.length,
      unknown_txn_types: agg.unknownTxnTypes.length,
      orphan_entities: agg.orphanEntities.length,
      revenue_days_rolled: revenueDays
    };
  }

  private async operatorForDriverId(driverId: string | undefined): Promise<string | null> {
    if (!driverId) return null;
    const row = await this.db.one<any>(
      "SELECT operator_id FROM ops_jumia_drivers WHERE jumia_driver_id = $1", [driverId]);
    return row?.operator_id || null;
  }
}
