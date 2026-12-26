import assert from "node:assert/strict";
import { test } from "node:test";
import { OpsService } from "../../apps/ops-api/src/ops.service.js";

// operatorRangeTarget only touches this.expectedPct (which keys off this.lagosDate).
// Build a minimal `this` so we can exercise the pure per-day summation in isolation,
// without constructing the full service. "today" is set far after the test dates, so
// every test day is a past day → 100% intraday.
function harness(today = "2026-12-31") {
  return {
    lagosDate: () => today,
    expectedPct: OpsService.prototype.expectedPct,
    operatorRangeTarget: OpsService.prototype.operatorRangeTarget
  } as any;
}
const steady = () => ({ started: true, multiplier: 1, info: null });
const notLive = () => ({ started: false, multiplier: 0, info: null });

test("steady operator: full target × active days, all past = 100%", () => {
  const h = harness();
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const r = h.operatorRangeTarget(25000, dates, steady, null, true);
  assert.equal(r.fullTarget, 75000);
  assert.equal(r.expected, 75000);
  assert.equal(r.activeDays, 3);
  assert.equal(r.lastDaily, 25000);
});

test("ramping operator: per-day multipliers sum, not an end-of-range approximation", () => {
  const h = harness();
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  // day 1 & 2 at 0.25 (₦6,250), day 3 at 0.5 (₦12,500)
  const mult: Record<string, number> = { "2026-12-01": 0.25, "2026-12-02": 0.25, "2026-12-03": 0.5 };
  const r = h.operatorRangeTarget(25000, dates, (d: string) => ({ started: true, multiplier: mult[d], info: { day_n: 1 } }), null, true);
  assert.equal(r.fullTarget, 6250 + 6250 + 12500); // 25,000
  assert.equal(r.lastDaily, 12500);
  assert.equal(r.activeDays, 3);
});

test("days before the operator went live contribute nothing", () => {
  const h = harness();
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const r = h.operatorRangeTarget(25000, dates, (d: string) => (d === "2026-12-01" ? notLive() : steady()), null, true);
  assert.equal(r.activeDays, 2);
  assert.equal(r.fullTarget, 50000);
});

test("off the revenue path (unmapped) → zero target, no false bar", () => {
  const h = harness();
  const dates = ["2026-12-01", "2026-12-02"];
  const r = h.operatorRangeTarget(25000, dates, steady, null, false);
  assert.equal(r.fullTarget, 0);
  assert.equal(r.expected, 0);
  assert.equal(r.activeDays, 0);
  assert.equal(r.expectedPct, 100); // guard: no divide-by-zero
});

test("intraday: a past day is full, today is a partial share of the bar", (t) => {
  // 15:00 Lagos: without a fixed clock this fails every day after the last checkpoint.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T14:00:00Z") });
  const today = "2026-12-03";
  const h = harness(today);
  const dates = ["2026-12-02", today];
  const checkpoints = [{ time: "12:00", expected_pct: 40 }, { time: "21:00", expected_pct: 100 }];
  const r = h.operatorRangeTarget(10000, dates, steady, checkpoints, true);
  assert.equal(r.fullTarget, 20000);          // the stable bar is both full days
  assert.ok(r.expected >= 10000 && r.expected < 20000, `expected ${r.expected} (past day full + partial today)`);
  assert.ok(r.expectedPct < 100);             // pace-so-far is below the full bar
});
