# Deploying FlexiMOS to a Linode server

This runbook takes the suite from a fresh Ubuntu 22.04/24.04 Linode to a
working acceptance-testing environment **without requiring root access**.
Everything lives under your home directory: the repository in `~/fleximos`,
databases and media in `~/fleximos-data`, backups in `~/fleximos-backups`,
and services as systemd *user* units in `~/.config/systemd/user`.

It deploys the current "local review" stack — PGlite file databases, simulated
Monnify mode and the development service-token model — which is exactly what
user acceptance testing and training need. The production-hardening gates
(PostgreSQL, Redis/BullMQ, live platform and Monnify credentials, per-user
authentication hardening) are listed at the end and in
`deploy/phase3-runtime.md`.

## What runs where

| Process | Port | systemd user unit |
|---|---|---|
| Frontend host + `/services/*` proxy (public entry) | 8080 | `fleximos-frontend` |
| Foundation API (Identity + Amoeba) | 4010 | `fleximos-foundation` |
| Ops API (embeds the worker drain loop and scheduler tick) | 4030 | `fleximos-ops-api` |
| Payments Integration (Monnify) | 4040 | `fleximos-payments` |

**Single-owner rule:** the Ops API runs with `FLEXI_EMBED_JOBS=true` and is
the only process that ever opens the ops database directory — it hosts the
worker and scheduler loops internally. Never start `worker.ts` or
`scheduler.ts` separately against `~/fleximos-data/ops-pglite`; concurrent
opens corrupt the embedded database (this is what necessitated the July
database reset).

The three API ports bind to `127.0.0.1` only. The frontend host on port 8080
is the single public surface: it serves every console from the repository and
proxies `/services/foundation`, `/services/ops` and `/services/payments` to
the local APIs. The frontends resolve those same-origin routes automatically
whenever they are not on localhost (see
`apps/role-console-assets/flexi-env.js`), so no frontend configuration is
needed and no root-owned web server is required.

Layout on the server:

- `~/fleximos` — repository checkout (code and static frontends)
- `~/fleximos-data/{foundation,ops,payments}-pglite` — databases
- `~/fleximos-data/ops-media` — camera-capture media files
- `~/fleximos-data/fleximos.env` — secrets and feature flags (chmod 600)
- `~/fleximos-backups` — nightly data snapshots (14-day retention)

### Vehicle tracker (Car Tracker Nigeria)

FlexiMOS stores tracker distances in its own database every day — the
vendor portal cannot be relied on to show past days, so the suite is the
system of record. To activate the connector, append to
`~/fleximos-data/fleximos.env` (chmod 600 keeps it private).

#### Test vs real credentials (one switch)

One flag selects which credentials every integration (trackers, Speedaf,
Monnify) uses:

```bash
FLEXI_INTEGRATIONS_ENV=test          # test (default) | production
```

This switch applies **only** to the integration-credential variables listed
below (`CARTRACKER_*`, `TANKVOLT_*`, `ORBIT_*`, `SPEEDAF_*`, `MONNIFY_*`). Every
other env var (ports, DB URLs, feature flags like `MEDIA_STRICT_CAPTURE`) is read
plainly and is unaffected — never add `_TEST`/`_PROD` to those.

#### Operator sign-in PINs

Operators sign in to the driver PWA with a phone number and a 6-digit PIN
(hashed; five wrong tries locks the account for 15 minutes). PINs are issued by
HR at account creation and resettable by HR (hr-admin console) or the operator's
amoeba supervisor (supervisor console) — the new PIN is shown once.

```bash
FLEXI_BOOTSTRAP_PIN=000000            # the FIRST owner's PIN only; change it
FLEXI_SEED_DEMO=false                 # MUST be false in production
```

- `FLEXI_BOOTSTRAP_PIN` sets only the seeded founder's PIN so the first owner can
  sign in; change it from the default. Everyone else gets a random PIN at
  creation.
- With `FLEXI_SEED_DEMO=true`, **all** newly created accounts share the bootstrap
  PIN (for demos/tests) — keep it `false`/unset in production so each operator
  gets a random PIN.
- **Migration:** operators created before this release have no PIN and cannot
  sign in until HR or their supervisor resets it (which issues a random PIN).

