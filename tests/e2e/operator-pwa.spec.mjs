import { expect, test } from "@playwright/test";
import { foundationApi, opsApi } from "../support/e2e-servers.mjs";

const url = `/apps/operator-pwa/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`;

async function signIn(page) {
  await page.goto(url);
  if (await page.locator("#loginView").isVisible()) {
    await page.locator('input[name="phone_or_email"]').fill("0705 059 9554");
    await page.locator('input[name="pin"]').fill("000000");
    await page.locator("#loginForm button[type=submit]").click();
  }
  await expect(page.locator("#appView")).toBeVisible();
  await expect(page.locator("#connectionStatus")).toHaveText("Connected");
}

test.describe("Operator PWA cockpit", () => {
  test("signs in and shows the personal earnings gauge", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("#operatorName")).not.toHaveText("Driver");
    await expect(page.locator("#earningsGauge")).toBeVisible();
    await expect(page.locator("#revenueTotal")).not.toHaveText("₦0");
    await expect(page.locator(".gauge-source")).toContainText("total earnings so far today");
    await expect(page.locator(".stat-chips span")).toHaveCount(4);
    await expect(page.locator("#assignment .card-row").first()).toBeVisible();
    await expect(page.locator("#timeline li").first()).toBeVisible();
  });

  test("shows place names, not ids, and keeps the menu on one row", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("#assignment")).not.toContainText(/site_|amoeba_/);
    const tops = await page.locator(".dock a").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
  });

  test("files a daily check-in from the Today tab", async ({ page }) => {
    await signIn(page);
    const card = page.locator("#checkinCard");
    await expect(card).toBeVisible();
    // Fresh or already-handled today: either the check-in button or a status.
    const button = card.getByRole("button", { name: /check in|re-send location/i });
    if (await button.count()) {
      await button.first().click();
      // Geolocation is unavailable in headless, so it files without GPS and
      // lands pending supervisor confirmation (or already approved earlier).
      await expect(card).toContainText(/Waiting for supervisor|Checked in/i, { timeout: 10000 });
    } else {
      await expect(card).toContainText(/Checked in|rejected/i);
    }
  });

  test("dock tabs switch between cockpit sections", async ({ page }) => {
    await signIn(page);
    await page.locator("[data-tab-link='rank']").click();
    await expect(page.locator("#rankGauge")).toBeVisible();
    await expect(page.locator("#leaderboard .leader-row").first()).toBeVisible();
    await expect(page.locator("#myRank")).not.toHaveText("—");

    await page.locator("[data-tab-link='alerts']").click();
    await expect(page.locator("#alertList")).toBeVisible();

    await page.locator("[data-tab-link='report']").click();
    await expect(page.locator("#supportButton")).toBeVisible();
    await expect(page.locator('[data-photo-input="maintenance"]')).toHaveAttribute("capture", "environment");
  });

  test("shows the Flexi Points progress tab", async ({ page }) => {
    await signIn(page);
    await page.locator("[data-tab-link='points']").click();
    await expect(page.locator("#pointsGauge")).toBeVisible();
    // Balance is a number (0 or more), not a dash.
    await expect(page.locator("#pointsBalance")).not.toHaveText("—");
    // Today's card and the three milestones render.
    await expect(page.locator("#pointsToday")).toBeVisible();
    await expect(page.locator("#pointsMilestones .points-milestone")).toHaveCount(3);
    // The anti-ownership guardrail is shown and never uses the word "ownership".
    await expect(page.locator("#pointsBikeNote")).toContainText(/owns the bike/i);
    await expect(page.locator("#points")).not.toContainText(/ownership/i);
  });

  test("reports a maintenance issue to the supervisor", async ({ page }) => {
    await signIn(page);
    await page.locator("[data-tab-link='report']").click();
    await page.locator('#maintenanceForm select[name="category"]').selectOption("brakes");
    await page.locator('#maintenanceForm input[name="description"]').fill("Brakes feel soft on the left side.");
    await page.locator("#maintenanceForm button[type=submit]").click();
    await expect(page.locator("#appNotice")).toContainText("Maintenance issue sent");
  });

  test("keeps the SOS button visible on every tab", async ({ page }) => {
    await signIn(page);
    for (const tab of ["today", "alerts", "rank", "report"]) {
      await page.locator(`[data-tab-link='${tab}']`).click();
      await expect(page.locator("#sosFab")).toBeVisible();
    }
    await page.locator("[data-tab-link='today']").click();
    await page.locator("#sosFab").click();
    // SOS is a distress signal only: no report types, no form.
    await expect(page.locator("#sosDialog")).toBeVisible();
    await expect(page.locator("#supportDialog")).toBeHidden();
    await page.locator("#sosDialog [data-close-dialog]").click();
  });

  test("never claims an SOS reached a phone when it did not", async ({ page }) => {
    await signIn(page);
    await page.locator("#sosFab").click();
    await page.locator("#sosSend").click();
    await expect(page.locator("#sosMessage")).toContainText("did not ring", { timeout: 15000 });
  });

  test("reports an accident and shows it waiting for the supervisor", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("#earningsCard")).toContainText("Accident-free bonus");
    await page.locator("[data-tab-link='report']").click();
    await page.locator("#accidentButton").click();
    const form = page.locator("#accidentForm");
    await form.locator('[name="location_desc"]').fill("Ojota junction");
    await form.locator('[name="severity"]').selectOption("moderate");
    await form.locator('[name="description"]').fill("A car reversed into the bike.");
    await form.getByRole("button", { name: "Send report" }).click();
    await expect(page.locator("#appNotice")).toContainText("Accident report sent");
    await expect(page.locator("#accidentReports")).toContainText("Waiting for your supervisor");
  });

  test("sends a problem report", async ({ page }) => {
    await signIn(page);
    await page.locator("[data-tab-link='report']").click();
    await page.locator("#supportButton").click();
    await expect(page.locator("#supportDialog")).toBeVisible();
    await page.locator("#incidentNote").fill("Bike will not start.");
    await page.locator('#supportDialog button[value="breakdown"]').click();
    await expect(page.locator("#appNotice")).toContainText("supervisor has been notified");
    // Fuel and battery used to post values the API rejects.
    for (const value of ["fuel_funds", "low_battery"]) {
      await page.locator("#supportButton").click();
      await page.locator(`#supportDialog button[value="${value}"]`).click();
      await expect(page.locator("#appNotice")).toContainText("supervisor has been notified");
    }
  });

  test("shows the deliveries-today card for an assigned courier", async ({ page }) => {
    await page.goto(url);
    if (await page.locator("#loginView").isVisible()) {
      await page.locator('input[name="phone_or_email"]').fill("0707 377 2773");
      await page.locator('input[name="pin"]').fill("000000");
      await page.locator("#loginForm button[type=submit]").click();
    }
    await expect(page.locator("#appView")).toBeVisible();
    await expect(page.locator("#connectionStatus")).toHaveText("Connected");
    await expect(page.locator("#deliveryCard")).toContainText("Konga");
    await expect(page.locator("#deliveryCard")).toContainText("delivered");
    await expect(page.locator("#deliveryCard")).toContainText("earned");

    // MY DISPATCH: courier lands on the dispatch tab with progress and
    // (counts-only batch) self-report steppers or (stop batch) stop rows.
    await expect(page.locator("[data-tab-link='dispatch']")).toBeVisible();
    await page.locator("[data-tab-link='dispatch']").click();
    await expect(page.locator("#dispatchSummary")).toContainText("delivered");
    await expect(page.locator("#dispatchList .card-row").first()).toBeVisible();
  });

  test("has no horizontal overflow on mobile", async ({ page }) => {
    await signIn(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
  });
});

test.describe("driver pay", () => {
  // The app's service worker would answer before the stub does.
  test.use({ serviceWorkers: "block" });

  test("a driver sees no rider pay or bonus figures", async ({ page }) => {
    await page.route("**/ops/v1/earnings/me*", (route) => route.fulfill({ json: { pay_plan: null, kpis: [], projected_pay_ngn: null, cash_taken_ngn: null } }));
    await signIn(page);
    await expect(page.locator("#earningsCard")).toContainText("Your pay and bonuses are not shown in the app yet");
    await expect(page.locator("#earningsCard")).not.toContainText("₦");
  });
});
