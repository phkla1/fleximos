import assert from "node:assert/strict";
import { test } from "node:test";
import { OpsService } from "../../apps/ops-api/src/ops.service.js";

const closeoutDay = OpsService.prototype.closeoutDay;

test("in the evening, the day to close is today", () => {
  assert.equal(closeoutDay("2026-12-24", 18, 18, 4), "2026-12-24");
  assert.equal(closeoutDay("2026-12-24", 23, 18, 4), "2026-12-24");
});

test("after midnight, until the window shuts, it is the day that just ended", () => {
  assert.equal(closeoutDay("2026-12-25", 0, 18, 4), "2026-12-24");
  assert.equal(closeoutDay("2027-01-01", 3, 18, 4), "2026-12-31");
  assert.equal(closeoutDay("2026-12-25", 4, 18, 4), "2026-12-25");
});

test("a window that does not cross midnight always closes today", () => {
  assert.equal(closeoutDay("2026-12-24", 1, 0, 23), "2026-12-24");
});
