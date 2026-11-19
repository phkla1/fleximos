import { parseDeliveryExport, type ParsedDeliveryRow } from "../xlsx-lite.js";
import { integrationVar } from "../integration-env.js";

// Speedaf has no API, so the "connector" drives their portal headlessly:
// log in, run the Delivery Waybill export for today, download it from the
// Download Center, and parse it with the same reader the manual upload uses.
// It is fully env-gated (off unless SPEEDAF_ACCOUNT + SPEEDAF_PASSWORD are
// set) and loads Playwright lazily, so an unconfigured server never touches a
// browser. The click-path mirrors the flow verified by hand in the portal; it
// needs one live-credentials run to confirm selectors, because signing in is
// done by a person, never automated blind in CI.

export type SpeedafConfig = {
  baseUrl: string;
  account: string;
  password: string;
  channel?: string;
};

export type SpeedafHealth = { status: "ok" | "degraded" | "down" | "not_configured"; detail: string; latency_ms?: number };

// We pull the "Site Delivery Overview" board (Operation Management → Data
// Dashboard → Site Delivery Overview; SPA route /dataBoard/deliveryBoard). This
// is the report that actually carries the real delivery couriers (John, Olumide,
// FLEXI QUTES …) and the full daily volume — unlike "Delivery Waybill Inquiry",
// which under this login only showed a near-empty secondary site. Its export is
// a backend task: POST /basic/manager/downloadTask/add with excelType "12" (the
// Site Delivery Overview template — a FIXED column set, so we no longer force
// exportColumn) and a stringified `param` carrying the time range and siteCodeSet.
const DELIVERY_BOARD_ROUTE = "/dataBoard/deliveryBoard";
const DOWNLOAD_CENTER_ROUTE = "/systemSetting/download/downloadCenter";
const DOWNLOAD_TASK_ADD = "**/basic/manager/downloadTask/add";

export function speedafConfigFromEnv(env = process.env): SpeedafConfig | null {
  const v = (name: string) => integrationVar(env, name);
  if (!v("SPEEDAF_ACCOUNT") || !v("SPEEDAF_PASSWORD")) return null;
  return {
    baseUrl: (v("SPEEDAF_BASE_URL") || "https://ope.speedaf.com").replace(/\/$/, ""),
    account: v("SPEEDAF_ACCOUNT")!,
    password: v("SPEEDAF_PASSWORD")!,
    channel: v("SPEEDAF_CHANNEL") || "Default"
  };
}

export class SpeedafConnector {
  readonly provider = "speedaf";
  readonly label = "Speedaf portal";
  // How many days back the query window reaches (inclusive of today). A package
  // signed a day or two after creation only shows its final status on a later
  // day, so we re-pull a rolling window rather than today alone. Env-overridable.
  readonly windowDays = Math.max(1, Number(process.env.SPEEDAF_WINDOW_DAYS || 7));
  // Which sites are ours. The one login can see every Speedaf site in the country
  // (400+), but delivery actually happens at a handful of Flexi-operated sites
  // (e.g. LOS-LTL FLEXMOTION, LOS-IND-FLEXIMOTION) — all named "…FLEX…". We pull
  // every site whose name matches, so a new Flexi site is picked up automatically.
  // SPEEDAF_SITE_CODES (comma list) is an explicit override if ever needed.
  readonly siteNameMatch = new RegExp(process.env.SPEEDAF_SITE_NAME_MATCH || "flexi|flexm", "i");
  readonly siteCodesOverride = String(process.env.SPEEDAF_SITE_CODES || "").split(",").map((s) => s.trim()).filter(Boolean);

  constructor(private readonly config: SpeedafConfig) {}

  async healthCheck(): Promise<SpeedafHealth> {
    const started = Date.now();
    try {
      const response = await fetch(this.config.baseUrl, { signal: AbortSignal.timeout(4000) });
      const latency = Date.now() - started;
      if (!response.ok) return { status: "degraded", detail: `Portal returned HTTP ${response.status}.`, latency_ms: latency };
      return { status: "ok", detail: "Portal reachable; scheduled pull is armed.", latency_ms: latency };
    } catch (error: any) {
      return { status: "down", detail: `Portal unreachable: ${String(error?.message).slice(0, 120)}`, latency_ms: Date.now() - started };
    }
  }