For an integration variable, the rule is just **append `_TEST` or `_PROD` to the
end**. The resolver prefers the suffixed name for the active mode and otherwise
falls back to the bare variable. For example, for `TANKVOLT_API_KEY`:

```bash
TANKVOLT_API_KEY_TEST=<test key>     # used when FLEXI_INTEGRATIONS_ENV=test
TANKVOLT_API_KEY_PROD=<prod key>     # used when FLEXI_INTEGRATIONS_ENV=production
```

So you can:

- keep a **single bare value** (`TANKVOLT_API_KEY=…`) — used in whatever mode is
  active, fine when you only run one environment; or
- hold **both at once** with `…_TEST` and `…_PROD`, then switch the whole suite by
  flipping `FLEXI_INTEGRATIONS_ENV`. You never re-enter a value you already have;
  going live means adding only the `…_PROD` values that differ.

Safety: the Tankvolt test host and the Monnify sandbox host are assumed **only**
in test mode. In production mode the host must be set explicitly
(`TANKVOLT_API_BASE_PROD`/`TANKVOLT_API_BASE`, `MONNIFY_BASE_URL_PROD`/`MONNIFY_BASE_URL`)
or the connector stays off — a production key can never silently hit a test host.
The ops-admin **Trackers** screen shows a `TEST credentials` / `PRODUCTION
credentials` badge so the active environment is never ambiguous.

```bash
CARTRACKER_EMAIL=<account email>
CARTRACKER_PASSWORD=<account password>
# CARTRACKER_API_BASE=https://app.cartracker.com.ng/api   # default
```

For the Tankvolt EV bikes (key is assigned by Tankvolt per partner; GPS query
needs the partner attribute enabled on the key — confirmed working 30 Sep 2026):

```bash
# Test (UAT) — the test host is the default in test mode, so the key alone is enough:
TANKVOLT_API_KEY=<test key assigned by Tankvolt>
# TANKVOLT_API_BASE_TEST=https://devweb.tankvolt.net   # the default in test mode

# Production (at go-live) — add these and set FLEXI_INTEGRATIONS_ENV=production:
# TANKVOLT_API_KEY_PROD=<production key>
# TANKVOLT_API_BASE_PROD=<production host Tankvolt provides>
```

Tankvolt has no device list, so each bike must be **registered as a vehicle
carrying `tracker_provider=tankvolt` and its VIN as the tracker device id** —
either one at a time in the Administrator console (Vehicles → Manage fleet
assets → Tracker provider = *Tankvolt EV*, VIN in *Tracker device ID / VIN*), or
in bulk with `node scripts/import-tankvolt-fleet.mjs` (after sourcing the env
file). Both connectors run side by side; Car Tracker devices auto-map by plate.

### Orbit e-bikes (orbitconnect.ng)

Orbit's Fleet Manager Portal is a Supabase-backed API (GPS paired to the
bike, battery %, remote lock). The connector is built and waiting; add
when Orbit's backend is reachable and your login works:

```bash
ORBIT_EMAIL=<portal email>
ORBIT_PASSWORD=<portal password>
ORBIT_SUPABASE_ANON_KEY=<publishable anon key from the portal>
# ORBIT_SUPABASE_URL=https://<project>.supabase.co   # default is the known project
```

As of 19 Sep 2026 Orbit's backend project did not resolve (their outage),
so the Integration Status monitor will show Orbit "down" until they
restore service — that is expected and visible to supervisors, not a
FlexiMOS fault.

### Speedaf scheduled deliveries (ope.speedaf.com)

Speedaf has no API. FlexiMOS ingests the "Delivery Waybill Inquiry" export —
either by hand (Supervisor app → Deliver → Import Speedaf export) or via an
in-process headless-browser pull. **Ingestion and attribution are separate:**
an import stores *every* waybill raw (`ops_speedaf_waybills`, the system of
record) **regardless of whether any courier is mapped to an operator**, so you
can prove the pull works and see every courier's delivered counts before mapping
anyone. Mapping only decides which operator a courier's deliveries are credited
to (targets/pay) and can be done later, at your pace.

