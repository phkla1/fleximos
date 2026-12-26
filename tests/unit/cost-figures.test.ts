import assert from "node:assert/strict";
import { test } from "node:test";
import { CostFiguresService, figureOn, monthsIn, serviceShare } from "../../apps/ops-api/src/cost-figures.service.js";

const policy = (from: string, figures: Record<string, number>, created = from) => ({ effective_from: from, effective_to: null, created_at: created, ...figures });

test("the latest figure in force wins, and an unfilled one never hides an earlier real one", () => {
  const policies = [
    policy("2026-11-01", { daily_overhead_ngn: 70000 }),
    policy("2026-12-01", { daily_overhead_ngn: 0, admin_staff_daily_cost_ngn: 90000 }),
    policy("2026-12-10", { daily_overhead_ngn: 80000 })
  ];
  assert.equal(figureOn(policies, "daily_overhead_ngn", "2026-10-31"), 0);
  assert.equal(figureOn(policies, "daily_overhead_ngn", "2026-12-05"), 70000);
  assert.equal(figureOn(policies, "daily_overhead_ngn", "2026-12-10"), 80000);
  assert.equal(figureOn(policies, "admin_staff_daily_cost_ngn", "2026-12-20"), 90000);
});

test("pay is charged only for a whole month, or all of the current month so far", () => {
  const months = (start: string, end: string) => monthsIn(start, end, "2026-12-26");
  assert.deepEqual(months("2026-11-01", "2026-11-30").included, ["2026-11"]);
  assert.deepEqual(months("2026-11-01", "2026-11-29"), { touched: ["2026-11"], included: [], left_out: ["2026-11"] });
  assert.deepEqual(months("2026-12-01", "2026-12-26").included, ["2026-12"]);
  assert.deepEqual(months("2026-12-26", "2026-12-26").left_out, ["2026-12"]);
  assert.deepEqual(months("2026-11-15", "2026-12-26"), { touched: ["2026-11", "2026-12"], included: ["2026-12"], left_out: ["2026-11"] });
});

test("joiners and leavers are charged for the days they were in service", () => {
  assert.equal(serviceShare("2026-11", null, null), 1);
  assert.equal(serviceShare("2026-11", "2026-10-01", null), 1);
  assert.equal(serviceShare("2026-11", "2026-11-16", null), 0.5);
  assert.equal(serviceShare("2026-11", "2026-10-01", "2026-11-15"), 0.5);
  assert.equal(serviceShare("2026-11", "2026-12-01", null), 0);
  assert.equal(serviceShare("2026-11", null, "2026-10-31"), 0);
});

// One rider and one driver, with work since 31 October.
function service(policies: any[], daysWithoutRate: string[] = []) {
  const riders = [{ operator_id: "rider", operator_class: "rider", amoeba_id: "a", service_from: "2026-10-31", service_to: null }];
  const drivers = [{ operator_id: "driver", operator_class: "driver", amoeba_id: "b" }];
  const db = {
    one: async () => ({ first_day: "2026-10-31" }),
    many: async (sql: string) => sql.includes("ops_economics_policies") ? policies
      : sql.includes("ops_expenses") ? [{ ym: "2026-11", is_fuel: true }, { ym: "2026-12", is_fuel: false }]
      : sql.includes("ops_top_performer_awards") ? [{ amoeba_id: "a", amount_ngn: 2000 }]
      : sql.includes("operator_class = 'driver'") ? drivers : riders
  };
  const earnings = {
    sharedInputs: async () => ({}),
    monthStanding: async () => ({ basic_ngn: 80000, projected_pay_ngn: 100000 }),
    dailyPay: async () => new Map([["rider", { cash_bonus_ngn: 3000, driver_pay_ngn: 0 }], ["driver", { cash_bonus_ngn: 0, driver_pay_ngn: 5000 }]])
  };
  return new CostFiguresService(db as any, { lagosDate: () => "2026-12-26" } as any, earnings as any, { daysWithoutRate: async () => daysWithoutRate } as any);
}

test("November carries rider pay, driver pay, bonuses and every day's overhead", async () => {
  const result = await service([policy("2026-10-31", { daily_overhead_ngn: 1000, admin_staff_daily_cost_ngn: 500 })]).forPeriod("2026-11-01", "2026-11-30");
  assert.equal(result.by_amoeba.get("a")!.rider_pay_ngn, 100000);
  assert.equal(result.by_amoeba.get("a")!.daily_bonuses_ngn, 5000);
  assert.equal(result.by_amoeba.get("b")!.driver_pay_ngn, 5000);
  assert.equal(result.overhead_ngn, 30000);
  assert.equal(result.admin_staff_ngn, 15000);
  assert.deepEqual(result.missing, []);
});

test("one day carries driver pay and daily costs, but not monthly rider pay", async () => {
  const result = await service([policy("2026-10-31", { daily_overhead_ngn: 1000 })]).forPeriod("2026-11-20", "2026-11-20");
  assert.equal(result.by_amoeba.get("a")!.rider_pay_ngn, 0);
  assert.equal(Math.round(result.by_amoeba.get("a")!.accrued_monthly_pay_ngn), 3333);
  assert.equal(result.by_amoeba.get("b")!.driver_pay_ngn, 5000);
  assert.equal(result.overhead_ngn, 1000);
  assert.deepEqual(result.monthly_pay.left_out_months, ["2026-11"]);
});

test("gaps are found from the first day of work, and one back-dated entry closes them", async () => {
  const before = await service([]).status();
  assert.deepEqual(before.missing.map((item) => item.key), ["daily_overhead_ngn", "admin_staff_daily_cost_ngn"]);
  assert.equal(before.suggested_from, "2026-10-31");
  assert.deepEqual(before.months_without, { fuel: ["2026-10", "2026-12"], running_costs: ["2026-10", "2026-11"] });
  const after = await service([policy("2026-10-31", { daily_overhead_ngn: 1000, admin_staff_daily_cost_ngn: 500 })]).status();
  assert.deepEqual(after.missing, []);
  assert.equal(after.suggested_from, "2026-12-26");
});

test("packages delivered on days with no rate are flagged, without moving the date for the daily figures", async () => {
  const entered = [policy("2026-10-31", { daily_overhead_ngn: 1000, admin_staff_daily_cost_ngn: 500 })];
  const result = await service(entered, ["2026-11-13", "2026-11-14"]).status();
  assert.deepEqual(result.missing.map((item) => [item.key, item.first_missing_date, item.missing_days]), [["package_rate", "2026-11-13", 2]]);
  assert.equal(result.suggested_from, "2026-12-26");
});
