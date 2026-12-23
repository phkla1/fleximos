import {
  Body,
  Controller,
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
import { AccidentsService } from "./accidents.service.js";
import { AuthService, type OpsActor } from "./auth.service.js";
import { OpsService } from "./ops.service.js";

@ApiTags("Accidents")
@ApiBearerAuth()
@Controller()
export class AccidentsController {
  constructor(
    @Inject(AccidentsService) private readonly accidents: AccidentsService,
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

  // Fault belongs to whoever supervises the rider. Some amoebas are run by a
  // person whose account role is "manager", so being the rider's named supervisor
  // counts as well as holding the role.
  private requireCaseSupervisor(actor: OpsActor, supervisorPersonId: string | null) {
    if (supervisorPersonId && actor.person_id === supervisorPersonId) return;
    this.identity.requireSupervisor(actor);
  }

  // ------------------------------------------------------------ policy
  // Declared before the :accidentId routes so "config" is never read as an id.

  @Get("ops/v1/accidents/config")
  @ApiOperation({ summary: "Accident-free KPI policy: severity points and thresholds" })
  async config(@Req() req: Request) {
    await this.auth(req);
    return this.accidents.config();
  }

  @Post("ops/v1/accidents/config")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Update the accident-free KPI policy (owner/admin, audited)" })
  async updateConfig(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireSystemAdmin(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accidents.updateConfig(body, actor.person_id));
  }

  // ------------------------------------------------------------ records

  @Get("ops/v1/accidents")
  @ApiOperation({ summary: "List accidents in the caller's scope" })
  async list(
    @Req() req: Request,
    @Query("status") status?: string,
    @Query("review_status") reviewStatus?: string,
    @Query("fault") fault?: string,
    @Query("operator_id") operatorId?: string,
    @Query("period") period?: string
  ) {
    const actor = await this.auth(req);
    return {
      data: await this.accidents.list(
        { status, review_status: reviewStatus, fault, operator_id: operatorId, period },
        this.identity.dataScope(actor)
      ),
      next_cursor: null
    };
  }

  @Post("ops/v1/accidents")
  @ApiOperation({ summary: "File an accident (rider, supervisor or technician)" })
  async create(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.accidents.create(body, actor, scope));
  }

  @Get("ops/v1/accidents/:accidentId")
  async get(@Req() req: Request, @Param("accidentId") accidentId: string) {
    const actor = await this.auth(req);
    return this.accidents.get(accidentId, this.identity.dataScope(actor));
  }

  @Post("ops/v1/accidents/:accidentId/fault")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Supervisor decides fault, with a reason, and may correct severity" })
  async decideFault(
    @Req() req: Request,
    @Param("accidentId") accidentId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    const accident = await this.accidents.get(accidentId, scope);
    this.requireCaseSupervisor(actor, accident.supervisor_person_id);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accidents.decideFault(accidentId, body, actor, scope));
  }

  @Post("ops/v1/accidents/:accidentId/override")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Manager overrules the fault decision, with a reason" })
  async override(
    @Req() req: Request,
    @Param("accidentId") accidentId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    this.identity.requireManager(actor);
    const scope = this.identity.dataScope(actor);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accidents.override(accidentId, body, actor, scope));
  }

  @Patch("ops/v1/accidents/:accidentId")
  @ApiOperation({ summary: "Update details or evidence, mark under review, or close" })
  async update(
    @Req() req: Request,
    @Param("accidentId") accidentId: string,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    const accident = await this.accidents.get(accidentId, scope);
    this.requireCaseSupervisor(actor, accident.supervisor_person_id);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accidents.update(accidentId, body, actor, scope));
  }

  // ------------------------------------------------------------ SOS

  @ApiTags("SOS")
  @Get("ops/v1/sos")
  @ApiOperation({ summary: "Unanswered SOS signals, plus the last 24 hours" })
  async listSos(@Req() req: Request) {
    const actor = await this.auth(req);
    return { data: await this.accidents.listSos(this.identity.dataScope(actor)), next_cursor: null };
  }

  @ApiTags("SOS")
  @Post("ops/v1/sos")
  @ApiOperation({ summary: "Raise a distress SOS: notifies the supervisor, files no incident or accident" })
  async raiseSos(
    @Req() req: Request,
    @Headers("idempotency-key") rawKey: string | undefined,
    @Body() body: Record<string, unknown>
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    return this.mutate(this.key(rawKey), HttpStatus.CREATED, () => this.accidents.raiseSos(body, actor, scope));
  }

  @ApiTags("SOS")
  @Post("ops/v1/sos/:sosId/acknowledge")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Answer an SOS; the rider is told help is coming" })
  async acknowledgeSos(
    @Req() req: Request,
    @Param("sosId") sosId: string,
    @Headers("idempotency-key") rawKey: string | undefined
  ) {
    const actor = await this.auth(req);
    const scope = this.identity.dataScope(actor);
    const signal = await this.accidents.getSos(sosId, scope);
    // Any manager in scope may answer too: an SOS must not wait on one person.
    if (!actor.roles.includes("manager")) this.requireCaseSupervisor(actor, signal.supervisor_person_id);
    return this.mutate(this.key(rawKey), HttpStatus.OK, () => this.accidents.acknowledgeSos(sosId, actor, scope));
  }
}
