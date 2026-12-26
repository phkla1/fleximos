import { Inject, Injectable } from "@nestjs/common";
import { DatabaseService } from "./database.service.js";
import { EarningsService } from "./earnings.service.js";
import { OpsService } from "./ops.service.js";

// The costs people have to type in, and the pay the P&L works out from them.
// Everything is calculated when it is read, so entering a figure late (dated from
// when it really applied) corrects every past period with no job to run.

type FigureKey = "daily_overhead_ngn" | "admin_staff_daily_cost_ngn" | "driver_monthly_pay_ngn";
type Policy = Record<string, any>;
export type MissingCost = { key: FigureKey; label: string; first_missing_date: string; missing_days: number; total_days: number };

const figureLabels: Record<FigureKey, string> = {
  daily_overhead_ngn: "Daily overhead",
  admin_staff_daily_cost_ngn: "Admin staff daily cost",
  driver_monthly_pay_ngn: "Driver monthly pay"
};

// Shared expenses that the daily figures already contain.
const coveredBy: Record<string, FigureKey> = {
  rent: "daily_overhead_ngn",
  utilities: "daily_overhead_ngn",
  overhead: "daily_overhead_ngn",
  salaries: "admin_staff_daily_cost_ngn"
};

const day = (value: unknown) => String(value).slice(0, 10);
const round2 = (value: number) => Math.round(value * 100) / 100;

export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86400000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

