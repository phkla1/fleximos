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
  Query,
  Req,
  UnauthorizedException
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { AuthService } from "./auth.service.js";
import { DeliveriesService } from "./deliveries.service.js";
import { DeliveriesImportService } from "./deliveries-import.service.js";
import { OpsService } from "./ops.service.js";
import { RevenueSourcesService } from "./revenue-sources.service.js";

@Controller()
export class DeliveriesController {
  constructor(
    @Inject(DeliveriesService) private readonly deliveries: DeliveriesService,
    @Inject(DeliveriesImportService) private readonly deliveryImports: DeliveriesImportService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(RevenueSourcesService) private readonly revenueSources: RevenueSourcesService,
    @Inject(AuthService) private readonly identity: AuthService
  ) {}

  private auth(req: Request) {
    return this.identity.authenticate(req);
  }

  private key(value?: string) {
    if (!value || value.length < 8) throw new UnauthorizedException("Mutating requests require an Idempotency-Key header.");
    return value;
  }

  // Contract prices are finance/manager-facing (spec v0.2): strip them for
  // actors without business oversight (supervisors still see allocated).
  private canSeeContract(actor: any) {
    try {
      this.identity.requireBusinessOversight(actor);
      return true;
    } catch {
      return false;
    }
  }

  private async mutate(key: string, status: number, factory: () => Promise<any>) {
    const cached = await this.ops.cached(key);
    if (cached) return cached.body;
    const body = await factory();
    await this.ops.remember(key, status, body);
    return body;
  }

