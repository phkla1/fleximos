import assert from "node:assert/strict";
import { test } from "node:test";
import { accidentPoints, effectiveFault, scoreAccidentMonth } from "../../apps/ops-api/src/accidents.service.js";

const cfg = {
  points_minor: 1, points_moderate: 2, points_major: 4,
  warn_points: 2, forfeit_points: 4, major_forfeits_outright: false
};
const atFault = (severity: string) => ({ severity, fault: "at_fault", final_fault: null });

test("a manager's overrule wins over the supervisor's decision", () => {
  assert.equal(effectiveFault({ fault: "at_fault", final_fault: "not_at_fault" }), "not_at_fault");
  assert.equal(effectiveFault({ fault: "at_fault", final_fault: null }), "at_fault");
  assert.equal(effectiveFault({ fault: null, final_fault: null }), null);
});

test("only an at-fault result scores points", () => {
  for (const fault of [null, "not_at_fault", "undetermined"]) {
    assert.equal(accidentPoints({ severity: "major", fault, final_fault: null }, cfg), 0);
  }
  assert.equal(accidentPoints(atFault("minor"), cfg), 1);
  assert.equal(accidentPoints(atFault("moderate"), cfg), 2);
  assert.equal(accidentPoints(atFault("major"), cfg), 4);
  // Overruled INTO at-fault scores as well.
  assert.equal(accidentPoints({ severity: "major", fault: "not_at_fault", final_fault: "at_fault" }, cfg), 4);
});

test("states move on_track -> at_risk -> forfeited while the month is open", () => {
  const state = (...severities: string[]) => scoreAccidentMonth(severities.map(atFault), cfg, false).state;
  assert.equal(state(), "on_track");
  assert.equal(state("minor"), "on_track");
  assert.equal(state("minor", "minor"), "at_risk");
  assert.equal(state("moderate", "minor"), "at_risk");
  assert.equal(state("moderate", "moderate"), "forfeited");
  assert.equal(state("minor", "minor", "minor", "minor"), "forfeited");
  assert.equal(state("major"), "forfeited");
});

test("the bonus is only earned once the month has closed", () => {
  assert.equal(scoreAccidentMonth([], cfg, true).state, "earned");
  assert.equal(scoreAccidentMonth([atFault("moderate")], cfg, true).state, "earned");
  assert.equal(scoreAccidentMonth([atFault("major")], cfg, true).state, "forfeited");
});

test("undecided accidents are counted but never dock the bonus", () => {
  const result = scoreAccidentMonth([{ severity: "major", fault: null, final_fault: null }], cfg, false);
  assert.equal(result.state, "on_track");
  assert.equal(result.points, 0);
  assert.equal(result.undecided_count, 1);
});

test("the outright rule forfeits on a major whatever its points", () => {
  const soft = { ...cfg, points_major: 3 };
  assert.equal(scoreAccidentMonth([atFault("major")], soft, false).state, "at_risk");
  assert.equal(scoreAccidentMonth([atFault("major")], { ...soft, major_forfeits_outright: true }, false).state, "forfeited");
});