  // Pull today's delivery export. Returns the parsed rows; the caller feeds
  // them to DeliveriesImportService.importSpeedaf (capture_source auto_pull).
  async pullTodayRows(): Promise<{ rows: ParsedDeliveryRow[]; file_name: string }> {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    // Collect our site codes from the portal's own site list (the board requests
    // the country-wide site list on load). We keep the ones whose name matches
    // our Flexi sites; the export is then scoped to all of them at once.
    const siteCodes = new Set<string>(this.siteCodesOverride);
    page.on("response", async (resp: any) => {
      if (resp.request().method() !== "POST" || !/\/basic\/site\/queryListByCountryCode/i.test(resp.url())) return;
      try {
        const json = await resp.json();
        const rows = json?.data?.list || json?.data?.records || json?.data?.rows || json?.data || [];
        for (const row of Array.isArray(rows) ? rows : []) {
          const name = String(row?.name || row?.fullName || "");
          if (row?.code && this.siteNameMatch.test(name)) siteCodes.add(String(row.code));
        }
      } catch { /* not the payload we expected */ }
    });
    try {
      await page.goto(this.config.baseUrl, { waitUntil: "domcontentloaded", timeout: 30000 });

      // --- Sign in ---
      await page.getByPlaceholder(/Account/i).first().fill(this.config.account);
      await page.getByPlaceholder(/Password/i).first().fill(this.config.password);
      await page.getByRole("button", { name: /login/i }).click();
      // Wait until the session token is persisted and the SPA's permission menu
      // has registered its dynamic routes (the ⋯ appears when the top nav loads).
      await page.waitForFunction(() => !!window.localStorage.getItem("ACCESS_TOKEN"), undefined, { timeout: 25000 });
      await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
      await page.locator(".el-sub-menu__hide-arrow").first().waitFor({ state: "attached", timeout: 20000 }).catch(() => undefined);

      // On login the portal throws up a periodic "Change Password" nag and
      // announcement popups whose full-screen overlay silently intercepts every
      // click (this is what broke the scheduled pull). Clear them before doing
      // anything, and again after navigation.
      await this.clearOverlays(page);

      // --- Site Delivery Overview board (client-side route via the SPA router) ---
      await this.spaNavigate(page, DELIVERY_BOARD_ROUTE);
      await page.waitForTimeout(1200);
      await this.clearOverlays(page);

      // Intercept the export task and (a) widen its time range to the rolling
      // window, (b) pull ALL delivery sites (siteCodeSet = null) rather than only
      // the login's home site. excelType "12" keeps the fixed Site Delivery
      // Overview column set (which includes Delivery Courier + Collection time).
      await page.route(DOWNLOAD_TASK_ADD, async (route: any) => {
        try {
          const body = JSON.parse(route.request().postData() || "{}");
          try {
            const param = JSON.parse(body.param || "{}");
            const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" });
            const today = fmt.format(new Date());
            const start = fmt.format(new Date(Date.now() - (this.windowDays - 1) * 86400 * 1000));
            param.time = [`${start} 00:00:00`, `${today} 23:59:59`];
            param.startTime = Date.parse(`${start}T00:00:00+01:00`);
            param.endTime = Date.parse(`${today}T23:59:59+01:00`);
            // Scope to ALL our sites (not just the login's home site, which is all
            // a null siteCodeSet returns). Falls back to the portal's own value if
            // the site list hasn't loaded for some reason.
            if (siteCodes.size) param.siteCodeSet = [...siteCodes];
            body.param = JSON.stringify(param);
          } catch { /* keep the portal's own range if param can't be parsed */ }
          await route.continue({ postData: JSON.stringify(body) });
        } catch {
          await route.continue();
        }
      });

      // Run the board, then fire the export. Overlays can re-appear, so clear
      // again and click through the DOM (page.click's actionability check fails
      // when a stray overlay is mid-fade; a direct element click does not).
      await this.clearOverlays(page);
      await this.clickByText(page, /^Search$/);
      await page.waitForTimeout(3000);
      await this.clearOverlays(page);
      await this.clickByText(page, /^Export$/);
      // The export fires downloadTask/add straight away (no column dialog on this
      // board); a confirm dialog occasionally appears — accept it if so.
      await page.waitForTimeout(1500);
      await page.evaluate(() => {
        const dialog = [...document.querySelectorAll(".el-dialog, .el-message-box")].find((d: any) => d.offsetParent !== null) as any;
        if (!dialog) return;
        const confirm = [...dialog.querySelectorAll("button")].find((b: any) => /^(Export|Confirm|OK)$/i.test((b.textContent || "").trim())) as any;
        if (confirm) confirm.click();
      }).catch(() => undefined);
      await page.waitForTimeout(1500);

      // --- Download Center (client-side route) ---
      await this.spaNavigate(page, DOWNLOAD_CENTER_ROUTE);
      await this.clearOverlays(page);
      // The export runs server-side for several seconds; the list auto-refreshes,
      // so poll the top row until it reads "Export completed" (clicking a row
      // that is still exporting does nothing). Then download that newest export.
      const topRow = page.locator("tbody tr").first();
      await topRow.waitFor({ state: "visible", timeout: 20000 });
      let ready = false;
      for (let i = 0; i < 40 && !ready; i++) {
        const status = await topRow.innerText().catch(() => "");
        if (/completed/i.test(status)) ready = true;
        else await page.waitForTimeout(1500);
      }
      const downloadButton = topRow.locator('button[title="Download"]').first();
      await downloadButton.waitFor({ state: "visible", timeout: 10000 });
      // Capture the download at the context level (covers popup/target variance).
      const downloadPromise = context.waitForEvent("download", { timeout: 45000 });
      // If anything below throws before we await it, the finally closes the
      // context and this promise rejects with no handler → an unhandled rejection
      // that crashes the process. A no-op catch keeps it handled either way; the
      // real error still surfaces through `await downloadPromise` on the happy path.
      downloadPromise.catch(() => undefined);
      await downloadButton.click();
      const download = await downloadPromise;
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const buffer = Buffer.concat(chunks);
      const rows = parseDeliveryExport(buffer);
      return { rows, file_name: download.suggestedFilename() || "speedaf-auto.xlsx" };
    } finally {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    }
  }

