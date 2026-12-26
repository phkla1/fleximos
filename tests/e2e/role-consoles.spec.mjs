import { expect, test } from "@playwright/test";
import { foundationApi, opsApi, paymentsApi } from "../support/e2e-servers.mjs";

test.describe("role consoles", () => {
  test("manager console presents scoped multi-team oversight", async ({ page }) => {
    await page.goto(`/apps/manager-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`);

    await expect(page).toHaveTitle("Fleximotion Manager Console");
    await expect(page.getByRole("heading", { name: "Operations across your amoebas" })).toBeVisible();
    await expect(page.locator("#notice")).toContainText("Manager view is limited");
    await expect(page.locator("#activeCount")).not.toHaveText("0");
    await expect(page.locator("#teamPortfolio .summary-card")).not.toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Escalations" })).toBeVisible();
    await expect(page.locator("#escalationSummary article")).toHaveCount(8);

    // Fleet map: fixture tracker reports one vehicle; the honesty list
    // names those without a feed.
    await expect(page.getByRole("heading", { name: "Fleet map" })).toBeVisible();
    await expect(page.locator("#fleetMapStatus")).toContainText(/active vehicles reporting|No tracker connector/);
    await page.getByText("Vehicles without a position feed", { exact: false }).click();
    await expect(page.locator("#fleetNoFeed")).toBeVisible();

    // Integration status monitor: lists every external dependency.
    await expect(page.getByRole("heading", { name: "Integration status" })).toBeVisible();
    await expect(page.locator("#integrationList .integration-row").first()).toBeVisible();
    await expect(page.locator("#integrationList")).toContainText(/Payments|Identity|Tracker|Bolt/);

    // KPI tiles are links into their sections.
    await expect(page.locator(".metrics > a")).toHaveCount(6);

    // Managers can generate a daily report snapshot for the To date.
    await page.locator("#reportForm").getByRole("button", { name: "Generate report" }).click();
    await expect(page.locator("#notice")).toContainText("Daily report generated");
    await expect(page.locator("#reportList .data-row").first()).toBeVisible();

    // Attendance register across the range.
    await expect(page.getByRole("heading", { name: "Attendance" })).toBeVisible();
    await expect(page.locator("#attendanceRows tr").first()).toBeVisible();
    await expect(page.locator("#attendanceRows .att-strip").first()).toBeVisible();
  });

  test("manager console computes P&L, records expenses and ranks the leaderboard", async ({ page }) => {
    await page.goto(`/apps/manager-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`);
    await expect(page.locator("#notice")).toContainText("Manager view is limited");

    await expect(page.getByRole("heading", { name: "Profit & loss" })).toBeVisible();
    await expect(page.locator("#pnlTotals article")).toHaveCount(15);
    await expect(page.locator("#pnlTotals")).toContainText("Incidents");
    await expect(page.locator("#pnlTotals")).toContainText("Fuel overspends");
    await expect(page.locator("#pnlList .summary-card")).not.toHaveCount(0);
    // Fuel-overspend oversight: the tile and rollup always render (empty-state is
    // fine when the demo period has no flags); both read from the alerts feed.
    await expect(page.getByRole("heading", { name: "Fuel overspends" })).toBeVisible();
    await expect(page.locator("#fuelOverspendList")).not.toBeEmpty();

    const expenseForm = page.locator("#expenseForm");
    await expenseForm.locator('input[name="amount_ngn"]').fill("1500");
    await expenseForm.locator('select[name="category"]').selectOption("fuel");
    await expenseForm.locator('input[name="description"]').fill("Playwright fuel top-up");
    await expenseForm.getByRole("button", { name: "Save expense" }).click();
    await expect(page.locator("#notice")).toContainText("Expense saved");
    await expect(page.locator("#expenseList")).toContainText("Playwright fuel top-up");

    await expect(page.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
    await expect(page.locator("#leaderboardList .data-row")).not.toHaveCount(0);

    // Data-quality consolidation: the manager always sees how much of the board
    // is on complete data. (The specific "unconfirmed on-demand" bucket content
    // is covered by the API test and the supervisor confirm-flow e2e, which
    // mutates shared demo state, so it isn't asserted here.)
    await expect(page.locator("#dataQualityPanel .dq-head")).toContainText("% complete");

    await page.locator("#leaderboardSort").getByRole("button", { name: "Trips" }).click();
    await expect(page.locator("#leaderboardSort").getByRole("button", { name: "Trips" })).toHaveClass(/active/);

    const pnlDownload = page.waitForEvent("download");
    await page.locator("#exportPnlCsv").click();
    expect((await pnlDownload).suggestedFilename()).toContain("fleximotion-pnl");
    const leaderboardDownload = page.waitForEvent("download");
    await page.locator("#exportLeaderboardCsv").click();
    expect((await leaderboardDownload).suggestedFilename()).toContain("fleximotion-leaderboard");
  });

  test("manager overrules a supervisor's fault decision", async ({ page, request }) => {
    const headers = { Authorization: "Bearer flexi-dev-service-token", "Content-Type": "application/json", "X-Actor-Person-Id": "person_founder_wole" };
    const ops = `${opsApi}/ops/v1`;
    const roster = (await (await request.get(`${ops}/operators`, { headers })).json()).data;
    const rider = roster.find((item) => item.operator_status === "active" && item.amoeba_id === "amoeba_mainland");
    const what = `Skidded at the junction ${Date.now()}`;
    const filed = await (await request.post(`${ops}/accidents`, {
      headers: { ...headers, "Idempotency-Key": `e2e-overrule-${Date.now()}` },
      data: { operator_id: rider.operator_id, occurred_at: new Date().toISOString(), severity: "moderate", injuries: "none", location_desc: "Ojota", description: what }
    })).json();
    const decided = await request.post(`${ops}/accidents/${filed.accident_id}/fault`, {
      headers: { ...headers, "Idempotency-Key": `e2e-overrule-fault-${Date.now()}` },
      data: { fault: "at_fault", severity: "moderate", fault_reason: "Riding too fast." }
    });
    expect(decided.ok()).toBe(true);

    await page.goto(`/apps/manager-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`);
    await expect(page.locator("#notice")).toContainText("Manager view is limited");
    const row = page.locator("#accidentList .data-row", { hasText: what });
    await expect(row).toContainText("Supervisor: at fault");
    await row.getByRole("button", { name: "Overrule" }).click();
    const form = page.locator("#overruleForm");
    await expect(page.locator("#overruleContext")).toContainText("supervisor: at fault");
    await form.locator('[name="final_fault"]').selectOption("not_at_fault");
    await form.locator('[name="override_reason"]').fill("Oil on the road.");
    await form.getByRole("button", { name: "Overrule" }).click();
    await expect(page.locator("#overruleDialog")).toBeHidden();
    await expect(row).toContainText("Manager: not at fault");
    await expect(row).toContainText("Oil on the road.");
  });

  test("finance console separates available operational context from pending ledger data", async ({ page }) => {
    await page.goto(`/apps/finance-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`);

    await expect(page).toHaveTitle("Fleximotion Finance Console");
    await expect(page.getByRole("heading", { name: "Collections and reconciliation status" })).toBeVisible();
    await expect(page.locator("#providerMode")).toContainText("simulated");
    await expect(page.locator("#accessMode")).toContainText("System admin");
    await expect(page.locator("#reservedAccountMetric")).not.toContainText("Not connected");
    await expect(page.locator("#reservedAccountMetric")).not.toContainText("Checking");
    await expect(page.locator("#notice")).toContainText("Payments Integration is connected");
    await expect(page.locator("#operatorAccountList .summary-card")).not.toHaveCount(0);
    await expect(page.locator("#periodCloseBanner")).toContainText("Open for Finance review");
    await expect(page.getByRole("heading", { name: "Recent period closes" })).toBeVisible();
    await expect(page.locator("#periodCloseList")).toBeVisible();
    const cashDownload = page.waitForEvent("download");
    await page.locator("#exportCashCsv").click();
    expect((await cashDownload).suggestedFilename()).toContain("cash-closeout");
    const accountDownload = page.waitForEvent("download");
    await page.locator("#exportAccountsCsv").click();
    expect((await accountDownload).suggestedFilename()).toContain("reserved-accounts");
    await expect(page.locator("#adjustmentForm")).toBeAttached();
    await page.locator("#operatorAccountList").getByRole("button", { name: "View operators" }).first().click();
    await expect(page.locator("#operatorDialogList .data-row")).not.toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Monnify service readiness" })).toBeVisible();
  });

  test("a finance banner stays up until every cost figure is entered", async ({ page }) => {
    // Both browser projects share one database, so the figures are stubbed.
    const labels = { daily_overhead_ngn: "Daily overhead", admin_staff_daily_cost_ngn: "Admin staff daily cost" };
    const entered = {};
    const expenses = [];
    const saved = [];
    let fail = false;
    let rateMissing = false;
    const down = (route) => route.fulfill({ status: 500, json: { message: "down" } });
    await page.route("**/ops/v1/cost-figures", (route) => {
      if (fail) return down(route);
      const missing = Object.keys(labels).filter((key) => !entered[key])
        .map((key) => ({ key, label: labels[key], first_missing_date: "2026-10-31", missing_days: 57, total_days: 57 }));
      if (rateMissing) missing.push({ key: "package_rate", label: "Package rate", first_missing_date: "2026-11-12", missing_days: 9, total_days: 57 });
      const none = (fuel) => expenses.some((item) => (item.category === "fuel") === fuel) ? [] : ["2026-11", "2026-12"];
      return route.fulfill({ json: { since: "2026-10-31", missing, months_without: { fuel: none(true), running_costs: none(false) }, suggested_from: missing.length ? "2026-10-31" : "2026-12-26", current: entered } });
    });
    await page.route("**/ops/v1/economics-policies", (route) => {
      saved.push(route.request().postDataJSON());
      Object.assign(entered, saved.at(-1));
      return route.fulfill({ status: 201, json: {} });
    });
    await page.route(/\/ops\/v1\/expenses/, (route) => {
      if (fail) return down(route);
      if (route.request().method() !== "POST") return route.fulfill({ json: { data: expenses, next_cursor: null } });
      expenses.unshift(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: {} });
    });
    const banner = page.locator("#costBanner");
    const title = page.locator("#costBannerTitle");
    const enter = (name) => banner.getByRole("button", { name: `Enter ${name}` }).click();

    await page.goto(`/apps/finance-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`);
    await expect(title).toHaveText("Action needed: 4 costs not entered");
    await expect(banner).toContainText("Not entered for any day since 31 October 2026");
    await expect(banner.locator("li", { hasText: "Fuel" })).toContainText("None recorded for November 2026 and December 2026");

    // What is known can be saved on its own; a blank is not sent as zero.
    await enter("total daily overhead");
    const form = page.locator("#dailyCostForm");
    await expect(form.getByLabel("Total overhead per day")).toBeFocused();
    await expect(form.locator('[name="effective_from"]')).toHaveValue("2026-10-31");
    await form.getByLabel("Total overhead per day").fill("12000");
    await expect(page.locator("#dailyCostMonthly")).toHaveText("That is about ₦365,000 a month for overhead.");
    await form.getByRole("button", { name: "Save figures" }).click();
    await expect(title).toHaveText("Action needed: 3 costs not entered");
    await expect(page.locator("#notice")).toContainText("Profit is recalculated from 31 October 2026");
    expect(saved[0]).toEqual({ policy_name: "Daily costs", daily_overhead_ngn: 12000, effective_from: "2026-10-31" });

    await enter("total admin staff daily cost");
    await expect(form.getByLabel("Total admin staff cost per day")).toBeFocused();
    await form.getByLabel("Total admin staff cost per day").fill("1000");
    await form.getByRole("button", { name: "Save figures" }).click();
    await expect(title).toHaveText("Action needed: 2 costs not entered");

    // Packages with no rate also hold the banner up, and are fixed under Delivery pricing.
    rateMissing = true;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await enter("package rate");
    await expect(page.locator('#allocatedPriceForm [name="price_ngn"]')).toBeFocused();
    rateMissing = false;

    const expense = page.locator("#expenseForm");
    const record = async (item, category, amount) => {
      await enter(item);
      await expect(expense.locator('[name="category"]')).toHaveValue(category);
      await expense.locator('[name="amount_ngn"]').fill(amount);
      await expense.getByRole("button", { name: "Save expense" }).click();
    };
    await record("fuel", "fuel", "5000");
    await expect(title).toHaveText("Action needed: 1 cost not entered");
    await record("repairs and other running costs", "maintenance", "9000");
    await expect(banner).toBeHidden();
    await expect(page.locator("#costGapsContext")).toContainText("every month has fuel and running costs");
    expect(expenses[0]).toMatchObject({ category: "maintenance", amount_ngn: 9000, allocation: "central", amoeba_id: null });
    await expect(page.locator("#expenseList .data-row")).toHaveCount(2);

    // A failed read is reported as such, never as a missing figure.
    fail = true;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(title).toHaveText("Cost figures could not be checked");
  });

  test("manager P&L shows pay and overhead, and says when it is incomplete", async ({ page }) => {
    await page.goto(`/apps/manager-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}`);
    const totals = page.locator("#pnlTotals");
    await expect(totals).toContainText("Daily overhead");
    await page.route("**/ops/v1/pnl?*", async (route) => {
      const body = await (await route.fetch()).json();
      // One day does not carry a month of pay, and the page says so.
      body.monthly_pay = { included_months: [], left_out_months: ["2026-11"], unfinished_month: null };
      body.missing_costs = [{ key: "daily_overhead_ngn", label: "Daily overhead" }];
      body.totals.daily_overhead_ngn = 0;
      body.totals.driver_pay_ngn = 7117;
      await route.fulfill({ json: body });
    });
    await page.reload();
    await expect(page.locator("#pnlCompleteness")).toContainText("Not entered for some or all of this period: daily overhead");
    await expect(page.locator("#pnlCompleteness")).toContainText("Rider pay for November 2026 is not included");
    await expect(totals.locator("article", { hasText: "Rider pay" })).toContainText("Not included");
    await expect(totals.locator("article", { hasText: "Driver pay" })).toContainText("₦7,117");
    await expect(totals.locator("article", { hasText: "Daily overhead" })).toContainText("Not entered");
  });

  test("analytics charges daily costs for every day and gives no breakeven verdict without them", async ({ page }) => {
    let missing = [{ key: "daily_overhead_ngn", label: "Daily overhead" }, { key: "admin_staff_daily_cost_ngn", label: "Admin staff daily cost" }];
    await page.route("**/ops/v1/pnl?*", (route) => route.fulfill({ json: { missing_costs: missing, totals: { admin_staff_ngn: 1000, daily_overhead_ngn: missing.length ? 0 : 5000, accrued_monthly_pay_ngn: 3000, driver_pay_ngn: 1500, daily_bonuses_ngn: 500 } } }));
    const base = `/apps/analytics-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`;
    await page.goto(base);
    await expect(page.locator("#breakevenStatus")).toHaveText("Breakeven unknown");
    await expect(page.locator("#breakevenContext")).toContainText("daily overhead, admin staff daily cost");

    missing = [];
    await page.reload();
    await expect(page.locator("#breakevenStatus")).toHaveText(/Above|Below/);
    await expect(page.locator("#expectedLabourCost")).toHaveText("₦6,000");
    await expect(page.locator("#dailyOverheads")).toHaveText("₦5,000");

    await page.goto(`${base}&adminLabourCost=1000&dailyOverheads=50000`);
    await page.locator("[data-period-mode='week']").click();
    await expect(page.locator("#dailyOverheads")).toHaveText("₦350,000");
  });

  test("finance console imports the real Uber Payment Transactions CSV", async ({ page }) => {
    await page.goto(`/apps/finance-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`);
    await expect(page.locator("#notice")).toContainText("access is active", { timeout: 20000 });
    await page.getByText("Import / record Uber cash sources", { exact: false }).click();
    await page.locator("#paymentCsvInput").setInputFiles("tests/fixtures/uber-payment-transactions-sample.csv");
    await expect(page.locator("#paymentCsvStatus")).toContainText("✓ Imported", { timeout: 20000 });
    await expect(page.locator("#paymentCsvStatus")).toContainText("Unmatched");

    // The import auto-jumps the console to the imported day (2026-08-18,
    // outside the rolling seed window — keepRange holds it against the
    // data snap) and the review list shows the dual-source basis.
    await expect(page.locator("#revenueContext")).toContainText("for 2026-08-18", { timeout: 15000 });
    await expect(page.locator("#cashExceptionList")).toContainText("payment report", { timeout: 15000 });

    // Performance CSV (first source): the file picker stays locked until the
    // user declares the period the export covers.
    await expect(page.locator("#performanceCsvInput")).toBeDisabled();
    await expect(page.locator("#performanceCsvStatus")).toContainText("Enter the covered period");
    await page.locator("#perfPeriodStart").fill("2026-08-18");
    await page.locator("#perfPeriodEnd").fill("2026-08-18");
    await expect(page.locator("#performanceCsvInput")).toBeEnabled();
    await page.locator("#performanceCsvInput").setInputFiles("tests/fixtures/uber-performance-sample.csv");
    await expect(page.locator("#performanceCsvStatus")).toContainText("✓ Imported", { timeout: 20000 });
    await expect(page.locator("#performanceCsvStatus")).toContainText("covering 2026-08-18 to 2026-08-18");
    await expect(page.locator("#revenueContext")).toContainText("for 2026-08-18", { timeout: 15000 });
    await expect(page.locator("#cashExceptionList")).toContainText("(report import)", { timeout: 15000 });
  });

  test("finance console can run the sandbox Monnify test flow", async ({ page }) => {
    await page.goto(`/apps/finance-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`);

    await expect(page.locator("#providerMode")).toContainText("simulated");
    await page.locator("#runSandboxTest").click();
    await expect(page.locator("#notice")).toContainText("Sandbox deposit delivered");
    await expect(page.locator("#webhookEventCount")).not.toHaveText("0");
    await expect(page.locator("#reconciliationRunCount")).not.toHaveText("0");
  });

  test("analytics console presents Net Earnings control signals", async ({ page }) => {
    await page.goto(`/apps/analytics-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}&labourCostPerHour=2500&dailyOverheads=50000`);

    await expect(page).toHaveTitle("Fleximotion Analytics Console");
    await expect(page.getByRole("heading", { name: "Net Earnings control room" })).toBeVisible();
    await expect(page.locator("#notice")).toContainText("Analytics view uses Net Earnings");
    await expect(page.locator("[data-kpi-jump='trend']")).toBeVisible();
    await expect(page.locator("[data-kpi-jump='attention']")).toBeVisible();
    await expect(page.locator("#netEarningsTotal")).not.toHaveText("₦0");
    await expect(page.locator("#hourlyEfficiency")).not.toHaveText("₦0/h");
    await expect(page.locator("#hourlyEfficiencyThreshold")).toContainText("labour cost");
    await expect(page.locator("#dataQuality")).toContainText("Net Earnings");
    await page.getByRole("button", { name: "Open data quality impact" }).first().click();
    await expect(page.locator("#detailDialog")).toBeVisible();
    await expect(page.locator("#detailTitle")).toHaveText("Data quality impact");
    await page.keyboard.press("Escape");
    await expect(page.locator("#netEarningsWeek")).toContainText("same weekday");
    await expect(page.getByRole("heading", { name: "Net Earnings trend" })).toBeVisible();
    await expect(page.locator("#trendChart .bar-column")).not.toHaveCount(0);
    await page.locator("#trendChart .bar-column").last().click();
    await expect(page.locator("#detailDialog")).toBeVisible();
    await expect(page.locator("#detailBody")).toContainText("What changed?");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Breakeven and platform mix" })).toBeVisible();
    await expect(page.locator("#breakevenStatus")).not.toHaveText("Checking");
    await expect(page.locator("#platformMixChart .split-row")).not.toHaveCount(0);
    const analyticsDownload = page.waitForEvent("download");
    await page.locator("#exportAnalyticsCsv").click();
    expect((await analyticsDownload).suggestedFilename()).toContain("fleximotion-analytics");
    await expect(page.getByRole("heading", { name: "Performance bars" })).toBeVisible();
    await expect(page.locator("#amoebaComparisonChart .comparison-row")).not.toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Amoeba portfolio" })).toBeVisible();
    await expect(page.locator("#amoebaPortfolio .summary-card")).not.toHaveCount(0);
    await page.getByRole("button", { name: "HE", exact: true }).click();
    await expect(page.getByRole("button", { name: "HE", exact: true })).toHaveClass(/active/);
    await page.locator("#amoebaPortfolio .summary-card").first().click();
    await expect(page.locator("#detailDialog")).toBeVisible();
    await expect(page.locator("#detailTitle")).toContainText("details");
    await expect(page.locator("#detailBody")).toContainText("Decision cue");
    await expect(page.locator("#detailBody")).toContainText("Platform mix");
    await expect(page.locator("#detailBody")).toContainText("Vehicle mix");
    await page.locator("#detailBody .interactive-row").first().click();
    await expect(page.locator("#detailBody")).toContainText("Operator signal");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Operator leaderboard" })).toBeVisible();
    await expect(page.locator("#operatorLeaderboard .data-row")).not.toHaveCount(0);
    await page.getByRole("button", { name: "Acceptance" }).click();
    await expect(page.getByRole("button", { name: "Acceptance" })).toHaveClass(/active/);
    await page.locator("#operatorLeaderboard .data-row").first().click();
    await expect(page.locator("#detailDialog")).toBeVisible();
    await expect(page.locator("#detailBody")).toContainText("Operator signal");
    await page.keyboard.press("Escape");
    await page.locator("#leakageSummaryChart .horizontal-bar").first().click();
    await expect(page.locator("#detailDialog")).toBeVisible();
    await expect(page.locator("#detailTitle")).toContainText(/Cash shortfalls|No operators|Open alerts/);
    await page.keyboard.press("Escape");
  });

  test("analytics console switches day week and month review periods", async ({ page }) => {
    await page.goto(`/apps/analytics-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}&labourCostPerHour=2500&dailyOverheads=50000`);

    await expect(page.locator("#notice")).toContainText("Analytics view uses Net Earnings");
    await expect(page.locator("[data-period-mode='day']")).toHaveClass(/active/);
    await expect(page.locator("#paceContext")).toContainText("selected");

    await page.locator("[data-period-mode='week']").click();
    await expect(page.locator("[data-period-mode='week']")).toHaveClass(/active/);
    await expect(page.locator("#paceContext")).toContainText("7 days ending");
    await expect(page.locator("#netEarningsGrowth")).toContainText(/previous period|No previous period/);
    await expect(page.locator("#netEarningsWeek")).toContainText(/previous same-length window|No previous same-length window/);

    await page.locator("[data-period-mode='month']").click();
    await expect(page.locator("[data-period-mode='month']")).toHaveClass(/active/);
    await expect(page.locator("#paceContext")).toContainText("30 days ending");
    await expect(page.locator("#trendChart .bar-column")).not.toHaveCount(0);

    await page.locator("[data-period-mode='day']").click();
    await expect(page.locator("[data-period-mode='day']")).toHaveClass(/active/);
    await expect(page.locator("#netEarningsWeek")).toContainText(/same weekday|No same weekday/);
  });

  test("role consoles do not create horizontal page overflow", async ({ page }) => {
    for (const app of ["manager-console", "finance-console", "analytics-console"]) {
      await page.goto(`/apps/${app}/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}`);
      await expect(page.locator("#notice")).not.toContainText("Loading");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      expect(overflow).toBe(false);
    }

    await page.setViewportSize({ width: 620, height: 900 });
    await page.goto(`/apps/analytics-console/?opsApiBase=${opsApi}&foundationApiBase=${foundationApi}&paymentsApiBase=${paymentsApi}&adminLabourCostNg=50000&operatorLabourSharePct=25`);
    await expect(page.locator("#notice")).not.toContainText("Loading");
    const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(narrowOverflow).toBe(false);
  });
});
