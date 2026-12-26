import assert from "node:assert/strict";
import { test } from "node:test";
import { EarningsService } from "../../apps/ops-api/src/earnings.service.js";

const config = {
  cash_bonus_threshold_ngn: 32000, cash_bonus_threshold_accommodated_ngn: 35000, cash_bonus_step_size_ngn: 5000, cash_bonus_base_ngn: 2000, cash_bonus_step_ngn: 1000,
  target_days_required: 23, worked_min_jobs: 1, worked_min_hours: 1, basic_monthly_ngn: 80000, kpi_portion_ngn: 20000,
  driver_attendance_pay_ngn: 35000, driver_attendance_days: 12, driver_revenue_share_pct: 21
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
  const deliveries = { operatorAllocatedByDay: async () => new Map(), deliveredDays: async () => new Map() };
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

// Delivery revenue assigned to one person, by day.
function payFor(operator_class: string, delivered: Record<string, number>, rides: any[] = [], daysDelivered = Object.keys(delivered).filter((date) => delivered[date] > 0)) {
  const db = { one: async () => config, many: async () => rides };
  const deliveries = { operatorAllocatedByDay: async () => new Map([["op", new Map(Object.entries(delivered))]]), deliveredDays: async () => new Map([["op", new Set(daysDelivered)]]) };
  const service = new EarningsService(db as any, {} as any, deliveries as any, {} as any, {} as any);
  return service.dailyPay([{ operator_id: "op", operator_class }], "2026-12-07", "2026-12-20").then((pay) => pay.get("op")!);
}

test("a driver on all 12 working days gets the full 35,000 plus 21% of assigned revenue", async () => {
  // Monday 7 to Sunday 20 December 2026, without the two Sundays.
  const days = Array.from({ length: 14 }, (_, i) => `2026-12-${String(7 + i).padStart(2, "0")}`);
  const workingDays = days.filter((date) => !["2026-12-13", "2026-12-20"].includes(date));
  const all = await payFor("driver", Object.fromEntries(workingDays.map((date) => [date, 10000])));
  assert.equal(all.driver_pay_ngn, 35000 + 120000 * 0.21);
  assert.equal(all.cash_bonus_ngn, 0);
  // Sundays add the revenue share, never more than 35,000 for attendance.
  const withSundays = await payFor("driver", Object.fromEntries(days.map((date) => [date, 10000])));
  assert.equal(withSundays.driver_pay_ngn, 35000 + 140000 * 0.21);
});

test("a driver is paid a day's attendance for each day worked, and nothing for a day with no work", async () => {
  assert.equal((await payFor("driver", { "2026-12-07": 10000 })).driver_pay_ngn, 5016.67);
  assert.equal((await payFor("driver", { "2026-12-07": 0 })).driver_pay_ngn, 0);
  // Packages delivered before a rate was set: the day still counts, the 21% waits for the rate.
  assert.equal((await payFor("driver", { "2026-12-07": 0 }, [], ["2026-12-07"])).driver_pay_ngn, 2916.67);
  // A ride-only day earns attendance; the 21% is on delivery revenue only.
  const ride = { operator_id: "op", record_date: "2026-12-08", net_ngn: 50000, trips: 6, hours: 7 };
  assert.equal((await payFor("driver", {}, [ride])).driver_pay_ngn, 2916.67);
});

test("a rider on the same day gets the cash bonus and no driver pay", async () => {
  assert.deepEqual(await payFor("rider", { "2026-12-07": 37000 }), { cash_bonus_ngn: 3000, driver_pay_ngn: 0 });
});
