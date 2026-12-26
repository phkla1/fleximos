import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { AccidentsService } from "./accidents.service.js";
import type { OpsActor, OpsDataScope } from "./auth.service.js";
import { DatabaseService } from "./database.service.js";
import { DeliveriesService } from "./deliveries.service.js";
import { OnboardingService } from "./onboarding.service.js";
import { OpsService } from "./ops.service.js";

type RampResolver = Awaited<ReturnType<OnboardingService["rampResolver"]>>;
type DeliveryByDay = Awaited<ReturnType<DeliveriesService["operatorAllocatedByDay"]>>;
type DeliveredDays = Awaited<ReturnType<DeliveriesService["deliveredDays"]>>;
type Day = { ride: number; trips: number; hours: number; delivery: number; delivered: boolean };
type DayActivity = Map<string, Day>;
const emptyDay = (): Day => ({ ride: 0, trips: 0, hours: 0, delivery: 0, delivered: false });
// Loaded once and reused when working out a month for many people.
type SharedInputs = { ramp: RampResolver; deliveries: DeliveryByDay; delivered: DeliveredDays };

// Operator Earnings & Wallet — v1 (docs/Operator-Earnings-Wallet-Spec.md).
//
// A derived read-model over data we already ingest: it shows the rider what the
// comp plan will PAY, not what they generated. Pay = ₦80k basic (guaranteed) +
// three ₦20k KPIs + a same-day cash bonus. Each KPI is a FIXED 23-day bar scored
// against ALL calendar days — any day the rider works / hits target counts, and a
// KPI is only "missed" when the remaining calendar days can no longer reach 23.
// Nothing here is real-time: standings are computed post-facto from imported
// records (nightly), and the current day stays "counting" until its data lands.
@Injectable()
export class EarningsService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(DeliveriesService) private readonly deliveries: DeliveriesService,
    @Inject(AccidentsService) private readonly accidents: AccidentsService,
    @Inject(OnboardingService) private readonly onboarding: OnboardingService
  ) {}

  private round2(value: number) {
    return Math.round(value * 100) / 100;
  }

  private dayKey(value: unknown): string {
    if (value instanceof Date) {
      const pad = (part: number) => String(part).padStart(2, "0");
      return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }
    return String(value).slice(0, 10);
  }

  // Current Lagos month as YYYY-MM.
  currentPeriod(): string {
    return this.ops.lagosDate().slice(0, 7);
  }

  // Month window + calendar arithmetic. days_left = calendar days AFTER today to
  // month end (0 for a past month). elapsed excludes nothing — a past month is
  // fully elapsed. "today" is the Lagos date, only relevant to the current month.
  private monthWindow(periodYm: string) {
    const [year, month] = periodYm.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const start = `${periodYm}-01`;
    const end = `${periodYm}-${String(daysInMonth).padStart(2, "0")}`;
    const today = this.ops.lagosDate();
    const isCurrent = today.slice(0, 7) === periodYm;
    const isPast = today.slice(0, 7) > periodYm;
    // For the current month, cap the data window at today and count the days
    // still ahead. A future month has everything ahead; a past month nothing.
    const windowEnd = isCurrent ? today : end;
    const dayOfMonth = isCurrent ? Number(today.slice(8, 10)) : (isPast ? daysInMonth : 0);
    const daysLeft = Math.max(0, daysInMonth - dayOfMonth);
    return { start, end, windowEnd, daysInMonth, daysLeft, today, isCurrent, isPast };
  }

  async config() {
    const cfg = await this.db.one<any>("SELECT * FROM ops_earnings_config WHERE singleton = TRUE");
    if (!cfg) throw new NotFoundException("Earnings configuration is not initialised.");
    return cfg;
  }

  // The rider's effective daily net target. Resolved the same way the rest of
  // the system gates it: a per-operator override wins, else the pace profile for
  // the assigned vehicle's type (accommodated rate when the operator is
  // accommodated and one is set). With no vehicle registered it falls back to the
  // operator's class, exactly as the team board does — never to ₦0, which would
  // make every day count as off target.
  private async resolveDailyTarget(operator: any): Promise<number> {
    if (operator.daily_revenue_target_ngn != null && Number(operator.daily_revenue_target_ngn) > 0) {
      return Number(operator.daily_revenue_target_ngn);
    }
    const today = this.ops.lagosDate();
    const row = await this.db.one<any>(
      `SELECT COALESCE(
          CASE WHEN o.accommodated THEN p.daily_target_accommodated_ngn END,
          p.daily_target_ngn, 0) AS target
       FROM ops_operators o
       LEFT JOIN ops_vehicles v ON v.vehicle_id = o.vehicle_id
       LEFT JOIN LATERAL (
         SELECT daily_target_ngn, daily_target_accommodated_ngn
         FROM ops_revenue_pace_profiles
         WHERE vehicle_type = COALESCE(v.vehicle_type, CASE WHEN o.operator_class = 'driver' THEN 'car' ELSE 'motorbike' END)
           AND effective_from <= $2 AND (effective_to IS NULL OR effective_to >= $2)
         ORDER BY effective_from DESC LIMIT 1
       ) p ON TRUE
       WHERE o.operator_id = $1`,
      [operator.operator_id, today]
    );
    return Number(row?.target || 0);
  }

  // Per-day combined picture for one operator over a window: verified ride net
  // (authoritative only — a point/KPI must reward confirmed revenue), attributed
  // delivery earnings, trips and online hours. Keyed by YYYY-MM-DD.
  private async dailyRows(operator: any, start: string, end: string, shared?: SharedInputs) {
    const rideRows = await this.db.many<any>(
      `SELECT record_date,
              SUM(net_earnings_ngn) AS ride_ngn,
              SUM(trips_completed)  AS trips,
              SUM(hours_online)     AS hours
       FROM ops_platform_daily_records
       WHERE operator_id = $1 AND record_date BETWEEN $2 AND $3 AND data_quality = 'authoritative'
       GROUP BY record_date`,
      [operator.operator_id, start, end]
    );
    const byDay: DayActivity = new Map();
    for (const row of rideRows) {
      byDay.set(this.dayKey(row.record_date), {
        ride: Number(row.ride_ngn || 0),
        trips: Number(row.trips || 0),
        hours: Number(row.hours || 0),
        delivery: 0,
        delivered: false
      });
    }
    const deliveryAll = shared?.deliveries || await this.deliveries.operatorAllocatedByDay(start, end);
    const deliveryByDay = deliveryAll.get(operator.operator_id) || new Map<string, number>();
    for (const [day, ngn] of deliveryByDay) {
      const cur = byDay.get(day) || emptyDay();
      cur.delivery = Number(ngn || 0);
      byDay.set(day, cur);
    }
    const delivered = shared?.delivered || await this.deliveries.deliveredDays(start, end);
    for (const day of delivered.get(operator.operator_id) || []) {
      byDay.set(day, { ...(byDay.get(day) || emptyDay()), delivered: true });
    }
    return byDay;
  }

  private kpiState(count: number, required: number, daysLeft: number) {
    const state = count >= required ? "secured" : (count + daysLeft < required ? "missed" : "live");
    return {
      count,
      required,
      needed: Math.max(0, required - count),
      days_left: daysLeft,
      cushion: count + daysLeft - required,
      state
    };
  }

  // The same-day cash bonus for one day's net. The threshold depends ONLY on
  // accommodation (owner decision, 24 Dec 2026): never on the learning ramp, a
  // personal target override or the vehicle.
  private cashThreshold(operator: any, cfg: any): number {
    return Number(operator.accommodated ? cfg.cash_bonus_threshold_accommodated_ngn : cfg.cash_bonus_threshold_ngn);
  }

  private cashBonusFor(net: number, threshold: number, cfg: any): number {
    if (!(threshold > 0) || net < threshold) return 0;
    return Number(cfg.cash_bonus_base_ngn)
      + Number(cfg.cash_bonus_step_ngn) * Math.floor((net - threshold) / Number(cfg.cash_bonus_step_size_ngn));
  }

  async sharedInputs(periodYm: string): Promise<SharedInputs> {
    const win = this.monthWindow(periodYm);
    const [ramp, deliveries, delivered] = await Promise.all([
      this.onboarding.rampResolver(),
      this.deliveries.operatorAllocatedByDay(win.start, win.windowEnd),
      this.deliveries.deliveredDays(win.start, win.windowEnd)
    ]);
    return { ramp, deliveries, delivered };
  }

  // Did this day count as worked? The same test for riders' and drivers' attendance.
  private isWorked(day: Day, cfg: any): boolean {
    return day.trips + (day.delivered ? 1 : 0) >= Number(cfg.worked_min_jobs) || day.hours >= Number(cfg.worked_min_hours);
  }

  // Bonuses and pay that belong to a single day, by operator, for a period:
  // riders' cash bonuses and drivers' pay.
  async dailyPay(operators: any[], start: string, end: string): Promise<Map<string, { cash_bonus_ngn: number; driver_pay_ngn: number }>> {
    const [cfg, rides, deliveries, delivered] = await Promise.all([
      this.config(),
      this.db.many<any>(
        `SELECT operator_id, record_date, SUM(net_earnings_ngn) AS net_ngn,
                SUM(trips_completed) AS trips, SUM(hours_online) AS hours
         FROM ops_platform_daily_records
         WHERE record_date BETWEEN $1 AND $2 AND data_quality = 'authoritative' GROUP BY operator_id, record_date`,
        [start, end]
      ),
      this.deliveries.operatorAllocatedByDay(start, end),
      this.deliveries.deliveredDays(start, end)
    ]);
    const activity = new Map<string, DayActivity>();
    const at = (operatorId: string, date: string) => {
      const days: DayActivity = activity.get(operatorId) || new Map();
      activity.set(operatorId, days);
      if (!days.has(date)) days.set(date, emptyDay());
      return days.get(date)!;
    };
    for (const row of rides) {
      Object.assign(at(row.operator_id, this.dayKey(row.record_date)), {
        ride: Number(row.net_ngn || 0), trips: Number(row.trips || 0), hours: Number(row.hours || 0)
      });
    }
    for (const [operatorId, days] of deliveries) for (const [date, ngn] of days) at(operatorId, date).delivery = Number(ngn || 0);
    for (const [operatorId, days] of delivered) for (const date of days) at(operatorId, date).delivered = true;

    return new Map(operators.map((operator) => {
      const days: DayActivity = activity.get(operator.operator_id) || new Map();
      if (operator.operator_class === "driver") return [operator.operator_id, { cash_bonus_ngn: 0, driver_pay_ngn: this.driverPay(days, cfg) }];
      const threshold = this.cashThreshold(operator, cfg);
      const cash = [...days.values()].reduce((sum, day) => sum + this.cashBonusFor(this.round2(day.ride + day.delivery), threshold, cfg), 0);
      return [operator.operator_id, { cash_bonus_ngn: cash, driver_pay_ngn: 0 }];
    }));
  }

  // Drivers' plan: a day's attendance pay for each working day worked, plus a
  // share of the delivery revenue assigned to them. Both are earned by the day, so
  // no pay-period date is needed. Sundays earn no attendance pay: two weeks hold 12
  // working days, which keeps attendance within the fortnight's maximum.
  private driverPay(days: DayActivity, cfg: any): number {
    const perDay = Number(cfg.driver_attendance_pay_ngn) / Number(cfg.driver_attendance_days);
    let pay = 0;
    for (const [date, day] of days) {
      const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
      if (!sunday && this.isWorked(day, cfg)) pay += perDay;
      pay += day.delivery * Number(cfg.driver_revenue_share_pct) / 100;
    }
    return this.round2(pay);
  }

  // Month-to-date standing for one operator. Pure compute from ingested data +
  // config + supervisor excuses — reproducible, nothing stored is required.
  async monthStanding(operator: any, periodYm = this.currentPeriod(), shared?: SharedInputs) {
    const cfg = await this.config();
    const win = this.monthWindow(periodYm);
    const target = await this.resolveDailyTarget(operator);
    // While a rider is learning, a target day is judged against that day's reduced
    // target (owner decision, 24 Dec 2026).
    const ramp = shared?.ramp || await this.onboarding.rampResolver();
    const targetOn = (date: string) => {
      const step = ramp.multiplierFor(operator.operator_id, date);
      return step.started && step.multiplier < 1 ? Math.round(target * step.multiplier) : target;
    };
    const threshold = this.cashThreshold(operator, cfg);
    const required = Number(cfg.target_days_required);

    const rows = await this.dailyRows(operator, win.start, win.windowEnd, shared);
    const excuseRows = await this.db.many<any>(
      "SELECT excuse_date FROM ops_absence_excuses WHERE operator_id = $1 AND excuse_date BETWEEN $2 AND $3",
      [operator.operator_id, win.start, win.end]
    );
    const excuseDays = new Set(excuseRows.map((r) => this.dayKey(r.excuse_date)));

    let workedDays = 0;
    let targetDays = 0;
    let cashBonus = 0;
    // Today can still be won until it has been counted, so it belongs in the days
    // left for any KPI it has not already credited.
    let todayWorked = excuseDays.has(win.today);
    let todayOnTarget = false;
    for (const [date, day] of rows) {
      const net = this.round2(day.ride + day.delivery);
      const worked = this.isWorked(day, cfg);
      const dayTarget = targetOn(date);
      const onTarget = net >= dayTarget && dayTarget > 0;
      if (worked) workedDays += 1;
      if (onTarget) targetDays += 1;
      if (date === win.today) {
        todayWorked = todayWorked || worked;
        todayOnTarget = onTarget;
      }
      cashBonus += this.cashBonusFor(net, threshold, cfg);
    }
    // Excused days that had no worked record still count toward attendance.
    let excusedCredit = 0;
    for (const d of excuseDays) {
      const row = rows.get(d);
      if (!row || !this.isWorked(row, cfg)) excusedCredit += 1;
    }
    const attendanceCount = workedDays + excusedCredit;

    const daysLeft = (todayCounted: boolean) => win.daysLeft + (win.isCurrent && !todayCounted ? 1 : 0);
    const targetKpi = this.kpiState(targetDays, required, daysLeft(todayOnTarget));
    const attendanceKpi = this.kpiState(attendanceCount, required, daysLeft(todayWorked));

    const accidentKpi = await this.accidents.monthStanding(operator.operator_id, periodYm, win.isPast);

    const basic = Number(cfg.basic_monthly_ngn);
    const portion = Number(cfg.kpi_portion_ngn);
    const kpis = [
      { key: "daily_target", label: "Daily-target bonus", amount_ngn: portion, ...targetKpi },
      { key: "attendance", label: "Attendance bonus", amount_ngn: portion, ...attendanceKpi },
      // Held or lost on at-fault severity points, never on a day count.
      { key: "accident_free", label: "Accident-free bonus", amount_ngn: portion, days_left: win.daysLeft, ...accidentKpi }
    ];
    const onTrackBonus = kpis
      .filter((k) => k.state !== "missed" && k.state !== "forfeited")
      .reduce((sum, k) => sum + k.amount_ngn, 0);
    const projectedPay = this.round2(basic + onTrackBonus);

    // This is the RIDERS' pay plan. Drivers have their own (see driverPay), which the
    // Wallet does not show yet, so they get activity but no pay figures here: null,
    // never a zero that could be read as "you earned nothing".
    const onPlan = operator.operator_class !== "driver";

    return {
      operator_id: operator.operator_id,
      person_id: operator.person_id,
      amoeba_id: operator.amoeba_id,
      period_ym: periodYm,
      daily_target_ngn: target,
      today_target_ngn: win.isCurrent ? targetOn(win.today) : null,
      pay_plan: onPlan ? "rider" : null,
      cash_bonus_threshold_ngn: onPlan ? threshold : null,
      basic_ngn: onPlan ? basic : null,
      basic_guaranteed: onPlan,
      cash_taken_ngn: onPlan ? this.round2(cashBonus) : null,
      worked_days: workedDays,
      target_days: targetDays,
      excused_days: excusedCredit,
      days_left: win.daysLeft,
      days_in_month: win.daysInMonth,
      kpis: onPlan ? kpis : [],
      projected_pay_ngn: onPlan ? projectedPay : null,
      // "today is still counting" only applies to the live month.
      today_pending: win.isCurrent,
      computed_at: new Date().toISOString()
    };
  }

  // Signed-in rider's own standing.
  async standingForActor(actor: OpsActor, periodYm?: string) {
    const operators = await this.ops.listOperators({}, { person_id: actor.person_id });
    const operator = operators.find((item: any) => item.person_id === actor.person_id);
    if (!operator) throw new NotFoundException("No operator profile is linked to this account.");
    return this.monthStanding(operator, periodYm);
  }

  // Supervisor/HR view of one rider — scope-checked via getOperator.
  async standingById(operatorId: string, scope: OpsDataScope, periodYm?: string) {
    const operator = await this.ops.getOperator(operatorId, scope);
    return this.monthStanding(operator, periodYm);
  }

  // Amoeba roster rollup for a supervisor: every operator's month standing.
  async amoebaStanding(amoebaId: string, scope: OpsDataScope, periodYm?: string) {
    const operators = await this.ops.listOperators({ amoeba_id: amoebaId }, scope) as any[];
    const ym = periodYm || this.currentPeriod();
    const operatorsStanding = [];
    const shared = await this.sharedInputs(ym);
    for (const operator of operators) {
      operatorsStanding.push(await this.monthStanding(operator, ym, shared));
    }
    return { amoeba_id: amoebaId, period_ym: ym, operators: operatorsStanding };
  }

  // Supervisor marks a no-activity day excused (verified absence). Scope-checked.
  async excuseAbsence(operatorId: string, date: string, body: { reason?: string; note?: string }, actor: OpsActor, scope: OpsDataScope) {
    const operator = await this.ops.getOperator(operatorId, scope) as any;
    const reason = String(body.reason || "").trim();
    if (!reason) throw new NotFoundException("A reason is required to excuse an absence.");
    const now = new Date().toISOString();
    await this.db.exec(
      `INSERT INTO ops_absence_excuses (operator_id, excuse_date, reason, note, decided_by_person_id, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (operator_id, excuse_date) DO UPDATE SET
         reason = EXCLUDED.reason, note = EXCLUDED.note,
         decided_by_person_id = EXCLUDED.decided_by_person_id, decided_at = EXCLUDED.decided_at`,
      [operator.operator_id, date.slice(0, 10), reason, body.note || null, actor.person_id, now]
    );
    await this.ops.audit("absence.excused", "operator", operator.operator_id, null, { excuse_date: date, reason }, actor.person_id);
    return this.monthStanding(operator);
  }

  // Nightly recompute: write every active operator's current-month standing to
  // the cache table so reads are post-facto and cheap.
  async recomputeMonth(periodYm = this.currentPeriod()) {
    const operators = await this.ops.listOperators({ status: "active" }, {}) as any[];
    let written = 0;
    const shared = await this.sharedInputs(periodYm);
    for (const operator of operators) {
      const s = await this.monthStanding(operator, periodYm, shared);
      if (!s.pay_plan) {
        await this.db.exec("DELETE FROM ops_operator_earnings_month WHERE operator_id = $1 AND period_ym = $2", [operator.operator_id, periodYm]);
        continue;
      }
      await this.db.exec(
        `INSERT INTO ops_operator_earnings_month
         (operator_id, period_ym, worked_days, target_days, excused_days, cash_bonus_ngn,
          target_kpi_state, attendance_kpi_state, accident_kpi_state, projected_pay_ngn, computed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (operator_id, period_ym) DO UPDATE SET
           worked_days = EXCLUDED.worked_days, target_days = EXCLUDED.target_days,
           excused_days = EXCLUDED.excused_days, cash_bonus_ngn = EXCLUDED.cash_bonus_ngn,
           target_kpi_state = EXCLUDED.target_kpi_state, attendance_kpi_state = EXCLUDED.attendance_kpi_state,
           accident_kpi_state = EXCLUDED.accident_kpi_state,
           projected_pay_ngn = EXCLUDED.projected_pay_ngn, computed_at = EXCLUDED.computed_at`,
        [operator.operator_id, periodYm, s.worked_days, s.target_days, s.excused_days, s.cash_taken_ngn,
         s.kpis[0].state, s.kpis[1].state, s.kpis[2].state, s.projected_pay_ngn, s.computed_at]
      );
      written += 1;
    }
    return { period_ym: periodYm, operators: written };
  }
}
