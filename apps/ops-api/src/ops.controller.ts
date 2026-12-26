import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { AuthService } from "./auth.service.js";
import { AccommodationService } from "./accommodation.service.js";
import { OnboardingService } from "./onboarding.service.js";
import { OpsService } from "./ops.service.js";
import { BatchImportService } from "./batch-import.service.js";
import { BackfillService } from "./backfill.service.js";
import { PacingService } from "./pacing.service.js";
import { TrackerIngestService } from "./tracker-ingest.service.js";
import { IntegrationStatusService } from "./integration-status.service.js";
import { resolveJumiaSessionPath, sessionStatusFromFile, writeJumiaSession } from "./jumia-session.js";
import { AttendanceService } from "./attendance.service.js";
import { TopPerformerService } from "./top-performer.service.js";
import { JumiaIngestService } from "./jumia-ingest.service.js";
import { TrainingService } from "./training.service.js";

@Controller()
export class OpsController {
  constructor(
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(AuthService) private readonly identity: AuthService,
    @Inject(TrackerIngestService) private readonly trackerIngest: TrackerIngestService,
    @Inject(IntegrationStatusService) private readonly integrationStatus: IntegrationStatusService,
    @Inject(AttendanceService) private readonly attendance: AttendanceService,
    @Inject(PacingService) private readonly pacing: PacingService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService,
    @Inject(AccommodationService) private readonly accommodation: AccommodationService,
    @Inject(BatchImportService) private readonly batchImport: BatchImportService,
    @Inject(BackfillService) private readonly backfill: BackfillService,
    @Inject(TopPerformerService) private readonly topPerformer: TopPerformerService,
    @Inject(JumiaIngestService) private readonly jumiaIngest: JumiaIngestService,
    @Inject(TrainingService) private readonly training: TrainingService
  ) {}

  private auth(req: Request) {
    return this.identity.authenticate(req);
  }

  private key(value?: string) {
    if (!value || value.length < 8) throw new UnauthorizedException("Mutating requests require an Idempotency-Key header.");
    return value;
  }

  private async mutate(key: string, status: number, factory: () => Promise<any>) {
    const cached = await this.ops.cached(key);
    if (cached) return cached.body;
    const body = await factory();
    await this.ops.remember(key, status, body);
    return body;
  }

  @Get()
  root() {
    return {
      name: "Fleximotion Ops API",
      version: "v1",
      status: "ok",
      database: "PGlite/PostgreSQL",
      links: {
        health: "/health",
        operators: "/ops/v1/operators",
        vehicles: "/ops/v1/vehicles",
        platform_accounts: "/ops/v1/platform-accounts",
        revenue_pace_profiles: "/ops/v1/revenue-pace-profiles",
        economics_policies: "/ops/v1/economics-policies",
        vehicle_efficiency_policies: "/ops/v1/vehicle-efficiency-policies",
        fuel_issues: "/ops/v1/fuel-issues",
        mileage_reconciliations: "/ops/v1/mileage-reconciliations",
        cash_status: "/ops/v1/cash/status",
        cash_transactions: "/ops/v1/cash/transactions",
        cash_adjustments: "/ops/v1/cash/adjustments",
        daily_closeouts: "/ops/v1/daily-closeouts",
        ingestion_runs: "/ops/v1/ingestion-runs",
        daily_performance: "/ops/v1/daily-performance",
        team_board: "/ops/v1/team-board",
        pacing: "/ops/v1/pacing",
        onboarding_ramp_profiles: "/ops/v1/onboarding/ramp-profiles",
        onboarding_cohort_board: "/ops/v1/onboarding/cohort-board",
        supervisor_onboardings: "/ops/v1/supervisor-onboardings",
        top_performer_awards: "/ops/v1/top-performer/awards",
        accommodation_units: "/ops/v1/accommodation-units",
        daily_reports: "/ops/v1/daily-reports",
        scheduled_jobs: "/ops/v1/scheduled-jobs",
        alerts: "/ops/v1/alerts",
        audit: "/ops/v1/audit"
      }
    };
  }

  @Get("health")
  health() {
    return this.ops.serviceHealth();
  }

  @ApiTags("Operators")
  @ApiBearerAuth()
  @Get("ops/v1/operators")
  async listOperators(@Req() req: Request, @Query("status") status?: string, @Query("amoeba_id") amoebaId?: string) {
    const actor = await this.auth(req);
    return { data: await this.ops.listOperators({ status, amoeba_id: amoebaId }, this.identity.dataScope(actor)), next_cursor: null };
  }

  // The signed-in user's OWN operator record, resolved by person (not by data
  // scope) — so a rider who is also a supervisor still gets their own rider
  // profile in the operator PWA. Must be declared before :operatorId.
  @ApiTags("Operators")
  @ApiBearerAuth()
  @Get("ops/v1/operators/me")
  async myOperator(@Req() req: Request) {
    const actor = await this.auth(req);
    const operators = await this.ops.listOperators({}, { person_id: actor.person_id });
    const operator: any = operators.find((o: any) => o.person_id === actor.person_id);
    return { data: operator ? { ...operator, ...(await this.ops.placeNames(operator)) } : null };
  }

