import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { OnboardingService } from "../../apps/ops-api/src/onboarding.service.js";

// Records the week a rider's training is anchored to when their first vehicle arrives.
async function cohortStart(firstActive: string | null, today: string) {
  let start: string | null = null;
  const db: any = {
    one: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM ops_operators")) {
        return { operator_status: "active", vehicle_id: "v1", operator_class: "rider", amoeba_id: "a1", onboarding_cohort_id: null, first_active: firstActive };
      }
      if (sql.includes("FROM ops_onboarding_cohorts")) { start = String(params[0]); return { cohort_id: "c1" }; }
      return { cohort_anchor_dow: 3 };
    },
    many: async () => [],
    exec: async () => undefined
  };
  await new OnboardingService(db).ensureCohortForOperator("o1", today);
  return start;
}

test("a late vehicle does not restart training for a rider who is already live", async () => {
  assert.equal(await cohortStart("2026-10-24", "2026-12-22"), "2026-10-21");
});

test("a new rider starts training in the week they go live", async () => {
  assert.equal(await cohortStart("2026-12-22", "2026-12-22"), "2026-12-23");
  assert.equal(await cohortStart(null, "2026-12-22"), "2026-12-23");
});
