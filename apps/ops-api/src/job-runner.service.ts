import { Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";
import { PacingService } from "./pacing.service.js";
import { PlatformConnectorsService } from "./platform-connectors.service.js";
import { NotificationService } from "./notification.service.js";
import { TrackerIngestService } from "./tracker-ingest.service.js";
import { DeliveriesImportService } from "./deliveries-import.service.js";
import { IndriveIngestService } from "./indrive-ingest.service.js";
import { JumiaIngestService } from "./jumia-ingest.service.js";
import { TopPerformerService } from "./top-performer.service.js";
import { IntegrationStatusService } from "./integration-status.service.js";

type JobRun = {
  scheduled_job_run_id: string;
  job_name: string;
  requested_window_start?: string | Date | null;
  requested_window_end?: string | Date | null;
  attempt: number;
};

@Injectable()
export class JobRunnerService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(PlatformConnectorsService) private readonly connectors: PlatformConnectorsService,
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(TrackerIngestService) private readonly trackerIngest: TrackerIngestService,
    @Inject(DeliveriesImportService) private readonly deliveryImports: DeliveriesImportService,
    @Inject(IndriveIngestService) private readonly indriveIngest: IndriveIngestService,
    @Inject(JumiaIngestService) private readonly jumiaIngest: JumiaIngestService,
    @Inject(PacingService) private readonly pacing: PacingService,
    @Inject(TopPerformerService) private readonly topPerformer: TopPerformerService,
    @Inject(IntegrationStatusService) private readonly integrationStatus: IntegrationStatusService
  ) {}

  private recordDate(run: JobRun) {
    const requested = run.requested_window_start || run.requested_window_end;
    if (!requested) return this.ops.lagosDate();
    return this.isoOf(requested)!;
  }

  // A requested window bound -> a Lagos ISO date (or null if unset).
  private isoOf(value?: string | Date | null): string | null {
    if (!value) return null;
    const isoDate = String(value).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (isoDate && !(value instanceof Date)) return isoDate;
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(value instanceof Date ? value : new Date(String(value)));
  }

  async claimNext(): Promise<JobRun | null> {
    const queued = await this.db.one<JobRun>(
      `SELECT scheduled_job_run_id, job_name, requested_window_start, requested_window_end, attempt
       FROM ops_scheduled_job_runs
       WHERE status IN ('queued', 'retrying') AND (next_retry_at IS NULL OR next_retry_at <= NOW())
       ORDER BY created_at ASC LIMIT 1`
    );
    if (!queued) return null;
    const claimed = await this.db.one<JobRun>(
      `UPDATE ops_scheduled_job_runs SET status='running', started_at=NOW()
       WHERE scheduled_job_run_id=$1 AND status IN ('queued', 'retrying')
       RETURNING scheduled_job_run_id, job_name, requested_window_start, requested_window_end, attempt`,
      [queued.scheduled_job_run_id]
    );
    return claimed;
  }

  async runNext() {
    const run = await this.claimNext();
    if (!run) return null;
    try {
      const result = await this.execute(run);
      return this.ops.completeScheduledJobRun(run.scheduled_job_run_id, {
        status: "completed",
        records_received: result.received,
        records_upserted: result.upserted,
        records_rejected: result.rejected
      }, "person_system");
    } catch (error: any) {
      return this.ops.completeScheduledJobRun(run.scheduled_job_run_id, {
        status: "failed",
        error_summary: error?.message || "Scheduled job failed."
      }, "person_system");
    }
  }

  private async execute(run: JobRun) {
    const date = this.recordDate(run);
    if (run.job_name === "bolt-operational-ingest") return this.ingestPlatform("bolt", date);
    if (run.job_name === "uber-operational-ingest") return this.ingestPlatform("uber", date);
    if (run.job_name === "daily-report-generate") {
      const report = await this.ops.generateDailyReport({ record_date: date }, "person_system");
      return { received: report.rows.length, upserted: 1, rejected: 0 };
    }
    if (run.job_name === "alert-watchdog") return this.evaluateAlerts(date);
    if (run.job_name === "integration-health-alert") return this.alertIntegrationHealth();
    if (run.job_name === "cartracker-daily-ingest") return this.trackerIngest.ingestDaily(date);
    if (run.job_name === "speedaf-delivery-pull") {
      const result = await this.deliveryImports.pullSpeedaf("person_system", date);
      return { received: result.row_count, upserted: result.matched_count, rejected: result.unmapped_count };
    }
    if (run.job_name === "indrive-operational-ingest") {
      const result: any = await this.indriveIngest.pull(date);
      await this.alertUnmatchedDrivers();
      await this.alertMissingGmv();
      return { received: Number(result.received || 0), upserted: Number(result.mapped || 0), rejected: Number(result.unmapped || 0) };
    }
    if (run.job_name === "jumia-operational-ingest") {
      // A one-time go-live backfill enqueues with requested_window_start set well back
      // and requested_window_end = the anchor day; the hourly run leaves both unset and
      // rolls the connector's short steady-state window.
      const anchor = this.isoOf(run.requested_window_end) || this.ops.lagosDate();
      const backfillFrom = this.isoOf(run.requested_window_start);
      const result: any = await this.jumiaIngest.pull(
        anchor,
        backfillFrom && backfillFrom < anchor ? { backfillFrom } : undefined
      );
      // Unmapped riders quarantine through the shared path; these two cover the
      // Jumia-specific signals the aggregate surfaces.
      await this.alertUnmatchedDrivers();
      await this.alertJumiaMultiRiderEntities();
      return { received: Number(result.received || 0), upserted: Number(result.mapped || 0), rejected: Number(result.unmapped || 0) };
    }
    if (run.job_name === "distance-daily-retry") return this.trackerIngest.backfillMissing(date, 7);
    if (run.job_name === "notification-dispatch") {
      const deliveries = await this.notifications.deliverBatch();
      const failed = deliveries.filter((delivery) => delivery.status !== "delivered").length;
      return { received: deliveries.length, upserted: deliveries.length - failed, rejected: failed };
    }
    if (run.job_name === "uber-token-refresh") {
      const accounts = (await this.ops.listPlatformAccounts() as any[]).filter((account: any) => account.platform === "uber" && account.is_active);
      for (const account of accounts) await this.connectors.fetchDaily(account, date);
      return { received: accounts.length, upserted: accounts.length, rejected: 0 };
    }
    if (run.job_name === "hospital-geocode") return this.ops.geocodePendingHospitals();
    if (run.job_name === "top-performer-award") return this.topPerformer.settleAwards(date);
    if (run.job_name === "closeout-reminder") return this.chaseMissingCloseouts(date, "reminder");
    if (run.job_name === "closeout-escalation") return this.chaseMissingCloseouts(date, "escalation");
    throw new Error(`${run.job_name} has no executable worker handler yet.`);
  }

  // Missing closeout = any amoeba with active operators and no closeout row for
  // the day. Reminder nudges the supervisor; escalation also notifies managers
  // and admins. Deterministic dedup ids make repeat runs idempotent.
  private async chaseMissingCloseouts(date: string, kind: "reminder" | "escalation") {
    const missing = await this.db.many<any>(
      `SELECT o.amoeba_id, MAX(o.supervisor_person_id) AS supervisor_person_id
       FROM ops_operators o
       WHERE o.operator_status = 'active' AND o.amoeba_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ops_daily_closeouts c WHERE c.record_date = $1 AND c.amoeba_id = o.amoeba_id)
       GROUP BY o.amoeba_id`,
      [date]
    );
    const managers = kind === "escalation" ? await this.ops.managementRecipients() : [];
    let queued = 0;
    for (const row of missing) {
      const recipients = new Set<string>();
      if (row.supervisor_person_id) recipients.add(row.supervisor_person_id);
      if (kind === "escalation") managers.forEach((person) => recipients.add(person));
      for (const person of recipients) {
        await this.notifications.queue(
          person,
          "push",
          {
            type: kind === "reminder" ? "closeout_reminder" : "closeout_escalation",
            amoeba_id: row.amoeba_id,
            record_date: date,
            message: kind === "reminder"
              ? `Close out ${date} — it has not been submitted yet.`
              : `No closeout was submitted for ${date}.`
          },
          `closeout-${kind}:${row.amoeba_id}:${date}:${person}`
        );
        queued++;
      }
    }
    return { received: missing.length, upserted: queued, rejected: 0 };
  }

  private async ingestPlatform(platform: string, date: string) {
    const accounts = (await this.ops.listPlatformAccounts() as any[])
      .filter((account: any) => account.platform === platform && account.is_active);
    // No active accounts (e.g. a retired platform like Uber) → a clean no-op, not
    // a failed run, so the hourly job doesn't error indefinitely.
    if (!accounts.length) return { received: 0, upserted: 0, rejected: 0 };
    let received = 0;
    let upserted = 0;
    let rejected = 0;
    for (const account of accounts) {
      const records = await this.connectors.fetchDaily(account, date);
      received += records.length;
      if (!records.length) continue;
      const result: any = await this.ops.ingestDailyRecords({
        platform_account_id: account.platform_account_id,
        record_date: date,
        source: "live",
        records
      }, "person_system");
      upserted += Number(result.records_upserted || 0);
      rejected += Number(result.records_rejected || 0);
    }
    await this.alertUnmatchedDrivers();
    return { received, upserted, rejected };
  }

  // General integration-health alerting. Runs the same snapshot the monitor
  // shows and pages admins for any integration whose probe is `alert`-worthy —
  // by default only "down", but a connector can opt a specific "degraded" state
  // in (e.g. Jumia "session expiring soon") or a "down" state out. Deduped per
  // outage EPISODE via status_since: the key doesn't change while the state
  // holds, so each distinct episode alerts exactly once and recovery→relapse
  // alerts afresh. A steady-state degraded (inDrive lagging till GMV) never
  // sets alert, so it stays silent. Channels: web-push + in-app (email later).
  private async alertIntegrationHealth() {
    const snap = await this.integrationStatus.snapshot(true);
    const bad = snap.integrations.filter((row) => row.alert);
    if (!bad.length) return { received: 0, upserted: 0, rejected: 0 };
    const admins = await this.ops.adminRecipients();
    let queued = 0;
    for (const row of bad) {
      const episode = row.status_since || row.last_checked_at;
      const payload = {
        type: "integration_health",
        integration_key: row.key,
        label: row.label,
        status: row.status,
        detail: row.detail,
        status_since: row.status_since,
        message: `Integration "${row.label}" is ${row.status.toUpperCase()}: ${row.detail}`
      };
      for (const person of admins) {
        for (const channel of ["web_push", "in_app"]) {
          await this.notifications.queue(person, channel, payload, `health:${row.key}:${episode}:${person}:${channel}`);
          queued += 1;
        }
      }
    }
    return { received: bad.length, upserted: queued, rejected: 0 };
  }

  // Alert ops-admin/HR once per newly-seen unmapped platform driver (amoeba is
  // unknown, so it can't be a supervisor task). Deduped forever per driver via the
  // notification key; the quarantined records wait to be replayed once mapped.
  private async alertUnmatchedDrivers() {
    const pending = await this.db.many<any>(
      `SELECT unmatched_id, platform, platform_account_id, platform_operator_id,
        driver_name, driver_phone, vehicle_plate
       FROM ops_unmatched_platform_records WHERE status = 'pending' AND alerted_at IS NULL`
    );
    if (!pending.length) return;
    const admins = await this.ops.adminRecipients();
    // One alert per distinct (account, driver), regardless of how many dates.
    const byDriver = new Map<string, any>();
    for (const row of pending) {
      const key = `${row.platform_account_id}:${row.platform_operator_id}`;
      if (!byDriver.has(key)) byDriver.set(key, row);
    }
    for (const row of byDriver.values()) {
      const who = row.driver_name || row.driver_phone || row.platform_operator_id;
      for (const person of admins) {
        await this.notifications.queue(
          person,
          "in_app",
          {
            type: "unmapped_platform_driver",
            platform: row.platform,
            platform_account_id: row.platform_account_id,
            platform_operator_id: row.platform_operator_id,
            driver_name: row.driver_name,
            driver_phone: row.driver_phone,
            vehicle_plate: row.vehicle_plate,
            message: `${row.platform || "Platform"} driver "${who}" has revenue but no operator mapping. Onboard/map them so their data isn't lost.`
          },
          `unmapped:${row.platform_account_id}:${row.platform_operator_id}:${person}`
        );
      }
    }
    await this.db.exec(
      "UPDATE ops_unmatched_platform_records SET alerted_at = NOW() WHERE status = 'pending' AND alerted_at IS NULL"
    );
  }

  // inDrive trips land before GMV is reconciled, so a short same-/next-day lag is
  // normal. But a day that is already ≥2 days old with trips yet ZERO GMV coverage
  // means the sheet's gross column almost certainly changed name again (as
  // gmv_clean_local→gmv_local did on ~3 Dec 2026) — which silently zeroes inDrive
  // earnings with no error. Alert ops-admin/HR, once per affected day.
  private async alertMissingGmv() {
    const rows = await this.db.many<any>(
      `SELECT order_date::text AS d, count(*) AS orders
       FROM ops_indrive_orders
       WHERE order_date BETWEEN (CURRENT_DATE - 7) AND (CURRENT_DATE - 2)
       GROUP BY order_date
       HAVING count(*) > 0 AND count(*) FILTER (WHERE gmv_ngn IS NOT NULL) = 0
       ORDER BY order_date`
    );
    if (!rows.length) return;
    const admins = await this.ops.adminRecipients();
    for (const row of rows) {
      for (const person of admins) {
        await this.notifications.queue(
          person,
          "in_app",
          {
            type: "indrive_gmv_missing",
            platform: "indrive",
            record_date: row.d,
            orders: Number(row.orders),
            message: `inDrive has ${row.orders} trip${Number(row.orders) === 1 ? "" : "s"} on ${row.d} but no GMV — earnings can't be computed and this day reads as ₦0. The sheet's GMV column may have been renamed (check order_list_extract's gmv_local).`
          },
          `indrive_gmv_missing:${row.d}:${person}`
        );
      }
    }
  }

  // Owner guard: a Jumia RELATED ENTITY that maps to more than one rider breaks the
  // one-stop-one-rider assumption the whole revenue join rests on. The ingest holds
  // those entities out of the rollup and records them; alert ops-admin once each so
  // it is handled, never silently misattributed. Runs only after the Jumia pull, so
  // the table exists.
  private async alertJumiaMultiRiderEntities() {
    const open = await this.db.many<any>(
      `SELECT stop_id, event_date::text AS d, riders, gross_ngn
       FROM ops_jumia_entity_flags WHERE status = 'open' AND alerted_at IS NULL`
    );
    if (!open.length) return;
    const admins = await this.ops.adminRecipients();
    for (const row of open) {
      const riders = Array.isArray(row.riders) ? row.riders : [];
      for (const person of admins) {
        await this.notifications.queue(
          person,
          "in_app",
          {
            type: "jumia_multi_rider_entity",
            platform: "jumia",
            stop_id: row.stop_id,
            record_date: row.d,
            riders,
            gross_ngn: Number(row.gross_ngn || 0),
            message: `Jumia stop ${row.stop_id} on ${row.d} maps to ${riders.length} riders (${riders.join(", ")}) — its ₦${Math.round(Number(row.gross_ngn || 0)).toLocaleString()} is held out of the rollup until resolved, not split.`
          },
          `jumia_multi_rider:${row.stop_id}:${person}`
        );
      }
    }
    await this.db.exec(
      "UPDATE ops_jumia_entity_flags SET alerted_at = NOW() WHERE status = 'open' AND alerted_at IS NULL"
    );
  }

  private async evaluateAlerts(date: string) {
    const board = await this.ops.teamBoard({ record_date: date });
    const mileage = await this.ops.mileageReconciliations(date);
    const mileageByOperator = new Map((mileage as any[]).map((row) => [row.operator_id, row]));
    const pacing = await this.pacing.pacingBoard({ record_date: date });
    const pacingByOperator = new Map((pacing as any[]).map((row) => [row.operator_id, row]));
    let created = 0;
    for (const operator of board as any[]) {
      const recon: any = mileageByOperator.get(operator.operator_id);
      // Fuel issued but no operational activity: money out, nothing moved.
      if (recon?.fuel_issue_id && Number(operator.trips_completed || 0) === 0) {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "fuel_without_activity",
          alert_date: date,
          tier: 1,
          episode_key: date,
          metadata: {
            generated_by: "alert-watchdog",
            fuel_quantity: recon.fuel_quantity,
            fuel_unit: recon.fuel_unit,
            fuel_cost_ngn: recon.fuel_cost_ngn
          }
        }) ? 1 : 0;
      }
      // The connected-chain exception: distance/fuel spent without matching
      // money in — distance at or above the policy expectation while Net
      // Earnings sit below half of the expected pace.
      const officialKm = recon?.official_distance_km === null || recon?.official_distance_km === undefined
        ? null : Number(recon.official_distance_km);
      const expectedKm = recon?.expected_distance_km === null || recon?.expected_distance_km === undefined
        ? null : Number(recon.expected_distance_km);
      const expectedRevenue = Number(operator.expected_revenue_ngn || 0);
      if (officialKm !== null && expectedKm !== null && expectedKm > 0
        && officialKm >= expectedKm
        && expectedRevenue > 0
        && Number(operator.net_earnings_ngn || 0) < expectedRevenue * 0.5) {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "high_usage_low_earnings",
          alert_date: date,
          tier: 1,
          episode_key: date,
          metadata: {
            generated_by: "alert-watchdog",
            official_distance_km: officialKm,
            expected_distance_km: expectedKm,
            net_earnings_ngn: operator.net_earnings_ngn,
            expected_revenue_ngn: expectedRevenue
          }
        }) ? 1 : 0;
      }
      if (operator.current_status === "not_seen_today") {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "not_seen_today",
          alert_date: date,
          tier: 1,
          episode_key: date,
          metadata: { generated_by: "alert-watchdog" }
        }) ? 1 : 0;
      } else if (operator.current_status === "offline") {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "currently_offline",
          alert_date: date,
          tier: 0,
          episode_key: `${date}:offline`,
          metadata: { generated_by: "alert-watchdog" }
        }) ? 1 : 0;
      }
      // Combined pace (online + scheduled) is the headline for at-risk. A rider
      // running Speedaf all morning no longer trips this on ride revenue alone.
      const pace: any = pacingByOperator.get(operator.operator_id);
      if ((pace?.combined_pace_status || operator.pace_status) === "at_risk") {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "revenue_pace_at_risk",
          alert_date: date,
          tier: 1,
          episode_key: date,
          metadata: {
            generated_by: "alert-watchdog",
            net_earnings_ngn: operator.net_earnings_ngn,
            expected_revenue_ngn: operator.expected_revenue_ngn,
            combined_earned_ngn: pace?.combined_earned_ngn,
            scheduled_attributed_earned_ngn: pace?.scheduled_attributed_earned_ngn
          }
        }) ? 1 : 0;
      }
      // Scheduled deliveries trailing the per-hour parcel pace.
      if (pace?.behind_schedule) {
        created += await this.ops.ensureAlert({
          operator_id: operator.operator_id,
          platform_account_id: operator.platforms?.[0]?.platform_account_id || null,
          alert_type: "delivery_behind_schedule",
          alert_date: date,
          tier: 1,
          episode_key: date,
          metadata: {
            generated_by: "alert-watchdog",
            assigned: pace.scheduled_assigned,
            delivered: pace.scheduled_delivered,
            expected_delivered: pace.scheduled_expected_delivered,
            resumption_deadline: pace.resumption_deadline
          }
        }) ? 1 : 0;
      }
    }
    // Overdue / never-inspected vehicles raise an inspection_overdue alert on the
    // operator holding the vehicle — never-inspected and overdue are the same
    // tier. ensureAlert notifies the supervisor; we also notify managers/admins.
    const fleetPolicy: any = await this.db.one(
      "SELECT inspection_interval_hours FROM ops_fleet_policy ORDER BY updated_at DESC LIMIT 1");
    const intervalHours = Number(fleetPolicy?.inspection_interval_hours || 48);
    const cutoffIso = new Date(Date.now() - intervalHours * 3600 * 1000).toISOString();
    const overdueVehicles = await this.db.many<any>(
      `SELECT v.vehicle_id, v.plate, o.operator_id, MAX(n.inspected_at)::text AS last_inspected_at
       FROM ops_vehicles v
       JOIN ops_operators o ON o.vehicle_id = v.vehicle_id AND o.operator_status = 'active'
       LEFT JOIN ops_vehicle_inspections n ON n.vehicle_id = v.vehicle_id
       WHERE v.status = 'active'
       GROUP BY v.vehicle_id, v.plate, o.operator_id
       HAVING MAX(n.inspected_at) IS NULL OR MAX(n.inspected_at) < $1`,
      [cutoffIso]
    );
    const managers = overdueVehicles.length ? await this.ops.managementRecipients() : [];
    for (const vehicle of overdueVehicles) {
      const reason = vehicle.last_inspected_at ? "overdue" : "never_inspected";
      const raised = await this.ops.ensureAlert({
        operator_id: vehicle.operator_id,
        platform_account_id: null,
        alert_type: "inspection_overdue",
        alert_date: date,
        tier: 1,
        episode_key: `${date}:inspection:${vehicle.vehicle_id}`,
        metadata: { generated_by: "alert-watchdog", vehicle_id: vehicle.vehicle_id, plate: vehicle.plate, last_inspected_at: vehicle.last_inspected_at, reason }
      });
      if (raised) {
        created++;
        for (const person of managers) {
          await this.notifications.queue(person, "in_app",
            { type: "inspection_overdue", vehicle_id: vehicle.vehicle_id, plate: vehicle.plate, reason, message: `Inspection ${reason.replace("_", " ")}: ${vehicle.plate}.` },
            `inspection-overdue:${vehicle.vehicle_id}:${date}:${person}`);
        }
      }
    }
    // Path-independent safety sweep: alert on any quarantined driver not yet
    // alerted, however it was ingested (scheduled, manual, or backfill).
    await this.alertUnmatchedDrivers();
    await this.alertUnmatchedCouriers();
    return { received: board.length, upserted: created, rejected: 0 };
  }

  // Speedaf parity: delivery couriers with retained waybills but no operator
  // alias. Dedup is by the notification key (once per courier), so no alerted_at
  // column is needed. Their raw data is already kept in ops_speedaf_waybills.
  private async alertUnmatchedCouriers() {
    const couriers = await this.db.many<any>(
      `SELECT w.delivery_customer_id, w.courier_norm,
         max(w.courier_display) AS courier_display, count(*) AS waybills
       FROM ops_speedaf_waybills w
       LEFT JOIN ops_delivery_courier_aliases a
         ON a.courier_norm = w.courier_norm
        AND (a.delivery_customer_id = w.delivery_customer_id OR a.delivery_customer_id IS NULL)
       WHERE w.courier_norm IS NOT NULL AND w.courier_norm <> '' AND a.alias_id IS NULL
       GROUP BY 1, 2`
    );
    if (!couriers.length) return;
    const admins = await this.ops.adminRecipients();
    for (const c of couriers) {
      const who = c.courier_display || c.courier_norm;
      for (const person of admins) {
        await this.notifications.queue(
          person,
          "in_app",
          {
            type: "unmapped_delivery_courier",
            delivery_customer_id: c.delivery_customer_id,
            courier: c.courier_display,
            waybills: Number(c.waybills),
            message: `Delivery courier "${who}" has ${Number(c.waybills)} waybills but no operator mapping. Map them so their deliveries attribute.`
          },
          `unmapped-courier:${c.delivery_customer_id}:${c.courier_norm}:${person}`
        );
      }
    }
  }
}