  // The signed-in operator's own agreement (gate + rendered text to accept). Keyed on
  // the person+user, not an ops_operators record.
  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @Get("ops/v1/my-contract")
  async myContract(@Req() req: Request) {
    const actor = await this.auth(req);
    return this.ops.myContract(actor);
  }

  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Operator accepts their own agreement" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/my-contract/accept")
  async acceptMyContract(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || null;
    const device = (body?.device as string) || (req.headers["user-agent"] as string) || null;
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.acceptMyContract(actor, ip, device));
  }

  // Approvals queue — operators who accepted, awaiting approval. Owner + operator:approve.
  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @Get("ops/v1/contract-approvals")
  async contractApprovals(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireOperatorApprover(actor);
    return { data: await this.ops.listContractApprovals() };
  }

  // Contract status per person — for HR's inline status column on the Users list.
  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @Get("ops/v1/contract-statuses")
  async contractStatuses(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listContractStatuses() };
  }

  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @Get("ops/v1/guarantor-status")
  @ApiOperation({ summary: "Per-person guarantor-on-file status (system-admin/HR) for the People roster" })
  async guarantorStatus(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listGuarantorStatus() };
  }

  @ApiTags("Operators")
  @ApiBearerAuth()
  @Get("ops/v1/operators/:operatorId")
  async getOperator(@Req() req: Request, @Param("operatorId") operatorId: string) {
    const actor = await this.auth(req);
    return this.ops.getOperator(operatorId, this.identity.dataScope(actor));
  }

  @ApiTags("Operators")
  @ApiBearerAuth()
  @Post("ops/v1/operators")
  @ApiOperation({ summary: "Create an operational actor linked to Identity person_id" })
  async createOperator(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const key = this.key(rawKey);
    return this.mutate(key, HttpStatus.CREATED, () => this.ops.createOperator(body));
  }

  @ApiTags("Operators")
  @ApiBearerAuth()
  @Patch("ops/v1/operators/:operatorId")
  async updateOperator(
    @Req() req: Request,
    @Param("operatorId") operatorId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateOperator(operatorId, body));
  }

  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Approve an operator's accepted contract (requires operator:approve; approver ≠ creator; guarantor required)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/operator-contracts/:personId/approve")
  async approveContract(
    @Req() req: Request,
    @Param("personId") personId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    this.identity.requireOperatorApprover(actor);
    // Owner/root (system admin) overrides every onboarding guard, including
    // separation-of-duties (approver ≠ creator). Owner decision 26 Nov 2026.
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.approveContract(personId, actor.person_id, this.identity.isSystemAdmin(actor)));
  }

  @ApiTags("Operator contracts")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Reject an operator during onboarding (terminal; requires operator:approve)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/operator-contracts/:personId/reject")
  async rejectContract(
    @Req() req: Request,
    @Param("personId") personId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireOperatorApprover(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.ops.rejectContract(personId, actor.person_id, (body?.reason as string) ?? null));
  }

  @ApiTags("Contract templates")
  @ApiBearerAuth()
  @Get("ops/v1/contract-templates")
  async listContractTemplates(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listContractTemplates() };
  }

  @ApiTags("Contract templates")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Create (and by default activate) a contract template version for a class" })
  @Post("ops/v1/contract-templates")
  async createContractTemplate(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createContractTemplate(body, actor.person_id));
  }

  @ApiTags("Contract templates")
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/contract-templates/:templateId/activate")
  async activateContractTemplate(
    @Req() req: Request,
    @Param("templateId") templateId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.activateContractTemplate(templateId, actor.person_id));
  }

  @ApiTags("Operators")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Reset an operator's sign-in PIN (supervisor of their amoeba, or a manager/admin)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/operators/:operatorId/reset-pin")
  async resetOperatorPin(
    @Req() req: Request,
    @Param("operatorId") operatorId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.ops.resetOperatorPin(operatorId, this.identity.dataScope(actor), actor.person_id));
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Batch-import personnel/staff (people only; dry-run by default)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/imports/personnel")
  async importPersonnel(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.batchImport.importPersonnel(body, actor.person_id);
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Batch-import operators from a sheet (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/imports/operators")
  async importOperators(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.batchImport.importOperators(body, actor.person_id);
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Batch-import vehicles from a sheet (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/imports/vehicles")
  async importVehicles(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.batchImport.importVehicles(body, actor.person_id);
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Batch-import HMO facilities from a sheet (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/imports/hospitals")
  async importHospitals(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const result = await this.batchImport.importHospitals(body, actor.person_id);
    // After a committed import that left facilities without coordinates, kick off
    // a background geocode so they appear on the map without a manual step.
    if (body.dry_run === false && (await this.ops.pendingGeocodeCount()) > 0) {
      await this.ops.enqueueScheduledJob("hospital-geocode", {
        scheduler_trigger_id: `import_${actor.person_id}_${Date.now()}`
      }, actor.person_id).catch(() => undefined);
    }
    return result;
  }

  @ApiTags("Hospitals")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Count facilities awaiting geocoding" })
  @Get("ops/v1/hospitals/geocode/pending")
  async pendingGeocode(@Req() req: Request) {
    await this.auth(req);
    return { pending: await this.ops.pendingGeocodeCount() };
  }

  @ApiTags("Hospitals")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Queue a background geocode run for facilities missing coordinates" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/hospitals/geocode")
  async triggerGeocode(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const pending = await this.ops.pendingGeocodeCount();
    if (pending > 0) {
      await this.ops.enqueueScheduledJob("hospital-geocode", {
        scheduler_trigger_id: `manual_${actor.person_id}_${Date.now()}`
      }, actor.person_id);
    }
    return { queued: pending > 0, pending };
  }

  @ApiTags("Hospitals")
  @ApiBearerAuth()
  @ApiOperation({ summary: "List HMO facilities for the map reference layer (filter active/provider_type/mapped_only)" })
  @Get("ops/v1/hospitals")
  async listHospitals(
    @Req() req: Request,
    @Query("active") active?: string,
    @Query("provider_type") providerType?: string,
    @Query("mapped_only") mappedOnly?: string
  ) {
    await this.auth(req);
    return { data: await this.ops.listHospitals({ active, provider_type: providerType, mapped_only: mappedOnly }) };
  }

  @ApiTags("Hospitals")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Update an HMO facility (toggle active, correct a coordinate, edit details)" })
  @Patch("ops/v1/hospitals/:hospitalId")
  async updateHospital(
    @Req() req: Request,
    @Param("hospitalId") hospitalId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateHospital(hospitalId, body, actor.person_id));
  }

  @ApiTags("Backfill")
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the platform ids a source reports for a day/file, flagged mapped vs unmapped" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/backfill/discover")
  async backfillDiscover(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.backfill.discover(body);
  }

  @ApiTags("Backfill")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Backfill a ride-platform's daily records over a date range (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/backfill/platform")
  async backfillPlatform(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.backfill.backfillPlatform(body, actor.person_id);
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Match a platform report to operators (preview only; writes nothing)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/platform-mapping/preview")
  async previewPlatformMapping(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.batchImport.previewPlatformMapping(body);
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Commit confirmed platform-mapping decisions (registers drivers + replays their quarantined records)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/platform-mapping/commit")
  async commitPlatformMapping(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.ops.commitPlatformMapping(body, actor.person_id);
  }

  @ApiTags("Backfill")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Import an inDrive weekly workbook into daily records (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/backfill/indrive")
  async backfillInDrive(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.backfill.importInDrive(body, actor.person_id);
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Patch("ops/v1/operators/:operatorId/monnify-account")
  async assignMonnifyAccount(
    @Req() req: Request,
    @Param("operatorId") operatorId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireService(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.assignMonnifyAccount(operatorId, body));
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/operators/:operatorId/cash")
  async operatorCashPosition(@Req() req: Request, @Param("operatorId") operatorId: string) {
    const actor = await this.auth(req);
    return this.ops.operatorCashPosition(operatorId, this.identity.dataScope(actor));
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/cash/status")
  async cashStatus(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return {
      data: await this.ops.cashStatus(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, operator_id: operatorId, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/cash/transactions")
  async listCashTransactions(
    @Req() req: Request,
    @Query("operator_id") operatorId?: string,
    @Query("date") date?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listCashTransactions(
        { operator_id: operatorId, date },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/cash/adjustments")
  async listCashAdjustments(
    @Req() req: Request,
    @Query("operator_id") operatorId?: string,
    @Query("adjustment_date") adjustmentDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return {
      data: await this.ops.listCashAdjustments(
        { operator_id: operatorId, adjustment_date: adjustmentDate, date_from: dateFrom, date_to: dateTo },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Post("ops/v1/cash/adjustments")
  async createCashAdjustment(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () =>
      this.ops.createCashAdjustment(body, actor.person_id, this.identity.dataScope(actor))
    );
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Live tracker device inventory with vehicle mapping status" })
  @Get("ops/v1/tracker/devices")
  async trackerDevices(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return this.trackerIngest.deviceInventory();
  }

  @ApiTags("Status")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Live health of every external integration (trackers, platforms, payments, core)" })
  @Get("ops/v1/integration-status")
  async integrationStatusList(@Req() req: Request, @Query("refresh") refresh?: string) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.integrationStatus.snapshot(refresh === "true");
  }

  @ApiTags("Status")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Jumia portal login-session status (presence + JWT expiry)" })
  @Get("ops/v1/integrations/jumia/session")
  async jumiaSessionStatus(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const path = resolveJumiaSessionPath();
    return { configured: !!path, ...sessionStatusFromFile(path) };
  }

  @ApiTags("Status")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Refresh the Jumia portal login session from a pasted capture blob" })
  @Post("ops/v1/integrations/jumia/session")
  async jumiaSessionRefresh(@Req() req: Request, @Body() body: any) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const path = resolveJumiaSessionPath();
    const capture = body?.capture ?? body; // accept { capture: <blob> } or the blob itself
    const result = writeJumiaSession(path, capture);
    if (!result.ok) return { ok: false, configured: !!path, error: result.error };
    // A refresh means someone wants data now — kick an immediate pull instead of
    // waiting for the next hourly :00. Guarded on a non-expired capture so a stale
    // paste doesn't fire a doomed run. Non-fatal: the hourly job still backstops.
    let ingest_triggered = false;
    if (!result.status.expired) {
      try {
        await this.ops.enqueueScheduledJob(
          "jumia-operational-ingest",
          { scheduler_trigger_id: `session_refresh_${actor.person_id}_${Date.now()}` },
          actor.person_id,
        );
        ingest_triggered = true;
      } catch { /* leave ingest_triggered false; hourly schedule still pulls */ }
    }
    return { ok: true, configured: true, ingest_triggered, ...result.status };
  }

  @ApiTags("Status")
  @ApiBearerAuth()
  @ApiOperation({ summary: "One-time: convert stored Jumia history to the allocated delivery model (idempotent)" })
  @Post("ops/v1/integrations/jumia/reconcile-history")
  async jumiaReconcileHistory(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.jumiaIngest.reconcileHistory();
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Latest known position per vehicle (map view), scoped to the caller" })
  @Get("ops/v1/vehicle-positions")
  async vehiclePositions(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const [payload] = await this.trackerIngest.vehiclePositions(this.identity.dataScope(actor));
    return payload;
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Remote battery power control (0 off / 1 on) with reason, interlock and audit" })
  @Post("ops/v1/vehicles/:vehicleId/battery-control")
  @HttpCode(HttpStatus.OK)
  async controlVehicleBattery(
    @Req() req: Request,
    @Param("vehicleId") vehicleId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.trackerIngest.controlBattery(vehicleId, body, actor.person_id, this.identity.dataScope(actor)));
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @Get("ops/v1/vehicle-control-actions")
  async listVehicleControlActions(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return { data: await this.trackerIngest.listControlActions(), next_cursor: null };
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Pull today's tracker distances now (same capture the scheduler runs hourly)" })
  @Post("ops/v1/tracker/ingest")
  @HttpCode(HttpStatus.OK)
  async runTrackerIngest(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.trackerIngest.ingestDaily(String(body.record_date || this.ops.lagosDate())));
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @Get("ops/v1/tracker-daily-records")
  async listTrackerRecords(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return { data: await this.trackerIngest.listRecords({ date_from: dateFrom, date_to: dateTo }), next_cursor: null };
  }

  @ApiTags("Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Record a tracker daily distance manually (fallback when the vendor API is down)" })
  @Post("ops/v1/tracker-daily-records")
  async createTrackerRecord(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.trackerIngest.manualRecord(body, actor.person_id));
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/platform-payment-records")
  async listPaymentRecords(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return {
      data: await this.ops.listPaymentRecords(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, operator_id: operatorId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Record a platform payment-report total (second cash source, e.g. Uber Payment Transactions)" })
  @Post("ops/v1/platform-payment-records")
  async upsertPaymentRecord(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.upsertPaymentRecord(body, actor.person_id));
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Get("ops/v1/performance-cash-records")
  async listPerformanceCashRecords(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireBusinessOversight(actor);
    return {
      data: await this.ops.listPerformanceCashRecords(
        { date_from: dateFrom, date_to: dateTo, operator_id: operatorId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Record an Uber performance-report cash total for a declared period (the export carries no dates)" })
  @Post("ops/v1/performance-cash-records")
  async upsertPerformanceCashRecord(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.upsertPerformanceCashRecord(body, actor.person_id));
  }

  @ApiTags("Closeouts")
  @ApiBearerAuth()
  @Get("ops/v1/daily-closeouts")
  async listDailyCloseouts(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    // Supervisors submit closeouts, so they must be able to read their own
    // back; the data scope limits what each role sees.
    this.identity.requireSupervisor(actor);
    return {
      data: await this.ops.listDailyCloseouts(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Closeouts")
  @ApiBearerAuth()
  @Post("ops/v1/daily-closeouts")
  async createDailyCloseout(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createDailyCloseout(body, actor.person_id, this.identity.dataScope(actor)));
  }

  @ApiTags("Cash")
  @ApiBearerAuth()
  @Post("ops/v1/cash/transactions")
  async createCashTransaction(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireService(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createCashTransaction(body));
  }

  @ApiTags("Platform Accounts")
  @ApiBearerAuth()
  @Post("ops/v1/operators/:operatorId/platform-registrations")
  async registerPlatform(
    @Req() req: Request,
    @Param("operatorId") operatorId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.registerPlatform(operatorId, body));
  }

  @ApiTags("Vehicles")
  @ApiBearerAuth()
  @Get("ops/v1/vehicles")
  async listVehicles(@Req() req: Request) {
    const actor = await this.auth(req);
    return { data: await this.ops.listVehicles(this.identity.dataScope(actor)), next_cursor: null };
  }

  @ApiTags("Vehicles")
  @ApiBearerAuth()
  @Post("ops/v1/vehicles")
  async createVehicle(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createVehicle(body));
  }

  @ApiTags("Vehicles")
  @ApiBearerAuth()
  @Patch("ops/v1/vehicles/:vehicleId")
  async updateVehicle(
    @Req() req: Request,
    @Param("vehicleId") vehicleId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateVehicle(vehicleId, body));
  }

  @ApiTags("Inventory")
  @ApiBearerAuth()
  @ApiOperation({ summary: "List inventory items (batteries, chargers, parts); filter category/status/q" })
  @Get("ops/v1/inventory")
  async listInventory(
    @Req() req: Request,
    @Query("category") category?: string,
    @Query("status") status?: string,
    @Query("q") q?: string
  ) {
    await this.auth(req);
    return { data: await this.ops.listInventory({ category, status, q }), summary: await this.ops.inventorySummary() };
  }

  @ApiTags("Inventory")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Add an inventory item" })
  @Post("ops/v1/inventory")
  async createInventory(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createInventoryItem(body, actor.person_id));
  }

  @ApiTags("Inventory")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Update an inventory item (status, assignment, notes)" })
  @Patch("ops/v1/inventory/:itemId")
  async updateInventory(
    @Req() req: Request,
    @Param("itemId") itemId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateInventoryItem(itemId, body, actor.person_id));
  }

  @ApiTags("Imports")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Batch-import inventory items from a sheet (dry-run by default; set dry_run:false to commit)" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/imports/inventory")
  async importInventory(@Req() req: Request, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.batchImport.importInventory(body, actor.person_id);
  }

  @ApiTags("Platform Accounts")
  @ApiBearerAuth()
  @Get("ops/v1/platform-accounts")
  async listPlatformAccounts(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listPlatformAccounts(), next_cursor: null };
  }

  @ApiTags("Platform Accounts")
  @ApiBearerAuth()
  @Post("ops/v1/platform-accounts")
  async createPlatformAccount(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createPlatformAccount(body));
  }

  @ApiTags("Platform Accounts")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Update a ride platform's status or integration mode (activate/retire, switch feed)" })
  @Patch("ops/v1/platform-accounts/:platformAccountId")
  async updatePlatformAccount(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("platformAccountId") platformAccountId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updatePlatformAccount(platformAccountId, body));
  }

  @ApiTags("Performance")
  @ApiBearerAuth()
  @Get("ops/v1/revenue-pace-profiles")
  async listRevenuePaceProfiles(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.ops.listRevenuePaceProfiles(), next_cursor: null };
  }

  @ApiTags("Performance")
  @ApiBearerAuth()
  @Post("ops/v1/revenue-pace-profiles")
  async createRevenuePaceProfile(@Req() req: Request, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createRevenuePaceProfile(body, actor.person_id));
  }

  @ApiTags("Performance")
  @ApiBearerAuth()
  @Patch("ops/v1/revenue-pace-profiles/:profileId")
  async updateRevenuePaceProfile(@Req() req: Request, @Param("profileId") profileId: string, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateRevenuePaceProfile(profileId, body, actor.person_id));
  }

  @ApiTags("Performance")
  @ApiBearerAuth()
  @Get("ops/v1/economics-policies")
  async listEconomicsPolicies(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.ops.listEconomicsPolicies(), next_cursor: null };
  }

  @ApiTags("Performance")
  @ApiBearerAuth()
  @Post("ops/v1/economics-policies")
  async createEconomicsPolicy(@Req() req: Request, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createEconomicsPolicy(body, actor.person_id));
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @Get("ops/v1/vehicle-efficiency-policies")
  async listEfficiencyPolicies(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.ops.listEfficiencyPolicies(), next_cursor: null };
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @Post("ops/v1/vehicle-efficiency-policies")
  async createEfficiencyPolicy(@Req() req: Request, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createEfficiencyPolicy(body, actor.person_id));
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @Get("ops/v1/fuel-issues")
  async listFuelIssues(
    @Req() req: Request,
    @Query("operating_date") operatingDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listFuelIssues(
        { operating_date: operatingDate, date_from: dateFrom, date_to: dateTo, operator_id: operatorId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @Post("ops/v1/fuel-issues")
  async createFuelIssue(@Req() req: Request, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    await this.ops.getOperator(String(body.operator_id || ""), this.identity.dataScope(actor));
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.createFuelIssue(body, actor.person_id));
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Record the actual cost a fuel receipt substantiates (per-unit or total) on a fuel issue" })
  @Patch("ops/v1/fuel-issues/:fuelIssueId")
  async updateFuelIssue(
    @Req() req: Request,
    @Param("fuelIssueId") fuelIssueId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.updateFuelIssue(fuelIssueId, body, this.identity.dataScope(actor), actor.person_id));
  }

  @ApiTags("Fuel and Mileage")
  @ApiBearerAuth()
  @Get("ops/v1/mileage-reconciliations")
  async mileageReconciliations(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    const range = this.ops.dateRange({ record_date: recordDate, date_from: dateFrom, date_to: dateTo });
    return {
      record_date: range.to,
      date_from: range.from,
      date_to: range.to,
      data: await this.ops.mileageReconciliationsRange(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo },
        this.identity.dataScope(actor)
      )
    };
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Get("ops/v1/ingestion-runs")
  async listIngestionRuns(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listIngestionRuns(recordDate, dateFrom, dateTo), next_cursor: null };
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Get("ops/v1/unmatched-drivers")
  @ApiOperation({ summary: "Platform drivers with revenue but no operator mapping — quarantined, awaiting onboarding/mapping (ops-admin/HR)" })
  async unmatchedDrivers(@Req() req: Request, @Query("status") status?: string) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listUnmatchedDrivers({ status }), next_cursor: null };
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Post("ops/v1/unmatched-drivers/resolve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Map a quarantined driver to an operator and replay their retained records into the real daily records (ops-admin/HR)" })
  async resolveUnmatchedDriver(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, async () => {
      const result = await this.ops.resolveUnmatchedDriver(body, actor.person_id);
      // Recompute the top-performer awards for every day we just backfilled.
      for (const date of result.dates) await this.topPerformer.settleAwards(date).catch(() => undefined);
      return result;
    });
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Get("ops/v1/platform-registrations")
  @ApiOperation({ summary: "Every operator↔platform registration with amoeba + last activity (Mapping surface; ops-admin/HR)" })
  async platformRegistrations(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listAllPlatformRegistrations(), next_cursor: null };
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Post("ops/v1/unmatched-drivers/dismiss")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Dismiss a quarantined driver's revenue with a reason, instead of resolving to an operator (ops-admin/HR)" })
  async dismissUnmatchedDriver(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.dismissUnmatchedDriver(body, actor.person_id));
  }

  @ApiTags("Ingestion")
  @ApiBearerAuth()
  @Post("ops/v1/ingestion-runs")
  async ingestDailyRecords(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.ingestDailyRecords(body, actor.person_id));
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/daily-performance")
  async listDailyPerformance(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listDailyPerformance(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, operator_id: operatorId, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/daily-records/overrides")
  async listRecordOverrides(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listRecordOverrides(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, operator_id: operatorId, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/daily-performance/by-amoeba")
  async amoebaDailyRollup(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.amoebaDailyRollup(
        { date_from: dateFrom, date_to: dateTo },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/pacing")
  async pacingBoard(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    const range = this.ops.dateRange({ record_date: recordDate });
    return {
      record_date: range.to,
      data: await this.pacing.pacingBoard(
        { record_date: recordDate, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      )
    };
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/mode-deviations")
  @ApiOperation({ summary: "Onboarding riders working off their expected ramp mode today (manager visibility)" })
  async onboardingModeDeviations(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.pacing.onboardingModeDeviations(
      { record_date: recordDate, amoeba_id: amoebaId },
      this.identity.dataScope(actor)
    );
  }

  /* -------------------- Onboarding ramps (Phase 3) -------------------- */

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/ramp-profiles")
  async listRampProfiles(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.onboarding.listRampProfiles(), next_cursor: null };
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/onboarding/ramp-profiles")
  async createRampProfile(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.onboarding.createRampProfile(body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Patch("ops/v1/onboarding/ramp-profiles/:rampProfileId")
  async updateRampProfile(
    @Req() req: Request,
    @Param("rampProfileId") rampProfileId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.onboarding.updateRampProfile(rampProfileId, body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/cohorts")
  async listCohorts(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.onboarding.listCohorts(), next_cursor: null };
  }

  // Cohorts are auto-created per week from activations; this route covers the
  // off-cycle / backdated case (an intake that began before it was recorded).
  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Create (or reuse) an onboarding cohort with an explicit start date — for off-cycle/backdated intakes" })
  @Post("ops/v1/onboarding/cohorts")
  async createCohort(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.onboarding.createCohort(body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/settings")
  async getOnboardingSettings(@Req() req: Request) {
    await this.auth(req);
    return this.onboarding.getSettings();
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/onboarding/settings")
  async updateOnboardingSettings(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.onboarding.updateSettings(body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/onboarding/cohorts/:cohortId/members")
  async addCohortMembers(
    @Req() req: Request,
    @Param("cohortId") cohortId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    const operatorIds = Array.isArray(body.operator_ids) ? (body.operator_ids as unknown[]).map(String) : [];
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.onboarding.addCohortMembers(cohortId, operatorIds, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/cohort-board")
  async cohortBoard(@Req() req: Request, @Query("record_date") recordDate?: string) {
    await this.auth(req);
    const date = this.ops.dateRange({ record_date: recordDate }).to;
    return { record_date: date, data: await this.onboarding.cohortBoard(date) };
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/onboarding/operators/:operatorId")
  async operatorOnboarding(@Req() req: Request, @Param("operatorId") operatorId: string, @Query("record_date") recordDate?: string) {
    await this.auth(req);
    const date = this.ops.dateRange({ record_date: recordDate }).to;
    return this.onboarding.operatorOnboardingStatus(operatorId, date);
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/supervisor-onboardings")
  async listSupervisorOnboardings(@Req() req: Request, @Query("status") status?: string) {
    await this.auth(req);
    return { data: await this.onboarding.listSupervisorOnboardings({ status }), next_cursor: null };
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/supervisor-onboardings")
  async createSupervisorOnboarding(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.onboarding.createSupervisorOnboarding(body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/supervisor-onboardings/:onboardingId/phase")
  async advanceSupervisorPhase(
    @Req() req: Request,
    @Param("onboardingId") onboardingId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.onboarding.advanceSupervisorPhase(onboardingId, body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/supervisor-onboardings/:onboardingId/graduate")
  async graduateSupervisor(
    @Req() req: Request,
    @Param("onboardingId") onboardingId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.onboarding.graduateSupervisor(onboardingId, body, actor.person_id));
  }

  /* -------------------- Company accommodation (site-based) -------------------- */

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/accommodation")
  async listAccommodation(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.accommodation.listAccommodation(), next_cursor: null };
  }

  // Legacy unit endpoints — dormant since accommodation moved onto the site;
  // kept for rollback and left out of the console.
  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Get("ops/v1/accommodation-units")
  async listAccommodationUnits(@Req() req: Request) {
    await this.auth(req);
    return { data: await this.accommodation.listUnits(), next_cursor: null };
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Post("ops/v1/accommodation-units")
  async createAccommodationUnit(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.accommodation.createUnit(body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Patch("ops/v1/accommodation-units/:unitId")
  async updateAccommodationUnit(
    @Req() req: Request,
    @Param("unitId") unitId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accommodation.updateUnit(unitId, body, actor.person_id));
  }

  @ApiTags("Onboarding")
  @ApiBearerAuth()
  @Delete("ops/v1/accommodation-units/:unitId")
  @HttpCode(HttpStatus.OK)
  async deleteAccommodationUnit(
    @Req() req: Request,
    @Param("unitId") unitId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accommodation.deleteUnit(unitId, actor.person_id));
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/team-board")
  async teamBoard(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    const range = this.ops.dateRange({ record_date: recordDate, date_from: dateFrom, date_to: dateTo });
    return {
      record_date: range.to,
      date_from: range.from,
      date_to: range.to,
      day_count: range.days,
      data: await this.ops.teamBoard(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      )
    };
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/daily-reports")
  async listDailyReports(
    @Req() req: Request,
    @Query("record_date") recordDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listDailyReports(
        { record_date: recordDate, date_from: dateFrom, date_to: dateTo, amoeba_id: amoebaId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Get("ops/v1/daily-reports/:reportId")
  async getDailyReport(@Req() req: Request, @Param("reportId") reportId: string) {
    const actor = await this.auth(req);
    return this.ops.getDailyReport(reportId, this.identity.dataScope(actor));
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @Post("ops/v1/daily-reports")
  async generateDailyReport(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    if (actor.roles.includes("supervisor") && body.amoeba_id) {
      const scopedOperators = await this.ops.listOperators({ amoeba_id: String(body.amoeba_id) }, this.identity.dataScope(actor));
      if (!scopedOperators.length) throw new UnauthorizedException("Amoeba is outside your Ops scope.");
    }
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.generateDailyReport(body, actor.person_id));
  }

  @ApiTags("Reporting")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Delete a daily report snapshot (system admin only; the deletion is audited)" })
  @Delete("ops/v1/daily-reports/:reportId")
  async deleteDailyReport(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("reportId") reportId: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.deleteDailyReport(reportId, actor.person_id));
  }

  @ApiTags("Data Health")
  @ApiBearerAuth()
  @Get("ops/v1/scheduled-jobs")
  async scheduledJobs(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.scheduledJobHealth(), next_cursor: null };
  }

  @ApiTags("Data Health")
  @ApiBearerAuth()
  @Get("ops/v1/scheduled-job-runs")
  async scheduledJobRuns(@Req() req: Request, @Query("job_name") jobName?: string) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listScheduledJobRuns(jobName), next_cursor: null };
  }

  @ApiTags("Data Health")
  @ApiBearerAuth()
  @Get("ops/v1/notification-deliveries")
  async notificationDeliveries(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listNotificationDeliveries(), next_cursor: null };
  }

  @ApiTags("Data Health")
  @ApiBearerAuth()
  @Post("ops/v1/scheduled-jobs/:jobName/runs")
  async enqueueScheduledJob(
    @Req() req: Request,
    @Param("jobName") jobName: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.ops.enqueueScheduledJob(jobName, body, actor.person_id));
  }

  @ApiTags("Data Health")
  @ApiBearerAuth()
  @Post("ops/v1/scheduled-job-runs/:runId/complete")
  async completeScheduledJobRun(
    @Req() req: Request,
    @Param("runId") runId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.completeScheduledJobRun(runId, body, actor.person_id));
  }

  @ApiTags("Alerts")
  @ApiBearerAuth()
  @Get("ops/v1/alerts")
  async listAlerts(
    @Req() req: Request,
    @Query("resolution_status") resolutionStatus?: string,
    @Query("operator_id") operatorId?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.ops.listAlerts(
        { resolution_status: resolutionStatus, operator_id: operatorId, date_from: dateFrom, date_to: dateTo },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Alerts")
  @ApiBearerAuth()
  @Post("ops/v1/alerts/:alertId/acknowledge")
  @HttpCode(HttpStatus.OK)
  async acknowledgeAlert(
    @Req() req: Request,
    @Param("alertId") alertId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const visible = await this.ops.listAlerts({}, this.identity.dataScope(actor));
    if (!visible.some((alert: any) => alert.alert_id === alertId)) throw new UnauthorizedException("Alert is outside your Ops scope.");
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.acknowledgeAlert(alertId, body, actor.person_id));
  }

  @ApiTags("Alerts")
  @ApiBearerAuth()
  @Post("ops/v1/alerts/:alertId/resolve")
  @HttpCode(HttpStatus.OK)
  async resolveAlert(
    @Req() req: Request,
    @Param("alertId") alertId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const visible = await this.ops.listAlerts({}, this.identity.dataScope(actor));
    if (!visible.some((alert: any) => alert.alert_id === alertId)) throw new UnauthorizedException("Alert is outside your Ops scope.");
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.ops.resolveAlert(alertId, body, actor.person_id));
  }

  /* ---------- operator check-in (attendance / resumption) ---------- */

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Operator files a GPS check-in (pending supervisor confirmation); supervisor may file for an operator" })
  @Post("ops/v1/checkins")
  async requestCheckin(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    // Self check-in is open to the operator; checking in for someone else needs supervisor rights.
    const isSupervisor = this.canSupervise(actor);
    if (body.operator_id && !isSupervisor) throw new UnauthorizedException("Only a supervisor may check in on behalf of an operator.");
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.attendance.requestCheckin(body, actor.person_id, isSupervisor));
  }

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @Get("ops/v1/checkins")
  async listCheckins(
    @Req() req: Request,
    @Query("check_in_date") checkInDate?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("status") status?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.attendance.listCheckins(
        { check_in_date: checkInDate, date_from: dateFrom, date_to: dateTo, status },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Supervisor approves or rejects an operator check-in (required even when GPS passes)" })
  @Post("ops/v1/checkins/:checkinId/decision")
  @HttpCode(HttpStatus.OK)
  async decideCheckin(
    @Req() req: Request,
    @Param("checkinId") checkinId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const visible = await this.attendance.listCheckins({}, this.identity.dataScope(actor));
    if (!visible.some((checkin: any) => checkin.checkin_id === checkinId)) throw new UnauthorizedException("Check-in is outside your Ops scope.");
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.attendance.decideCheckin(checkinId, body, actor.person_id));
  }

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Current + historical attendance policy (on-time cutoff, excuse-rate soft cap) and excuse reason codes" })
  @Get("ops/v1/attendance-policy")
  async getAttendancePolicy(@Req() req: Request) {
    await this.auth(req);
    return this.attendance.listAttendancePolicy();
  }

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @ApiOperation({ summary: "HR sets the on-time cutoff and excuse-rate soft cap (effective-dated; never rewrites stamped history)" })
  @Put("ops/v1/attendance-policy")
  async setAttendancePolicy(@Req() req: Request, @Headers("idempotency-key") rawKey: string | undefined, @Body() body: Record<string, unknown>) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.attendance.setAttendancePolicy(body, actor.person_id));
  }

  @ApiTags("Attendance")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Per-operator on-time summary (total, on-time %, excused-late %) + per-supervisor excuse rate with soft-cap flags" })
  @Get("ops/v1/attendance-summary")
  async attendanceSummary(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("amoeba_id") amoebaId?: string
  ) {
    const actor = await this.auth(req);
    return this.attendance.attendanceSummary(
      { date_from: dateFrom, date_to: dateTo, amoeba_id: amoebaId },
      this.identity.dataScope(actor)
    );
  }

  /* ---------------- Operator training gate ---------------- */

  // The signed-in operator's own training videos (gate screen + rewatch), in order,
  // with their completion state. The YouTube id is returned only here, to the
  // authenticated operator who must watch it — never as a shareable link.
  @ApiTags("Operator training")
  @ApiBearerAuth()
  @Get("ops/v1/operator/training")
  async operatorTraining(@Req() req: Request) {
    const actor = await this.auth(req);
    return this.training.operatorTraining(actor.person_id);
  }

  // Gate decision for the PWA at login: whether the working app is unlocked.
  @ApiTags("Operator training")
  @ApiBearerAuth()
  @Get("ops/v1/operator/training/gate")
  async operatorTrainingGate(@Req() req: Request) {
    const actor = await this.auth(req);
    return this.training.gateState(actor.person_id);
  }

  @ApiTags("Operator training")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Operator marks a training video complete (player 'ended')" })
  @HttpCode(HttpStatus.OK)
  @Post("ops/v1/operator/training/:trainingVideoId/complete")
  async completeTraining(
    @Req() req: Request,
    @Param("trainingVideoId") trainingVideoId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.training.completeVideo(actor.person_id, trainingVideoId));
  }

  // HR config (system-admin): the class→video configuration.
  @ApiTags("Training videos")
  @ApiBearerAuth()
  @Get("ops/v1/training-videos")
  async listTrainingVideos(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.training.listVideos() };
  }

  @ApiTags("Training videos")
  @ApiBearerAuth()
  @Post("ops/v1/training-videos")
  async createTrainingVideo(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.training.createVideo(body, actor.person_id));
  }

  @ApiTags("Training videos")
  @ApiBearerAuth()
  @Patch("ops/v1/training-videos/:trainingVideoId")
  async updateTrainingVideo(
    @Req() req: Request,
    @Param("trainingVideoId") trainingVideoId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.training.updateVideo(trainingVideoId, body, actor.person_id));
  }

  @ApiTags("Training videos")
  @ApiBearerAuth()
  @Delete("ops/v1/training-videos/:trainingVideoId")
  async deleteTrainingVideo(@Req() req: Request, @Param("trainingVideoId") trainingVideoId: string) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.training.deleteVideo(trainingVideoId, actor.person_id);
  }

  // Completion report — HR (unrestricted) and supervisors (scoped to their teams).
  @ApiTags("Training videos")
  @ApiBearerAuth()
  @Get("ops/v1/training/report")
  async trainingReport(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.training.report(this.identity.dataScope(actor));
  }

  @ApiTags("Audit")
  @ApiBearerAuth()
  @Get("ops/v1/audit")
  async listAudit(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return { data: await this.ops.listAudit(), next_cursor: null };
  }

  // Does the actor hold supervisor-or-above rights (without throwing)?
  private canSupervise(actor: any) {
    try {
      this.identity.requireSupervisor(actor);
      return true;
    } catch {
      return false;
    }
  }
}
