import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { foundationApi, opsApi, paymentsApi, ports, siteBase } from "./tests/support/e2e-servers.mjs";

// Every run starts from empty databases. Reusing one made results depend on what
// earlier runs left behind and on the date the demo data was first seeded.
process.env.FLEXI_E2E_DATA ||= mkdtempSync(path.join(tmpdir(), "fleximos-e2e-"));
const data = process.env.FLEXI_E2E_DATA;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60000,
  workers: 1,
  reporter: [["list"], ["html", { open: "never", outputFolder: process.env.FLEXI_E2E_OFFSET ? `playwright-report-${process.env.FLEXI_E2E_OFFSET}` : "playwright-report" }]],
  outputDir: process.env.FLEXI_E2E_OFFSET ? `test-results-${process.env.FLEXI_E2E_OFFSET}` : "test-results",
  use: {
    baseURL: siteBase,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  webServer: [
    {
      command: `PORT=${ports.site} node scripts/serve-developer-portal.mjs`,
      url: `${siteBase}/apps/developer-portal/`,
      reuseExistingServer: true,
      timeout: 10000
    },
    {
      command: `FLEXI_SEED_DEMO=true PORT=${ports.foundation} FLEXI_DB_DIR=${data}/foundation node apps/api-foundation/server.mjs`,
      url: `${foundationApi}/health`,
      reuseExistingServer: false,
      timeout: 15000
    },
    {
      command: `FLEXI_SEED_DEMO=true FLEXI_AMOEBA_SUPERVISOR_CACHE_MS=0 PORT=${ports.ops} FLEXI_OPS_DB_DIR=${data}/ops FLEXI_OPS_MEDIA_DIR=${data}/media FOUNDATION_API_BASE=${foundationApi} TRACKER_FIXTURE_FILE=tests/fixtures/tracker-fixture.json npx tsx apps/ops-api/src/main.ts`,
      url: `${opsApi}/health`,
      reuseExistingServer: false,
      timeout: 20000
    },
    {
      command: `PORT=${ports.payments} FLEXI_PAYMENTS_DB_DIR=${data}/payments OPS_API_BASE=${opsApi} node apps/payments-integration/server.mjs`,
      url: `${paymentsApi}/health`,
      reuseExistingServer: false,
      timeout: 15000
    }
  ],
  projects: [
    {
      name: "seed",
      testMatch: /seed\.setup\.mjs/
    },
    {
      name: "chromium-desktop",
      dependencies: ["seed"],
      testIgnore: /seed\.setup\.mjs/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 }
      }
    },
    {
      name: "mobile-chrome",
      dependencies: ["seed"],
      testIgnore: /seed\.setup\.mjs/,
      use: {
        ...devices["Pixel 5"]
      }
    }
  ]
});