Env for the automated pull (off unless set):

```bash
SPEEDAF_ACCOUNT=<portal account no.>
SPEEDAF_PASSWORD=<portal password>
# SPEEDAF_BASE_URL=https://ope.speedaf.com          # default
# SPEEDAF_CUSTOMER_ID=<delivery_customer_id>        # else the active "Speedaf" customer
```

**The 7-step setup:**

1. **Create the Speedaf customer** — the one prerequisite to import at all.
   ops-admin-console (Administrator Console) → Controls → *Delivery customers &
   pricing* → contract price ≈ **₦1,300**/package. (Or set `SPEEDAF_CUSTOMER_ID`.)
2. **Import once and confirm the data lands.** Manual: Supervisor app → Deliver →
   Import Speedaf export (drop the `.xlsx`). Or trigger the pull:
   `POST /ops/v1/delivery-imports/pull` (system admin). Every waybill and all
   ~20 couriers land in the database immediately — you'll see each courier's
   delivered/waybill counts. **No mapping needed to confirm the pull works.**
3. **Set the allocated price** *(optional; for operator earnings, not for storage)* —
   same panel → "Set an allocated price": rider ≈ **₦700**/package; add a
   **driver** rate (higher per-package + a daily basic) when that policy is agreed.
4. **Map courier names to operators** *(optional, ongoing)* — Supervisor app →
   Deliver → Import → each courier row has a dropdown + Map. This only attributes
   that courier's stored deliveries to a rider's targets/pay; the raw data is
   already saved. Mappings persist; the amoeba comes from the mapped operator.
5. **(Automate) Install the headless browser:** `npx playwright install chromium`
   on the host (the pull loads Playwright lazily, so unconfigured servers skip it).
6. **(Automate) Arm the scheduled pull:** add `SPEEDAF_ACCOUNT`/`SPEEDAF_PASSWORD`
   to `~/fleximos-data/fleximos.env`, then
   `pm2 delete fleximos-ops-api && pm2 start deploy/linode/ecosystem.config.cjs --only fleximos-ops-api --update-env && pm2 save`
   (a plain restart does not re-read the env file). The scheduler then runs
   `speedaf-delivery-pull` hourly 08:00–20:00; watch the Integration Status
   monitor (Speedaf row).
7. **Rotate the shared portal password** once the integration is confirmed.

Notes:
- Steps 1–2 are all you need to get data flowing; 3–4 are optional enrichment and
  5–6 are the automation. The **manual import** always works as the fallback and
  needs only step 1 (the customer).
- The headless pull is confirmed working end-to-end (24 Sep 2026). It signs in,
  then navigates via the portal's own Vue router (client-side `router.push` —
  the ⋯ Element-Plus menu and hard route reloads are unreliable in headless),
  runs the export, waits for it to finish, downloads the file and parses it. If
  Speedaf change their routes/UI, adjust `apps/ops-api/src/connectors/speedaf.connector.ts`
  (routes: `/waybillManage/deliveryWaybillQuery`, `/systemSetting/download/downloadCenter`).

### Integration status monitor

`GET /ops/v1/integration-status` live-probes every configured provider
(trackers, Bolt, payments, foundation) and is shown as a coloured grid in
the Manager console and a source-status strip on the Supervisor map. No
configuration needed; it reflects whatever `*_API_*` credentials are set.

then `pm2 delete fleximos-ops-api && pm2 start` from the ecosystem file
(a plain restart does not re-read the env file). Once configured, the
embedded scheduler captures distances hourly 07:30–22:30, finalises the
day at 23:30, re-reads yesterday at 00:10, and back-fills missing days at
02:15. Verify in the Administrator Console → Targets, fuel and mileage →
**Vehicle trackers**: it lists every device, its mapped vehicle, and a
"Pull today now" button. Devices map to vehicles automatically when the
device name contains the plate; otherwise set the Tracker device ID on
the vehicle.

## 1. Provision

A shared-CPU Linode with 2 GB RAM is enough for UAT. Attach your SSH key,
pick a region close to Lagos users (e.g. Frankfurt or London), and note the
IP. Create a regular (non-root) user if you were only given root, or use the
account your host provided — the installer never needs to leave `$HOME`.