export function monthEnd(ym: string): string {
  const [year, month] = ym.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

// A figure on a day: the latest one in force that somebody actually entered. ₦0
// means "not entered", so it never hides an earlier real figure.
export function figureOn(policies: Policy[], key: FigureKey, date: string): number {
  const found = policies
    .filter((p) => Number(p[key]) > 0 && day(p.effective_from) <= date && (!p.effective_to || day(p.effective_to) >= date))
    .sort((a, b) => day(b.effective_from).localeCompare(day(a.effective_from)) || String(b.created_at).localeCompare(String(a.created_at)))[0];
  return found ? Number(found[key]) : 0;
}

// Pay is monthly, so a month is charged whole: only when the period covers all of
// it, or all of it so far for the month still running.
export function monthsIn(start: string, end: string, today: string) {
  const months = [...new Set(daysBetween(start, end < today ? end : today).map((date) => date.slice(0, 7)))];
  const whole = (ym: string) => start <= `${ym}-01` && (end >= monthEnd(ym) || (ym === today.slice(0, 7) && end >= today));
  return { touched: months, included: months.filter(whole), left_out: months.filter((ym) => !whole(ym)) };
}

// The part of a month somebody was in service, for joiners and leavers.
export function serviceShare(ym: string, from: string | null, to: string | null): number {
  const last = monthEnd(ym);
  const start = from && from > `${ym}-01` ? from : `${ym}-01`;
  const end = to && to < last ? to : last;
  return start > end ? 0 : daysBetween(start, end).length / Number(last.slice(8));
}

type AmoebaPay = { rider_pay_ngn: number; driver_pay_ngn: number; daily_bonuses_ngn: number; accrued_monthly_pay_ngn: number };

@Injectable()
export class CostFiguresService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(OpsService) private readonly ops: OpsService,
    @Inject(EarningsService) private readonly earnings: EarningsService
  ) {}

  private policies() {
    return this.db.many<any>("SELECT * FROM ops_economics_policies");
  }

  // The first day there was any work to account for.
  private async firstDay(): Promise<string> {
    const row = await this.db.one<any>(
      `SELECT LEAST((SELECT MIN(record_date) FROM ops_platform_daily_records),
                    (SELECT MIN(batch_date) FROM ops_delivery_batches))::text AS first_day`
    );
    return row?.first_day ? day(row.first_day) : this.ops.lagosDate();
  }

  // Everyone on the payroll at any time, with the days they were in service. The
  // start is the earlier of activation and first recorded work, because some
  // people were working before they were activated in the system.
  private async staff() {
    return this.db.many<any>(
      `SELECT * FROM (
         SELECT o.*,
           COALESCE(LEAST((o.activated_at AT TIME ZONE 'Africa/Lagos')::date,
             (SELECT MIN(r.record_date) FROM ops_platform_daily_records r WHERE r.operator_id = o.operator_id),
             (SELECT MIN(b.batch_date) FROM ops_delivery_assignments a JOIN ops_delivery_batches b ON b.batch_id = a.batch_id
              WHERE a.operator_id = o.operator_id)),
             (o.created_at AT TIME ZONE 'Africa/Lagos')::date)::text AS service_from,
           CASE WHEN o.operator_status = 'active' THEN NULL ELSE (o.deactivated_at AT TIME ZONE 'Africa/Lagos')::date::text END AS service_to
         FROM ops_operators o WHERE o.is_test = false
       ) s WHERE s.operator_status = 'active' OR s.service_to IS NOT NULL`
    );
  }

  private missing(policies: Policy[], staff: any[], start: string, end: string): MissingCost[] {
    const today = this.ops.lagosDate();
    const days = start > end ? [] : daysBetween(start, end);
    const driverMonths = new Map<string, boolean>();
    const hasDrivers = (ym: string) => {
      if (!driverMonths.has(ym)) driverMonths.set(ym, staff.some((s) => s.operator_class === "driver" && serviceShare(ym, s.service_from, s.service_to) > 0));
      return driverMonths.get(ym);
    };
    const lacks = (key: FigureKey, date: string) => {
      if (key !== "driver_monthly_pay_ngn") return !figureOn(policies, key, date);
      const ym = date.slice(0, 7);
      return hasDrivers(ym) && !this.driverPay(policies, ym, today);
    };
    return (Object.keys(figureLabels) as FigureKey[]).flatMap((key) => {
      const without = days.filter((date) => lacks(key, date));
      return without.length
        ? [{ key, label: figureLabels[key], first_missing_date: without[0], missing_days: without.length, total_days: days.length }]
        : [];
    });
  }

  // A month is paid at the rate in force at its end (or today, while it runs).
  private driverPay(policies: Policy[], ym: string, today: string) {
    const last = monthEnd(ym);
    return figureOn(policies, "driver_monthly_pay_ngn", last < today ? last : today);
  }

  // What finance still has to enter, over the whole life of the business.
  async status() {
    const [policies, staff, since] = await Promise.all([this.policies(), this.staff(), this.firstDay()]);
    const today = this.ops.lagosDate();
    const missing = this.missing(policies, staff, since, today);
    const current = Object.fromEntries((Object.keys(figureLabels) as FigureKey[]).map((key) => [key, figureOn(policies, key, today) || null]));
    return {
      since,
      missing,
      // Where a new entry should start so that nothing is left uncovered.
      suggested_from: missing.map((item) => item.first_missing_date).sort()[0] || today,
      current
    };
  }

  // Message when a shared expense would repeat what a daily figure already covers.
  async duplicateOf(category: string, date: string): Promise<string | null> {
    const key = coveredBy[category];
    return key && figureOn(await this.policies(), key, date) ? figureLabels[key] : null;
  }

  // Everything the P&L needs for a period.
  async forPeriod(start: string, end: string) {
    const today = this.ops.lagosDate();
    const [policies, staff, firstDay] = await Promise.all([this.policies(), this.staff(), this.firstDay()]);
    const from = start > firstDay ? start : firstDay;
    const to = end < today ? end : today;
    const days = from > to ? [] : daysBetween(from, to);
    const sum = (key: FigureKey) => round2(days.reduce((total, date) => total + figureOn(policies, key, date), 0));
    const months = days.length ? monthsIn(start, end, today) : { touched: [], included: [], left_out: [] };

    const byAmoeba = new Map<string | null, AmoebaPay>();
    const pay = (amoebaId: string | null) => {
      if (!byAmoeba.has(amoebaId)) byAmoeba.set(amoebaId, { rider_pay_ngn: 0, driver_pay_ngn: 0, daily_bonuses_ngn: 0, accrued_monthly_pay_ngn: 0 });
      return byAmoeba.get(amoebaId)!;
    };

    for (const ym of months.touched) {
      const included = months.included.includes(ym);
      const portion = days.filter((date) => date.startsWith(ym)).length / Number(monthEnd(ym).slice(8));
      const shared = await this.earnings.sharedInputs(ym);
      const driverPay = this.driverPay(policies, ym, today);
      for (const person of staff) {
        const share = serviceShare(ym, person.service_from, person.service_to);
        if (!share) continue;
        const target = pay(person.amoeba_id || null);
        let amount: number;
        if (person.operator_class === "driver") {
          amount = driverPay * share;
          if (included) target.driver_pay_ngn += amount;
        } else {
          const standing = await this.earnings.monthStanding(person, ym, shared);
          const basic = Number(standing.basic_ngn);
          amount = basic * share + (Number(standing.projected_pay_ngn) - basic);
          if (included) target.rider_pay_ngn += amount;
        }
        target.accrued_monthly_pay_ngn += amount * portion;
      }
    }

    if (days.length) {
      const riders = staff.filter((person) => person.operator_class !== "driver");
      const cash = await this.earnings.cashBonuses(riders, from, to);
      for (const rider of riders) {
        const amount = cash.get(rider.operator_id) || 0;
        if (amount) pay(rider.amoeba_id || null).daily_bonuses_ngn += amount;
      }
      const awards = await this.db.many<any>(
        `SELECT amoeba_id, SUM(amount_ngn) AS amount_ngn FROM ops_top_performer_awards
         WHERE record_date BETWEEN $1 AND $2 AND status <> 'void' GROUP BY amoeba_id`,
        [from, to]
      );
      for (const award of awards) pay(award.amoeba_id || null).daily_bonuses_ngn += Number(award.amount_ngn);
    }

    return {
      by_amoeba: byAmoeba,
      overhead_ngn: sum("daily_overhead_ngn"),
      admin_staff_ngn: sum("admin_staff_daily_cost_ngn"),
      missing: this.missing(policies, staff, from, to),
      monthly_pay: {
        included_months: months.included,
        left_out_months: months.left_out,
        unfinished_month: months.included.includes(today.slice(0, 7)) && today < monthEnd(today.slice(0, 7)) ? today.slice(0, 7) : null
      },
      // Shared expenses typed in for something a daily figure already covers.
      covers: (category: string, date: unknown) => Boolean(coveredBy[category] && figureOn(policies, coveredBy[category], day(date)))
    };
  }
}
