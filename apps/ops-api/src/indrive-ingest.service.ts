import crypto from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import { indriveConfigFromEnv, fetchIndriveSheet, type IndriveOrderRow } from "./connectors/indrive.connector.js";

const PLATFORM_ACCOUNT_ID = "platform_indrive_lagos";
// Our commission on inDrive gross (matches the sheet's income_courier = gmv - 0.13*gmv).
const COMMISSION_RATE = 0.13;

// Normalise a Nigerian phone to its last 10 significant digits, so 2348141045502,
// 08141045502 and +234 814 104 5502 all compare equal.
function normPhone(value: unknown): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.slice(-10);
}
function normNin(value: unknown): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length ? digits : null;
}

@Injectable()
export class IndriveIngestService {
  private readonly foundationBase = process.env.FOUNDATION_API_BASE || "http://127.0.0.1:4010";
  private readonly serviceToken = process.env.FLEXI_SERVICE_TOKEN || "flexi-dev-service-token";

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService
  ) {}

  configured() {
    return indriveConfigFromEnv() !== null;
  }

  private newId(prefix: string) {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
  }

  // Build NIN/phone -> operator_id, joining local operators to foundation identity.
  // Exact match only (project rule: never infer identity from partial/similar names).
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
        const phone = normPhone(person.phone);
        if (nin && !byNin.has(nin)) byNin.set(nin, operatorId);
        if (phone && !byPhone.has(phone)) byPhone.set(phone, operatorId);
      }
    } catch { /* identity unreachable — fall back to quarantine for everyone */ }
    return { byNin, byPhone };
  }

  async pull(nominalDate?: string) {
    const config = indriveConfigFromEnv();
    if (!config) return { received: 0, mapped: 0, unmapped: 0, auto_mapped: 0, skipped: "not_configured" as const };

    const account = await this.db.one<any>(
      "SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = $1 AND is_active = TRUE",
      [PLATFORM_ACCOUNT_ID]
    );
    if (!account) return { received: 0, mapped: 0, unmapped: 0, auto_mapped: 0, skipped: "no_active_account" as const };

    const sheet = await fetchIndriveSheet(config);
    const now = new Date().toISOString();

    // 1) Existing driver_id -> operator_id mappings for this account.
    const mapping = new Map<string, string>();
    for (const row of await this.db.many<any>(
      "SELECT platform_operator_id, operator_id FROM ops_operator_platform_accounts WHERE platform_account_id = $1 AND registration_status IN ('registered','active')",
      [PLATFORM_ACCOUNT_ID]
    )) mapping.set(String(row.platform_operator_id), row.operator_id);

    // 2) Auto-map any unseen driver by EXACT NIN, then EXACT phone.
    const identity = await this.operatorIdentityIndex();
    const driverHints = new Map<string, IndriveOrderRow>();
    for (const order of sheet.orders) if (!driverHints.has(order.driver_id)) driverHints.set(order.driver_id, order);

    let autoMapped = 0;
    for (const [driverId, hint] of driverHints) {
      if (mapping.has(driverId)) continue;
      const operatorId = (hint.nin && identity.byNin.get(normNin(hint.nin)!))
        || (hint.driver_phone && identity.byPhone.get(normPhone(hint.driver_phone)!))
        || null;
      if (!operatorId) continue;
      try {
        await this.ops.registerPlatform(operatorId, {
          platform_account_id: PLATFORM_ACCOUNT_ID,
          platform_operator_id: driverId,
          registration_status: "active"
        });
      } catch { /* a conflicting/existing registration is fine */ }
      mapping.set(driverId, operatorId);
      autoMapped++;
    }

    // 3) Upsert every order (idempotent on order_uuid) with current operator resolution.
    let mapped = 0;
    for (const order of sheet.orders) {
      const operatorId = mapping.get(order.driver_id) || null;
      if (operatorId) mapped++;
      await this.db.exec(
        `INSERT INTO ops_indrive_orders
          (order_uuid, platform_account_id, driver_id, operator_id, order_date, order_timestamp,
           distance_km, gmv_ngn, from_address, to_address, week_start, week_end,
           driver_name, driver_phone, vehicle_plate, raw, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)
         ON CONFLICT (order_uuid) DO UPDATE SET
           operator_id = COALESCE(EXCLUDED.operator_id, ops_indrive_orders.operator_id),
           order_date = EXCLUDED.order_date,
           order_timestamp = EXCLUDED.order_timestamp,
           distance_km = EXCLUDED.distance_km,
           gmv_ngn = COALESCE(EXCLUDED.gmv_ngn, ops_indrive_orders.gmv_ngn),
           from_address = EXCLUDED.from_address,
           to_address = EXCLUDED.to_address,
           week_start = EXCLUDED.week_start,
           week_end = EXCLUDED.week_end,
           driver_name = COALESCE(EXCLUDED.driver_name, ops_indrive_orders.driver_name),
           driver_phone = COALESCE(EXCLUDED.driver_phone, ops_indrive_orders.driver_phone),
           vehicle_plate = COALESCE(EXCLUDED.vehicle_plate, ops_indrive_orders.vehicle_plate),
           raw = EXCLUDED.raw,
           updated_at = EXCLUDED.updated_at`,
        [order.order_uuid, PLATFORM_ACCOUNT_ID, order.driver_id, operatorId, order.order_date, order.order_timestamp,
         order.distance_km, order.gmv_ngn, order.from_address, order.to_address, order.week_start, order.week_end,
         order.driver_name, order.driver_phone, order.vehicle_plate, JSON.stringify(order.raw), now]
      );
    }

    // 4) Heal history: back-fill operator_id on any retained orders now mapped
    // (covers rides that aged out of the rolling window before mapping happened).
    for (const [driverId, operatorId] of mapping) {
      await this.db.exec(
        "UPDATE ops_indrive_orders SET operator_id = $1, updated_at = $2 WHERE platform_account_id = $3 AND driver_id = $4 AND operator_id IS NULL",
        [operatorId, now, PLATFORM_ACCOUNT_ID, driverId]
      );
    }

    // 5) Quarantine still-unmapped drivers (one row per driver/day) so admins are
    // alerted by the shared watchdog; resolve any that are now mapped.
    const unmappedDrivers = new Set<string>();
    for (const order of sheet.orders) {
      if (mapping.has(order.driver_id)) continue;
      unmappedDrivers.add(order.driver_id);
      await this.db.exec(
        `INSERT INTO ops_unmatched_platform_records
          (unmatched_id, platform_account_id, platform, platform_operator_id, record_date,
           driver_name, driver_phone, vehicle_plate, payload, status, occurrences,
           first_seen_at, last_seen_at, created_at, updated_at)
         VALUES ($1,$2,'indrive',$3,$4,$5,$6,$7,$8,'pending',1,$9,$9,$9,$9)
         ON CONFLICT (platform_account_id, platform_operator_id, record_date) DO UPDATE SET
           occurrences = ops_unmatched_platform_records.occurrences + 1,
           driver_name = COALESCE(EXCLUDED.driver_name, ops_unmatched_platform_records.driver_name),
           driver_phone = COALESCE(EXCLUDED.driver_phone, ops_unmatched_platform_records.driver_phone),
           vehicle_plate = COALESCE(EXCLUDED.vehicle_plate, ops_unmatched_platform_records.vehicle_plate),
           last_seen_at = EXCLUDED.last_seen_at,
           updated_at = EXCLUDED.updated_at`,
        [this.newId("unmatched"), PLATFORM_ACCOUNT_ID, order.driver_id, order.order_date,
         order.driver_name, order.driver_phone, order.vehicle_plate, JSON.stringify({ source: "indrive", order_uuid: order.order_uuid }), now]
      );
    }
    if (mapping.size) {
      const ids = [...mapping.keys()];
      const placeholders = ids.map((_, i) => `$${i + 2}`).join(",");
      await this.db.exec(
        `UPDATE ops_unmatched_platform_records SET status='resolved', resolved_at=NOW()
         WHERE platform_account_id=$1 AND status='pending' AND platform_operator_id IN (${placeholders})`,
        [PLATFORM_ACCOUNT_ID, ...ids]
      );
    }

    // 6) Daily revenue rollup. Emits ops_platform_daily_records only for (operator,
    // day) groups that have gmv, so we never publish a fabricated zero-earnings day.
    // inDrive now supplies per-order gmv (gmv_clean_local), so this is live; it stays
    // a no-op for any order whose gmv is still missing.
    const revenue = await this.rollupDailyRevenue();

    return {
      received: sheet.orders.length,
      mapped,
      unmapped: unmappedDrivers.size,
      auto_mapped: autoMapped,
      revenue_days_rolled: revenue.days
    };
  }

  // Aggregate mapped orders that HAVE gmv into per-driver-per-day records and push
  // them through the shared platform ingest (keyed by driver_id, so inDrive flows
  // into pacing/war-room exactly like Bolt). Orders missing gmv are skipped, so a
  // partial sheet never fabricates a zero-earnings day.
  async rollupDailyRevenue() {
    const groups = await this.db.many<any>(
      `SELECT driver_id, order_date::text AS record_date,
              MAX(driver_name) AS driver_name, MAX(driver_phone) AS driver_phone, MAX(vehicle_plate) AS vehicle_plate,
              COUNT(*) AS dones,
              COALESCE(SUM(gmv_ngn),0) AS gmv,
              COALESCE(SUM(distance_km),0) AS distance_km
       FROM ops_indrive_orders
       WHERE operator_id IS NOT NULL AND gmv_ngn IS NOT NULL AND order_date IS NOT NULL
       GROUP BY driver_id, order_date::text`
    );
    if (!groups.length) return { days: 0 };
    // Batch the per-driver records by date — ingestDailyRecords takes one date at a time.
    const byDate = new Map<string, any[]>();
    for (const g of groups) {
      const gmv = Number(g.gmv) || 0;
      const net = Math.round(gmv * (1 - COMMISSION_RATE) * 100) / 100;
      const record = {
        platform_operator_id: g.driver_id,
        driver_name: g.driver_name, driver_phone: g.driver_phone, vehicle_plate: g.vehicle_plate,
        trips_total: Number(g.dones),
        trips_completed: Number(g.dones),
        trips_cancelled: 0,
        trips_no_response: 0,
        trips_rejected: 0,
        ride_revenue_ngn: Math.round(gmv * 100) / 100,
        net_earnings_ngn: net,
        booking_fees_ngn: Math.round((gmv - net) * 100) / 100,
        cash_trips: 0,
        card_trips: 0,
        acceptance_pct: null,
        cancellation_pct: null,
        completion_pct: 100,
        hours_online: 0,
        last_seen_at: null,
        current_status: "checked_out",
        data_quality: "derived",
        provenance: { connector: "indrive", source: "orders_list", commission_rate: COMMISSION_RATE },
        raw_payload: { driver_id: g.driver_id, dones: Number(g.dones), gmv, distance_km: Number(g.distance_km) }
      };
      if (!byDate.has(g.record_date)) byDate.set(g.record_date, []);
      byDate.get(g.record_date)!.push(record);
    }
    let days = 0;
    for (const [recordDate, records] of byDate) {
      try {
        await this.ops.ingestDailyRecords(
          { platform_account_id: PLATFORM_ACCOUNT_ID, record_date: recordDate, source: "live", records },
          "person_system"
        );
        days++;
      } catch { /* skip a bad date; others proceed */ }
    }
    return { days };
  }
}