## 2. Install

```bash
ssh <user>@<linode-ip>
git clone <your-repo-url> ~/fleximos
bash ~/fleximos/deploy/linode/install.sh
```

The installer:

1. Installs Node.js 22 via nvm into your home directory if the system has no
   Node 20+ (no root needed; an existing system Node 20+ is used as-is).
2. Creates `~/fleximos-data` and `~/fleximos-backups`.
3. Runs `npm ci`.
4. Writes `~/fleximos-data/fleximos.env` with a random service token.
5. Installs the six systemd **user** units plus the scheduler timer and starts
   them with `systemctl --user`.
6. Adds a nightly backup entry to your user crontab.

Two follow-ups it will remind you about:

- **Lingering** (one-time, the only step that wants sudo):
  `sudo loginctl enable-linger $USER` keeps your user services running after
  you log out. If you have no sudo at all, ask your host to enable lingering
  for your account — without it, user services stop when your last SSH
  session ends.
- **Firewall**: open inbound TCP 8080 (plus 22) in the Linode Cloud Firewall
  from the Linode dashboard — no server-side root needed.

## 3. Verify

```bash
curl -s http://127.0.0.1:4010/health
curl -s http://127.0.0.1:4030/health
curl -s http://127.0.0.1:4040/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/apps/developer-portal/
systemctl --user status fleximos-ops-worker fleximos-ops-scheduler.timer --no-pager
```

Then in a browser (`http://<linode-ip>:8080` or your domain):

- `…/apps/developer-portal/` — portal and suite directory
- `…/apps/ops-admin-console/` — Ops admin
- `…/apps/ops-console/` — supervisor workspace
- `…/apps/manager-console/` — manager console
- `…/apps/finance-console/` — finance console
- `…/apps/analytics-console/` — analytics control room
- `…/apps/operator-pwa/` — operator app (login: phone + PIN `000000` for seeded users)
- `…/apps/hr-admin-console/` — Identity/Amoeba admin

**Console access tokens:** the deployed server uses the random service token
in `~/fleximos-data/fleximos.env`, so consoles opened bare will show
"Missing or invalid bearer token". Give each tester a tokenised link once:

```text
https://<host>/apps/manager-console/?token=<FLEXI_SERVICE_TOKEN value>
```

The console stores the token in that browser and every later visit (any
console, no query string) works normally. The operator PWA is unaffected —
operators sign in with phone + PIN.

The acceptance-test scripts in `docs/acceptance-tests/` use these URLs.

## 4. Seed demo/training data

The APIs self-seed reference data (platform accounts, pace profiles,
policies). For realistic training rosters and history, run the demo seed once:

```bash
cd ~/fleximos
FOUNDATION_API_BASE=http://127.0.0.1:4010 \
OPS_API_BASE=http://127.0.0.1:4030 \
FLEXI_SERVICE_TOKEN=$(grep FLEXI_SERVICE_TOKEN ~/fleximos-data/fleximos.env | cut -d= -f2) \
node scripts/seed-ops-demo.mjs
```

The seed writes a three-day performance window ending **today** (Lagos time),
so dashboards look live immediately. It is idempotent within a day; re-running
on a later date refreshes the window (earlier windows remain as history). Set
`SEED_ANCHOR_DATE=YYYY-MM-DD` to pin the window for reproducible sessions.

## 5. Optional: nginx and TLS

Port 8080 over plain HTTP is fine for a private UAT round. When you want a
domain on standard ports with HTTPS (recommended before real phone numbers
and cash figures go in), add the nginx layer — this is the one part that
needs sudo, and it is a thin proxy to port 8080:

```bash
sudo apt-get install -y nginx
sudo cp ~/fleximos/deploy/linode/nginx/fleximos.conf /etc/nginx/sites-available/fleximos.conf
sudo sed -i 's/fleximos.example.com/uat.yourdomain.com/' /etc/nginx/sites-available/fleximos.conf
sudo ln -sf /etc/nginx/sites-available/fleximos.conf /etc/nginx/sites-enabled/fleximos.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d uat.yourdomain.com
```

Then also open ports 80/443 in the Cloud Firewall (8080 can be closed again).

