import { Inject, Injectable } from "@nestjs/common";
import { OpsService } from "./ops.service.js";
import { createTrackerConnectors } from "./connectors/tracker.factory.js";
import { speedafConfigFromEnv } from "./connectors/speedaf.connector.js";
import { indriveConfigFromEnv } from "./connectors/indrive.connector.js";
import { jumiaConfigFromEnv } from "./connectors/jumia.connector.js";

type DueJob = {
  jobName: string;
  triggerId: string;
  recordDate: string;
};

@Injectable()
export class SchedulerService {
  constructor(@Inject(OpsService) private readonly ops: OpsService) {}

  dueJobs(now = new Date()): DueJob[] {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(now);
    const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
    const recordDate = `${value("year")}-${value("month")}-${value("day")}`;
    const hour = Number(value("hour"));
    const minute = Number(value("minute"));
    const slot = `${recordDate}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:WAT`;
    const previousDay = (() => {
      const day = new Date(`${recordDate}T12:00:00`);
      day.setDate(day.getDate() - 1);
      return day.toISOString().slice(0, 10);
    })();
    const jobs: DueJob[] = [];
    const add = (jobName: string, dateOverride?: string) => jobs.push({
      jobName,
      triggerId: `scheduler:${jobName}:${slot}`,
      recordDate: dateOverride || recordDate
    });

    // Platform pulls run AROUND THE CLOCK, every hour — operators (including
    // late-night workers) earn at all hours, so we never stop capturing.
    if (minute === 0) {
      add("bolt-operational-ingest");
      add("uber-operational-ingest");
    }
    // Tracker distances: capture the SAME day repeatedly — the vendor
    // cannot be relied on to serve past days, so today must be stored
    // before midnight, every day. Skipped entirely until a connector is
    // configured, so unconfigured servers don't queue failing runs.
    if (createTrackerConnectors().length) {
      if (minute === 30) add("cartracker-daily-ingest"); // hourly, 24/7
      // One last read of yesterday just after midnight, while it is
      // still within the vendor's reachable window.
      if (hour === 0 && minute === 10) add("cartracker-daily-ingest", previousDay);
      if (hour === 2 && minute === 15) add("distance-daily-retry");
    }
    // Speedaf headless export pull, hourly 24/7, so we own the delivery history
    // as system-of-record. Off unless configured.
    if (speedafConfigFromEnv() && minute === 0) add("speedaf-delivery-pull");
    // inDrive fleet workbook (Google Sheet). inDrive moved the workbook off a
    // nightly refresh to roughly every 3-4 hours (Dec 2026), so we pull HOURLY
    // like Bolt instead of once at 06:00 — intraday sheet updates now land within
    // the hour rather than waiting for the next morning. The pull re-reads the
    // whole rolling window and upserts idempotently on order_uuid (and the daily
    // rollup is idempotent per operator/day), so repeated hourly runs are cheap
    // and any late sheet update self-heals. Off unless the SA creds are set, so an
    // unconfigured server never queues a failing run.
    if (indriveConfigFromEnv() && minute === 0) add("indrive-operational-ingest");
    // Jumia partner portal (no API) — hourly, 24/7, scraped with a persisted session.
    // The pull re-reads the day and upserts idempotently (packages/transactions by
    // their natural keys, the daily rollup per rider/day), so repeated runs self-heal.
    // Off unless configured (a session file or a test fixture), so an unconfigured
    // server never queues a failing run.
    if (jumiaConfigFromEnv() && minute === 0) add("jumia-operational-ingest");
    if (minute % 15 === 0 && hour >= 7 && hour <= 22) add("alert-watchdog");
    // General integration-health alerting: page admins when any integration goes
    // alert-worthy (down, or a degraded state a connector opted in, e.g. Jumia
    // session expiring). Deduped per episode, so a half-hourly sweep is cheap.
    if (minute % 30 === 0 && hour >= 7 && hour <= 22) add("integration-health-alert");
    if (minute % 5 === 0) add("notification-dispatch");
    if (hour === 19 && minute === 15) add("daily-report-generate");
    if (hour === 4 && minute === 0) add("uber-token-refresh");
    // Drain the facility-geocoding backlog overnight (polite, capped per run).
    if (hour === 3 && minute === 45) add("hospital-geocode");
    // Closeout discipline: nudge supervisors mid-window, then (after the 04:00
    // window has closed) escalate any amoeba that never closed out yesterday.
    if (hour === 22 && minute === 0) add("closeout-reminder");
    if (hour === 4 && minute === 30) add("closeout-escalation", previousDay);
    // Settle yesterday's amoeba top-performer bonus once the overnight ingests and
    // distance retry have landed. Idempotent, so a later correction re-run is safe.
    if (hour === 5 && minute === 0) add("top-performer-award", previousDay);
    return jobs;
  }

  async tick(now = new Date()) {
    const runs = [];
    for (const due of this.dueJobs(now)) {
      runs.push(await this.ops.enqueueScheduledJob(due.jobName, {
        requested_window_start: `${due.recordDate}T00:00:00+01:00`,
        requested_window_end: `${due.recordDate}T23:59:59+01:00`,
        scheduler_trigger_id: due.triggerId
      }, "person_system"));
    }
    return runs;
  }
}
