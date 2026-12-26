import assert from "node:assert/strict";
import { test } from "node:test";
import { EarningsService } from "../../apps/ops-api/src/earnings.service.js";

const config = {
  cash_bonus_threshold_ngn: 32000, cash_bonus_threshold_accommodated_ngn: 35000, cash_bonus_step_size_ngn: 5000, cash_bonus_base_ngn: 2000, cash_bonus_step_ngn: 1000,
  target_days_required: 23, worked_min_jobs: 1, worked_min_hours: 1, basic_monthly_ngn: 80000, kpi_portion_ngn: 20000
};
const learningDays: Record<string, number> = { "2026-12-02": 0, "2026-12-03": 0.1, "2026-12-04": 0.4 };

// A rider on a ₦25,000 target who earns the given net on each day.
function standing(days: Record<string, number>, person: Record<string, unknown> = {}, steps = learningDays) {
  const db = {
    one: async (sql: string) => sql.includes("ops_earnings_config") ? config : { target: 25000 },
    many: async (sql: string) => sql.includes("ops_platform_daily_records")
      ? Object.entries(days).map(([record_date, ride_ngn]) => ({ record_date, ride_ngn, trips: 5, hours: 8 })) : []
  };
  const ops = { lagosDate: () => "2026-12-24" };
  const deliveries = { operatorAllocatedByDay: async () => new Map() };
  const accidents = { monthStanding: async () => ({ state: "on_track" }) };
  const onboarding = {
    rampResolver: async () => ({ multiplierFor: (_id: string, date: string) => ({ started: date >= "2026-12-02", multiplier: steps[date] ?? 1, info: null }) })
  };
  const service = new EarningsService(db as any, ops as any, deliveries as any, accidents as any, onboarding as any);
  return service.monthStanding({ operator_id: "op", person_id: "p", amoeba_id: "a", ...person }, "2026-12");
}

test("a learning day counts when it meets that day's reduced target", async () => {
  // 10% of 25,000 = 2,500 and 40% = 10,000: the first is met, the second is not.
  assert.equal((await standing({ "2026-12-03": 2500, "2026-12-04": 9999 })).target_days, 1);
  assert.equal((await standing({ "2026-12-03": 2500, "2026-12-04": 10000 })).target_days, 2);
});

test("after learning, the full target applies", async () => {
  assert.equal((await standing({ "2026-12-10": 24999 })).target_days, 0);
  assert.equal((await standing({ "2026-12-10": 25000 })).target_days, 1);
});

test("induction day (target 0) and days before the start date earn no free target day", async () => {
  assert.equal((await standing({ "2026-12-01": 5000, "2026-12-02": 5000 })).target_days, 0);
});

test("the cash bonus starts at 32,000, learning or not", async () => {
  for (const day of ["2026-12-04", "2026-12-10"]) {
    assert.equal((await standing({ [day]: 31999 })).cash_taken_ngn, 0);
    assert.equal((await standing({ [day]: 32000 })).cash_taken_ngn, 2000);
    assert.equal((await standing({ [day]: 37000 })).cash_taken_ngn, 3000);
  }
});

test("the cash bonus starts at 35,000 when accommodated", async () => {
  assert.equal((await standing({ "2026-12-04": 34999 }, { accommodated: true })).cash_taken_ngn, 0);
  assert.equal((await standing({ "2026-12-04": 35000 }, { accommodated: true })).cash_taken_ngn, 2000);
});

test("a personal target does not move the cash bonus", async () => {
  const rider = await standing({ "2026-12-10": 32000 }, { operator_class: "rider", daily_revenue_target_ngn: 40000 });
  assert.equal(rider.daily_target_ngn, 40000);
  assert.equal(rider.cash_bonus_threshold_ngn, 32000);
  assert.equal(rider.cash_taken_ngn, 2000);
});

test("a driver is not on the riders' plan: activity, but no pay or bonus figures", async () => {
  const driver = await standing({ "2026-12-10": 90000 }, { operator_class: "driver", daily_revenue_target_ngn: 60000 });
  assert.equal(driver.target_days, 1);
  assert.equal(driver.pay_plan, null);
  for (const field of ["cash_taken_ngn", "cash_bonus_threshold_ngn", "basic_ngn", "projected_pay_ngn"] as const) assert.equal(driver[field], null, field);
  assert.deepEqual(driver.kpis, []);
});