  // Remove modal/announcement overlays that intercept clicks. We strip the nodes
  // rather than click their buttons so we never risk actioning the "Change
  // Password" dialog's Submit; removing the node + re-enabling the body scroll is
  // enough to let the page underneath receive clicks.
  private async clearOverlays(page: any) {
    await page.evaluate(() => {
      try {
        document.querySelectorAll(".el-overlay, .el-dialog__wrapper, .el-message-box__wrapper, .v-modal").forEach((n) => n.remove());
        if (document.body) {
          document.body.classList.remove("el-popup-parent--hidden", "modal-open");
          document.body.style.overflow = "";
        }
      } catch { /* body not ready */ }
    }).catch(() => undefined);
  }

  // Click a button by its exact text via the DOM. Playwright's own click runs an
  // actionability check that fails while a stray overlay is fading; a direct
  // element click sidesteps that and is reliable once clearOverlays has run.
  private async clickByText(page: any, re: RegExp): Promise<boolean> {
    return page.evaluate((src: string) => {
      const rx = new RegExp(src);
      const button = [...document.querySelectorAll("button")].find((b: any) => rx.test((b.textContent || "").trim())) as any;
      if (button) { button.click(); return true; }
      return false;
    }, re.source);
  }

  // Navigate within the SPA using its Vue-Router instance (client-side), which
  // — unlike a hard page load of an inner route — keeps the dynamically
  // registered routes and does not bounce to Home. Retries until the route
  // sticks (the permission routes may still be loading just after login).
  private async spaNavigate(page: any, path: string) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const landed = await page.evaluate(async (target: string) => {
        const router = (document.querySelector("#app") as any)?.__vue_app__?.config?.globalProperties?.$router;
        if (!router) return null;
        try { await router.push(target); } catch { /* route not ready yet */ }
        await new Promise((r) => setTimeout(r, 500));
        return router.currentRoute?.value ? router.currentRoute.value.path : (router.currentRoute?.path || null);
      }, path);
      if (landed === path) {
        await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
        return;
      }
      await page.waitForTimeout(1000);
    }
    throw new Error(`SPA navigation to ${path} did not stick (ended at ${page.url()}).`);
  }
}