## 5b. Managing processes with pm2 (preferred)

The systemd user units from the installer work, but pm2 gives friendlier
day-to-day management (`pm2 ls`, `pm2 logs`, single-command restarts). The
repo ships `deploy/linode/ecosystem.config.cjs` defining all six processes
with the same ports, data directories and env file as the systemd units.

**Migrate an existing systemd-managed server to pm2:**

```bash
cd ~/fleximos
npm install -g pm2                       # installs into your nvm Node, no root

# stop and disable the systemd user units so the two managers don't fight
systemctl --user disable --now fleximos-foundation fleximos-ops-api \
  fleximos-payments fleximos-ops-worker fleximos-frontend fleximos-ops-scheduler.timer 2>/dev/null

pm2 start deploy/linode/ecosystem.config.cjs
pm2 save                                 # remember this process list
pm2 ls
```

**Day-to-day:**

```bash
pm2 ls                                   # status of all six processes
pm2 logs fleximos-ops-api --lines 50     # live logs / crash traces
pm2 restart fleximos-ops-api             # after a git pull touching the API
pm2 restart all
pm2 monit                                # live CPU/memory dashboard
```

**Survive reboots and logouts** (keep lingering enabled —
`sudo loginctl enable-linger $USER` — then register one tiny user unit that
resurrects pm2's saved list):

```bash
cat > ~/.config/systemd/user/pm2-resurrect.service <<UNIT
[Unit]
Description=Resurrect the pm2 process list
[Service]
Type=forking
ExecStart=$(command -v pm2) resurrect
ExecStop=$(command -v pm2) kill
Restart=no
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable pm2-resurrect
```

(The scheduler runs as a pm2 cron app — `cron_restart` every minute with
autorestart off — so the systemd timer is no longer needed.)

## 6. Updating the deployment

### This host runs two instances (QA and production)

One Linode box (`ssh lawani@212.71.252.254`) hosts **two separate checkouts**, each
with its own pm2 processes, nginx vhost and PostgreSQL databases, **both tracking
`origin/main`**. There is no QA branch — the QA/prod split is *when each checkout
pulls*: land on `main`, pull on QA, verify, then pull on production.

| Instance | Checkout | URL | pm2 processes | Databases |
| --- | --- | --- | --- | --- |
| QA | `~/qamos` | https://qamos.hyve.com.ng | `qamos-foundation`, `qamos-frontend`, `qamos-ops-api`, `qamos-payments` | qamos DBs |
| Production | `~/fleximos` | https://fleximos.hyve.com.ng | `fleximos-foundation`, `fleximos-frontend`, `fleximos-ops-api`, `fleximos-payments` | `fleximos_prod_*` |

- **Node is on nvm.** Prefix pm2/npm/git-driven commands with
  `export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH`.
- **Agent forwarding is required for git.** The box holds **no GitHub key**, so any
  `git fetch`/`git pull` must run over **`ssh -A …`** (forwards your local key).
  Without `-A`: `Permission denied (publickey)`.
- **`pm2 list` shows BOTH instances.** Never `pm2 restart all` — it bounces the other
  instance too. Always name the `qamos-*` or `fleximos-*` processes explicitly.
- **The ops process (`*-ops-api`) runs TypeScript directly via `tsx`** (see
  `pm2 describe <proc>` → interpreter). A restart picks up new `.ts` source with **no
  build step**; its boot also applies the idempotent schema init, so a restart is how a
  new table/route goes live.
- Databases live outside the checkouts (PostgreSQL), so pulls and restarts never lose
  data. The ops process embeds the worker/scheduler — never start a separate worker.

### Promoting a change (QA → production)

```bash
# 1. From a dev checkout: commit, then land on main (both instances track origin/main).
git push origin HEAD:main

# 2. QA first.
ssh -A lawani@212.71.252.254 'cd ~/qamos && git pull --ff-only && \
  export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH && \
  pm2 restart qamos-ops-api --update-env'     # name only the process(es) whose code changed

# 3. Verify QA (front-end 200, new routes mapped, logs clean), then promote the same commit.
ssh -A lawani@212.71.252.254 'cd ~/fleximos && git pull --ff-only && \
  export PATH=$HOME/.nvm/versions/node/v24.16.0/bin:$PATH && \
  pm2 restart fleximos-ops-api --update-env'
```

- Static assets (`apps/*/assets/*`, `index.html`, service workers) are served by nginx
  straight from disk — the pull alone makes them live, **no restart**. Restart a process
  only when *its* server code changed (`apps/ops-api/**` → `*-ops-api`, etc.).
- **If `package-lock.json` changed**, run `npm ci` in that checkout after the pull and
  before the restart (with the PATH line above).
- **Health-check after a restart:**
  `curl -skI https://<host>/apps/ops-console/ | head -1` (expect `200`), then on the box
  `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<ops-port>/health` and a new
  route (expect `200`/`401`, **not** `500`), and
  `pm2 logs <proc> --lines 60 --nostream | grep -iE 'error|exception|fail'` — expect
  `Nest application successfully started` and no *new* errors.

### Keeping QA's deliveries up to date

QA has no live Speedaf or Jumia connection (they moved to production on 10 Nov 2026), so its
deliveries go stale. Refresh them from a dev checkout:

```bash
ssh lawani@212.71.252.254 'bash -s' < scripts/qa-copy-deliveries.sh
```

It copies production's daily package counts onto QA's own drivers and riders. Production is only read,
and no names, phones, addresses or waybills are copied. It can be run again at any time: it replaces
only the batches it made before (`qacopy_*`).

### Drift reconciliation — bringing a diverged checkout back onto `main`

A feature is sometimes built **directly on QA as uncommitted edits** (and loose untracked
files) before it is committed to `main` from a dev worktree. The box then holds a stale
copy of work that is already on `main`, and a plain `git pull` **aborts**
(`untracked working tree files would be overwritten by merge`, or local-modification
conflicts). Resist the urge to force it.

> **Rule: never `git reset --hard` or force a pull blind.** A dirty box may hold work that
> exists *nowhere else*. First **prove** the box has nothing unique, then reset. If any
> check below reports a difference, **STOP** and reconcile that work into `main` first
> (commit/cherry-pick it), because the reset in step 4 is irreversible on the box.

Run steps 1–3 read-only (swap `~/qamos`↔`~/fleximos` for the instance you are fixing):

```bash
# 1) Any commit on the box that is NOT on main?  (empty = none; any line = STOP, push it first)
ssh -A lawani@212.71.252.254 'cd ~/qamos && git fetch -q origin && git log --oneline origin/main..HEAD'

# 2) Does every edited tracked file already match origin/main?  (all SAME = safe; any DIFFERS = STOP)
ssh -A lawani@212.71.252.254 'cd ~/qamos && for p in $(git diff HEAD --name-only); do
  git diff --quiet origin/main -- "$p" && echo "SAME     $p" || echo "DIFFERS  $p"; done'

# 3) Is every untracked file identical to its committed version on main?
#    (all IDENTICAL = safe; any DIFFERS or BOX-ONLY = STOP)
ssh -A lawani@212.71.252.254 'cd ~/qamos && for p in $(git ls-files --others --exclude-standard); do
  if git cat-file -e origin/main:"$p" 2>/dev/null; then
    git show origin/main:"$p" | cmp -s - "$p" \
      && echo "IDENTICAL  $p" || echo "DIFFERS    $p"
  else echo "BOX-ONLY   $p"; fi; done'
```

**Only if 1 found no commits, 2 printed SAME for every file, and 3 printed IDENTICAL for
every file** is the box a pure stale copy of `main` — reset it losslessly:

```bash
# 4) Lossless reset: drop the (confirmed-identical) untracked files, fast-forward onto main.
ssh -A lawani@212.71.252.254 'cd ~/qamos && git fetch -q origin && \
  git ls-files --others --exclude-standard | xargs -r rm -f && \
  git reset --hard origin/main && git status -sb && git ls-files --others --exclude-standard'
# status should be clean and list no untracked files.
```

Then restart only the processes whose server code changed and health-check, exactly as in
the promotion flow above. (`reset --hard` would overwrite the identical untracked files on
its own; removing them first just keeps the result tidy — never remove untracked files
before step 3 confirms each is identical or superseded.)

**Worked example (23 Dec 2026):** `~/qamos` held the accident-tracking + earnings-wallet
build as 4 untracked `apps/ops-api/src/*.ts` files plus edits across ~24 tracked files,
while the same work was already committed to `main` as `49548d0`. Steps 1–3 showed **no
box-only commits, every edited file SAME-as-main, every untracked file IDENTICAL** → the
step-4 reset synced QA with zero loss; production (`~/fleximos`, clean) then took it by a
plain fast-forward + `tsx` restart.

**Clean reset for UAT** (empty org for personnel to build from scratch — keeps
only the founder person + config defaults like pace profiles and platform
accounts; no demo amoebas/operators as long as `FLEXI_SEED_DEMO` is not `true`).

**First check which backend you're on** — deleting the wrong thing is a no-op:

```bash
grep -E "FLEXI_(FOUNDATION|OPS|PAYMENTS)_DATABASE_URL" ~/fleximos-data/fleximos.env
```

*If it prints three `postgresql://…` URLs → you are on **PostgreSQL** (the §9
cutover). The `*-pglite` folders are unused; reset the databases instead:*

```bash
set -a; source <(grep -E "FLEXI_(FOUNDATION|OPS|PAYMENTS)_DATABASE_URL" ~/fleximos-data/fleximos.env); set +a
pm2 stop fleximos-ops-api fleximos-foundation fleximos-payments
mkdir -p ~/fleximos-backups
pg_dump "$FLEXI_FOUNDATION_DATABASE_URL" | gzip > ~/fleximos-backups/foundation-pre-uat-$(date +%F-%H%M).sql.gz
pg_dump "$FLEXI_OPS_DATABASE_URL"        | gzip > ~/fleximos-backups/ops-pre-uat-$(date +%F-%H%M).sql.gz
pg_dump "$FLEXI_PAYMENTS_DATABASE_URL"   | gzip > ~/fleximos-backups/payments-pre-uat-$(date +%F-%H%M).sql.gz
for U in "$FLEXI_FOUNDATION_DATABASE_URL" "$FLEXI_OPS_DATABASE_URL" "$FLEXI_PAYMENTS_DATABASE_URL"; do
  psql "$U" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"   # owner-level; no superuser needed
done
pm2 restart fleximos-ops-api fleximos-foundation fleximos-payments --update-env
pm2 save
```

*(If `DROP SCHEMA` is refused on permissions, `DROP DATABASE … / CREATE DATABASE …
OWNER fleximos` as the superuser — see §9 — using the DB names from the URLs.)*

*If the grep prints **nothing** → you are on the default **PGlite** file DBs;
delete those instead (stop the services first, or a running process rewrites the
folder):*

```bash
pm2 stop fleximos-ops-api fleximos-foundation fleximos-payments
mkdir -p ~/fleximos-backups
tar -czf ~/fleximos-backups/pre-uat-$(date +%F-%H%M).tar.gz -C ~ fleximos-data
rm -rf ~/fleximos-data/{foundation,ops,payments}-pglite
pm2 restart fleximos-ops-api fleximos-foundation fleximos-payments --update-env
pm2 save
```

Either way, verify: the HR console shows only the founder (**Wole**) with **0
amoebas / 0 sites**, and the Ops roster is empty with pace profiles + platform
accounts still present.

To instead reset to a **demo baseline** (sample amoebas + a demo operator, e.g.
for a throwaway training box), set `FLEXI_SEED_DEMO=true` in
`~/fleximos-data/fleximos.env` before the restart, or run
`node scripts/seed-ops-demo.mjs` for a full training roster after it.

## 7. Backups and restore

The user crontab entry snapshots `~/fleximos-data` nightly into
`~/fleximos-backups` and keeps 14 days (`crontab -l` to inspect). To restore:

```bash
systemctl --user stop fleximos-foundation fleximos-ops-api fleximos-payments fleximos-ops-worker
tar -xzf ~/fleximos-backups/fleximos-data-<date>.tar.gz -C ~
systemctl --user start fleximos-foundation fleximos-ops-api fleximos-payments fleximos-ops-worker
```

## 8. Security posture for UAT

- API ports are loopback-only; the frontend host on 8080 is the sole public
  surface.
- The service token in `~/fleximos-data/fleximos.env` is random per install
  and the file is `chmod 600`. Anyone holding the token has full service
  access — share it only with testers who need console access, and rotate it
  (edit the file, restart services) after the testing round.
- Human logins (operator PWA and Identity sessions) use phone + PIN via the
  Foundation API; seeded development users have PIN `000000`.
- Use the Linode Cloud Firewall: allow 22 and 8080 (or 80/443 with nginx)
  inbound; deny the rest.

## 9. PostgreSQL (recommended once real testing begins)

The services default to embedded PGlite databases, but each accepts a
PostgreSQL connection URL and switches backend automatically — no code or
schema steps needed; every service creates and migrates its own schema on
first boot:

- `FLEXI_FOUNDATION_DATABASE_URL`
- `FLEXI_OPS_DATABASE_URL`
- `FLEXI_PAYMENTS_DATABASE_URL`

**One-time provisioning** (as a Postgres superuser, e.g. `sudo -u postgres psql`):

```sql
CREATE ROLE fleximos LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE fleximos_foundation OWNER fleximos;
CREATE DATABASE fleximos_ops OWNER fleximos;
CREATE DATABASE fleximos_payments OWNER fleximos;
```

**Cutover** (UAT data is reseedable, so no data migration is needed):

```bash
cat >> ~/fleximos-data/fleximos.env <<'ENV'
FLEXI_FOUNDATION_DATABASE_URL=postgresql://fleximos:choose-a-strong-password@127.0.0.1:5432/fleximos_foundation
FLEXI_OPS_DATABASE_URL=postgresql://fleximos:choose-a-strong-password@127.0.0.1:5432/fleximos_ops
FLEXI_PAYMENTS_DATABASE_URL=postgresql://fleximos:choose-a-strong-password@127.0.0.1:5432/fleximos_payments
ENV

cd ~/fleximos && git pull && npm ci
pm2 restart all --update-env    # or: pm2 delete <apps> && pm2 start deploy/linode/ecosystem.config.cjs && pm2 save
# then re-run the seed (section 4, plus PAYMENTS_API_BASE=http://127.0.0.1:4040)
```

**Backups on Postgres** — replace the tar-based crontab entry with dumps
(keep a tar for camera media):

```bash
( crontab -l | grep -v fleximos-data- ; cat <<'CRON'
@daily pg_dump -U fleximos -h 127.0.0.1 fleximos_foundation | gzip > $HOME/fleximos-backups/foundation-$(date +\%F).sql.gz
@daily pg_dump -U fleximos -h 127.0.0.1 fleximos_ops | gzip > $HOME/fleximos-backups/ops-$(date +\%F).sql.gz
@daily pg_dump -U fleximos -h 127.0.0.1 fleximos_payments | gzip > $HOME/fleximos-backups/payments-$(date +\%F).sql.gz
@daily tar -czf $HOME/fleximos-backups/ops-media-$(date +\%F).tar.gz -C $HOME/fleximos-data ops-media
@daily find $HOME/fleximos-backups -mtime +14 -delete
CRON
) | crontab -
```

(Use `~/.pgpass` for the password: `127.0.0.1:5432:*:fleximos:choose-a-strong-password`, chmod 600.)

Unlike PGlite, PostgreSQL is crash-consistent and supports concurrent
access, which retires the corruption class behind the July database resets.
The single-owner `FLEXI_EMBED_JOBS` mode stays on regardless — it is simpler
operationally either way. PGlite remains the default for local dev and the
test suites.

## 10. Production-hardening gates (later, not needed for UAT)

- Redis + BullMQ queue backend (see `deploy/phase3-runtime.md`); PostgreSQL is covered in section 9.
- Live Bolt/Uber connector credentials and a real end-to-end trial.
- Monnify sandbox → live credentials, public webhook URL and signature checks
  (`docs/developer-portal/monnify-setup-and-test.md`).
- Real tracker ingestion for car mileage.
- Per-role human authentication in every console (replacing the shared
  development token) and audit-grade session management.
