import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { scheduledJobs } from "./scheduled-jobs.js";

// PostgreSQL returns DATE/NUMERIC/BIGINT differently from PGlite's driver;
// normalise so service code sees identical shapes on both backends.
pg.types.setTypeParser(1082, (value: string) => value);            // DATE -> "YYYY-MM-DD"
pg.types.setTypeParser(1700, (value: string) => parseFloat(value)); // NUMERIC -> number
pg.types.setTypeParser(20, (value: string) => parseInt(value, 10)); // BIGINT (COUNT) -> number
// The embedded database (tests, local dev) must return the same types as the real
// one: PGlite's default Date objects silently break "YYYY-MM-DD" comparisons.
const pgliteParsers = {
  1082: (value: string) => value,
  1700: (value: string) => parseFloat(value),
  20: (value: string) => parseInt(value, 10)
};

// node-postgres encodes JS arrays as Postgres arrays; every array/object
// parameter in this codebase targets a JSONB column, so stringify them.
function encodeParams(params: unknown[]) {
  return params.map((param) =>
    param !== null && typeof param === "object" && !(param instanceof Date) ? JSON.stringify(param) : param);
}

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  // Backend selection: a PostgreSQL URL takes precedence (deployments);
  // otherwise the embedded PGlite directory serves local dev and tests.
  private readonly databaseUrl = process.env.FLEXI_OPS_DATABASE_URL || "";
  private readonly pool = this.databaseUrl ? new pg.Pool({ connectionString: this.databaseUrl, max: 10 }) : null;
  private readonly db = this.databaseUrl ? null : new PGlite(`file://${process.env.FLEXI_OPS_DB_DIR || ".data/ops-pglite"}`, { parsers: pgliteParsers });

  async onModuleInit() {
    await this.ddl(`
      CREATE TABLE IF NOT EXISTS ops_operators (
        operator_id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL UNIQUE,
        operator_type TEXT NOT NULL,
        operator_status TEXT NOT NULL DEFAULT 'pending_activation',
        amoeba_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        supervisor_person_id TEXT,
        vehicle_id TEXT,
        monnify_reserved_account TEXT UNIQUE,
        daily_revenue_target_ngn NUMERIC(12, 2),
        activated_at TIMESTAMPTZ,
        deactivated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      ALTER TABLE ops_operators
        ADD COLUMN IF NOT EXISTS monnify_reserved_account TEXT;

      -- Remember the amoeba an operator was in when they were deactivated. We clear
      -- amoeba_id on deactivation (so they vanish from the live roster/board and free
      -- their bed), but their dated revenue must still credit the team they worked
      -- under. Historical revenue-by-amoeba views attribute via COALESCE(amoeba_id,
      -- last_amoeba_id); present-tense "who is on the team" views ignore it.
      ALTER TABLE ops_operators
        ADD COLUMN IF NOT EXISTS last_amoeba_id TEXT;

      -- Immutable onboarding-ramp anchor = the operator's FIRST-EVER activation.
      -- activated_at is rewritten on every re-activation, so it cannot anchor a ramp
      -- that must be once-in-a-lifetime (no re-ramping on reactivation or transfer).
      -- Set once on first activation, never overwritten; backfilled to the current
      -- activated_at for existing rows (best available for pre-existing operators).
      ALTER TABLE ops_operators
        ADD COLUMN IF NOT EXISTS ramp_anchor_date TIMESTAMPTZ;
      UPDATE ops_operators
        SET ramp_anchor_date = activated_at
        WHERE ramp_anchor_date IS NULL AND activated_at IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_operator_monnify_account
        ON ops_operators(monnify_reserved_account)
        WHERE monnify_reserved_account IS NOT NULL;

      CREATE TABLE IF NOT EXISTS ops_cash_transactions (
        cash_transaction_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        amount_ngn NUMERIC(12, 2) NOT NULL,
        transaction_ref TEXT NOT NULL UNIQUE,
        paid_at TIMESTAMPTZ NOT NULL,
        monnify_account_number TEXT NOT NULL,
        reconciliation_status TEXT NOT NULL DEFAULT 'matched',
        provider_payload JSONB,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_cash_operator_paid
        ON ops_cash_transactions(operator_id, paid_at DESC);

      CREATE TABLE IF NOT EXISTS ops_cash_adjustments (
        cash_adjustment_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        adjustment_date DATE NOT NULL,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        adjustment_type TEXT NOT NULL,
        reason TEXT NOT NULL,
        related_transaction_ref TEXT,
        notes TEXT,
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_cash_adjustments_operator_date
        ON ops_cash_adjustments(operator_id, adjustment_date DESC);

      ALTER TABLE ops_cash_adjustments
        ADD COLUMN IF NOT EXISTS evidence_reference TEXT;

      CREATE TABLE IF NOT EXISTS ops_daily_closeouts (
        closeout_id TEXT PRIMARY KEY,
        record_date DATE NOT NULL,
        amoeba_id TEXT NOT NULL,
        supervisor_person_id TEXT NOT NULL,
        status TEXT NOT NULL,
        unresolved_alert_count INTEGER NOT NULL DEFAULT 0,
        cash_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        notes TEXT,
        submitted_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(record_date, amoeba_id, supervisor_person_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ops_daily_closeouts_date
        ON ops_daily_closeouts(record_date DESC, amoeba_id);

      CREATE TABLE IF NOT EXISTS ops_vehicles (
        vehicle_id TEXT PRIMARY KEY,
        plate TEXT NOT NULL UNIQUE,
        vehicle_type TEXT NOT NULL,
        amoeba_id TEXT NOT NULL,
        make_model TEXT,
        color TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        assigned_operator_id TEXT,
        tracker_device_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      ALTER TABLE ops_vehicles ADD COLUMN IF NOT EXISTS tracker_device_id TEXT;
      ALTER TABLE ops_vehicles ADD COLUMN IF NOT EXISTS tracker_provider TEXT;
      -- A bike is either internal-combustion (ice) or electric (ev); "fuel" is
      -- litres for ICE, kWh of charge for EV. Derived from the source, never
      -- blindly defaulted: Tankvolt/Orbit are EV; Gamma/GigMile/Q-Link are ICE.
      ALTER TABLE ops_vehicles ADD COLUMN IF NOT EXISTS powertrain TEXT;
      UPDATE ops_vehicles SET powertrain = 'ev'
        WHERE powertrain IS NULL
          AND (LOWER(COALESCE(tracker_provider, '')) IN ('tankvolt', 'orbit')
            OR LOWER(COALESCE(make_model, '')) LIKE '%tankvolt%'
            OR LOWER(COALESCE(make_model, '')) LIKE '%orbit%');
      UPDATE ops_vehicles SET powertrain = 'ice'
        WHERE powertrain IS NULL
          AND (LOWER(COALESCE(make_model, '')) LIKE '%gamma%'
            OR LOWER(COALESCE(make_model, '')) LIKE '%gig%'
            OR LOWER(COALESCE(make_model, '')) LIKE '%qlink%'
            OR LOWER(COALESCE(make_model, '')) LIKE '%q-link%');
      -- A vehicle may be bought and held in the warehouse before it is allocated
      -- to an amoeba, so amoeba_id is optional (NULL = unassigned/warehouse).
      ALTER TABLE ops_vehicles ALTER COLUMN amoeba_id DROP NOT NULL;

      -- Some fleets (e.g. Tankvolt EV bikes) are tracked by VIN and have no
      -- registration plate yet, so plate is optional. It stays UNIQUE, which in
      -- Postgres still permits many NULLs.
      ALTER TABLE ops_vehicles ALTER COLUMN plate DROP NOT NULL;

      -- General inventory: the batteries, chargers and spare parts the vehicle
      -- import deliberately skips. A battery is linked to the bike it powers by
      -- VIN (assigned_vehicle_id → ops_vehicles) — we still track battery<->bike
      -- custody here even though Tankvolt owns the physical pairing. identifier
      -- is the serial/asset code; natural_key (category + lower(identifier))
      -- makes a re-imported sheet upsert in place rather than duplicate.
      CREATE TABLE IF NOT EXISTS ops_inventory_items (
        item_id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        identifier TEXT,
        make_model TEXT,
        status TEXT NOT NULL DEFAULT 'in_stock',
        assigned_vehicle_id TEXT REFERENCES ops_vehicles(vehicle_id),
        assigned_site_id TEXT,
        notes TEXT,
        natural_key TEXT UNIQUE,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_category ON ops_inventory_items(category, status);

      CREATE TABLE IF NOT EXISTS ops_integration_health (
        integration_key TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        detail TEXT,
        last_ok_at TIMESTAMPTZ,
        status_since TIMESTAMPTZ,
        last_checked_at TIMESTAMPTZ NOT NULL,
        latency_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS ops_vehicle_control_actions (
        control_action_id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES ops_vehicles(vehicle_id),
        provider TEXT NOT NULL,
        command TEXT NOT NULL,
        reason TEXT NOT NULL,
        stolen_override BOOLEAN NOT NULL DEFAULT FALSE,
        requested_by_person_id TEXT NOT NULL,
        result_code INTEGER,
        result_detail TEXT,
        command_results JSONB,
        succeeded BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_platform_accounts (
        platform_account_id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        display_name TEXT NOT NULL,
        vehicle_type TEXT NOT NULL,
        account_subtype TEXT NOT NULL,
        credentials_key TEXT NOT NULL,
        external_account_id TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_operator_platform_accounts (
        registration_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id) ON DELETE CASCADE,
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        platform_operator_id TEXT NOT NULL,
        registration_status TEXT NOT NULL DEFAULT 'registered',
        activated_at TIMESTAMPTZ,
        deactivated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE (operator_id, platform_account_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ops_registration_platform_driver
        ON ops_operator_platform_accounts(platform_account_id, platform_operator_id);

      CREATE TABLE IF NOT EXISTS ops_ingestion_runs (
        ingestion_run_id TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        record_date DATE NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL,
        records_received INTEGER NOT NULL DEFAULT 0,
        records_upserted INTEGER NOT NULL DEFAULT 0,
        records_rejected INTEGER NOT NULL DEFAULT 0,
        errors JSONB NOT NULL DEFAULT '[]'::jsonb,
        started_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ,
        requested_by_person_id TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_ops_ingestion_runs_date
        ON ops_ingestion_runs(record_date DESC, started_at DESC);

      -- inDrive per-ride ledger (system-of-record for inDrive). One row per
      -- completed order, idempotent on order_uuid, so re-reading the rolling
      -- window just re-upserts. operator_id is NULL until the driver is mapped
      -- (then the quarantine replays). gmv_ngn carries the per-order gross price
      -- (inDrive's gmv_clean_local); it is NULL only for orders a sheet hasn't
      -- priced yet, which the daily-revenue rollup skips.
      CREATE TABLE IF NOT EXISTS ops_indrive_orders (
        order_uuid TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        driver_id TEXT NOT NULL,
        operator_id TEXT REFERENCES ops_operators(operator_id),
        order_date DATE,
        order_timestamp TIMESTAMPTZ,
        distance_km NUMERIC(10, 3),
        gmv_ngn NUMERIC(12, 2),
        from_address TEXT,
        to_address TEXT,
        week_start DATE,
        week_end DATE,
        driver_name TEXT,
        driver_phone TEXT,
        vehicle_plate TEXT,
        raw JSONB,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_indrive_orders_operator_date
        ON ops_indrive_orders(operator_id, order_date);
      CREATE INDEX IF NOT EXISTS idx_ops_indrive_orders_driver_date
        ON ops_indrive_orders(driver_id, order_date);

      CREATE TABLE IF NOT EXISTS ops_platform_daily_records (
        daily_record_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        ingestion_run_id TEXT REFERENCES ops_ingestion_runs(ingestion_run_id),
        record_date DATE NOT NULL,
        trips_total INTEGER NOT NULL DEFAULT 0,
        trips_completed INTEGER NOT NULL DEFAULT 0,
        trips_cancelled INTEGER NOT NULL DEFAULT 0,
        trips_no_response INTEGER NOT NULL DEFAULT 0,
        trips_rejected INTEGER NOT NULL DEFAULT 0,
        ride_revenue_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        net_earnings_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        booking_fees_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        cash_trips INTEGER NOT NULL DEFAULT 0,
        card_trips INTEGER NOT NULL DEFAULT 0,
        acceptance_pct NUMERIC(5, 2),
        cancellation_pct NUMERIC(5, 2),
        completion_pct NUMERIC(5, 2),
        hours_online NUMERIC(6, 2) NOT NULL DEFAULT 0,
        last_seen_at TIMESTAMPTZ,
        current_status TEXT NOT NULL DEFAULT 'unknown',
        source TEXT NOT NULL DEFAULT 'live',
        data_quality TEXT NOT NULL DEFAULT 'authoritative',
        provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
        raw_payload JSONB,
        ingested_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE (operator_id, platform_account_id, record_date)
      );

      CREATE INDEX IF NOT EXISTS idx_ops_daily_records_date
        ON ops_platform_daily_records(record_date DESC);
      CREATE INDEX IF NOT EXISTS idx_ops_daily_records_operator_date
        ON ops_platform_daily_records(operator_id, record_date DESC);

      ALTER TABLE ops_platform_daily_records
        ADD COLUMN IF NOT EXISTS official_distance_km NUMERIC(10, 2);

      -- Last-known-good import format fingerprint per file source (Phase D schema
      -- guard). JSON: { version, hash, columns, updated_at }. Null until a clean
      -- import stores one.
      ALTER TABLE ops_platform_accounts
        ADD COLUMN IF NOT EXISTS schema_fingerprint JSONB;

      -- Before-image of a daily record that a manual correction overwrote, so
      -- every override is recoverable and explainable. Automated 'live' syncs
      -- never write here.
      CREATE TABLE IF NOT EXISTS ops_daily_record_overrides (
        override_id TEXT PRIMARY KEY,
        daily_record_id TEXT NOT NULL,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        record_date DATE NOT NULL,
        prior_row JSONB NOT NULL,
        prior_data_quality TEXT,
        new_source TEXT NOT NULL,
        new_data_quality TEXT NOT NULL,
        forced BOOLEAN NOT NULL DEFAULT FALSE,
        override_reason TEXT,
        overridden_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_record_overrides_lookup
        ON ops_daily_record_overrides(operator_id, record_date DESC);

      -- A supervisor's answer to "this operator had NO on-demand (ride-hailing)
      -- data for this date — is that real?". Recording one here means "confirmed:
      -- delivery-only / genuinely no on-demand", which turns the leaderboard's
      -- "unconfirmed" on-demand flag into a legitimate not-applicable (the
      -- acceptance/cash components stay out of the blend without a data-problem
      -- flag). Absence of a row = still unconfirmed = still flagged.
      CREATE TABLE IF NOT EXISTS ops_on_demand_confirmations (
        confirmation_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        record_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'no_on_demand',
        note TEXT,
        confirmed_by TEXT NOT NULL,
        confirmed_at TIMESTAMPTZ NOT NULL,
        UNIQUE (operator_id, record_date)
      );
      CREATE INDEX IF NOT EXISTS idx_ops_on_demand_confirmations_date
        ON ops_on_demand_confirmations(record_date DESC);

      CREATE TABLE IF NOT EXISTS ops_revenue_pace_profiles (
        pace_profile_id TEXT PRIMARY KEY,
        vehicle_type TEXT NOT NULL,
        day_type TEXT NOT NULL DEFAULT 'all',
        daily_target_ngn NUMERIC(12, 2) NOT NULL,
        checkpoints JSONB NOT NULL,
        warning_tolerance_pct NUMERIC(5, 2) NOT NULL DEFAULT 10,
        critical_tolerance_pct NUMERIC(5, 2) NOT NULL DEFAULT 20,
        effective_from DATE NOT NULL,
        effective_to DATE,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_vehicle_efficiency_policies (
        efficiency_policy_id TEXT PRIMARY KEY,
        vehicle_type TEXT NOT NULL,
        make_model TEXT,
        fuel_type TEXT NOT NULL DEFAULT 'petrol',
        standard_daily_fuel_quantity NUMERIC(10, 2) NOT NULL,
        fuel_unit TEXT NOT NULL DEFAULT 'litres',
        expected_distance_km NUMERIC(10, 2) NOT NULL,
        allowed_variance_pct NUMERIC(5, 2) NOT NULL DEFAULT 10,
        price_per_unit_ngn NUMERIC(10, 2),
        effective_from DATE NOT NULL,
        effective_to DATE,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      ALTER TABLE ops_vehicle_efficiency_policies
        ADD COLUMN IF NOT EXISTS price_per_unit_ngn NUMERIC(10, 2);
      -- An efficiency policy may be scoped to a powertrain (ice|ev), so EV and
      -- ICE bikes of the same vehicle_type don't collide on one fuel economy.
      ALTER TABLE ops_vehicle_efficiency_policies
        ADD COLUMN IF NOT EXISTS powertrain TEXT;
      -- Threshold for the fuel-price overspend flag (Phase E). Null → code
      -- fallback. Distinct from allowed_variance_pct, which governs distance.
      ALTER TABLE ops_vehicle_efficiency_policies
        ADD COLUMN IF NOT EXISTS fuel_price_variance_pct NUMERIC(5, 2);

      -- Repeated saves once stacked duplicate versions (same vehicle
      -- type + make/model + effective date); keep the newest of each.
      DELETE FROM ops_vehicle_efficiency_policies a
      USING ops_vehicle_efficiency_policies b
      WHERE a.vehicle_type = b.vehicle_type
        AND COALESCE(a.make_model, '') = COALESCE(b.make_model, '')
        AND a.effective_from = b.effective_from
        AND (a.updated_at < b.updated_at
          OR (a.updated_at = b.updated_at AND a.efficiency_policy_id < b.efficiency_policy_id));

      DELETE FROM ops_revenue_pace_profiles a
      USING ops_revenue_pace_profiles b
      WHERE a.vehicle_type = b.vehicle_type
        AND a.day_type = b.day_type
        AND a.effective_from = b.effective_from
        AND (a.updated_at < b.updated_at
          OR (a.updated_at = b.updated_at AND a.pace_profile_id < b.pace_profile_id));

      CREATE TABLE IF NOT EXISTS ops_economics_policies (
        economics_policy_id TEXT PRIMARY KEY,
        policy_name TEXT NOT NULL,
        admin_staff_daily_cost_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        operator_labour_share_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
        daily_overhead_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        expected_hours_per_operator NUMERIC(5, 2) NOT NULL DEFAULT 10,
        effective_from DATE NOT NULL,
        effective_to DATE,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_fuel_issues (
        fuel_issue_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        vehicle_id TEXT NOT NULL REFERENCES ops_vehicles(vehicle_id),
        operating_date DATE NOT NULL,
        quantity NUMERIC(10, 2) NOT NULL,
        unit TEXT NOT NULL,
        issued_at TIMESTAMPTZ NOT NULL,
        confirmed_by_person_id TEXT NOT NULL,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(operator_id, vehicle_id, operating_date)
      );

      -- Actual fuel cost the receipt substantiates (Phase E). The fuel issue
      -- records the dispensed quantity; the receipt proves what was paid. Either
      -- the per-unit price or the total is entered; the other is derived.
      ALTER TABLE ops_fuel_issues ADD COLUMN IF NOT EXISTS price_per_unit_ngn NUMERIC(10, 2);
      ALTER TABLE ops_fuel_issues ADD COLUMN IF NOT EXISTS total_cost_ngn NUMERIC(12, 2);

      -- HMO (Flexicare) facilities shown as a reference layer on the fleet maps
      -- (Phase F). The source sheet carries no coordinates, so lat/lng are
      -- geocoded offline before import and tagged by precision in coords_quality
      -- ('street' | 'lga_centroid' | 'failed'). A facility with no coordinates is
      -- stored but never plotted until its location is corrected. Upserted by a
      -- stable natural key (lower(name)+lower(lga)) so re-importing a refreshed
      -- monthly sheet updates in place.
      CREATE TABLE IF NOT EXISTS ops_hospitals (
        hospital_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider_type TEXT,
        address TEXT,
        state TEXT,
        lga TEXT,
        phone TEXT,
        lat NUMERIC(9, 6),
        lng NUMERIC(9, 6),
        coords_quality TEXT NOT NULL DEFAULT 'failed',
        hmo_coverage TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        notes TEXT,
        natural_key TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_tracker_daily_records (
        tracker_record_id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES ops_vehicles(vehicle_id),
        tracker_account_id TEXT,
        record_date DATE NOT NULL,
        actual_distance_km NUMERIC(10, 2) NOT NULL,
        data_quality TEXT NOT NULL DEFAULT 'authoritative',
        raw_payload JSONB,
        source TEXT NOT NULL DEFAULT 'live',
        ingested_at TIMESTAMPTZ NOT NULL,
        UNIQUE(vehicle_id, record_date)
      );

      CREATE TABLE IF NOT EXISTS ops_alerts (
        alert_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        platform_account_id TEXT REFERENCES ops_platform_accounts(platform_account_id),
        alert_type TEXT NOT NULL,
        alert_date DATE NOT NULL,
        tier INTEGER NOT NULL DEFAULT 0,
        episode_key TEXT,
        fired_at TIMESTAMPTZ NOT NULL,
        resolution_status TEXT NOT NULL DEFAULT 'open',
        acknowledged_at TIMESTAMPTZ,
        acknowledged_by_person_id TEXT,
        resolved_at TIMESTAMPTZ,
        resolved_by_person_id TEXT,
        resolution_notes TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb
      );

      CREATE TABLE IF NOT EXISTS ops_notification_deliveries (
        notification_delivery_id TEXT PRIMARY KEY,
        alert_id TEXT REFERENCES ops_alerts(alert_id),
        recipient_person_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        payload JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempt INTEGER NOT NULL DEFAULT 0,
        provider_message_id TEXT,
        error_summary TEXT,
        next_attempt_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        delivered_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(alert_id, recipient_person_id, channel)
      );

      CREATE INDEX IF NOT EXISTS idx_ops_notifications_status
        ON ops_notification_deliveries(status, next_attempt_at, created_at);

      -- Web Push (SOS): one row per browser install a person has opted in on.
      CREATE TABLE IF NOT EXISTS ops_push_subscriptions (
        push_subscription_id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_push_subs_person
        ON ops_push_subscriptions(person_id, active);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_alerts_dedup
        ON ops_alerts(operator_id, alert_type, alert_date, COALESCE(episode_key, ''), tier);

      CREATE TABLE IF NOT EXISTS ops_audit_entries (
        audit_id TEXT PRIMARY KEY,
        actor_person_id TEXT,
        actor_type TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        before_state JSONB,
        after_state JSONB,
        occurred_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_idempotency_records (
        idempotency_key TEXT PRIMARY KEY,
        status INTEGER NOT NULL,
        body JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_daily_report_snapshots (
        report_id TEXT PRIMARY KEY,
        record_date DATE NOT NULL,
        amoeba_id TEXT,
        revision INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'generated',
        summary JSONB NOT NULL,
        rows JSONB NOT NULL,
        generated_by_person_id TEXT,
        generated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(record_date, amoeba_id, revision)
      );

      CREATE INDEX IF NOT EXISTS idx_ops_daily_reports_date
        ON ops_daily_report_snapshots(record_date DESC, generated_at DESC);

      CREATE TABLE IF NOT EXISTS ops_scheduled_jobs (
        job_name TEXT PRIMARY KEY,
        owning_module TEXT NOT NULL,
        trigger_mechanism TEXT NOT NULL,
        schedule_wat TEXT NOT NULL,
        queue_name TEXT NOT NULL,
        timeout_seconds INTEGER NOT NULL,
        max_attempts INTEGER NOT NULL,
        backoff_seconds INTEGER NOT NULL,
        idempotency_strategy TEXT NOT NULL,
        freshness_sla_minutes INTEGER NOT NULL,
        dependencies JSONB NOT NULL DEFAULT '[]'::jsonb,
        alert_recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
        source_finality TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_scheduled_job_runs (
        scheduled_job_run_id TEXT PRIMARY KEY,
        job_name TEXT NOT NULL REFERENCES ops_scheduled_jobs(job_name),
        requested_window_start TIMESTAMPTZ,
        requested_window_end TIMESTAMPTZ,
        scheduler_trigger_id TEXT,
        queue_job_id TEXT,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        records_received INTEGER NOT NULL DEFAULT 0,
        records_upserted INTEGER NOT NULL DEFAULT 0,
        records_rejected INTEGER NOT NULL DEFAULT 0,
        requested_by_person_id TEXT,
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        error_summary TEXT,
        next_retry_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_job_runs_name_created
        ON ops_scheduled_job_runs(job_name, created_at DESC);

      ALTER TABLE ops_alerts
        ADD COLUMN IF NOT EXISTS deviation_reason_code TEXT,
        ADD COLUMN IF NOT EXISTS deviation_reason_note TEXT,
        ADD COLUMN IF NOT EXISTS deviation_submitted_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS deviation_submitted_by_person_id TEXT,
        ADD COLUMN IF NOT EXISTS deviation_review_status TEXT,
        ADD COLUMN IF NOT EXISTS deviation_reviewed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS deviation_reviewed_by_person_id TEXT,
        ADD COLUMN IF NOT EXISTS deviation_review_note TEXT,
        ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS escalated_by_person_id TEXT,
        ADD COLUMN IF NOT EXISTS escalation_note TEXT;

      CREATE TABLE IF NOT EXISTS ops_media_files (
        media_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        content_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        captured_at TIMESTAMPTZ NOT NULL,
        gps_lat NUMERIC(10, 6),
        gps_lng NUMERIC(10, 6),
        storage_path TEXT NOT NULL,
        uploaded_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      -- Which store physically holds the bytes: 'local' (disk) for operational
      -- camera media, or a document store (e.g. 'seafile') for the document
      -- kinds. storage_path is opaque and interpreted by that backend only.
      ALTER TABLE ops_media_files
        ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'local';

      -- Generic typed attachment of a media/document file to any owner record
      -- (operator, vehicle, fuel_issue, ...). Gives named slots + labels and is
      -- reused across entities, rather than a media_ids column per table.
      CREATE TABLE IF NOT EXISTS ops_document_links (
        link_id TEXT PRIMARY KEY,
        owner_type TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        doc_type TEXT NOT NULL,
        label TEXT,
        media_id TEXT NOT NULL REFERENCES ops_media_files(media_id),
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_document_links_owner
        ON ops_document_links(owner_type, owner_id);

      CREATE TABLE IF NOT EXISTS ops_incidents (
        incident_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        vehicle_id TEXT REFERENCES ops_vehicles(vehicle_id),
        incident_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'normal',
        description TEXT,
        gps_lat NUMERIC(10, 6),
        gps_lng NUMERIC(10, 6),
        media_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        status TEXT NOT NULL DEFAULT 'open',
        reported_by_person_id TEXT NOT NULL,
        occurred_at TIMESTAMPTZ NOT NULL,
        acknowledged_at TIMESTAMPTZ,
        acknowledged_by_person_id TEXT,
        resolved_at TIMESTAMPTZ,
        resolved_by_person_id TEXT,
        resolution_notes TEXT,
        owner_person_id TEXT,
        required_action TEXT,
        cost_implication_ngn NUMERIC(12, 2),
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      ALTER TABLE ops_incidents ADD COLUMN IF NOT EXISTS owner_person_id TEXT;
      ALTER TABLE ops_incidents ADD COLUMN IF NOT EXISTS required_action TEXT;
      ALTER TABLE ops_incidents ADD COLUMN IF NOT EXISTS cost_implication_ngn NUMERIC(12, 2);

      CREATE INDEX IF NOT EXISTS idx_ops_incidents_status
        ON ops_incidents(status, occurred_at DESC);

      CREATE TABLE IF NOT EXISTS ops_vehicle_inspections (
        inspection_id TEXT PRIMARY KEY,
        vehicle_id TEXT NOT NULL REFERENCES ops_vehicles(vehicle_id),
        amoeba_id TEXT NOT NULL,
        inspected_by_person_id TEXT NOT NULL,
        odometer_km NUMERIC(10, 1),
        fuel_level_pct NUMERIC(5, 2),
        condition TEXT NOT NULL,
        issue_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
        notes TEXT,
        media_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        review_status TEXT NOT NULL DEFAULT 'pending',
        reviewed_at TIMESTAMPTZ,
        reviewed_by_person_id TEXT,
        review_note TEXT,
        inspected_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_inspections_vehicle
        ON ops_vehicle_inspections(vehicle_id, inspected_at DESC);

      CREATE TABLE IF NOT EXISTS ops_maintenance_reports (
        maintenance_id TEXT PRIMARY KEY,
        operator_id TEXT REFERENCES ops_operators(operator_id),
        vehicle_id TEXT NOT NULL REFERENCES ops_vehicles(vehicle_id),
        category TEXT NOT NULL,
        description TEXT,
        media_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        status TEXT NOT NULL DEFAULT 'open',
        cost_ngn NUMERIC(12, 2),
        resolution_notes TEXT,
        reported_by_person_id TEXT NOT NULL,
        resolved_at TIMESTAMPTZ,
        resolved_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_maintenance_status
        ON ops_maintenance_reports(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS ops_expenses (
        expense_id TEXT PRIMARY KEY,
        expense_date DATE NOT NULL,
        amoeba_id TEXT,
        category TEXT NOT NULL,
        description TEXT,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        allocation TEXT NOT NULL DEFAULT 'direct',
        evidence_reference TEXT,
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_expenses_date
        ON ops_expenses(expense_date DESC, amoeba_id);

      CREATE TABLE IF NOT EXISTS ops_transfer_price_events (
        transfer_price_event_id TEXT PRIMARY KEY,
        external_event_id TEXT UNIQUE,
        event_date DATE NOT NULL,
        from_amoeba_id TEXT NOT NULL,
        to_amoeba_id TEXT NOT NULL,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        description TEXT,
        source_system TEXT NOT NULL DEFAULT 'tms',
        recorded_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ops_transfer_price_date
        ON ops_transfer_price_events(event_date DESC);

      CREATE TABLE IF NOT EXISTS ops_fleet_policy (
        policy_id TEXT PRIMARY KEY,
        inspection_interval_hours NUMERIC(6, 1) NOT NULL DEFAULT 48,
        service_interval_days NUMERIC(5, 1) NOT NULL DEFAULT 14,
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );
      -- End-of-day closeout is only open in a Lagos-time window (default 18:00
      -- through 04:00 next-day); a wrap-around window has start > end.
      ALTER TABLE ops_fleet_policy ADD COLUMN IF NOT EXISTS closeout_window_start_hour INTEGER NOT NULL DEFAULT 18;
      ALTER TABLE ops_fleet_policy ADD COLUMN IF NOT EXISTS closeout_window_end_hour INTEGER NOT NULL DEFAULT 4;

      CREATE TABLE IF NOT EXISTS ops_platform_payment_records (
        payment_record_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        record_date DATE NOT NULL,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        transaction_count INTEGER,
        source TEXT NOT NULL DEFAULT 'manual',
        notes TEXT,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(operator_id, platform_account_id, record_date)
      );

      CREATE TABLE IF NOT EXISTS ops_performance_cash_records (
        performance_record_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        platform_account_id TEXT NOT NULL REFERENCES ops_platform_accounts(platform_account_id),
        period_start DATE NOT NULL,
        period_end DATE NOT NULL,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        source TEXT NOT NULL DEFAULT 'import',
        notes TEXT,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(operator_id, platform_account_id, period_start, period_end)
      );

      CREATE TABLE IF NOT EXISTS ops_delivery_customers (
        delivery_customer_id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        contact TEXT,
        notes TEXT,
        contract_price_ngn NUMERIC(12, 2) NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_delivery_allocated_prices (
        allocated_price_id TEXT PRIMARY KEY,
        price_ngn NUMERIC(12, 2) NOT NULL,
        effective_from DATE NOT NULL,
        effective_to DATE,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_delivery_batches (
        batch_id TEXT PRIMARY KEY,
        delivery_customer_id TEXT NOT NULL REFERENCES ops_delivery_customers(delivery_customer_id),
        amoeba_id TEXT NOT NULL,
        batch_date DATE NOT NULL,
        manifest_ref TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        expected_count INTEGER NOT NULL DEFAULT 0,
        received_count INTEGER NOT NULL DEFAULT 0,
        sorted_count INTEGER NOT NULL DEFAULT 0,
        counts_source TEXT NOT NULL DEFAULT 'customer_app_manual',
        notes TEXT,
        created_by_person_id TEXT,
        closed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_batches_date ON ops_delivery_batches(batch_date DESC, amoeba_id);

      CREATE TABLE IF NOT EXISTS ops_delivery_assignments (
        assignment_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES ops_delivery_batches(batch_id),
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        assigned_count INTEGER NOT NULL,
        delivered_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        returned_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'assigned',
        counts_source TEXT NOT NULL DEFAULT 'customer_app_manual',
        updated_by_person_id TEXT,
        supervisor_confirmed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(batch_id, operator_id)
      );

      ALTER TABLE ops_delivery_assignments ADD COLUMN IF NOT EXISTS supervisor_confirmed_at TIMESTAMPTZ;

      -- Actual company (contract) revenue for this operator's deliveries in the batch,
      -- used when the customer's revenue is the partner's real per-stop/parcel fee rather
      -- than a flat contract price (e.g. Jumia: variable stop fees). NULL => fall back to
      -- delivered_count * customer.contract_price_ngn (Speedaf and manual batches).
      ALTER TABLE ops_delivery_assignments ADD COLUMN IF NOT EXISTS contract_revenue_ngn NUMERIC(14, 2);

      CREATE TABLE IF NOT EXISTS ops_delivery_stops (
        stop_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES ops_delivery_batches(batch_id),
        assignment_id TEXT REFERENCES ops_delivery_assignments(assignment_id),
        sequence INTEGER NOT NULL DEFAULT 0,
        customer_name TEXT NOT NULL,
        address TEXT,
        phone TEXT,
        parcel_count INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        failed_reason TEXT,
        notes TEXT,
        media_ids JSONB NOT NULL DEFAULT '[]',
        arrival_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        recorded_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_stops_batch ON ops_delivery_stops(batch_id, sequence);

      CREATE TABLE IF NOT EXISTS ops_delivery_exceptions (
        exception_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL REFERENCES ops_delivery_batches(batch_id),
        assignment_id TEXT REFERENCES ops_delivery_assignments(assignment_id),
        category TEXT NOT NULL,
        note TEXT,
        media_ids JSONB NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'open',
        resolution_notes TEXT,
        resolved_at TIMESTAMPTZ,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ops_leaderboard_config (
        config_id TEXT PRIMARY KEY,
        acceptance_weight NUMERIC(4, 2) NOT NULL DEFAULT 0.30,
        online_weight NUMERIC(4, 2) NOT NULL DEFAULT 0.30,
        cash_weight NUMERIC(4, 2) NOT NULL DEFAULT 0.30,
        revenue_weight NUMERIC(4, 2) NOT NULL DEFAULT 0.10,
        default_timeline TEXT NOT NULL DEFAULT 'this_week',
        company_wide_visible BOOLEAN NOT NULL DEFAULT TRUE,
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );

      -- Flexi Points programme configuration (singleton). Every number the
      -- programme runs on is editable here from the HR admin console — nothing
      -- is hard-coded in the scoring. Points are a performance record only; they
      -- are NOT a share of ownership. Fleximotion owns the bike 100% until the
      -- full points target is reached and a transfer is completed.
      CREATE TABLE IF NOT EXISTS ops_flexi_points_config (
        config_id TEXT PRIMARY KEY,
        standard_threshold_ngn NUMERIC(12, 2) NOT NULL DEFAULT 32000,
        accommodated_threshold_ngn NUMERIC(12, 2) NOT NULL DEFAULT 35000,
        accelerator_step_ngn NUMERIC(12, 2) NOT NULL DEFAULT 6000,
        points_target INTEGER NOT NULL DEFAULT 624,
        daily_cap INTEGER,
        take_home_points INTEGER NOT NULL DEFAULT 120,
        cadence_points INTEGER NOT NULL DEFAULT 9,
        cadence_days INTEGER NOT NULL DEFAULT 14,
        audit_points INTEGER NOT NULL DEFAULT 600,
        transfer_window_days INTEGER NOT NULL DEFAULT 14,
        enrollment TEXT NOT NULL DEFAULT 'automatic',
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );

      -- Phase-1 go-live: pay class splits riders (bikes) from drivers (Qute
      -- cars, moved off ride-hailing into delivery). Allocated price becomes
      -- class-aware: a class-specific row wins, else the global 'all' row.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS operator_class TEXT NOT NULL DEFAULT 'rider';
      ALTER TABLE ops_delivery_allocated_prices ADD COLUMN IF NOT EXISTS operator_class TEXT NOT NULL DEFAULT 'all';
      ALTER TABLE ops_delivery_allocated_prices ADD COLUMN IF NOT EXISTS daily_basic_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0;
      -- Phase 2: the attributed (allocated) rate can also be set per delivery
      -- customer, so ₦/parcel is configurable per vehicle class AND per client.
      ALTER TABLE ops_delivery_allocated_prices ADD COLUMN IF NOT EXISTS delivery_customer_id TEXT;
      -- Phase 2: delivery pace inputs live on the per-vehicle-type pace profile.
      ALTER TABLE ops_revenue_pace_profiles ADD COLUMN IF NOT EXISTS delivery_parcels_per_hour NUMERIC(6, 2) NOT NULL DEFAULT 5;
      ALTER TABLE ops_revenue_pace_profiles ADD COLUMN IF NOT EXISTS delivery_journey_buffer_hours NUMERIC(4, 2) NOT NULL DEFAULT 1;

      -- Revenue-source model: ride platforms and delivery customers are unified
      -- as "revenue sources", each with an integration mode (api | headless |
      -- file | manual) that says HOW its daily data arrives. Delivery customers
      -- additionally bind to the connector that feeds them. Additive — existing
      -- rows keep working and are backfilled in seed().
      ALTER TABLE ops_platform_accounts ADD COLUMN IF NOT EXISTS integration_mode TEXT;
      ALTER TABLE ops_delivery_customers ADD COLUMN IF NOT EXISTS integration_mode TEXT;
      ALTER TABLE ops_delivery_customers ADD COLUMN IF NOT EXISTS connector_provider TEXT;
      ALTER TABLE ops_delivery_customers ADD COLUMN IF NOT EXISTS external_account_id TEXT;

      -- Speedaf (and future customers) name their courier as free text on the
      -- export ("ODEH", "Uche"); map each to a real operator once, then every
      -- import auto-resolves. Amoeba is never stored here — it comes from the
      -- mapped operator (identity), the single source of org placement.
      CREATE TABLE IF NOT EXISTS ops_delivery_courier_aliases (
        alias_id TEXT PRIMARY KEY,
        delivery_customer_id TEXT REFERENCES ops_delivery_customers(delivery_customer_id),
        courier_norm TEXT NOT NULL,
        display_seen TEXT NOT NULL,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(delivery_customer_id, courier_norm)
      );

      -- One row per Speedaf export ingested (manual upload or the scheduled
      -- headless pull). The waybill rows land on the batch/assignment model;
      -- this is the capture log + system-of-record trail.
      CREATE TABLE IF NOT EXISTS ops_delivery_imports (
        import_id TEXT PRIMARY KEY,
        delivery_customer_id TEXT NOT NULL REFERENCES ops_delivery_customers(delivery_customer_id),
        batch_date DATE NOT NULL,
        capture_source TEXT NOT NULL DEFAULT 'manual_upload',
        file_name TEXT,
        row_count INTEGER NOT NULL DEFAULT 0,
        matched_count INTEGER NOT NULL DEFAULT 0,
        unmapped_count INTEGER NOT NULL DEFAULT 0,
        delivered_count INTEGER NOT NULL DEFAULT 0,
        unmapped_couriers JSONB NOT NULL DEFAULT '[]'::jsonb,
        imported_by_person_id TEXT NOT NULL,
        imported_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_imports_date ON ops_delivery_imports(batch_date DESC);

      -- Raw Speedaf waybills — the system of record, stored on EVERY import
      -- regardless of whether the courier is mapped to an operator yet.
      -- Ingestion (get the data in) is deliberately separate from attribution
      -- (which operator gets credit). Re-import updates each waybill in place.
      CREATE TABLE IF NOT EXISTS ops_speedaf_waybills (
        waybill_row_id TEXT PRIMARY KEY,
        delivery_customer_id TEXT NOT NULL REFERENCES ops_delivery_customers(delivery_customer_id),
        batch_date DATE NOT NULL,
        waybill_no TEXT NOT NULL,
        waybill_status TEXT,
        status_class TEXT NOT NULL DEFAULT 'unknown',
        courier_norm TEXT,
        courier_display TEXT,
        attempts INTEGER,
        last_scan TEXT,
        last_scan_at TIMESTAMPTZ,
        site_of_last_scan TEXT,
        import_id TEXT,
        captured_at TIMESTAMPTZ NOT NULL,
        UNIQUE(delivery_customer_id, batch_date, waybill_no)
      );

      CREATE INDEX IF NOT EXISTS idx_speedaf_waybills_courier ON ops_speedaf_waybills(batch_date DESC, courier_norm);

      -- Site-aware delivery attribution. A courier's free-text name is only unique
      -- WITHIN a Speedaf site ("John", "Odeh" recur across sites), and Flexi runs
      -- several sites under one login — so every waybill carries its delivery site
      -- and a courier→operator alias is keyed per (customer, site, name).
      ALTER TABLE ops_speedaf_waybills ADD COLUMN IF NOT EXISTS delivery_site TEXT;
      ALTER TABLE ops_delivery_courier_aliases ADD COLUMN IF NOT EXISTS delivery_site TEXT;
      ALTER TABLE ops_delivery_courier_aliases DROP CONSTRAINT IF EXISTS ops_delivery_courier_aliases_delivery_customer_id_courier_n_key;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_courier_alias_site ON ops_delivery_courier_aliases (delivery_customer_id, COALESCE(delivery_site, ''), courier_norm);

      -- GPS + supervisor-confirmed operator check-in (resumption discipline).
      -- Geofenced against the operator's approved Sites; approval is required
      -- even when GPS passes, because an office-resident could pass from bed.
      CREATE TABLE IF NOT EXISTS ops_operator_checkins (
        checkin_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        person_id TEXT NOT NULL,
        amoeba_id TEXT NOT NULL,
        check_in_date DATE NOT NULL,
        requested_at TIMESTAMPTZ NOT NULL,
        gps_lat NUMERIC(10, 6),
        gps_lng NUMERIC(10, 6),
        matched_site_id TEXT,
        matched_site_name TEXT,
        distance_m NUMERIC(10, 1),
        geofence_ok BOOLEAN,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by_person_id TEXT,
        decided_at TIMESTAMPTZ,
        decision_note TEXT,
        source TEXT NOT NULL DEFAULT 'operator_self',
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(operator_id, check_in_date)
      );

      CREATE INDEX IF NOT EXISTS idx_operator_checkins_date ON ops_operator_checkins(check_in_date DESC, amoeba_id);

      -- Phase 3 go-live: onboarding ramps + cohorts.
      -- Ramp profile per operator_class: the day-by-day target curve, the
      -- parcels/hour ramp, the on-demand->scheduled split day, and the
      -- completion-bonus parameters. All editable; seeded from the onboarding doc.
      CREATE TABLE IF NOT EXISTS ops_onboarding_ramp_profiles (
        ramp_profile_id TEXT PRIMARY KEY,
        operator_class TEXT NOT NULL DEFAULT 'rider',
        daily_targets_ngn JSONB NOT NULL,            -- ordered array, index 0 = Day 1
        parcels_per_hour_mode TEXT NOT NULL DEFAULT 'proportional', -- proportional | explicit
        parcels_per_hour_by_day JSONB,               -- optional explicit ramp (mode=explicit)
        scheduled_from_day INTEGER NOT NULL DEFAULT 7,
        rest_day_of_week INTEGER NOT NULL DEFAULT 0,  -- 0=Sunday .. 6=Saturday
        completion_bonus_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        missed_day_reduction_pct NUMERIC(6, 2) NOT NULL DEFAULT 0,
        effective_from DATE NOT NULL,
        effective_to DATE,
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      -- Weekly intake batches: everyone shares Day N off the cohort start date.
      CREATE TABLE IF NOT EXISTS ops_onboarding_cohorts (
        cohort_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        operator_class TEXT NOT NULL DEFAULT 'rider',
        amoeba_id TEXT,
        start_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      -- A rider joins a cohort (shared Day N); off-cycle riders leave it null
      -- and anchor on activated_at instead.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS onboarding_cohort_id TEXT;

      -- Company-wide onboarding settings (singleton). cohort_anchor_dow is the
      -- weekday that counts as every cohort's official Day 1 (0=Sun .. 6=Sat;
      -- default 3 = Wednesday). Cohorts are auto-created per week; this sets the
      -- anchor weekday.
      CREATE TABLE IF NOT EXISTS ops_onboarding_settings (
        id INTEGER PRIMARY KEY DEFAULT 1,
        cohort_anchor_dow INTEGER NOT NULL DEFAULT 3,
        updated_at TIMESTAMPTZ NOT NULL
      );
      INSERT INTO ops_onboarding_settings (id, cohort_anchor_dow, updated_at)
        VALUES (1, 3, now()) ON CONFLICT (id) DO NOTHING;

      -- Supervisor onboarding: an assist assignment, not a numeric ramp.
      CREATE TABLE IF NOT EXISTS ops_supervisor_onboardings (
        supervisor_onboarding_id TEXT PRIMARY KEY,
        supervisor_person_id TEXT NOT NULL,
        host_amoeba_id TEXT NOT NULL,
        mentor_person_id TEXT,
        start_date DATE NOT NULL,
        phase TEXT NOT NULL DEFAULT 'scheduled_assist', -- scheduled_assist | on_demand_assist | graduated
        status TEXT NOT NULL DEFAULT 'active',           -- active | graduated | cancelled
        graduated_at TIMESTAMPTZ,
        target_amoeba_id TEXT,
        graduation_route TEXT,                           -- reassign | cell_split
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_supervisor_onboardings_status ON ops_supervisor_onboardings(status, host_amoeba_id);

      -- Daily amoeba top-performer bonus. The single highest net-revenue earner in
      -- an amoeba on a day gets a flat cash bonus IF their net revenue clears a
      -- floor (default ₦28k, the accommodated steady target). Config is a singleton.
      CREATE TABLE IF NOT EXISTS ops_top_performer_bonus_settings (
        id INTEGER PRIMARY KEY DEFAULT 1,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        amount_ngn NUMERIC(12, 2) NOT NULL DEFAULT 2000,
        threshold_ngn NUMERIC(12, 2) NOT NULL DEFAULT 28000,
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );
      INSERT INTO ops_top_performer_bonus_settings (id, enabled, amount_ngn, threshold_ngn, updated_at)
        VALUES (1, TRUE, 2000, 28000, now()) ON CONFLICT (id) DO NOTHING;

      -- One award row per (amoeba, day): the computed winner and the flat bonus.
      -- Recomputed idempotently from settled daily revenue — a late correction can
      -- change the winner, so the row is upserted (and removed if nobody qualifies).
      -- net_revenue_ngn is the rider's combined net (ride + attributed scheduled
      -- delivery), the same figure the pace board judges.
      CREATE TABLE IF NOT EXISTS ops_top_performer_awards (
        award_id TEXT PRIMARY KEY,
        record_date DATE NOT NULL,
        amoeba_id TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        person_id TEXT,
        supervisor_person_id TEXT,
        net_revenue_ngn NUMERIC(12, 2) NOT NULL,
        amount_ngn NUMERIC(12, 2) NOT NULL,
        threshold_ngn NUMERIC(12, 2) NOT NULL,
        status TEXT NOT NULL DEFAULT 'awarded',   -- awarded | paid | void
        computed_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE (record_date, amoeba_id)
      );
      CREATE INDEX IF NOT EXISTS idx_top_performer_awards_date ON ops_top_performer_awards(record_date);
      CREATE INDEX IF NOT EXISTS idx_top_performer_awards_operator ON ops_top_performer_awards(operator_id, record_date);

      -- Quarantine for platform records whose driver isn't mapped to an operator.
      -- Instead of discarding an unmatched ingest record (losing the revenue), we
      -- retain it here with identity hints, alert ops-admin/HR, and replay it into
      -- the real records once the mapping is created. One row per (account, driver,
      -- day); idempotent upsert bumps occurrences on re-ingest.
      CREATE TABLE IF NOT EXISTS ops_unmatched_platform_records (
        unmatched_id TEXT PRIMARY KEY,
        platform_account_id TEXT NOT NULL,
        platform TEXT,
        platform_operator_id TEXT NOT NULL,
        record_date DATE NOT NULL,
        driver_name TEXT,
        driver_phone TEXT,
        vehicle_plate TEXT,
        payload JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',   -- pending | resolved | ignored
        occurrences INTEGER NOT NULL DEFAULT 1,
        alerted_at TIMESTAMPTZ,
        resolved_operator_id TEXT,
        resolved_at TIMESTAMPTZ,
        first_seen_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE (platform_account_id, platform_operator_id, record_date)
      );
      CREATE INDEX IF NOT EXISTS idx_unmatched_pending ON ops_unmatched_platform_records(status, alerted_at);
      CREATE INDEX IF NOT EXISTS idx_unmatched_driver ON ops_unmatched_platform_records(platform_account_id, platform_operator_id);

      -- Company accommodation: finite housing. A unit is a place with a bed
      -- capacity; an operator occupies at most one. Occupancy is derived from
      -- ops_operators.accommodation_unit_id (cleared when an operator leaves
      -- active status, so a bed frees automatically). Not amoeba-scoped.
      CREATE TABLE IF NOT EXISTS ops_accommodation_units (
        accommodation_unit_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        location TEXT,
        capacity INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        created_by_person_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS accommodation_unit_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_operators_accommodation ON ops_operators(accommodation_unit_id);

      -- Accommodation now lives on the SITE: an operator is simply "accommodated"
      -- (housed at their site), capped by the site's accommodation_capacity
      -- (owned by foundation). The old unit pointer is kept dormant for rollback;
      -- it is migrated once into the boolean and cleared on any later change.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS accommodated BOOLEAN NOT NULL DEFAULT FALSE;
      UPDATE ops_operators SET accommodated = TRUE WHERE accommodation_unit_id IS NOT NULL AND accommodated = FALSE;
      CREATE INDEX IF NOT EXISTS idx_operators_accommodated ON ops_operators(site_id, accommodated);

      -- An operator can be onboarded before its amoeba/site is decided; ops-admin
      -- assigns it later from the roster. So amoeba_id and site_id are nullable.
      ALTER TABLE ops_operators ALTER COLUMN amoeba_id DROP NOT NULL;
      ALTER TABLE ops_operators ALTER COLUMN site_id DROP NOT NULL;

      -- Accommodated riders carry a higher steady-state daily target than standard
      -- riders (housing is the trade-off). A null here means "same as standard".
      ALTER TABLE ops_revenue_pace_profiles ADD COLUMN IF NOT EXISTS daily_target_accommodated_ngn NUMERIC(12, 2);

      -- Operator contract gating & activation (spec: docs/operator-contract-activation-spec.md).
      -- operator_status stays the live/not-live authority; contract_stage is the
      -- sub-state WHILE pending_activation and drives the HR pipeline board + the PWA
      -- screen. Values: awaiting_documents | awaiting_acceptance | awaiting_approval
      -- | accepted | grandfathered. NULL = legacy operator, ungated.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS contract_stage TEXT;
      -- Who created the operator record — for the approver≠creator separation-of-duties guard.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS created_by TEXT;
      -- Captured at operator creation (person creation is untouched). Address for all;
      -- licence for drivers. Name/NIN/phone still come from the foundation person.
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS residential_address TEXT;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS drivers_licence_no TEXT;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS guarantor_name TEXT;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS contract_accepted_at TIMESTAMPTZ;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS approved_by TEXT;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS rejected_by TEXT;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
      -- Test/non-production operator rows (e.g. a staff member given an operator
      -- role to exercise the operator PWA). They stay fully functional for the
      -- PWA, but are excluded from every analytics aggregate and denominator so
      -- they never distort Net Earnings, utilisation or "missing operators".
      ALTER TABLE ops_operators ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;

      -- Grandfather the live workforce: anyone currently active is treated as already
      -- contracted (no retroactive acceptance). Legacy non-active rows stay NULL
      -- (ungated), so this migration never locks out an existing operator.
      UPDATE ops_operators SET contract_stage = 'grandfathered'
        WHERE operator_status = 'active' AND contract_stage IS NULL;

      -- On-time attendance (compensation input). The cutoff + soft cap are HR
      -- policy (ops_attendance_policy, effective-dated below). on_time is stamped
      -- once at check-in against the cutoff in force for that date and never
      -- recomputed, so a later policy change can't rewrite history. Pre-cutoff
      -- rows stay on_time NULL and are excluded from on-time %. late_excused lets
      -- a supervisor restore a late check-in to on-time-for-pay with a reason.
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS on_time BOOLEAN;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS cutoff_minute_applied INTEGER;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS lateness_minutes INTEGER;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS late_excused BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS excuse_reason_code TEXT;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS excuse_note TEXT;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS excused_by_person_id TEXT;
      ALTER TABLE ops_operator_checkins ADD COLUMN IF NOT EXISTS excused_at TIMESTAMPTZ;

      -- Org-wide attendance policy, effective-dated (one row per effective_from).
      -- cutoff_minute = latest on-time check-in, minutes since Lagos midnight.
      -- excuse_rate_soft_cap = supervisor excused-late/late ratio above which the
      -- supervisor is flagged (non-blocking). HR-managed in hr-admin-console.
      CREATE TABLE IF NOT EXISTS ops_attendance_policy (
        policy_id TEXT PRIMARY KEY,
        cutoff_minute INTEGER NOT NULL,
        excuse_rate_soft_cap NUMERIC(4, 3) NOT NULL DEFAULT 0.300,
        effective_from DATE NOT NULL,
        set_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE(effective_from)
      );
      -- Seed: 08:30 cutoff (510), 30% soft cap, effective from the project epoch so
      -- every existing and future check-in has a policy in force.
      INSERT INTO ops_attendance_policy (policy_id, cutoff_minute, excuse_rate_soft_cap, effective_from, set_by_person_id, created_at)
        VALUES ('attpol_seed_0001', 510, 0.300, '2026-01-01', NULL, now())
        ON CONFLICT (effective_from) DO NOTHING;

      -- Versioned contract masters (rider/driver), system-admin managed. The master
      -- file lives in Seafile under "operator contracts/templates"; body holds the
      -- text with {{merge}} placeholders. At most one active version per class.
      CREATE TABLE IF NOT EXISTS ops_contract_templates (
        template_id TEXT PRIMARY KEY,
        operator_class TEXT NOT NULL,
        version INTEGER NOT NULL,
        title TEXT,
        body TEXT,
        document_link_id TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        effective_from TIMESTAMPTZ,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_contract_template_active
        ON ops_contract_templates (operator_class) WHERE status = 'active';

      -- Immutable proof of what each operator accepted: version + hash + frozen
      -- rendered copy (Seafile) + timestamp/device. One row per acceptance.
      CREATE TABLE IF NOT EXISTS ops_contract_acceptances (
        acceptance_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        person_id TEXT NOT NULL,
        template_id TEXT,
        template_version INTEGER,
        template_hash TEXT,
        rendered_body TEXT,
        rendered_document_link_id TEXT,
        accepted_at TIMESTAMPTZ NOT NULL,
        accepted_ip TEXT,
        accepted_device TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_contract_acceptances_operator
        ON ops_contract_acceptances (operator_id);

      -- Operator contract, anchored on the PERSON (not the operational ops_operators
      -- record). A row exists once the operator has accepted; status then moves
      -- awaiting_approval → accepted (approval also creates the operational operator
      -- record) or rejected (terminal). Grandfathered/non-operator people have no row.
      CREATE TABLE IF NOT EXISTS ops_operator_contracts (
        contract_id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL UNIQUE,
        operator_class TEXT,
        status TEXT NOT NULL DEFAULT 'awaiting_approval',
        template_id TEXT,
        template_version INTEGER,
        template_hash TEXT,
        rendered_body TEXT,
        accepted_at TIMESTAMPTZ,
        accepted_ip TEXT,
        accepted_device TEXT,
        created_by TEXT,
        approved_by TEXT,
        approved_at TIMESTAMPTZ,
        rejected_by TEXT,
        rejected_at TIMESTAMPTZ,
        rejection_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      -- Training gate: HR-managed videos a newly-onboarded operator must watch on
      -- first login before the working app unlocks. Riders and drivers watch
      -- different sets (audience). The YouTube id is held here, server-side; it is
      -- only ever returned to the authenticated operator who must watch it and is
      -- never rendered as a shareable link (deterrence, not a hard access lock).
      CREATE TABLE IF NOT EXISTS ops_training_videos (
        training_video_id TEXT PRIMARY KEY,
        youtube_video_id TEXT NOT NULL,
        title TEXT NOT NULL,
        audience TEXT NOT NULL DEFAULT 'both',   -- rider | driver | both
        display_order INTEGER NOT NULL DEFAULT 0,
        required BOOLEAN NOT NULL DEFAULT TRUE,
        created_by_person_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_training_videos_audience
        ON ops_training_videos (audience, display_order);

      -- Completion, keyed to the operator record so it persists as ramp-up history.
      -- One row per (operator, video); completed_at is null until the player reports
      -- the video ended.
      CREATE TABLE IF NOT EXISTS ops_operator_training (
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        training_video_id TEXT NOT NULL,
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (operator_id, training_video_id)
      );

      -- Once an operator first clears the gate (watched everything required at that
      -- moment, or logged in with nothing required) we stamp this. It is then never
      -- re-gated, so videos HR adds later do not retro-block an operator already
      -- working. Grandfathering at launch sets it for every pre-existing operator.
      ALTER TABLE ops_operators
        ADD COLUMN IF NOT EXISTS training_gate_cleared_at TIMESTAMPTZ;

      -- One-time marker so the launch grandfather backfill runs exactly once.
      CREATE TABLE IF NOT EXISTS ops_training_settings (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE,
        grandfathered_at TIMESTAMPTZ
      );

      -- Operator earnings & wallet (Operator-Earnings-Wallet-Spec.md). Editable
      -- comp constants; the daily net target itself stays on the operator row /
      -- pace profile, not here. The daily cash bonus starts at a fixed threshold
      -- that depends only on accommodation: ₦32k standard / ₦35k accommodated.
      -- cash_bonus_threshold_margin_ngn (target + ₦7k) is retired and unused.
      CREATE TABLE IF NOT EXISTS ops_earnings_config (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE,
        basic_monthly_ngn NUMERIC(12, 2) NOT NULL DEFAULT 80000,
        kpi_portion_ngn NUMERIC(12, 2) NOT NULL DEFAULT 20000,
        target_days_required INTEGER NOT NULL DEFAULT 23,
        cash_bonus_base_ngn NUMERIC(12, 2) NOT NULL DEFAULT 2000,
        cash_bonus_step_ngn NUMERIC(12, 2) NOT NULL DEFAULT 1000,
        cash_bonus_step_size_ngn NUMERIC(12, 2) NOT NULL DEFAULT 5000,
        cash_bonus_threshold_margin_ngn NUMERIC(12, 2) NOT NULL DEFAULT 7000,
        worked_min_jobs INTEGER NOT NULL DEFAULT 1,
        worked_min_hours NUMERIC(6, 2) NOT NULL DEFAULT 4,
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );
      ALTER TABLE ops_earnings_config
        ADD COLUMN IF NOT EXISTS cash_bonus_threshold_ngn NUMERIC(12, 2) NOT NULL DEFAULT 32000,
        ADD COLUMN IF NOT EXISTS cash_bonus_threshold_accommodated_ngn NUMERIC(12, 2) NOT NULL DEFAULT 35000,
        -- Drivers' plan (owner, 26 Dec 2026), paid every two weeks: ₦35,000 for
        -- attending all 12 working days, plus 21% of their assigned delivery revenue.
        ADD COLUMN IF NOT EXISTS driver_attendance_pay_ngn NUMERIC(12, 2) NOT NULL DEFAULT 35000,
        ADD COLUMN IF NOT EXISTS driver_attendance_days INTEGER NOT NULL DEFAULT 12,
        ADD COLUMN IF NOT EXISTS driver_revenue_share_pct NUMERIC(5, 2) NOT NULL DEFAULT 21;

      -- A supervisor-verified absence: a no-activity day excused with a reason
      -- (approved_leave / medical / bereavement …). Credited as a worked day
      -- toward the attendance bar, so approved leave never costs the KPI.
      CREATE TABLE IF NOT EXISTS ops_absence_excuses (
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        excuse_date DATE NOT NULL,
        reason TEXT NOT NULL,
        note TEXT,
        decided_by_person_id TEXT NOT NULL,
        decided_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (operator_id, excuse_date)
      );

      -- Nightly post-facto cache of each operator's month-to-date standing. Read
      -- models fall back to a live recompute when a row is missing/stale. States:
      -- secured | live | missed; accident-free is on_track | at_risk | forfeited | earned.
      CREATE TABLE IF NOT EXISTS ops_operator_earnings_month (
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        period_ym TEXT NOT NULL,
        worked_days INTEGER NOT NULL DEFAULT 0,
        target_days INTEGER NOT NULL DEFAULT 0,
        excused_days INTEGER NOT NULL DEFAULT 0,
        cash_bonus_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        target_kpi_state TEXT NOT NULL DEFAULT 'live',
        attendance_kpi_state TEXT NOT NULL DEFAULT 'live',
        projected_pay_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0,
        computed_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (operator_id, period_ym)
      );
      ALTER TABLE ops_operator_earnings_month
        ADD COLUMN IF NOT EXISTS accident_kpi_state TEXT NOT NULL DEFAULT 'on_track';

      -- Accidents (Accident-Tracking-Spec.md): a fault-aware record of its own,
      -- not an incident subtype. fault is the supervisor's decision; final_fault
      -- is a manager's overrule and wins when present.
      CREATE TABLE IF NOT EXISTS ops_accidents (
        accident_id TEXT PRIMARY KEY,
        operator_id TEXT NOT NULL REFERENCES ops_operators(operator_id),
        vehicle_id TEXT REFERENCES ops_vehicles(vehicle_id),
        occurred_at TIMESTAMPTZ NOT NULL,
        reported_at TIMESTAMPTZ NOT NULL,
        reported_by_person_id TEXT NOT NULL,
        reporter_role TEXT NOT NULL,
        location_desc TEXT,
        gps_lat NUMERIC(10, 6),
        gps_lng NUMERIC(10, 6),
        severity TEXT NOT NULL DEFAULT 'minor',
        injuries TEXT NOT NULL DEFAULT 'none',
        third_party_involved BOOLEAN NOT NULL DEFAULT FALSE,
        police_report_ref TEXT,
        vehicle_damage_cost_ngn NUMERIC(12, 2),
        description TEXT,
        media_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        review_status TEXT NOT NULL DEFAULT 'reported',
        fault TEXT,
        fault_decided_by_person_id TEXT,
        fault_decided_at TIMESTAMPTZ,
        fault_reason TEXT,
        final_fault TEXT,
        override_by_person_id TEXT,
        override_at TIMESTAMPTZ,
        override_reason TEXT,
        linked_incident_id TEXT REFERENCES ops_incidents(incident_id),
        status TEXT NOT NULL DEFAULT 'open',
        closed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ops_accidents_operator
        ON ops_accidents(operator_id, occurred_at DESC);

      -- Accident-free KPI policy: one audited row, owner/admin only.
      CREATE TABLE IF NOT EXISTS ops_accident_config (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE,
        points_minor INTEGER NOT NULL DEFAULT 1,
        points_moderate INTEGER NOT NULL DEFAULT 2,
        points_major INTEGER NOT NULL DEFAULT 4,
        warn_points INTEGER NOT NULL DEFAULT 2,
        forfeit_points INTEGER NOT NULL DEFAULT 4,
        major_forfeits_outright BOOLEAN NOT NULL DEFAULT FALSE,
        updated_by_person_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL
      );
    `);

    await this.seed();
    await this.seedOnboardingRamp();
    await this.seedScheduledJobs();
    await this.seedLeaderboardConfig();
    await this.seedFlexiPointsConfig();
    await this.seedEarningsConfig();
    await this.seedAccidentConfig();
    await this.seedFleetPolicy();
    await this.seedAllocatedPrice();
    await this.seedTrainingGrandfather();
  }

  // Grandfather every operator that exists when the training gate ships: they are
  // marked cleared so they never hit the gate (decision: first-login-only, no
  // retro-gating). Guarded by a one-row marker so it runs exactly once — operators
  // created after launch keep a null clearance and must pass the gate.
  private async seedTrainingGrandfather() {
    const marker = await this.one<{ grandfathered_at: string | null }>(
      "SELECT grandfathered_at FROM ops_training_settings WHERE singleton = TRUE"
    );
    if (marker?.grandfathered_at) return;
    const now = new Date().toISOString();
    await this.exec(
      "UPDATE ops_operators SET training_gate_cleared_at = $1 WHERE training_gate_cleared_at IS NULL",
      [now]
    );
    await this.exec(
      `INSERT INTO ops_training_settings (singleton, grandfathered_at) VALUES (TRUE, $1)
       ON CONFLICT (singleton) DO UPDATE SET grandfathered_at = EXCLUDED.grandfathered_at`,
      [now]
    );
  }

  async onModuleDestroy() {
    if (this.pool) await this.pool.end();
    if (this.db) await this.db.close();
  }

  // Multi-statement DDL: pg's simple protocol handles it; PGlite needs exec.
  private async ddl(sql: string) {
    if (this.pool) return this.pool.query(sql);
    return this.db!.exec(sql);
  }

  private async run<T>(sql: string, params: unknown[]): Promise<{ rows: T[] }> {
    if (this.pool) {
      // No params -> simple query protocol, which also allows the
      // multi-statement DDL blocks used by onModuleInit.
      const result = params.length
        ? await this.pool.query(sql, encodeParams(params))
        : await this.pool.query(sql);
      return { rows: result.rows as T[] };
    }
    return this.db!.query<T>(sql, params);
  }

  async one<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    const result = await this.run<T>(sql, params);
    return result.rows[0] || null;
  }

  async many<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.run<T>(sql, params);
    return result.rows;
  }

  async exec(sql: string, params: unknown[] = []) {
    return this.run(sql, params);
  }

  private async seed() {
    const existingAccount = await this.one("SELECT platform_account_id FROM ops_platform_accounts LIMIT 1");
    if (!existingAccount) {
      const timestamp = new Date().toISOString();
      const accounts = [
        ["platform_bolt_lagos", "bolt", "Bolt Lagos", "motorbike", "ride_hailing", "BOLT_LAGOS", "168098"],
        ["platform_uber_cars", "uber", "Uber Ride-Hailing", "car", "ride_hailing", "UBER_CARS", null],
        ["platform_uber_courier", "uber", "Uber Courier", "motorbike", "courier", "UBER_COURIER", null]
      ];
      for (const account of accounts) {
        await this.exec(
          `INSERT INTO ops_platform_accounts
            (platform_account_id, platform, display_name, vehicle_type, account_subtype, credentials_key,
             external_account_id, is_active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, $8)`,
          [...account, timestamp]
        );
      }
    }

    // Revenue-source backfill + seed (idempotent, additive). Legacy platform
    // rows predate the integration-mode column, so stamp them 'api' once; Uber
    // is live abroad but dormant in Nigeria, so retire it at the same time (an
    // admin re-activating it later is not clobbered, since the backfill only
    // touches un-stamped rows).
    await this.exec(
      `UPDATE ops_platform_accounts
         SET integration_mode = 'api',
             is_active = CASE WHEN platform = 'uber' THEN FALSE ELSE is_active END
       WHERE integration_mode IS NULL`
    );
    // inDrive is a ride platform coming online via a periodic Excel update, so
    // it has no server connector — its daily data is a supervisor file upload.
    const existingIndrive = await this.one("SELECT platform_account_id FROM ops_platform_accounts WHERE platform_account_id = 'platform_indrive_lagos'");
    if (!existingIndrive) {
      const ts = new Date().toISOString();
      await this.exec(
        `INSERT INTO ops_platform_accounts
          (platform_account_id, platform, display_name, vehicle_type, account_subtype, credentials_key,
           external_account_id, is_active, integration_mode, created_at, updated_at)
         VALUES ('platform_indrive_lagos','indrive','inDrive Lagos','motorbike','ride_hailing','INDRIVE_LAGOS',NULL,TRUE,'file',$1,$1)`,
        [ts]
      );
    }
    // Delivery customers ship pre-defined and connector-linked so the system
    // that already "knows" Speedaf also knows it is a customer. Contract prices
    // are placeholders flagged in notes — the admin sets the real figures.
    for (const [id, name, price, mode, provider] of [
      ["dcustomer_speedaf", "Speedaf", 1500, "headless", "speedaf"],
      ["dcustomer_konga", "Konga", 1200, "file", null]
    ] as [string, string, number, string, string | null][]) {
      const exists = await this.one(
        "SELECT delivery_customer_id FROM ops_delivery_customers WHERE delivery_customer_id = $1 OR name = $2",
        [id, name]
      );
      if (!exists) {
        const ts = new Date().toISOString();
        await this.exec(
          `INSERT INTO ops_delivery_customers
            (delivery_customer_id, name, contact, notes, contract_price_ngn, status,
             integration_mode, connector_provider, created_at, updated_at)
           VALUES ($1,$2,NULL,$3,$4,'active',$5,$6,$7,$7)`,
          [id, name, "Seeded placeholder — set the real contract price.", price, mode, provider, ts]
        );
      }
    }

    const existingPace = await this.one("SELECT pace_profile_id FROM ops_revenue_pace_profiles LIMIT 1");
    if (!existingPace) {
      const timestamp = new Date().toISOString();
      const checkpoints = [
        { time: "12:00", expected_pct: 40 },
        { time: "16:00", expected_pct: 65 },
        { time: "19:00", expected_pct: 90 },
        { time: "21:00", expected_pct: 100 }
      ];
      for (const [id, type, target, accommodatedTarget] of [
        ["pace_car_default", "car", 60000, null],
        // Rider steady-state daily target per the compensation framework:
        // ₦25k standard, ₦28k for accommodated riders. Editable in the admin console.
        ["pace_motorbike_default", "motorbike", 25000, 28000]
      ]) {
        await this.exec(
          `INSERT INTO ops_revenue_pace_profiles
           (pace_profile_id, vehicle_type, day_type, daily_target_ngn, daily_target_accommodated_ngn, checkpoints,
            warning_tolerance_pct, critical_tolerance_pct, effective_from,
            created_by_person_id, created_at, updated_at)
           VALUES ($1,$2,'all',$3,$6,$4,10,20,'2026-01-01','person_system',$5,$5)`,
          [id, type, target, checkpoints, timestamp, accommodatedTarget]
        );
      }
    }

    const existingPolicy = await this.one("SELECT efficiency_policy_id FROM ops_vehicle_efficiency_policies LIMIT 1");
    if (!existingPolicy) {
      const timestamp = new Date().toISOString();
      for (const policy of [
        ["efficiency_car_default", "car", 15, 150, 1050],
        ["efficiency_motorbike_default", "motorbike", 5, 100, 1050]
      ]) {
        await this.exec(
          `INSERT INTO ops_vehicle_efficiency_policies
           (efficiency_policy_id, vehicle_type, fuel_type, standard_daily_fuel_quantity,
            fuel_unit, expected_distance_km, allowed_variance_pct, price_per_unit_ngn,
            effective_from, created_by_person_id, created_at, updated_at)
           VALUES ($1,$2,'petrol',$3,'litres',$4,10,$5,'2026-01-01','person_system',$6,$6)`,
          [...policy, timestamp]
        );
      }
    }

    // EV motorbike economics: a 3.5 kWh battery, ~70 km per full charge, charged
    // in-house at ₦60/kWh. Scoped to powertrain=ev so EV bikes use charge, not
    // petrol. Seeded idempotently so it also lands on an existing database.
    const evPolicy = await this.one("SELECT efficiency_policy_id FROM ops_vehicle_efficiency_policies WHERE efficiency_policy_id = 'efficiency_motorbike_ev'");
    if (!evPolicy) {
      const ts = new Date().toISOString();
      await this.exec(
        `INSERT INTO ops_vehicle_efficiency_policies
         (efficiency_policy_id, vehicle_type, powertrain, fuel_type, standard_daily_fuel_quantity,
          fuel_unit, expected_distance_km, allowed_variance_pct, price_per_unit_ngn,
          effective_from, created_by_person_id, created_at, updated_at)
         VALUES ('efficiency_motorbike_ev','motorbike','ev','electric',3.5,'kWh',70,15,60,'2026-01-01','person_system',$1,$1)`,
        [ts]
      );
    }

    // Demo operator + vehicle + registration + demo alerts are dev/test only.
    // A clean UAT/production install keeps the config above but no demo roster.
    const existingOperator = await this.one("SELECT operator_id FROM ops_operators LIMIT 1");
    if (!existingOperator && process.env.FLEXI_SEED_DEMO === "true") {
      const timestamp = new Date().toISOString();
      await this.exec(
        `INSERT INTO ops_operators
          (operator_id, person_id, operator_type, operator_status, amoeba_id, site_id,
           supervisor_person_id, daily_revenue_target_ngn, activated_at, created_at, updated_at)
         VALUES ($1, $2, 'driver', 'active', $3, $4, $2, 25000, $5, $5, $5)`,
        ["operator_demo_wole", "person_founder_wole", "amoeba_island", "site_island_1", timestamp]
      );
      await this.exec(
        `INSERT INTO ops_vehicles
          (vehicle_id, plate, vehicle_type, amoeba_id, make_model, color, status,
           assigned_operator_id, created_at, updated_at)
         VALUES ($1, $2, 'motorbike', $3, $4, $5, 'active', $6, $7, $7)`,
        ["vehicle_demo_001", "FLEXI-001", "amoeba_island", "Demo Fleet Bike", "Black", "operator_demo_wole", timestamp]
      );
      await this.exec("UPDATE ops_operators SET vehicle_id = $2 WHERE operator_id = $1", [
        "operator_demo_wole",
        "vehicle_demo_001"
      ]);
      await this.exec(
        `INSERT INTO ops_operator_platform_accounts
          (registration_id, operator_id, platform_account_id, platform_operator_id,
           registration_status, activated_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'active', $5, $5, $5)`,
        ["registration_demo_bolt", "operator_demo_wole", "platform_bolt_lagos", "bolt-demo-driver", timestamp]
      );
      await this.exec(
        `INSERT INTO ops_alerts
          (alert_id, operator_id, platform_account_id, alert_type, alert_date, tier,
           episode_key, fired_at, resolution_status, metadata)
         VALUES
          ('alert_demo_offline', 'operator_demo_wole', 'platform_bolt_lagos',
           'currently_offline', CURRENT_DATE, 0, 'demo-offline-period', $1, 'open',
           '{"offline_minutes": 42, "development_seed": true}'::jsonb),
          ('alert_demo_wait', 'operator_demo_wole', 'platform_bolt_lagos',
           'high_wait_ratio', CURRENT_DATE, 2, NULL, $1, 'open',
           '{"wait_ratio_pct": 34, "development_seed": true}'::jsonb)`,
        [timestamp]
      );
    }
  }

  private async seedAllocatedPrice() {
    const existing = await this.one("SELECT allocated_price_id FROM ops_delivery_allocated_prices LIMIT 1");
    if (existing) return;
    await this.exec(
      `INSERT INTO ops_delivery_allocated_prices
        (allocated_price_id, price_ngn, effective_from, created_by_person_id, created_at)
       VALUES ('allocated_default', 1000, '2026-01-01', 'person_founder_wole', $1)`,
      [new Date().toISOString()]
    );
  }

  private async seedOnboardingRamp() {
    const existing = await this.one("SELECT ramp_profile_id FROM ops_onboarding_ramp_profiles LIMIT 1");
    if (existing) return;
    // Rider 12-day curve from onboarding-thoughts.pdf. Day 1 = induction (0). The
    // curve is a SHAPE, not absolute naira: its top (₦30k, the old graduation
    // figure) is the denominator, and each ramp day is rescaled to the rider's
    // actual steady target (25k standard / 28k accommodated) per the compensation
    // doc — so 30k here is intentional and never paid as a target. The onboarding
    // stipend params (completion_bonus_ngn / missed_day_reduction_pct) stay 0: the
    // compensation doc is authoritative and the stipend is deliberately not used.
    const dailyTargets = [0, 2500, 5000, 7500, 10000, 13000, 16000, 19000, 22000, 25000, 28000, 30000];
    await this.exec(
      `INSERT INTO ops_onboarding_ramp_profiles
        (ramp_profile_id, operator_class, daily_targets_ngn, parcels_per_hour_mode,
         scheduled_from_day, rest_day_of_week, completion_bonus_ngn, missed_day_reduction_pct,
         effective_from, created_by_person_id, created_at, updated_at)
       VALUES ('ramp_rider_default', 'rider', $1, 'proportional', 7, 0, 0, 0,
               '2026-01-01', 'person_system', $2, $2)`,
      [dailyTargets, new Date().toISOString()]
    );
  }

  private async seedFlexiPointsConfig() {
    const existing = await this.one("SELECT config_id FROM ops_flexi_points_config LIMIT 1");
    if (!existing) {
      await this.exec(
        `INSERT INTO ops_flexi_points_config
         (config_id, standard_threshold_ngn, accommodated_threshold_ngn, accelerator_step_ngn,
          points_target, daily_cap, take_home_points, cadence_points, cadence_days,
          audit_points, transfer_window_days, enrollment, updated_by_person_id, updated_at)
         VALUES ('flexi_points_default', 32000, 35000, 6000, 624, NULL, 120, 9, 14, 600, 14,
          'automatic', 'person_system', $1)`,
        [new Date().toISOString()]
      );
    }
  }

  private async seedEarningsConfig() {
    const existing = await this.one("SELECT singleton FROM ops_earnings_config WHERE singleton = TRUE");
    if (!existing) {
      await this.exec(
        `INSERT INTO ops_earnings_config
         (singleton, basic_monthly_ngn, kpi_portion_ngn, target_days_required,
          cash_bonus_base_ngn, cash_bonus_step_ngn, cash_bonus_step_size_ngn,
          cash_bonus_threshold_margin_ngn, worked_min_jobs, worked_min_hours,
          updated_by_person_id, updated_at)
         VALUES (TRUE, 80000, 20000, 23, 2000, 1000, 5000, 7000, 1, 4, 'person_system', $1)`,
        [new Date().toISOString()]
      );
    }
  }

  private async seedAccidentConfig() {
    await this.exec(
      `INSERT INTO ops_accident_config (singleton, updated_by_person_id, updated_at)
       VALUES (TRUE, 'person_system', $1) ON CONFLICT (singleton) DO NOTHING`,
      [new Date().toISOString()]
    );
  }

  private async seedFleetPolicy() {
    const existing = await this.one("SELECT policy_id FROM ops_fleet_policy LIMIT 1");
    if (!existing) {
      await this.exec(
        `INSERT INTO ops_fleet_policy
         (policy_id, inspection_interval_hours, service_interval_days, updated_by_person_id, updated_at)
         VALUES ('fleet_default', 48, 14, 'person_system', $1)`,
        [new Date().toISOString()]
      );
    }
  }

  private async seedLeaderboardConfig() {
    const existing = await this.one("SELECT config_id FROM ops_leaderboard_config LIMIT 1");
    if (!existing) {
      await this.exec(
        `INSERT INTO ops_leaderboard_config
         (config_id, acceptance_weight, online_weight, cash_weight, revenue_weight,
          default_timeline, company_wide_visible, updated_by_person_id, updated_at)
         VALUES ('leaderboard_default', 0.30, 0.30, 0.30, 0.10, 'this_week', TRUE, 'person_system', $1)`,
        [new Date().toISOString()]
      );
    }
  }

  private async seedScheduledJobs() {
    const timestamp = new Date().toISOString();
    for (const job of scheduledJobs) {
      await this.exec(
        `INSERT INTO ops_scheduled_jobs
         (job_name, owning_module, trigger_mechanism, schedule_wat, queue_name,
          timeout_seconds, max_attempts, backoff_seconds, idempotency_strategy,
          freshness_sla_minutes, dependencies, alert_recipients, source_finality,
          is_active, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,TRUE,$14)
         ON CONFLICT (job_name) DO UPDATE SET
          owning_module=EXCLUDED.owning_module,
          trigger_mechanism=EXCLUDED.trigger_mechanism,
          schedule_wat=EXCLUDED.schedule_wat,
          queue_name=EXCLUDED.queue_name,
          timeout_seconds=EXCLUDED.timeout_seconds,
          max_attempts=EXCLUDED.max_attempts,
          backoff_seconds=EXCLUDED.backoff_seconds,
          idempotency_strategy=EXCLUDED.idempotency_strategy,
          freshness_sla_minutes=EXCLUDED.freshness_sla_minutes,
          dependencies=EXCLUDED.dependencies,
          alert_recipients=EXCLUDED.alert_recipients,
          source_finality=EXCLUDED.source_finality,
          updated_at=EXCLUDED.updated_at`,
        [
          job.job_name, job.owning_module, job.trigger_mechanism, job.schedule_wat,
          job.queue_name, job.timeout_seconds, job.max_attempts, job.backoff_seconds,
          job.idempotency_strategy, job.freshness_sla_minutes, job.dependencies,
          job.alert_recipients, job.source_finality, timestamp
        ]
      );
    }
  }
}
