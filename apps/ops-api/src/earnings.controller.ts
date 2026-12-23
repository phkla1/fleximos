import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { AuthService } from "./auth.service.js";
import { EarningsService } from "./earnings.service.js";
import { OpsService } from "./ops.service.js";

@ApiTags("Earnings")
@Controller()
export class EarningsController {
  constructor(
    @Inject(EarningsService) private readonly earnings: EarningsService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(AuthService) private readonly identity: AuthService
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

  @ApiBearerAuth()
  @Get("ops/v1/earnings/me")
  @ApiOperation({ summary: "Signed-in rider's month-to-date earnings standing (payday projection, KPIs, cash taken)" })
  async me(@Req() req: Request, @Query("period") period?: string) {
    const actor = await this.auth(req);
    return this.earnings.standingForActor(actor, period);
  }

  @ApiBearerAuth()
  @Get("ops/v1/earnings/summary")
  @ApiOperation({ summary: "One rider's earnings standing (supervisor/HR)" })
  async summary(@Req() req: Request, @Query("operator_id") operatorId?: string, @Query("period") period?: string) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    if (!operatorId) throw new UnauthorizedException("operator_id is required.");
    return this.earnings.standingById(operatorId, this.identity.dataScope(actor), period);
  }

  @ApiBearerAuth()
  @Get("ops/v1/earnings/amoeba")
  @ApiOperation({ summary: "Amoeba roster earnings rollup (supervisor)" })
  async amoeba(@Req() req: Request, @Query("amoeba_id") amoebaId?: string, @Query("period") period?: string) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    if (!amoebaId) throw new UnauthorizedException("amoeba_id is required.");
    return this.earnings.amoebaStanding(amoebaId, this.identity.dataScope(actor), period);
  }

  @ApiBearerAuth()
  @Get("ops/v1/earnings/config")
  @ApiOperation({ summary: "Current earnings/comp configuration" })
  async config(@Req() req: Request) {
    await this.auth(req);
    return this.earnings.config();
  }

  @ApiBearerAuth()
  @Post("ops/v1/absences/:date/excuse")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Supervisor marks a no-activity day as a verified (excused) absence" })
  async excuse(
    @Req() req: Request,
    @Param("date") date: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: { operator_id?: string; reason?: string; note?: string }
  ) {
    const actor = await this.auth(req);
    this.identity.requireSupervisor(actor);
    if (!body.operator_id) throw new UnauthorizedException("operator_id is required.");
    const operatorId = body.operator_id;
    return this.mutate(this.key(rawKey), HttpStatus.OK,
      () => this.earnings.excuseAbsence(operatorId, date, body, actor, this.identity.dataScope(actor)));
  }

  @ApiBearerAuth()
  @Post("ops/v1/earnings/recompute")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Recompute the nightly earnings cache for a month (system admin)" })
  async recompute(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: { period?: string }
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.earnings.recomputeMonth(body.period));
  }
}
