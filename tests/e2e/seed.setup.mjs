import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test as setup } from "@playwright/test";
import { foundationApi, opsApi, paymentsApi } from "../support/e2e-servers.mjs";

const run = promisify(execFile);

setup("seed demo data into the e2e databases", async () => {
  setup.setTimeout(240000);
  const { stdout } = await run("node", ["scripts/seed-ops-demo.mjs"], {
    env: {
      ...process.env,
      FOUNDATION_API_BASE: foundationApi,
      OPS_API_BASE: opsApi,
      PAYMENTS_API_BASE: paymentsApi
    }
  });
  console.log(stdout.trim());
});
