# Runbook

How to build, check, run and recover the Funded Beyond partner system. Each phase 5 step writes its part
(REFFERQ-TO-100 §10): **what to do, in what order, how to check it worked, and how to undo it.** Every
setting is named here; its value goes into the server's secret store, never into this file or the
repository.

| Part | Written by step | State |
|---|---|---|
| [1. Build the images and prove them](#1-build-the-images-and-prove-them) | 5.1 | ✅ |
| [2. Security settings and checks](#2-security-settings-and-checks) | 5.2 | ✅ |
| [3. Capacity and what to do when a part is slow or down](#3-capacity-and-what-to-do-when-a-part-is-slow-or-down) | 5.3 | ✅ |
| [4. Backups, restore, monitoring and alerts](#4-backups-restore-monitoring-and-alerts) | 5.4 | ✅ |
| 5. Connecting Match-Trader | 5.5 | ⚪ |
| 6. Connecting each outside provider | 5.6 | ⚪ |
| 7. Moving from the old tool | 5.7 | ⚪ |
| [8. Launch setup and acceptance](#8-launch-setup-and-acceptance): A. Deploying staging and production | 5.8 | 🟡 A written; B (launch check, acceptance) to come |
| 9. Go-live day and the first weeks | 5.9 | ⚪ |

---

## 1. Build the images and prove them

Five images, one per program, all built from the repository root. `<tag>` is the version being
released, for example the commit's short hash.

| Image | Dockerfile | What it runs |
|---|---|---|
| `fb-affiliates-migrate:<tag>` | `apps/web/Dockerfile`, `--target migrate` | the database migrations, once per release, before the rest |
| `fb-affiliates-web:<tag>` | `apps/web/Dockerfile` | the back office, the partner portal and their API (port 3000 by default) |
| `fb-affiliates-tracker:<tag>` | `apps/tracker/Dockerfile` | tracking links and the site script |
| `fb-affiliates-api:<tag>` | `apps/api/Dockerfile` | the Events API and platform webhooks |
| `fb-affiliates-connector:<tag>` | `apps/connector/Dockerfile` | the worker (`node dist/worker.mjs`); the same image holds the simulators for tests |

**What to do, in order**

1. **Check the Dockerfiles copy what their apps need:**

   ```
   node scripts/check-dockerfiles.mjs
   ```

   It names any workspace package an image misses. Run it after adding a package or a dependency
   between packages.
2. **Build each image**, without the cache for a release:

   ```
   docker build --no-cache -f apps/web/Dockerfile -t fb-affiliates-web:<tag> .
   ```

   and the same for the other four (the migrations image: `-f apps/web/Dockerfile --target migrate`). The web build needs about **4 GB of free memory** (Next's type
   check; OPEN-ITEMS 5.126). A build takes 2–4 minutes each on an 8-core machine.
3. **Run the whole system from the images on an empty database and test it:**

   ```
   ENV_FILE=<settings file> TAG=<tag> scripts/test-images.sh
   ```

   The settings file has the same names as `.env.example`, with test values (CI makes one per run with
   random secrets). The script, step by step (`STEPS="up firstrun api e2e worker down"` by default; any
   of them can be run on its own):
   - `up`: starts `docker-compose.images.yml` (project `fb-affiliates-images`): an in-memory database,
     the migrations, Mailpit, the simulators, web, tracker and Events API. Stop any development services
     first: the images take ports 3100, 3200, 3300 and 4010, the database 5441 and Mailpit 8026 (SMTP 1026).
   - `firstrun`: makes the first super admin with the image's own command
     (`node apps/web/cli/create-admin.mjs`), then a browser test follows the invitation, sets a
     password and two-step sign-in, and opens the dashboard and System health.
   - `api`: every database and API test, against the images.
   - `e2e`: every browser test.
   - `worker`: starts the worker image and runs the `WITH_WORKER=1` tests against it.
   - `logs`, `down`: the containers' logs; stop everything (the database goes with it).

   After rebuilding any image, start again from `up`: the shared network runs on the tracker image,
   so replacing one container can restart the network and the in-memory database under the others.

   `TRACKER_DEV_LANDING=1` is set in that compose file only, so tests land on the stand-in website.
   **Never set it in a deployment** (OPEN-ITEMS 6.37).
4. **In CI** the `images` job does steps 2 and 3 on every run (`.github/workflows/ci.yml`). The first
   run on GitHub waits for a remote and Funded Beyond's yes (OPEN-ITEMS 3.1, 1.47).

**How to check it worked**

- The script exits with 0 and prints no `FAILED` line (each failed command prints one).
- `docker compose -p fb-affiliates-images ps`: every service `healthy`, and `migrate` exited 0 with
  "All migrations have been successfully applied".
- System health in the back office (`/admin/system`) shows the tracker, Events API and database as
  working; the worker shows as not started until the worker step runs, then as working.

**How to undo it**

- `ENV_FILE=<settings file> TAG=<tag> STEPS=down scripts/test-images.sh` stops the containers and drops
  the test database. Files the tests uploaded are in `.data/images/` (git-ignored); delete it if wanted.
- A bad image is not used until it is deployed: tag the previous one again. Images are removed with
  `docker image rm fb-affiliates-<name>:<tag>`.

**Settings a production install needs** (names only; values in the secret store): the list in
`.env.example`, with `DOCUMENT_STORAGE_DIR=/data/documents` and `CREATIVE_STORAGE_DIR=/data/creatives`
on a persistent volume for the web image (the image sets both by default), and the security settings
of [part 2](#2-security-settings-and-checks).

---

## 2. Security settings and checks

Written by step 5.2. What each setting protects, and every public address with its limit and test,
is in [SECURITY.md](SECURITY.md). Do this before the first real partner signs in, and again after
any change to the HTTPS proxy, the CDN or the servers in front.

**What to do, in this order**

1. **Decide how the apps find the visitor's address**, and set it for the web app, the tracker and
   the Events API (the same value for all three):
   - behind a CDN that always overwrites a header (Cloudflare: `cf-connecting-ip`), and with the
     servers reachable only through it: `TRUSTED_IP_HEADERS=<that header>`;
   - behind your own proxies: `TRUSTED_PROXIES=<their address ranges>` (then `X-Forwarded-For` is read
     only from them).

   A production web server refuses to start without one of them: without it every visitor shares
   one limit, and anyone could lock everybody out of sign-in.
2. **Set the other settings the web server checks when it starts** (it names any that is missing
   and stops):
   - `BETTER_AUTH_URL` — the public https address of the app;
   - `BETTER_AUTH_SECRET` — at least 32 random characters (`openssl rand -hex 32`), kept in the
     secret store;
   - `UPLOAD_SCAN=clamav` with `CLAMAV_HOST` and `CLAMAV_PORT` pointing at a ClamAV daemon that keeps
     its signatures up to date (or `UPLOAD_SCAN=off` only if Funded Beyond decides so);
   - leave `COOKIE_SECURE` and `STAFF_2FA_REQUIRED` unset: on a real address the server refuses
     `false` for either.
3. **Set up the HTTPS proxy in front** (Caddy, nginx, a load balancer or the CDN):
   - TLS only; send `Strict-Transport-Security` (the web app adds it over https too);
   - cap request bodies: **26 MB** only for `/api/admin/creatives*`, `/api/admin/competitions/*/picture`,
     `/api/admin/marketplace/*picture`; **11 MB** for `/api/affiliate/compliance/documents` and
     `/api/admin/affiliates/*/compliance/documents`; **1 MB** for the rest of the web app and the
     Events API; **16 KB** for the tracker;
   - let only the proxy itself call the tracker's `/_domains/check` (on-demand certificates); refuse it
     from everywhere else;
   - cache the public marketplace (`/partners*`, `/api/marketplace*`, `/sitemap.xml`, `/robots.txt`)
     for a few minutes at the CDN;
   - never set `TRACKER_DEV_LANDING` (it exists for the image tests only).
4. **In the back office**, optionally limit staff to Funded Beyond's own network addresses (*Staff & roles ›
   Where staff can work from*); it can be switched on only once step 1 is done.
5. **Before each release** CI runs `node scripts/check-licenses.mjs` and
   `pnpm audit --prod --audit-level high`; both must pass.

**How to check it worked**

- The web server's log has no line `not started, a setting is missing`; System health shows the app
  as working.
- `curl -sI https://<app address>/login` shows a `content-security-policy` with a `nonce-`,
  `strict-transport-security`, `x-content-type-options: nosniff` and `x-frame-options: DENY`.
  `curl -sI https://<tracker address>/t.js` shows `nosniff` and `DENY` too.
- After signing in, the browser's cookies for the app are `__Secure-…`, `HttpOnly`, `Secure`,
  `SameSite=Lax`.
- **The address cannot be chosen from outside:** from one computer, try a wrong password 6 times,
  each time with a different `X-Forwarded-For` header (`curl -H 'X-Forwarded-For: 203.0.113.<n>'`
  on `/api/auth/sign-in/email`, with a test account). The sixth try must still get 429.
- `curl https://<tracker address>/_domains/check?domain=x` from outside is refused by the proxy.
- Upload the standard EICAR test file as a test partner's document: it is refused as not passing the
  virus check, and nothing is kept. Stop ClamAV for a moment: uploads say to try again later.
- A 20 MB banner uploads in the back office; a 2 MB body sent to `/api/auth/register` is refused by
  the proxy.
- The images hold no package with a licence we do not ship (prints nothing):
  `docker run --rm --entrypoint sh fb-affiliates-web:<tag> -c 'find / -xdev \( -name sharp -o -name "lightningcss*" -o -name elkjs -o -name "libvips*" \) 2>/dev/null'`
  (and the same for `api`, `tracker`, `connector`, `migrate`).
- The access and limit tests pass against a staging install (with its own test data):
  `TEST_BASE_URL=<staging address> npx vitest run --project api tests/api/access-matrix.test.ts tests/api/public-limits.test.ts tests/api/security.test.ts`
  from `apps/web` (they need the staging database URL too, so run them only against staging).

**How to undo it**

- A setting: put back its previous value from the secret store and restart the app. If the server
  then refuses to start, it names the setting: fix it rather than removing the check.
- The proxy's body caps or the `/_domains/check` rule: restore the proxy's previous configuration
  (keep it in version control beside the deployment).
- A dependency override in `pnpm-workspace.yaml` (`effect`, `mysql2`, `domutils`): remove the line and
  run `pnpm install`; `pnpm audit` will report the vulnerability again.
- Picture resizing: it is off because sharp bundles LGPL code. Turning it back on (remove `sharp` from
  `ignoredOptionalDependencies` and `images.unoptimized` from `apps/web/next.config.ts`) needs Funded
  Beyond's yes for that licence.

**Settings named in this part** (values only in the secret store): `TRUSTED_PROXIES`,
`TRUSTED_IP_HEADERS`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `UPLOAD_SCAN`, `CLAMAV_HOST`,
`CLAMAV_PORT`, `UPLOAD_SCAN_TIMEOUT_MS`, `COOKIE_SECURE`, `STAFF_2FA_REQUIRED`,
`TRACKER_RATE_LIMIT_PER_MINUTE`, `TRACKER_VIEW_LIMIT_PER_MINUTE`, `API_RATE_LIMIT_PER_MINUTE`,
`API_FAILED_REQUESTS_PER_MINUTE`, and `TRACKER_DEV_LANDING` (never in a deployment).

---

## 3. Capacity and what to do when a part is slow or down

Written by step 5.3. Measured on one 8-core computer with Docker given 8 GB, the database filled to
launch-plus-a-year size: 5,002 partners, 502,000 traders, 20,060,004 clicks (2.5–2.9 million a
month by the end), 1.19 million platform events and 13.9 million rows of daily totals. The example
targets (200 clicks a second, 50 platform events a second) are Funded Beyond's to confirm (open item
1.47); what one server of each program carries is below, so the number of servers can be worked out
from the confirmed figures.

**What one server carries (measured)**

| Part | Measured | Notes |
|---|---|---|
| Tracker | 200 clicks/s from one server: p50 24 ms, p95 475 ms, none dropped | about 93% of one core; 4 database queries a click |
| Events API | about 20 events/s from one server; three reached 27.6/s with the computer full | about 95 ms of API time and 120 ms of database time an event: 50/s needs about 5 API cores and 6+ database cores (open item 5.131) |
| Both at once (5 minutes) | 105 clicks/s and 19.6 events/s | 5,867 events, none missing, none twice; every click stored |
| Daily totals, ordinary refresh (every `STATS_REFRESH_MINUTES`) | 0.2–21 s | 21 s while traffic is being driven |
| Daily totals, nightly last 35 days (`STATS_REBUILD_HOUR_UTC`) | 13 min for 35 days (2.29 million rows), with traffic and the ordinary refresh going on | runs beside the other jobs (below) |
| Daily totals, every day (a new install or a change of report time zone) | 64.5 min for 366 days, 13.9 million rows | month by month, each in its own transaction; reports stay readable |
| Payment run | 246 s for 5,001 partners | one payment each |
| Competition standings | 17.5 s for 5,001 entries (was 232 s) | reads only the sources its KPIs need |
| Pages (one user, 176 GET pages) | every staff and partner page under 3 s for the biggest partner, except the staff dashboard for 12 months (8.9 s) | staff dashboard for 30 days 2.4 s (was 11.3 s); reports over a year about 2.8 s; the biggest partner's link analytics 2.1 s (was 9.7 s); partner links 0.7 s (was 38 s); a report's drill 0.19 s (was 110–190 s) |

`clicks` is not split by month: at 20 million rows (13 GB) a click is still written in under a
millisecond, and reports read the daily totals. Split it when a month reaches about 20 million clicks
(open item 4.31).

**What to do, in this order**

1. **Size the servers** from the confirmed volumes and the table: a tracker per 150 clicks/s (keep a
   quarter spare), an Events API server per 15 events/s, two of each at least so one can stop.
   Give every server its own `INSTANCE_ID` (for example `web-a`, `web-b`); System health then shows
   each one and says when one of them stops.
2. **Size the database**: each server keeps up to 10 connections, so Postgres's `max_connections`
   must be above 10 × the number of servers plus 10. Give it enough memory that the last two months
   of `clicks` fit (about 2 GB a month at 2.5 million clicks); otherwise the nightly totals read from
   disk (that is why they took minutes here).
3. **Put creatives on shared storage** before a second web server: `FILE_STORAGE=s3` with its bucket
   settings (part 6), or one volume both servers mount (open item 4.20).
4. **Set the limits**: `API_RATE_LIMIT_PER_MINUTE` above the platform's peak per connector (6000 was
   used here for 15–20 events/s); `REPORT_TOTALS_WORK_MEM` (default `128MB`) for the totals rebuild;
   `STATS_REFRESH_MINUTES`, `STATS_REBUILD_HOUR_UTC` and `TIER_SETTLEMENT_MINUTES` at their defaults
   unless the job table below says otherwise.
5. **Run one worker.** The long jobs (daily totals and competitions) run beside the others, so a
   20-minute rebuild no longer holds up emails, payouts or the retry of waiting events. Do not run
   two workers.
6. **Before launch, measure staging the same way** (the tools below), and write the numbers into
   this table.

**How to check it worked**

- Fill a staging database (never production): `psql -f scripts/load/fill.sql` with its variables
  for the sizes, then `npx tsx scripts/load/setup.ts` from `apps/web` (a connector key and the
  biggest partner). `scripts/load/empty.sql` removes it all.
- Drive it: `TRACKER_URL=<tracker 1>,<tracker 2> API_URL=<api> node scripts/load/drive.mjs --seconds 300 --clicks 200 --events 50 --connector <key file> --out run.json`.
  It reuses connections as a load balancer does (`--sockets`); events that get no answer or a 5xx are
  sent again with the same IDs for `--retry-for` seconds, as the platform would.
- Count: `npx tsx scripts/load/check.ts run.json` from `apps/web`. `events_missing`,
  `events_stored_twice` and `commissions_doubled` must be 0, and `clicks_stored` equal
  `clicks_with_click_id`.
- Pages: `LOAD_OUT=pages.json npx vitest run --project load tests/load/pages.test.ts` times every
  GET page for staff and the biggest partner; jobs:
  `npx vitest run --project load tests/load/jobs.test.ts` (with `LOAD_FULL_REBUILD=1` also the
  hour-long rebuild of every day). `npx tsx scripts/load/sources.ts` times each source of the totals
  for one month, `npx tsx scripts/load/standings.ts <competition id>` one competition's standings, and
  `npx tsx scripts/load/health.ts` prints what System health says.
- In the browser: `LOAD_WALK=1 npx playwright test tests/e2e/capacity.spec.ts`.

**When a part is slow or down**

Each of these was stopped on purpose under traffic (100 clicks/s and 15 events/s, or 50 and 5) and
started again; after each, nothing was missing or counted twice.

| Stopped | What happens | What monitoring says | What to do |
|---|---|---|---|
| One tracker of two | the load balancer sends clicks to the other; none lost | after 3 minutes System health shows "Tracker: 1 of 2 servers stopped answering", an incident is opened and staff are told; closed by itself when it answers again | start it again; nothing to replay |
| The worker | emails, payouts, the retry of waiting events and the totals wait; nothing is lost | after 3 minutes "Worker: stopped answering", staff told | start it; it catches up by itself (waiting events at about 120 a minute, 500 a round) |
| One web server of two | the other answers | after 3 minutes "Web app: 1 of 2 servers stopped answering" | start it again |
| The database (2 and 4½ minutes) | the tracker still sends visitors to the landing page with the partner's code in the link, but those clicks are not counted (12,810 of 48,000 in the 2 minutes; open item 5.132); the Events API answers 500 and the platform sends again: every event was stored once; programs reconnect by themselves | after 3 missed checks a minute apart the web app emails staff "Database: does not answer since …", then "Database: answers again" (each web server sends its own copy, open item 5.133); job results from the outage are written when it is back | bring the database back; then check System health is green and that the platform's sender has retried (the Events API's backlog clears in a few minutes) |

**How to undo it**

- More servers: stop the added ones with a normal stop (SIGTERM, as an orchestrator does): a server
  stopped that way says so and is not reported as lost; one that vanishes without it is reported
  for a day.
- A setting: put back its previous value and restart the program.
- The 0055 indexes (step 5.3): `migrate deploy` added them; dropping them makes the pages and jobs
  above slow again, so undo only by restoring the previous release with its database backup.
- Test data: `psql -f scripts/load/empty.sql` on the staging database.

**Settings named in this part** (values only in the secret store or the deployment): `INSTANCE_ID`,
`FILE_STORAGE`, `API_RATE_LIMIT_PER_MINUTE`, `REPORT_TOTALS_WORK_MEM`, `STATS_REFRESH_MINUTES`,
`STATS_REBUILD_HOUR_UTC`, `TIER_SETTLEMENT_MINUTES`, `CONNECTOR_TICK_SECONDS`, `SYSTEM_ALERTS`.


## 4. Backups, restore, monitoring and alerts

Written by step 5.4. Every setting named here is in [`DEPLOY.md`](DEPLOY.md), with what it does and
when a program refuses to start because of it.

**What is backed up, and how**

- **The database, to any moment.** The database copies every finished part of its change log
  (WAL) into the backups within a minute (`archive_timeout=60`), even when little is written. Once a
  night (`BACKUP_HOUR_UTC`, default 01:00 UTC) the `backup` service makes a full copy
  (`pg_basebackup`). Together they bring the database back to any moment since the oldest full copy
  kept (`BACKUP_KEEP_DAYS`, default 14), or to a named restore point.
- **The documents and the creatives**, with that night's full copy (one archive per night). The
  documents are already encrypted.
- **A second, readable copy of the database**, every night with the full copy
  (`text/<stamp>.sql.gz`, plain SQL from `pg_dump`, kept `BACKUP_TEXT_KEEP_DAYS`, default 30; `0`
  turns it off). Every table: partners, traders, staff, sales, commissions, payouts, settings and
  the audit log. It is smaller than the full copy (no indexes, no empty space), opens in any text
  editor and loads into any Postgres 17 or later, and it does not depend on the full copy or the
  change log, so it is the fallback if those are ever damaged. It brings back last night only, not
  any moment. It holds personal data and password hashes like the rest; the fields that are always
  encrypted (payout details) stay encrypted in it and need the same `DATA_ENCRYPTION_KEYS`. It is
  also made with `DATABASE_BACKUPS=managed`.
- **Away from the server:** after each full copy and every `BACKUP_COPY_MINUTES` (default 5)
  the service runs `BACKUP_COPY_COMMAND`, which copies the backups folder to storage elsewhere.
  Until that is set, System health warns that the backups are on this server only.
- Postgres's own tools only (in the `postgres:17-alpine` image): `deploy/backup/backup.sh`,
  `deploy/backup/restore.sh`, and the overlay `deploy/backup/docker-compose.backup.yml`, which turns
  the copying on for the `db` service and adds the `backup` and `restore` services.
- **With a database provider that keeps its own backups** with point-in-time recovery (a managed
  Postgres): set `DATABASE_BACKUPS=managed`. Restoring the database then follows the provider's
  steps, and the `backup` service copies only the files. System health watches only that copy.

**Measured (step 5.4)**

Measured on a tenth of launch-plus-a-year: 1.45 GB of database, 2,000,000 clicks, 122,396 platform
events, 27,434 commissions and 501 payments. It was filled with `scripts/load/fill.sql`, then
driven through the Events API (2,700 and then 1,800 sales) with a payment run between.

| What | Time | Notes |
|---|---|---|
| Nightly full copy | 58 s | 362 MB (about 4 to 1); the files archive with it |
| Change log while 15 sales a second came in | each part copied within a minute | 9 minutes of it: 65 parts, 179 MB compressed; no failures |
| Copy away (to another volume, standing in for storage elsewhere) | 6 s for 541 MB | a real network is slower: about 1 minute at 10 MB/s |
| Drill restore onto an empty server, to restore point 1 (before the payment run) | 51–55 s until open | unpack 15–16 s, replay of the change log 29–31 s |
| The same to restore point 2 (after the payment run) | 55 s | 501 payments back, each one checked |
| The same to the last moment copied | 60 s | the 1,800 later sales back too |
| **Real server: fetch the backups back, restore onto its empty volumes, start its database** | **69 s** | fetch 5–7 s, restore 60 s, the database service up 2–3 s; backups on again straight away (new timeline 2), the next full copy 73 s |
| Checking the money after each restore | 16–170 s | the same counts and sums as before, and every nightly check passed (two-sided entries, balances, commissions, payments, daily totals) |

**The time written down:** with the backups fetched from storage elsewhere, the database is open
again **within 1 hour** and the money is checked **within 1½ hours** of starting. **At most 6
minutes of changes are lost** when the whole server is lost: the change log is copied within a
minute and copied away every 5 minutes. At most 1 minute is lost when the server's disk survives.

At full size, about 22 GB, the parts grow as follows:
- unpacking grows with the database, to about 4 minutes;
- fetching grows with the network, about 9 minutes for 5.5 GB at 10 MB/s;
- the replay grows with the changes since the last full copy. It ran at about 30 MB/s here, so a
  day's change log of 20–40 GB takes about 11–22 minutes;
- the money check takes a few minutes.

These targets are examples for Funded Beyond to confirm (open item 1.51). The test is repeated at
full size on staging before launch (part 8).

**What to do, in this order**

1. **Choose where the backups go, with Funded Beyond's yes.** Pick a storage service in another
   provider or region than the servers. Turn on versioning or object lock there, so that someone on
   the server cannot delete the copies already made.
   - Encrypt on the way. The full copy is not encrypted, except for the fields that are always
     encrypted (payout details, documents, connector credentials).
   - Set `BACKUP_PRUNE_COMMAND` too, or the copies away only grow: it runs after the nightly copy
     has gone away, once a week (`BACKUP_PRUNE_WEEKDAY`, 1 Monday … 7 Sunday, default 7, or
     `daily`), e.g. `restic forget --quiet --host <name> --keep-within 30d --prune`. Keep it longer
     than `BACKUP_KEEP_DAYS`. A failure is logged and tried again; `backup.sh prune` runs it by hand.
   - Set `BACKUP_COPY_COMMAND` to the tool's command, e.g. `restic backup /backups` (restic
     encrypts), or `rclone sync /backups <remote>:` with an encrypting remote.
   - The tool and its own secrets go into the `backup` service: add the tool to an image built on
     `postgres:17-alpine`. The tool and the storage are open item 1.50.
   - Or, with a managed database, set `DATABASE_BACKUPS=managed`, and the command copies only the
     files.
2. **Keep the secrets apart from the backups.** These go into a password manager or secret store
   that two people can open, never into the backup storage:
   - `DATA_ENCRYPTION_KEYS` (without it a restored database cannot read payout details, documents
     or connector credentials);
   - `BETTER_AUTH_SECRET`, `IP_HASH_SECRET` and `LEAD_HASH_SECRET`, the VAPID keys, and the
     database password.
3. **Turn the backups on:**
   `docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml up -d`.
   The database restarts once, now copying its change log, and the `backup` service makes its first
   full copy straight away.
   - For a database created before this overlay, allow the `backup` service to copy it, once:
     `docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml exec db sh /scripts/allow-replication.sh`.
   - On another Postgres, the user in `DATABASE_URL` needs `REPLICATION`
     (`ALTER ROLE fb REPLICATION`).
4. **Before every release and every risky change**, make a full copy and mark the moment:
   - `docker compose ... exec backup sh /scripts/backup.sh now`;
   - `psql -c "select pg_create_restore_point('before-<release>')"`.
   - This covers migration 0013 on a database that held Refferq data (open item 3.9). The restore
     can then go back to exactly `name:before-<release>`.
5. **Set up the outside watch and the alerts** (below), and choose how long old data is kept
   (below).
6. **Every three months, restore onto an empty test server** (*How to check it worked*), and write
   the times into the table above.

**How to check it worked**

- System health → **Backups**:
  - "Backups: the database's change log" shows "Copied up to 1 minute ago".
  - "Backups: the nightly full copy" shows "Made … ago (size), and copied away".
  - If the change log is not being copied, if copying fails, if the nightly copy is late (26
    hours) or failed, or if it stays on this server, the line turns red or amber. Staff who may see
    System health are told (below).
- `docker compose ... exec backup sh /scripts/backup.sh list` lists the full copies, the files
  archives and the number of change-log parts.
- **The restore drill** runs on a separate empty server and never touches production or its
  backup storage:
  1. Fetch the backups into a volume (`fb-backups` here) with the reverse of `BACKUP_COPY_COMMAND`
     (read-only access is enough).
  2. Run:
     `docker run -d --name restore-drill -p 127.0.0.1:5433:5432 -v restore-data:/var/lib/postgresql/data -v fb-backups:/backups:ro -v <repo>/deploy/backup:/scripts:ro -e RESTORE_TO=latest postgres:17-alpine sh /scripts/restore.sh`
     - `RESTORE_TO` takes `latest`, a moment (`"2026-12-25 05:54:00+00"`) or `name:<restore point>`.
     - The drill server does not copy its own change log anywhere.
  3. When `docker logs restore-drill` shows "ready to accept connections" after "redo done", run
     `DATABASE_URL=<drill> npx tsx scripts/ops/money.ts check` from `apps/web`. Every line must say
     "ok", and it exits 0.
  4. To check that nothing is missing, take a fingerprint on a quiet server before the copy
     (`money.ts fingerprint > before.json`, the counts and sums of the money tables per brand). Make
     a restore point at the same moment, restore to it, and run `money.ts check before.json`. It
     prints any count or sum that differs.
  5. Write the times into the table above, then remove the drill container and its volume.

**When a restore is needed**

1. **Stop the programs** (web, tracker, Events API, worker) so nothing writes.
   - If only the data is wrong (a bad release, a mistaken change), choose the moment just before
     it: `RESTORE_TO=name:before-<release>`, or a time from the audit log.
   - Keep the old server and its volumes until the new one is checked: the restore only writes onto
     empty volumes and refuses any other.
2. **A new server, or empty volumes**, with the same settings from the secret store and the same
   `DATA_ENCRYPTION_KEYS`.
3. **Fetch the backups back into its `backups` volume:**
   `docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml run --rm --no-deps --entrypoint sh backup -c "<the reverse of BACKUP_COPY_COMMAND>"`.
4. **Restore:**
   `RESTORE_TO=latest docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml --profile restore run --rm restore`.
   - It unpacks the newest full copy made before that moment, replays the change log to it, and
     puts the documents and creatives back.
   - It files the new timeline's history file with the backups, stops the database cleanly, and
     ends with "done in …s". It gives up after `RESTORE_WAIT_MINUTES` (default 240).
5. **Start everything as usual:** `docker compose -f docker-compose.yml -f deploy/backup/docker-compose.backup.yml up -d`.
   The database copies its change log again (as timeline 2). Then make a full copy at once:
   `... exec backup sh /scripts/backup.sh now`.
6. **Check:**
   - `npx tsx scripts/ops/money.ts check` must pass;
   - System health is green;
   - a staff page and a partner page open.
   - If the moment chosen was earlier than the loss, start a full re-read of the trading platform
     (the worker does one nightly at `CONNECTOR_FULL_SYNC_HOUR_UTC`). Sales made after that moment
     are then read again from the platform.

**Restoring from the readable copy** (when the full copies or the change log cannot be used, or to
look at last night's data elsewhere):

1. An **empty** database on Postgres 17 or later (a new server's `db`, or a database created for
   the purpose: `createdb <name>`).
2. `gzip -dc <stamp>.sql.gz | psql -v ON_ERROR_STOP=1 "<that database's address>"`. It creates the
   tables and loads every row; it stops at the first error.
3. **Check:** `npx tsx scripts/ops/money.ts check` against it passes. Measured 2026-12-27 on the
   development database (109 MB, 171 tables, 107,295 rows): a 4.5 MB copy in 5 s, loaded into an
   empty database with no error, every table's count the same (the one row more in the original was
   the backup's own System health row, written after the copy). On staging (nearly empty, 2026-12-27): 60 KB, beside a 4.6 MB full copy.
4. Then, as above, step 5 and 6 (start, a full copy at once, the checks), with the sales after
   last night read again from the platform.

**Logs, traces and metrics (open item 1.31)**

- **Logs:** every program writes JSON lines to standard output, without personal data. The server
  or the hosting service collects them, for example with `docker logs` or the provider's log
  service. `LOG_LEVEL` sets how much (default `info`).
- **Traces and metrics:** set `OTEL_EXPORTER_OTLP_ENDPOINT` to an OpenTelemetry collector, a hosted
  one or one of our own, chosen with Funded Beyond's yes. Put its key in `OTEL_EXPORTER_OTLP_HEADERS`.
  - Nothing is sent without the endpoint.
  - `OTEL_TRACES_SAMPLER_ARG` sets the share of traces sent, and `DEPLOYMENT_ENVIRONMENT` names
    staging or production.
  - They are for finding slow parts; the system works without them.

**The outside watch (open item 3.54)**

An outside uptime service checks every minute, from two places or more:
- `https://<app>/api/health` (the web app, 200 when its database answers);
- `https://<tracker>/health`;
- `https://<events api>/health`;
- and that the certificates are not about to expire.

After two or three failures it tells the people on call by SMS or phone, as well as by email.

It sees what System health cannot: the whole site down, the address or the proxy broken, or the
mail server gone, which is how System health itself tells staff.

The proxy in front of the web app must let event streams through for `/api/affiliate/live` and
`/api/admin/live`: no buffering, and a read timeout over 30 seconds (open item 3.57).

**Who is told about what (open item 3.56)**

| What happens | Who is told, and how |
|---|---|
| A part stops or falls behind (a server, the worker, a job), the backups fail or are late, or the nightly money check finds a difference | System health opens an incident and tells the staff whose role may "See System health": the bell, push, email, and the Slack or Discord channels set up for system alerts (Integrations). The incident closes itself, and they are told, when the part is well again |
| The database does not answer | the web app tells the same staff and channels without the database (the last list it read), then again when it answers |
| The whole site, the server or its mail is down | only the outside watch, to the people on call |
| A program refuses to start (a setting) | its log says why, one line per setting; the orchestrator and the outside watch see that it is not running |

To add people, give their role "See System health" (Staff & roles). To add a channel, connect Slack
or Discord under Integrations and choose system alerts.

**How long data is kept**

| Data | Kept |
|---|---|
| The audit log | for ever: nothing may change or delete it (a database trigger), not even the app |
| Money: commissions, the books, payments | for ever |
| Clicks, banner views, platform events, emails, postback and webhook deliveries, notifications | for ever, for now; how long is Funded Beyond's decision (open item 1.52) |
| Calls to the public API (usage log) | 90 days |
| Slack and Discord alert messages | 30 days |
| Records of servers that stopped answering | 30 days |
| Passed nightly money checks | 400 days; failed ones for ever |
| Leads' names, emails and phones | the brand's lead setting (erased after it) |
| Full copies in the backups | `BACKUP_KEEP_DAYS` here; elsewhere by the storage's own rules |

If Funded Beyond decides to keep the audit log for a limited time only (open item 3.14), a database
administrator removes the old rows once a year:
1. Make a full copy first.
2. In one transaction, as the table's owner:
   `BEGIN; ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only; DELETE FROM audit_logs WHERE created_at < now() - interval '<N> years'; ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only; COMMIT;`
3. Write down who did it and when.

The trigger is back on at the end of the transaction, even if something fails half way.

**How to undo it**

- **The backups:** start without the overlay (`docker compose up -d`). The database restarts
  without copying its change log, and the backups made so far stay in the volume and in storage
  elsewhere. In production System health then says the backups are missing, as it should.
- **A restore that went wrong:** the old server and its volumes are untouched. Start the old server
  again, or empty the new volumes (`docker compose ... down -v` on the new server only) and restore
  again.
- **Deleted audit rows** come back only from a backup made before the deletion (a drill restore to
  that moment, and copying the rows across).

**Settings named in this part:**
- the backups: `DATABASE_BACKUPS`, `BACKUP_DIR`, `BACKUP_FILES`, `BACKUP_KEEP_DAYS`,
  `BACKUP_HOUR_UTC`, `BACKUP_COPY_COMMAND`, `BACKUP_COPY_MINUTES`;
- the restore: `RESTORE_TO`, `RESTORE_FILES_TO`, `RESTORE_THEN`, `RESTORE_WAIT_MINUTES`;
- the secrets kept apart: `DATA_ENCRYPTION_KEYS`;
- monitoring: `LOG_LEVEL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`,
  `OTEL_TRACES_SAMPLER_ARG`, `DEPLOYMENT_ENVIRONMENT`, `SYSTEM_ALERTS`;
- the worker: `CONNECTOR_FULL_SYNC_HOUR_UTC`.

---

## 8. Launch setup and acceptance

### A. Deploying staging and production (Coolify)

Written in step 5.8 (2026-12-26). Every setting named here is in [`DEPLOY.md`](DEPLOY.md).

**What runs where**

| | Staging | Production |
|---|---|---|
| Portal and back office (`web`) | `https://affiliates-staging.fundedbeyond.com` | `https://affiliates.fundedbeyond.com` |
| Tracking links (`tracker`) | `https://go-staging.fundedbeyond.com` | `https://go.fundedbeyond.com` |
| Events API and webhooks (`api`) | `https://affiliates-api-staging.fundedbeyond.com` | `https://affiliates-api.fundedbeyond.com` |
| Images | `IMAGE_TAG=main`: the latest commit that passed CI | `IMAGE_TAG=<commit>`: one tested commit, changed on purpose |
| Email | only to `EMAIL_ONLY_TO` (`@fundedbeyond.com`) | to everyone |
| Virus scanner | off (`UPLOAD_SCAN=off`, `CLAMAV_REPLICAS=0`) | on (`clamav`, about 3 GB) |
| Memory limits | about 6 GB in all | about 12 GB in all, with the scanner |

- **One server** (Funded Beyond's KVM 8: 8 cores, 32 GB, 400 GB disk) runs both, next to the LMS
  (its own staging and production). Coolify runs each environment as its own resource, from
  `deploy/coolify/docker-compose.yml`, with its own database, files, backups and secrets. Nothing of
  the LMS is touched.
- **The addresses are one level below `fundedbeyond.com`** (`affiliates-staging`, not
  `affiliates.staging`), so Cloudflare's free certificate covers them. The tracking name has no
  "track", "affiliate" or "click" in it: ad blockers block those.
- **The images** are built and tested by CI (`.github/workflows/ci.yml`, job `images`), and only
  then published to GitHub's registry as `ghcr.io/<owner>/fb-affiliates-{migrate,web,tracker,api,connector,postgres}`,
  tagged with the commit and `main`. The server builds nothing. One web image serves every
  environment: the addresses are read when it starts (`APP_URL` → `BETTER_AUTH_URL`, `TRACKER_URL`,
  `API_URL`).
- **Limits of one shared server.** If the server fails, the LMS, staging and production stop
  together; the backups copied away (part 4) are what bring production back on another server. The
  full-size load test (part 3, 5 or 6 cores at 50 sales a second) and full-size restore drills
  are **never run on this server once production is live**: rent a server for a few hours instead.
  If the volumes grow past what part 3 measured, production's database moves to a server of its own.

**What Funded Beyond does (once)**

1. **GitHub:** the repository (`github.com/VedantGit7/fb-affiliates`, created 2026-12-26; public for now, private later), with Actions on. The images it
   publishes must be readable by the server: they are public while the repository is (checked
   2026-12-27: `ghcr.io/vedantgit7/fb-affiliates-*` pull without a login). When the repository goes
   private, give Coolify a registry login with a token that can only read packages.
2. **Cloudflare:** the DNS records below, and its settings.
3. **Coolify:** two resources (staging first). The settings and secrets are typed into Coolify,
   never into chat, a document or the repository.
4. **Email:** one account at each free service (Brevo, Mailjet, SMTP2GO, Resend: **one account per
   service**, several accounts at one service break its terms), the sending domain
   `mail.fundedbeyond.com` verified at each, and their sign-ins typed into Admin → Email services.
5. **Backups away:** a Cloudflare R2 bucket and a key for that bucket only (open item 1.50).
6. **Outside watch:** a Better Stack (or UptimeRobot) account, free plan.

**In order (staging first; production the same way with `production.env`)**

1. **Look at the server first, changing nothing:** `nproc; free -h; df -h /; docker stats
   --no-stream`, and how the LMS is reached (`ss -tlnp`, Coolify's proxy). Write down what the LMS
   uses. Staging and production together need about 18 GB of memory at their limits and, at full
   size, about 100 GB of disk (the database and 14 days of backups); with less free, lower the
   limits in `staging.env`.
2. **Push to `main`; CI passes;** the job `images` ends with *Published
   ghcr.io/<owner>/fb-affiliates-*:<commit>*.
3. **Cloudflare DNS:** for each of the three names, an `A` record to the server's address,
   **proxied** (orange cloud). SSL/TLS: **Full (strict)**; Always Use HTTPS; minimum TLS 1.2.
   Caching: a cache rule that **bypasses** the cache for `go-staging`, `affiliates-api-staging` and
   everything on `affiliates-staging` except `/_next/static/*` and `/cr/*` (a tracking link's
   redirect, the API and signed-in pages must never be served from the cache).
4. **Coolify** (Coolify Cloud, `app.coolify.io`; seen 2026-12-27): the server is `hostinger-mumbai-2`
   (Traefik with Let's Encrypt, as the LMS uses; `hostinger-mumbai-prod` is an old entry that cannot be
   reached; leave it). The LMS is the project *Atlas LMS* (environments `staging` and `production`):
   do not open or change it. Make a project of our own, *Funded Beyond Affiliates*, with environments
   `staging` and `production`. In `staging`: New resource → Public repository → this repository,
   branch `main`, build pack *Docker Compose*, file `/deploy/coolify/docker-compose.yml`, server
   `hostinger-mumbai-2`. As Coolify Cloud shows it (staging, 2026-12-27):
   - New resource → *Public Git Repository*; destination: the `coolify` network (not the LMS's
     `atlas-*` networks); repository `https://github.com/VedantGit7/fb-affiliates`.
   - Its scan picks the root `docker-compose.yml` (the one for local development, which builds from
     source): open *Docker Compose File* and pick `deploy/coolify/docker-compose.yml`, until
     *Resolved file* reads `/deploy/coolify/docker-compose.yml`. Base directory `/`.
   - Each domain is added with *Add domain* (service, domain, port). Coolify warns *Unrecognized
     internal port*: the programs do listen there (web 3000, tracker 3200, api 3300): *Use this port
     anyway*. It then adds a `www.` copy of each name by itself: delete those three (untick *Also
     delete the DNS record*; there is none), since they have no DNS record and Cloudflare's free
     certificate does not cover them.
     **Seen for production (2026-12-28):** the *Remove domain?* box has *Also delete the DNS record*
     **ticked** by default: untick it each time. Resource `fb-affiliates-production`.
   - Coolify lists only the settings it finds in the services' `environment`; `IMAGE_PREFIX`,
     `IMAGE_TAG`, `CLAMAV_REPLICAS` and the memory sizes are added as extra lines.
   Then:
   - Domains: `web` → `https://affiliates-staging.fundedbeyond.com:3000`, `tracker` →
     `https://go-staging.fundedbeyond.com:3200`, `api` → `https://affiliates-api-staging.fundedbeyond.com:3300`
     (the port after the name only tells Coolify's proxy which port inside; visitors use 443).
   - Environment variables (Developer view): the lines of `deploy/coolify/staging.env`. The developer view
     also shows the secrets Coolify made: change only these lines, and do it without reading the rest
     out loud or into a document. Coolify makes `SERVICE_PASSWORD_64_POSTGRES`, `SERVICE_REALBASE64_32_DATAKEY`
     and the `SERVICE_HEX_64_*` secrets itself, once, and keeps them. If any of them was seen (on a
     screen share or a screenshot), replace it before the first deploy with a new random value of the
     same form (64 letters and digits; 32 random bytes in base64; 64 hex digits). After the first
     deploy, never change them: the database password and the data key are then in use.
   - **Copy the database password and the data key into the password manager now** (the key is
     `DATA_ENCRYPTION_KEYS`, `k1:` and the data key): without them the backups cannot be read
     (part 4).
   - Deploy. `migrate` runs and stops (that is right); the others turn healthy.
5. **Only Cloudflare reaches the web ports.** The programs read the visitor's address from
   Cloudflare's header (`TRUSTED_IP_HEADERS=cf-connecting-ip`); anybody reaching the server
   directly could make that header up. Choose one, after checking the LMS is also behind Cloudflare:
   - **A Cloudflare Tunnel** (Coolify supports it): ports 80 and 443 closed to the internet.
   - **A firewall rule** that lets 80 and 443 in only from [Cloudflare's addresses](https://www.cloudflare.com/ips/).
     Docker's published ports pass by `ufw`: the rule goes in iptables' `DOCKER-USER` chain.
   **Already in place (seen 2026-12-27):** the server's Hostinger firewall group lets 80 and 443 in
   only from Cloudflare's addresses, and SSH only from a short list. It sits outside the server, so
   Docker cannot pass by it. Only the check below is left, once staging is up.
   Staging keeps search engines out by itself (`DEPLOYMENT_ENVIRONMENT` is not `production`):
   its `/robots.txt` reads `Disallow: /` and every answer carries `X-Robots-Tag: noindex, nofollow`.
   Cloudflare's *managed robots.txt* (on for the zone) puts its own rules, which allow search
   engines, in front of the app's; the header still holds, so keep it. Check:
   `curl -sI https://affiliates-staging.fundedbeyond.com/login | grep -i x-robots-tag`.
   Check: `curl -k --resolve affiliates-staging.fundedbeyond.com:443:<server address> https://affiliates-staging.fundedbeyond.com/api/health`
   from outside must **fail**, and the same through Cloudflare (without `--resolve`) answers `ok`.
6. **The first admin**, from Coolify's terminal on the `web` container:
   `node apps/web/cli/create-admin.mjs --email <their email> --name "<name>" --print-link`. They
   open the link, choose a password and turn on two-step sign-in. They copy the database password
   (`SERVICE_PASSWORD_64_POSTGRES`) and the data key (`SERVICE_REALBASE64_32_DATAKEY`, used as
   `DATA_ENCRYPTION_KEYS=k1:<key>`) from Coolify's environment variables into the password manager.
   Then, in Admin → Brands, the brand's **Portal address** (it starts as `fundedbeyond.com`) and
   **Tracking address** become this copy's own names: `affiliates-staging.fundedbeyond.com` and
   `go-staging.fundedbeyond.com` (production: `affiliates.` and `go.`). Check:
   `/robots.txt` names the portal's own `sitemap.xml` (production; staging lets nothing be read).
7. **Email services:** Admin → Email services → Add a service, for each account, in the order to
   use them; *Send test email* on each, then switch it on. Each service's domain page gives its DNS
   records for `mail.fundedbeyond.com` (DKIM, and its SPF include or return path): add exactly those
   in Cloudflare, **not proxied**. One SPF record only, with at most 10 lookups in all. Add a DMARC
   record (`_dmarc.mail.fundedbeyond.com`, `v=DMARC1; p=none; rua=mailto:<a mailbox>` to start).
   Set the brand's sender in Admin → Brands to the address the services verified.
   What is already in the `fundedbeyond.com` zone (seen 2026-12-27), left as it is: the inbox at
   Microsoft 365 (MX, `autodiscover`); ZeptoMail for `fundedbeyond.com` and `academy.` (the LMS);
   a Brevo account already verified for `fundedbeyond.com` (`brevo1/2._domainkey`, `brevo-code`),
   used lightly by the LMS, whose sign-in was not found; one SPF record and a DMARC record
   (`p=none`) on the root, which also covers `mail.`. So: no new Brevo account (it would be a second
   one for the company); add `mail.fundedbeyond.com` to the existing one if its sign-in turns up,
   without touching its keys or the root domain (the LMS uses them), and cap it in Email services
   below its 300 a day so the LMS keeps room. The `mail.` records never touch the root's SPF.
   **Set up for staging (2026-12-28): Brevo**, in a Brevo account of Funded Beyond's that is not the
   LMS's (the LMS's account and keys were not touched). Domains → Add a domain → `mail.fundedbeyond.com`,
   no branded subdomain, *Individual DNS records*, *Manual*; in Cloudflare the `brevo-code` TXT on
   `mail` and the CNAMEs `brevo1._domainkey.mail` / `brevo2._domainkey.mail` (DNS only); *Verify*, then
   *Authenticate*. Senders → Add sender `partners@mail.fundedbeyond.com` (verified at once, as the
   domain is). SMTP & API → SMTP key (made by Funded Beyond, typed into the back office only). In
   Email services: SMTP server `smtp-relay.brevo.com`, port 587, *TLS from the start* off, User the
   SMTP login Brevo shows, the key as password, **Send as `partners@mail.fundedbeyond.com`**, 300 a
   day. A sender Brevo has not verified is refused with *451 Invalid from*.
   **Added for staging (2026-12-28): ZeptoMail**, second after Brevo, in the ZeptoMail account the
   LMS uses (zeptomail.zoho.in; its credits are shared with the LMS). Agents → *Add agent*
   `fb-affiliates-staging` (not sandbox) → *Associate Domain* `fundedbeyond.com` (already verified,
   no new records). Configuration → Email → `fundedbeyond.com` → the sender `no-reply@fundedbeyond.com`
   → its pencil → add our agent beside the LMS's (an address can be listed once only; never remove
   the LMS's agent). The agent's SMTP/API tab: server `smtp.zeptomail.in`, 587, user `emailapikey`,
   password its *Password 1* (our agent's own; deleting it leaves the LMS alone). In Email services:
   *Other (SMTP)*, those details, **Send as `no-reply@fundedbeyond.com`**, no limits. Check the
   agent's Logs for *Delivered* after *Send test email*.
   **Production (2026-12-28): ZeptoMail only**, the same steps with agent `fb-affiliates-production`. In
   *Add agent*, untick *Apply all sender addresses under the associated domains* (ticked by default):
   the agent should send only as `no-reply@`, added to that sender beside the others. No Brevo for
   production for now (one Brevo account would serve both copies, 300 a day in all).
8. **The outside watch:** in Better Stack, a monitor for each address, every 3 minutes, expecting
   200: `https://affiliates-staging.fundedbeyond.com/api/health`,
   `https://go-staging.fundedbeyond.com/health`, `https://affiliates-api-staging.fundedbeyond.com/health`;
   certificate expiry warned 14 days before; alerts to the team's email and the phone app (or
   Telegram or Discord). It tells what System health cannot: that the whole site or server is down.
   **Set up for staging (2026-12-27):** Better Stack, free plan. The account (and so the alerts and
   the emailed sign-in links) uses the alerts mailbox Funded Beyond chose, set under Account settings →
   E-mail; the address is kept in Better Stack, not in this repository. On the free plan only the
   account owner gets alerts: a second person who receives them is a paid *Responder* licence. Three monitors, every 3 minutes from four regions, an incident after 1 minute of
   failing, alerts by email: *Staging portal* (`/api/health` must contain `"db":"up"`, so a
   database that is down alerts too), *Staging tracking links* and *Staging Events API* (any answer
   that is not 2xx). The free plan has no certificate-expiry alerts; Cloudflare renews its own
   certificate, and a lapsed one on the server makes the addresses fail, which these monitors
   catch. Add push alerts with Better Stack's phone app, so an alert arrives when email does not.
   Check: the monitors show *Up*, and an alert reaches the inbox. *Send test alert* failed for the
   new account, so test with a temporary monitor on a missing page (`/alert-test-not-a-page` answers
   404): within a minute it is *Down*, its incident log says *Sent an email to*, and the email
   arrives; then remove that monitor (Configure → Remove). Undo: pause or
   delete the monitors in Better Stack.
   **Set up for production (2026-12-28):** the same three with the same settings, named *Production
   portal*, *Production tracking links* and *Production Events API*, on the three production addresses.
9. **Backups away: Backblaze B2** (chosen 2026-12-28, open item 1.50; any S3-compatible storage
   works the same way, Cloudflare R2 included). B2's free plan: 10 GB, no card; when it is full,
   uploads stop (System health then says the copy failed) until a card is added or old copies go.
   - **Funded Beyond, in B2:** create the account (pick a region away from the server's; it cannot
     be changed later). Buckets → *Create a Bucket*: a name such as `fb-affiliates-staging-backups`,
     **Private**, Object Lock off. Its *Lifecycle Settings*: **keep prior versions for 30 days**, so a
     copy deleted from the server stays 30 days more and old space is still freed. Application
     Keys → *Add a New Application Key*: access to **that bucket only**, **Read and Write**. B2 shows
     the *keyID* and the *applicationKey* once: keep both in the password manager.
   - **A restic password:** made in the password manager, kept there with the B2 key, for two
     people. Without it the copies away cannot be read; never in this repository or the bucket.
   - **In Coolify** (the secrets typed by Funded Beyond): `BACKUP_S3_ACCESS_KEY_ID` = keyID,
     `BACKUP_S3_SECRET_ACCESS_KEY` = applicationKey, `RESTIC_PASSWORD`. Not secret:
     `RESTIC_REPOSITORY=s3:https://<the bucket's Endpoint>/<bucket>` (the Endpoint is on the bucket's
     card, e.g. `s3.eu-central-003.backblazeb2.com`),
     `BACKUP_COPY_COMMAND=restic backup --quiet --host fb-<staging|production> /backups`,
     `BACKUP_PRUNE_COMMAND=restic forget --quiet --host fb-<…> --keep-within <days>d --prune`
     (staging 14, production 30), and on staging `BACKUP_COPY_MINUTES=15` (fewer calls to B2).
   - Redeploy; once, in the `backup` container's terminal: `restic init`, then
     `sh /scripts/backup.sh copy` and `restic snapshots`. Then System health's backups card turns
     green (*and copied away*). Check a restore from B2 as in part 4 (*Restore*), with
     `restic restore latest --target /restore-check`.
   **Set up for staging (2026-12-28):** bucket `fb-affiliates-staging-backups`, B2 EU Central
   (`s3.eu-central-003.backblazeb2.com`), host name `fb-staging`; the store was made with
   `restic init` in the backup container's terminal in Coolify (Terminal → the `backup-…`
   container → Shell). Checked: first copy 58 MiB in 12 s; `restic restore latest --target /tmp/rc`
   then `diff -rq /backups /tmp/rc/backups` showed no difference; `restic check`: no errors;
   `sh /scripts/backup.sh now` ended *copied away: true*.
   **Set up for production (2026-12-28):** bucket `fb-affiliates-production-backups`, same B2 account
   and endpoint, host name `fb-production`, 30 days kept, every 15 minutes; repository `1f3bcec25e`.
   Checked the same way: restore identical (33 files), `restic check` clean, *copied away: true*.

**How to check it worked**

- Every service is healthy in Coolify, and `migrate` exited with 0.
- The three `/health` addresses answer through Cloudflare, with a valid certificate.
- The admin signs in with two steps; Admin → System health is green apart from what is not set up
  yet, and says so (email services, backups away).
- *Send test email* arrives from each service; on staging an email to an address outside
  `EMAIL_ONLY_TO` is in the email log as not sent, with the reason.
- A partner link on `go-staging` sends the visitor on (302), and the click shows in the reports.
- A tracking-link visit from the outside watch's country shows that country (Cloudflare's header
  reached the tracker).

**A release (production)**

1. The commit has passed CI and has been on staging (`main`) without problems.
2. A full copy first (part 4: `backup.sh now` in the `backup` container).
3. In the production resource set `IMAGE_TAG=<commit>`; Redeploy. `migrate` applies the new
   migrations before the programs start.

If a deployment right after CI fails while pulling, with *manifests/sha256:… not found*, GitHub's
registry has not finished publishing the new images yet. Nothing was stopped (Coolify pulls before it
replaces anything), so wait a minute and Redeploy again.

**Who approves sub-affiliates:** Partners → Approval queue, *Partners approve their sub-affiliates*.
On (the default), a partner approves or declines the people who applied through their link, and
staff are told in *Applications*; staff can still decide first. Off, only staff decide. The first
release with it adds migration `0057_sub_approval_by_master` (one column with a default), which the
previous commit also runs with.

**Who sets the split between a partner and their subs:** Partners → Approval queue, *Partners set
their subs' split*, with the highest share they may take (20% unless changed). Off (the default),
only staff set splits, on the sub's Sub-affiliates tab. On, each partner chooses on their
Sub-affiliates page a share for all their subs, groups with a share each, or a share for one sub;
the most specific wins and none goes above the highest share. One partner can be given another
highest share on their own Sub-affiliates tab. A split staff set by hand stays theirs until they
press *Let the master decide*. Turning the switch off, or lowering a highest share, changes the
splits at once from now on and emails each sub whose share changed; commissions already made keep
theirs. The first release with it adds migration `0058_master_splits` (new columns with defaults
and one table; it marks the subs that already have a split as set by staff), which the previous
commit also runs with.

**Adding someone straight under a master:** Partners → *Add sub-affiliate* (or, on the master's
Sub-affiliates tab, *Add a sub*, with that partner already chosen). Enter the name and email and
pick the master from the list (search by name, email, company or code; every status is listed,
only partners within your data scope). The new partner is active at once, gets the usual email to
choose a password, sits under the master from that moment (binary tree too when the programme
places new subs there), and the master gets a notice in their portal (no email). Someone who
already has an account is refused: move them with *Change master* on their own Sub-affiliates tab
instead, which uses the same searchable list. Both *Add partner* and *Add sub-affiliate* take an
optional **phone** (pick the country code, then type the number as dialled at home; the form shows
the number it will save) and an optional **commission plan** of their own from now (only for staff
who may manage plans; without one, the plan for their group, country or the programme applies).
The binary card's *Under* field picks from the same partner list. No migration.

**Phone codes, the add form's other details, and invitations:** phone fields start at UAE +971
(example 50 123 4567). To start them elsewhere, Partners → *Invited* tab → *Phone numbers start
with*. The add forms also take, all optional, the country of residence (it follows the phone code
until you choose one), company, Telegram, group, manager, tags, the language of the invitation,
and a plan of their own from today or a later day (type in the plan list to search it). While you
type, the form says if the email is already in use (it cannot be used again) or if another partner
has the same phone or company (a warning; check it is not the same person). The invitation link
works for 72 hours unless you change it on the *Invited* tab (*How long an invitation link works*,
1 to 168 hours; links already sent keep their time). The *Invited* tab lists everyone who has not
chosen a password yet, with when the last link went and until when it works: press *Send again*
(or select several and *Send invitations again*); the partner's own page has the same button while
they have no password. Sending again ends the older links. To add many sub-affiliates at once, use
Data → Imports → *Partners* with a `master` column (the master's code or email; a master can also
be a row higher up in the same file), and optional `phone` and `company`; check the file first,
then import; *Undo* removes them again. The first release with this runs migration
`0059_invite_link_hours` (two programme settings with defaults), which the previous commit also
runs with.

**Quick wins (6.67):** *Assign a plan* (Commission plans → Assignments) and the plan simulator
find the partner by name, email or code. A partner's *Plans* tab has *Change plan* (a plan of their
own from now or a later time; the one they had ends then) and *End now* on their own assignments.
On the *Invited* tab, *Send invitations again* sends to every selected row in one go (up to 200) and
lists any it could not send to, with the reason. *Reminder before the link stops working* (on by
default, 24 hours before): the worker emails a partner who has not chosen a password once, with the
same link; links that already stopped working get none. Turn it off there (or set `INVITE_REMINDERS=off`
on the worker to stop the job). Staff invitations now last as long as partners' (the same setting).
System health shows the commit that is running, under its title. The site sends HSTS once its
address is https; check with `curl -sI https://affiliates.fundedbeyond.com/login` after the release
(look for `strict-transport-security`). Migration `0060_invite_reminder` adds one programme setting
with a default, so the previous commit runs with it too.

**Menu, search and first steps (6.68):** *Program settings → Staff menu* hides the pages the
programme does not use from everyone's menu (untick, *Save menu*; *Show every page* undoes it). A
hidden page still opens by its link and through the search; nobody gains or loses access. The
*Search* button in the header (Ctrl+K) finds pages and partners. The dashboard shows *First steps*
to staff who may see settings until every step is done; a step the system cannot see can be marked
done, and *Hide this list* removes it (*Program settings → First steps on the dashboard* brings it
back). Partners get their own *Your first steps* on their dashboard, which they can hide and bring
back from their Settings page. Migration `0061_menu_and_first_steps` adds three columns with
defaults, so the previous commit runs with it too.

**My menu, daily summary, approvals and sign-up answers (6.69):** each staff member hides pages
from their own menu under the account menu → *My menu* (*Show every page* undoes it). The daily
summary is turned on per person on *Notifications* (the hour is in their brand's time zone); the
worker job `staff_digests` sends it, and `STAFF_DIGESTS=off` stops it for everyone. *Payouts →
Settings* has *Ask before approving* (on) and *Send on approval* (off): with it on, approving by
someone who may send payments also sends through each method's provider, up to 20 at once; the rest
wait for *Send through providers* as before. Partners get an email when a sale goes to review or is
rejected (they can turn it off under email preferences). The partner import takes a `plan` column;
the partners list has a *Sign-up answers* column and filter, and the export carries the answers.
System health shows the version of every program; after a release each should show the new commit.
Migrations `0062_my_menu` and `0063_staff_digest` only add columns, so the previous commit runs with
them too.

**Promo codes partners ask for (6.70):** the rules are on *Coupons → Settings* (only staff who see
every partner can change them): whether partners may ask, whether requests need approval, whether
masters may make codes for their subs, the limits (highest discount, codes at once, longest life,
uses), the code format and words a code may not contain. A partner's own limits are on their page
(Links tab → *Promo codes*). Waiting requests are on *Coupons → Requests* (the tab shows how many):
approve, changing the discount, dates or uses if needed, or decline with a reason the partner sees.
Staff with `promo.manage` get a bell notice per request (*Promo codes partners ask for* on their
Notifications page) and a line in the daily summary. *Bulk create* makes codes for chosen partners, a
group or a tag from a pattern such as `{CODE}20`, or from a CSV file (`partner,code,discount_type,
discount,max_uses,ends`; *Example file* gives one); it always shows a preview with each line's problem first. To stop
partners asking at once, turn *Partners may ask for codes* off: waiting requests stay for staff to
decide. A code that is paused, ended or used up no longer credits its partner; the sale's reason says
so (*promo code X not counted: …*), and the sale goes to the link or referral code instead. Migration
`0064_coupon_requests` adds a table and columns with defaults, so the previous commit runs with it.

**Why someone cannot sign in (6.71):** open the partner, *Access* tab, *Why can't they sign in?*. The
box at the top says what went wrong and what to do; under it are the facts (password chosen, last
sign-in, newest link, last sign-in email, failed tries) and every sign-in step they took, each with a
*Ref*. When a partner sends a *Ref* from an error, or only an email or a name, type it on
*Troubleshoot* (back office menu, after System health). The usual fixes are one click: *Send a new
password link* (also when they already have a password), *Correct their email address*, *Turn off
two-step sign-in*, or *Message to send them* to copy into a chat. *Too many tries* clears itself
within a minute. A partner who uses Instagram's or Facebook's browser may not stay signed in; the
page tells them to open it in their browser. Partners who use *Having trouble signing in?* reach staff
with `affiliates.view` as a bell notice (*Partners who cannot sign in*), as do 5 failed tries in 30
minutes (Troubleshoot → *Sign-in record*; 0 turns the alert off; the record is kept 90 days by
default). Troubleshoot also explains a promo code's state and why a sale went to a partner.

**Deleting a partner (6.71):** only staff with *Delete partners* (super admin by default). On the
partner's *Details* tab, *Danger zone* → *Delete partner* shows what happens first: removed for good
(nothing attached; *Invite again* opens Add partner filled in) or closed and erased (they have
history). It is refused while money is owed, a payment is in progress, they are a partner in another
brand, or (removing for good) partners sit under them in the binary tree. Choose where their
sub-affiliates go, give a reason and type their partner code. For an invitation not yet accepted,
*Cancel* on Partners → *Invited* does the same. The audit log keeps the code, the way and the reason.
Migration `0065_sign_in_events` adds a table and two columns with defaults, so the previous commit
runs with it.

**How to undo it**

- **A release:** set `IMAGE_TAG` back to the previous commit and Redeploy. Migrations only go
  forward: if the release had a migration, either the old commit still works with it (most do:
  they add), or restore the copy made before the release (part 4).
- **The email services:** switch a service off (or remove it); with none on, the server's own
  `SMTP_*` settings send.
- **Staging:** delete the resource in Coolify with its volumes; DNS records and the watch removed.
  Production is a different resource and is not touched.
- **The firewall or tunnel:** remove the rule (or the tunnel's route) and the server answers
  everyone again; then the visitor's address can be made up, so do it only for a moment.

**Settings named in this part:** `IMAGE_PREFIX`, `IMAGE_TAG`, `APP_URL`, `TRACKER_URL`, `API_URL`,
`DEPLOYMENT_ENVIRONMENT`, `TRACKER_COOKIE_DOMAIN`, `TRACKER_DEFAULT_LANDING_URL`, `EMAIL_FROM`,
`EMAIL_SERVICES`, `EMAIL_ONLY_TO`, `UPLOAD_SCAN`, `CLAMAV_REPLICAS`, `DB_MEMORY`,
`DB_SHARED_BUFFERS`, `DB_EFFECTIVE_CACHE_SIZE`, `DB_MAX_CONNECTIONS`, `WEB_MEMORY`, `WORKER_MEMORY`,
`TRACKER_MEMORY`, `API_MEMORY`, `BACKUP_KEEP_DAYS`, `BACKUP_COPY_COMMAND`, `RESTIC_REPOSITORY`,
`RESTIC_PASSWORD`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `TRUSTED_IP_HEADERS`,
`SIGNUP_COUNTRY_HEADER`, `TRACKER_COUNTRY_HEADER`, and the secrets Coolify makes:
`SERVICE_PASSWORD_64_POSTGRES`, `SERVICE_REALBASE64_32_DATAKEY`, `SERVICE_HEX_64_AUTHSECRET`,
`SERVICE_HEX_64_IPHASH`, `SERVICE_HEX_64_LEADHASH`.

### B. The launch check and acceptance

To come (step 5.8): the launch check on the System page, the staff guides and partner help pages,
and the acceptance script.