  /* ---------- revenue sources (unified platforms + delivery customers) ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "List every revenue source (ride platforms + delivery customers) with its integration mode and connector state" })
  @Get("ops/v1/revenue-sources")
  async listRevenueSources(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireRevenueView(actor);
    const sources = await this.revenueSources.list();
    // Contract price is finance/manager-facing; strip it from the pricing block
    // for supervisors, who still see the operator-facing allocated rate.
    const canSeeContract = this.canSeeContract(actor);
    return {
      data: sources.map((source) => source.pricing && !canSeeContract
        ? { ...source, pricing: { ...source.pricing, contract_price_ngn: null } }
        : source),
      next_cursor: null
    };
  }

  /* ---------- customers + allocated price (admin-defined, like platforms) ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-customers")
  async listCustomers(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireRevenueView(actor);
    const customers = await this.deliveries.listCustomers();
    return {
      data: this.canSeeContract(actor) ? customers : customers.map(({ contract_price_ngn, ...row }: any) => row),
      next_cursor: null
    };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Define a prescheduled-delivery customer with its contract price" })
  @Post("ops/v1/delivery-customers")
  async createCustomer(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveries.createCustomer(body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Patch("ops/v1/delivery-customers/:customerId")
  async updateCustomer(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("customerId") customerId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.updateCustomer(customerId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Delete a delivery customer (only when it has no batches or imports; otherwise set it inactive)" })
  @Delete("ops/v1/delivery-customers/:customerId")
  @HttpCode(HttpStatus.OK)
  async deleteCustomer(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("customerId") customerId: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.deleteCustomer(customerId, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-allocated-prices")
  async listAllocatedPrices(@Req() req: Request) {
    const actor = await this.auth(req);
    this.identity.requireRevenueView(actor);
    return { data: await this.deliveries.listAllocatedPrices(), next_cursor: null };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Set the allocated price per delivered package, per operator class (effective-dated)" })
  @Post("ops/v1/delivery-allocated-prices")
  async createAllocatedPrice(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveries.createAllocatedPrice(body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Delete an allocated-price version (e.g. clearing a stale seed); refuses to delete the last one" })
  @Delete("ops/v1/delivery-allocated-prices/:priceId")
  @HttpCode(HttpStatus.OK)
  async deleteAllocatedPrice(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("priceId") priceId: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireFinanceMutation(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.deleteAllocatedPrice(priceId, actor.person_id));
  }

  /* ---------- Speedaf import + courier mapping ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-courier-aliases")
  async listCourierAliases(@Req() req: Request, @Query("customer_id") customerId?: string) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return { data: await this.deliveryImports.listAliases(customerId), next_cursor: null };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Map a customer's free-text courier name to a real operator (used to resolve imports)" })
  @Post("ops/v1/delivery-courier-aliases")
  async upsertCourierAlias(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveryImports.upsertAlias(body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-imports")
  async listDeliveryImports(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return { data: await this.deliveryImports.listImports({ date_from: dateFrom, date_to: dateTo }), next_cursor: null };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Per-courier summary from the raw imported waybills (works with zero mappings)" })
  @Get("ops/v1/delivery-imports/couriers")
  async deliveryImportCouriers(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("customer_id") customerId?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return { data: await this.deliveryImports.courierSummary({ date_from: dateFrom, date_to: dateTo, customer_id: customerId }), next_cursor: null };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Ingest a Speedaf delivery-waybill export (parsed rows or .xlsx file_base64) onto batches/assignments" })
  @Post("ops/v1/delivery-imports")
  async importDelivery(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () =>
      this.deliveryImports.importSpeedaf(body, actor.person_id, this.identity.dataScope(actor)));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Run the headless Speedaf pull now (same job the scheduler runs hourly)" })
  @Post("ops/v1/delivery-imports/pull")
  @HttpCode(HttpStatus.OK)
  async pullDelivery(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.deliveryImports.pullSpeedaf(actor.person_id, body.batch_date ? String(body.batch_date) : undefined));
  }

  /* ---------- batches ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-batches")
  async listBatches(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("record_date") recordDate?: string,
    @Query("customer_id") customerId?: string,
    @Query("status") status?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const rows = await this.deliveries.listBatches(
      { date_from: dateFrom, date_to: dateTo, record_date: recordDate, customer_id: customerId, status },
      this.identity.dataScope(actor)
    );
    const showContract = this.canSeeContract(actor);
    return {
      data: showContract ? rows : rows.map(({ contract_price_ngn, delivered_value_contract_ngn, ...row }: any) => row),
      next_cursor: null
    };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Post("ops/v1/delivery-batches")
  async createBatch(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () =>
      this.deliveries.createBatch(body, actor.person_id, this.identity.dataScope(actor)));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Patch("ops/v1/delivery-batches/:batchId/counts")
  async updateCounts(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("batchId") batchId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.updateBatchCounts(batchId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Post("ops/v1/delivery-batches/:batchId/close")
  async closeBatch(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("batchId") batchId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.closeBatch(batchId, body, actor.person_id));
  }

  /* ---------- assignments ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Post("ops/v1/delivery-batches/:batchId/assignments")
  async assignOperator(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("batchId") batchId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveries.assignOperator(batchId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Update a driver's delivery progress (supervisor entry where no customer API exists)" })
  @Patch("ops/v1/delivery-assignments/:assignmentId")
  async updateAssignment(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("assignmentId") assignmentId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    let payload = body;
    if (!scope.unrestricted && scope.person_id) {
      // Riders may record their own progress on counts-only batches;
      // entries are labelled operator_manual for supervisor confirmation.
      if (!(await this.deliveries.assignmentOwnedBy(assignmentId, scope.person_id))) {
        this.identity.requireSupervisor(actor);
      } else {
        payload = { ...body, counts_source: "operator_manual" };
      }
    } else {
      this.identity.requireSupervisor(actor);
    }
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.updateAssignment(assignmentId, payload, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-assignments")
  async listAssignments(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string,
    @Query("operator_id") operatorId?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.deliveries.listAssignments(
        { date_from: dateFrom, date_to: dateTo, operator_id: operatorId },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Per-operator delivery earnings (allocated into Net Earnings; contract/margin for oversight) over a range" })
  @Get("ops/v1/delivery-earnings")
  async deliveryEarnings(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const { from, to } = this.ops.dateRange({ date_from: dateFrom, date_to: dateTo });
    const rows = await this.deliveries.operatorDeliveryTotals(from, to);
    // Allocated (operator take-home) is visible to everyone who can read the board;
    // contract and the company margin are oversight-only, stripped otherwise.
    const canSeeContract = this.canSeeContract(actor);
    const round = (n: number) => Math.round(n * 100) / 100;
    const data = rows.map((r) => ({
      operator_id: r.operator_id,
      delivered: r.delivered,
      allocated_ngn: round(r.allocated),
      contract_ngn: canSeeContract ? round(r.contract) : null,
      margin_ngn: canSeeContract ? round(r.contract - r.allocated) : null
    }));
    const totals = data.reduce(
      (t, r) => ({
        delivered: t.delivered + r.delivered,
        allocated_ngn: round(t.allocated_ngn + r.allocated_ngn),
        contract_ngn: canSeeContract ? round((t.contract_ngn || 0) + (r.contract_ngn || 0)) : null,
        margin_ngn: canSeeContract ? round((t.margin_ngn || 0) + (r.margin_ngn || 0)) : null
      }),
      { delivered: 0, allocated_ngn: 0, contract_ngn: canSeeContract ? 0 : null, margin_ngn: canSeeContract ? 0 : null }
    );
    return { data, totals, date_from: from, date_to: to };
  }

  /* ---------- stops + confirmation ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Add stops to a batch (manifest import or manual; optional per batch)" })
  @Post("ops/v1/delivery-batches/:batchId/stops")
  async createStops(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("batchId") batchId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveries.createStops(batchId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-stops")
  async listStops(
    @Req() req: Request,
    @Query("batch_id") batchId?: string,
    @Query("assignment_id") assignmentId?: string,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.deliveries.listStops(
        { batch_id: batchId, assignment_id: assignmentId, date_from: dateFrom, date_to: dateTo },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Advance a stop (rider records own progress; failed requires a reason; POD via media_ids)" })
  @Post("ops/v1/delivery-stops/:stopId/status")
  async updateStopStatus(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("stopId") stopId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    let asOperator = false;
    if (!scope.unrestricted && scope.person_id) {
      // Operators may only advance stops on their own assignments.
      const stops = await this.deliveries.listStops({ }, scope);
      if (!stops.some((stop: any) => stop.stop_id === stopId)) {
        this.identity.requireSupervisor(actor);
      } else {
        asOperator = true;
      }
    } else {
      this.identity.requireSupervisor(actor);
    }
    return this.mutate(this.key(rawKey), HttpStatus.OK, () =>
      this.deliveries.updateStopStatus(stopId, body, actor.person_id, asOperator));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @ApiOperation({ summary: "Supervisor confirms rider-entered delivery figures at closeout" })
  @Post("ops/v1/delivery-assignments/:assignmentId/confirm")
  async confirmAssignment(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("assignmentId") assignmentId: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.confirmAssignment(assignmentId, actor.person_id));
  }

  /* ---------- exceptions + summary ---------- */

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Post("ops/v1/delivery-batches/:batchId/exceptions")
  async createException(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("batchId") batchId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.deliveries.createException(batchId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Post("ops/v1/delivery-exceptions/:exceptionId/resolve")
  async resolveException(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Param("exceptionId") exceptionId: string,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.deliveries.resolveException(exceptionId, body, actor.person_id));
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-exceptions")
  async listExceptions(
    @Req() req: Request,
    @Query("batch_id") batchId?: string,
    @Query("status") status?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    return {
      data: await this.deliveries.listExceptions({ batch_id: batchId, status }, this.identity.dataScope(actor)),
      next_cursor: null
    };
  }

  @ApiTags("Deliveries")
  @ApiBearerAuth()
  @Get("ops/v1/delivery-summary")
  async deliverySummary(
    @Req() req: Request,
    @Query("date_from") dateFrom?: string,
    @Query("date_to") dateTo?: string
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    const summary: any = await this.deliveries.deliverySummary({ date_from: dateFrom, date_to: dateTo }, this.identity.dataScope(actor));
    if (!this.canSeeContract(actor)) {
      delete summary.delivered_value_contract_ngn;
      delete summary.margin_ngn;
    }
    return summary;
  }
}
