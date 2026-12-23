import { expect, test } from "@playwright/test";
import { foundationApi, opsApi } from "../support/e2e-servers.mjs";

const url = `/apps/ops-admin-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`;
const opsBase = opsApi;
const token = "flexi-dev-service-token";

// A file-fed ride platform exists, and must NOT be offered for a date-range backfill.
test.beforeAll(async ({ request }) => {
  const list = await (await request.get(`${opsBase}/ops/v1/platform-accounts`, { headers: { Authorization: `Bearer ${token}` } })).json();
  if ((list.data || []).some((a) => a.platform === "indrive" && a.integration_mode === "file" && a.is_active !== false)) return;
  const created = await request.post(`${opsBase}/ops/v1/platform-accounts`, {
    headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": `e2e-indrive-${Date.now()}` },
    data: { platform: "indrive", display_name: "inDrive Couriers", vehicle_type: "motorbike", account_subtype: "ride_hailing", integration_mode: "file" }
  });
  expect(created.ok(), await created.text()).toBe(true);
});

// File-based history (inDrive) is no longer loaded from this screen; its weekly
// split and format guard are covered by tests/api/ops-backfill.test.mjs.
test.describe("ops-admin revenue backfill", () => {
  test("offers only API platforms and keeps commit locked until a preview succeeds", async ({ page }) => {
    await page.goto(`${url}#data-health`);
    await expect(page.locator("#notice")).toContainText("Connected to Fleximotion Ops.");
    await page.locator("#backfillPanel > summary").click();
    await expect(page.locator("#backfillSource option", { hasText: "Bolt" })).toHaveCount(1);
    await expect(page.locator('#backfillSource option[data-mode="file"]')).toHaveCount(0);

    await page.locator("#backfillSource").selectOption({ label: await page.locator("#backfillSource option", { hasText: "Bolt" }).textContent() });
    await expect(page.locator("#backfillApiInputs")).toBeVisible();
    const commit = page.locator('#backfillPanel [data-backfill="commit"]');
    await expect(commit).toBeDisabled();

    // Bolt has no credentials in tests: the failure is explained, nothing unlocks.
    await page.locator("#backfillFrom").fill("2026-11-01");
    await page.locator("#backfillTo").fill("2026-11-02");
    await page.locator('#backfillPanel [data-backfill="preview"]').click();
    await expect(page.locator("#backfillReport tr.err").first()).toContainText(/credential|configur/i);
    await expect(commit).toBeDisabled();
  });
});
