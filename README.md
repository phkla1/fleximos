# fleximos

Fleximotion app-suite planning and implementation workspace.

## Developer Portal

The first implemented slice is a static developer documentation portal plus versioned OpenAPI contracts for the planned API domains.

Run the portal locally:

```bash
node scripts/serve-developer-portal.mjs
```

Open:

```text
http://localhost:4173/apps/developer-portal/
```

The first admin frontend is available at:

```text
http://localhost:4173/apps/hr-admin-console/
```

Validate the OpenAPI contract files:

```bash
npm run validate:openapi
```

Run the foundation API locally:

```bash
npm run dev:api
```

Development service-token requests can use:

```text
Authorization: Bearer flexi-dev-service-token
```

The local API currently uses PGlite, an embedded PostgreSQL-compatible database, persisted under `.data/local-foundation-pglite`.

Run the Ops API:

```bash
npm run dev:ops-api
```

Run the Payments Integration API in local simulated mode:

```bash
npm run dev:payments-api
```

The Ops console is available at:

```text
http://localhost:4173/apps/ops-console/
```

The Ops admin console and operator PWA are available at:

```text
http://localhost:4173/apps/ops-admin-console/
http://localhost:4173/apps/operator-pwa/
```

The Phase 4 role consoles are available at:

```text
http://localhost:4173/apps/manager-console/
http://localhost:4173/apps/finance-console/
http://localhost:4173/apps/analytics-console/
```

For a fully wired local analytics/finance preview, pass explicit API bases:

```text
http://localhost:4173/apps/analytics-console/?opsApiBase=http://127.0.0.1:4030&foundationApiBase=http://127.0.0.1:4010&paymentsApiBase=http://127.0.0.1:4040
```

The admin Data Health view exposes the Scheduled Job Registry, freshness/finality state, queue depth, run ledger, and scoped replay controls.

Run the development scheduler and worker in separate terminals:

```bash
npm run dev:ops-scheduler
npm run dev:ops-worker
```

The scheduler uses Africa/Lagos calendar time and creates deduplicated durable runs. The worker executes connector ingestion, alert evaluation, notification dispatch, and daily report generation.

Seed the realistic local roster and operator login accounts with:

```bash
npm run seed:ops-demo
```

Validate a historical daily CSV before importing:

```bash
npm run migrate:ops-daily -- --input ./daily.csv
```

## Testing

```bash
npm run test:api        # backend contract/integration tests
npm run test:e2e        # Playwright browser suite (seeds its own demo data)
npm run validate:openapi
```

## Deployment and acceptance testing

- `deploy/linode/README.md` — full Linode runbook with installer, systemd units and nginx site.
- `docs/acceptance-tests/` — per-role acceptance test scripts that double as training guides (operator, supervisor, manager, finance, admin, executive analytics).

### Deploying to QA and production (live Linode box)

QA and production are **two co-resident checkouts on one Linode host**, both tracking
`origin/main`. There is no separate QA branch — the QA/prod split is *when each box
pulls*: land a change on `main`, pull it on QA, verify, then pull it on production.

| Instance | Checkout | URL | pm2 processes |
| --- | --- | --- | --- |
| QA | `~/qamos` | https://qamos.hyve.com.ng | `qamos-foundation`, `qamos-frontend`, `qamos-ops-api`, `qamos-payments` |
| Production | `~/fleximos` | https://fleximos.hyve.com.ng | `fleximos-foundation`, `fleximos-frontend`, `fleximos-ops-api`, `fleximos-payments` |

- **SSH:** `ssh lawani@212.71.252.254`. Node is installed via nvm — prefix pm2/npm
  commands with `export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH`.
- **Agent forwarding is required for git.** The box has **no GitHub key of its own**,
  so any `git fetch`/`git pull` must run over `ssh -A …` (forwards your local key).
  Without `-A` the pull fails with `Permission denied (publickey)`.
- **Data is safe across pulls/restarts.** Databases are PostgreSQL (`fleximos_prod_*`
  and the qamos DBs) living outside the checkouts, so code updates never touch data.

Deploy flow:

```bash
# 1. From a dev checkout: commit, then land on main (both boxes track origin/main).
git push origin HEAD:main

# 2. QA first — pull with agent forwarding, then restart only the affected process(es).
ssh -A lawani@212.71.252.254 \
  'cd ~/qamos && git pull --ff-only && \
   export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH && \
   pm2 restart qamos-ops-api --update-env'   # pick the process(es) your change touches

# 3. After verifying QA, promote the identical commit to production.
ssh -A lawani@212.71.252.254 \
  'cd ~/fleximos && git pull --ff-only && \
   export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH && \
   pm2 restart fleximos-ops-api --update-env'
```

- Static assets (console `assets/*`, `index.html`) and test files need **no** pm2
  restart — the pull alone updates what nginx serves. Restart a process only when its
  server code changed; `pm2 restart all --update-env` after an env change.
- **WIP caveat — do not clobber a dirty box.** Features are sometimes built directly on
  QA as uncommitted edits before they are committed to `main`. If a box's working tree
  is dirty, `git pull` **aborts** when the incoming commit touches those same files
  (`untracked working tree files would be overwritten by merge`, or local-modification
  conflicts). Reconcile that WIP first — commit it to `main`, or remove the untracked
  files that the incoming commit now supersedes — and never force-overwrite it blind.
  The step-by-step **drift-reconciliation runbook** (prove the box holds nothing unique,
  then reset losslessly) lives in `deploy/linode/README.md` §6.

## Current Contract Files

- `api-contracts/openapi/identity.v1.json`
- `api-contracts/openapi/amoeba.v1.json`
- `api-contracts/openapi/ops.v1.json`
- `api-contracts/openapi/payments-integration.v1.json`
- `api-contracts/openapi/hr.v1.json`
- `api-contracts/openapi/tms.v1.json`
