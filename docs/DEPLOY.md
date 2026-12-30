# Deploying: every setting by name

Every setting the programs read, with the programs that read it, its default, and what it does.
**Values go into the server's secret store or its settings file, never into this file or the
repository.** The order of the install, its checks and how to undo it are in
[`RUNBOOK.md`](RUNBOOK.md); this file is the list to fill in.

- **With Coolify** (RUNBOOK part 8) the programs and their settings are in
  `deploy/coolify/docker-compose.yml`; `deploy/coolify/staging.env` and `production.env` give each
  environment's values, and Coolify makes the secrets (`SERVICE_*`).
- **The programs:** `web` (the back office, the portal and their API), `tracker` (tracking links),
  `api` (the Events API and platform webhooks), `worker` (the connector worker: syncs and every
  background job), `backup` (deploy/backup/backup.sh), `migrate` (applies database migrations).
  The same settings file can be given to all of them; each reads what it needs.
- **A production program refuses to start with an unsafe or missing setting** and names it in its
  log, one line each: `not started, a setting is missing or unsafe: …`
  (`packages/shared/src/start-settings.ts`, and for the web app also
  `apps/web/src/lib/production-settings.ts`). The column *Refused when* says when. The value
  itself is never printed.
- **Production** means `NODE_ENV=production`, which the images set. The checks are stricter on a
  real address than on an install whose addresses are all `localhost` (the tests of the images).
- **On/off settings** are on unless set to `off`; only `on`, `off` or empty are accepted. **Live
  switches** are off unless `true`; only `true`, `false` or empty are accepted.
- A test (`packages/shared/src/deploy-doc.test.ts`) fails when the code reads a setting that is
  not named here.

**Making the secrets** (each a different value, kept in the secret store):

| Secret | How to make it |
|---|---|
| `BETTER_AUTH_SECRET`, `IP_HASH_SECRET`, `LEAD_HASH_SECRET` | `openssl rand -hex 32` |
| `DATA_ENCRYPTION_KEYS` | `k1:` followed by `openssl rand -base64 32` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | `pnpm --filter @fb/mail vapid-keys` |
| `POSTGRES_PASSWORD` (in the database URL) | `openssl rand -hex 24` |

`DATA_ENCRYPTION_KEYS` must be **kept apart from the backups**: a restored database without the
keys cannot read payout details, connector credentials or partners' documents (RUNBOOK part 4).

---

## Database and secrets

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `DATABASE_URL` | all | none | The database: `postgresql://user:password@host:5432/name` | missing |
| `DATA_ENCRYPTION_KEYS` | web, tracker, api, worker | none | Keys that encrypt payout details, connector credentials, documents and the friend-link key: `id:base64key` pairs, comma-separated; the first encrypts, all decrypt (add a new key first to rotate). The same on every program | missing, or not 32-byte keys in that form |
| `IP_HASH_SECRET` | web, tracker, worker | none | Visitors' addresses are kept only as a keyed hash; the same on the web app and the tracker. Fraud rules that compare addresses need it on the worker | under 32 characters (web, tracker) |
| `LEAD_HASH_SECRET` | web, worker | `IP_HASH_SECRET` | The key for leads' hashed email and phone; set it to keep the two apart | |
| `REPORT_TOTALS_WORK_MEM` | worker | `128MB` | Memory each step of rebuilding the report totals may use (`64MB`, `1GB`…) | |

## Addresses

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `BETTER_AUTH_URL` | web | `NEXT_PUBLIC_APP_URL` | The app's public address: cookies, the cross-site check, links in emails | missing, or not https on a real address |
| `NEXT_PUBLIC_APP_URL` | worker | `http://localhost:3100` | The same address, used by the worker in emails. The web image is built without it (empty), so one image serves every environment | |
| `APP_URL` | worker | | Another name for the same address, for a worker given only its own settings | |
| `TRACKER_URL` | web | `http://localhost:3200` | The tracker's public address: partners' links and the site script (unless the brand has its own tracking domain), and where old `/r/<code>` links are sent | |
| `NEXT_PUBLIC_TRACKER_URL` | web (build) | empty | Only for a web image built for one address; otherwise `TRACKER_URL` | |
| `API_URL` | web | `http://localhost:3300` | The Events API's public address shown in the back office (webhook addresses, the Events endpoint) | |
| `NEXT_PUBLIC_API_URL` | web (build) | empty | Only for a web image built for one address; otherwise `API_URL` | |
| `PORT` | web, tracker, api | 3000 (web image 3100), 3200, 3300 | The port the program listens on | not a port |
| `TRACKER_PORT` | tracker | `PORT` | The tracker's port | not a port |
| `API_PORT` | api | `PORT` | The Events API's port | not a port |
| `INSTANCE_ID` | web, tracker, api, worker | the host name | This server's fixed name in System health; set it where the host name changes with every release (OPEN-ITEMS 3.55) | |

## Sign-in and security (RUNBOOK part 2)

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `BETTER_AUTH_SECRET` | web | none | Signs sessions and sign-in tokens | under 32 characters |
| `TRUSTED_PROXIES` | web, tracker, api | none | Address ranges of your own proxies (`10.0.0.0/8,…`): the visitor's address is read from `x-forwarded-for` behind them | neither this nor `TRUSTED_IP_HEADERS` set (web) |
| `TRUSTED_IP_HEADERS` | web, tracker, api | none | Or a header your edge always overwrites with the visitor's address (`cf-connecting-ip`) | as above |
| `COOKIE_SECURE` | web | true on https | `false` only for local experiments over http | `false` on a real https address |
| `STAFF_2FA_REQUIRED` | web | true | Staff sign in with a second step; `false` only for local experiments | `false` on a real address |
| `STAFF_IP_ALLOWLIST` | web | on | `off` lets staff in from anywhere when the address list in Staff & roles locked everybody out; remove it again after (OPEN-ITEMS 3.52) | not on/off |
| `SIGNUP_COUNTRY_HEADER` | web | none | The header your edge puts the visitor's country in (`cf-ipcountry`), to refuse sign-ups from blocked countries; only when every request comes through that edge | |
| `UPLOAD_SCAN` | web | none | `clamav` checks every upload for viruses (refused when the scanner cannot be reached), or `off` on purpose | neither |
| `CLAMAV_HOST`, `CLAMAV_PORT` | web | `127.0.0.1`, `3310` | The virus scanner (clamd over TCP) | port not a port |
| `UPLOAD_SCAN_TIMEOUT_MS` | web | 30000 | How long a scan may take | not a number |

## Tracker

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `TRACKER_COOKIE_DOMAIN` | tracker | the tracker's host | `.fundedbeyond.com` so the website can read the click cookie | |
| `TRACKER_COUNTRY_HEADER` | tracker | `cf-ipcountry` | The header with the visitor's country | |
| `TRACKER_DEFAULT_LANDING_URL` | tracker | `https://fundedbeyond.com` | Where a visitor lands until the brand has a landing address | |
| `TRACKER_DATACENTRE_RANGES` | tracker | none | Address ranges counted as bots (hosting providers) | |
| `TRACKER_SETTINGS_CACHE_SECONDS` | tracker | 60 | How long brand and connector settings are kept in memory | not a number |
| `TRACKER_RATE_LIMIT_PER_MINUTE` | tracker | 120 | Clicks counted per visitor address a minute (the visitor still lands); 0 = no limit | not a number |
| `TRACKER_VIEW_LIMIT_PER_MINUTE` | tracker | 300 | Banner views counted per visitor address a minute; 0 = no limit | not a number |

## Events API

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `API_RATE_LIMIT_PER_MINUTE` | api | 600 | Calls and webhooks per connector a minute (then 429) | not a number of 1 or more |
| `API_FAILED_REQUESTS_PER_MINUTE` | api | 30 | Failed calls (bad signature, unknown connector) per caller address a minute | not a number of 1 or more |

## Worker: what it does (on unless `off`)

All on/off: refused when not `on`, `off` or empty (a value such as `false` would leave the job on).

| Setting | Programs | What it does |
|---|---|---|
| `PAYMENT_CYCLES` | worker | Closes monthly and weekly payment cycles when due |
| `POSTBACKS` | worker | Sends partners' postbacks |
| `LEADS` | worker | Forwards leads to advertisers and erases old leads' details |
| `EMAILS` | worker | Sends queued emails and tries failed ones again |
| `STATS_REFRESH` | worker | Keeps the report totals up to date |
| `TIER_SETTLEMENT` | worker | Settles tiered plans, formulas, IB commissions and loyalty levels when a period ends |
| `COMPLIANCE_REFRESH` | worker | Re-checks partners' documents and reminds them 30 days before one expires |
| `SCHEDULED_REASSIGNMENTS` | worker | Moves traders to another partner on the day staff planned |
| `PROMO_PUSH` | worker | Sends new and changed promo codes to the trading platform |
| `FRIEND_REWARDS` | worker | Refer a friend: settles rewards after the waiting time and sends their codes |
| `TASK_REMINDERS` | worker | Emails partner-task reminders |
| `INVITE_REMINDERS` | worker | Reminds invited partners before their link stops working (when: Partners → Invited) |
| `STAFF_DIGESTS` | worker | Emails each staff member who turned it on their daily summary (when: their Notifications page) |
| `WEBHOOKS` | worker | Sends outgoing webhooks |
| `WEB_PUSH` | worker | Sends web pushes for new notifications |
| `BROADCASTS` | worker | Sends partner news |
| `TELEGRAM` | worker | Sends notifications to partners who connected the Telegram bot |
| `CHAT_ALERTS` | worker | Sends staff alerts to Slack and Discord |
| `PARTNER_DOMAIN_CHECKS` | worker | Checks partners' own domains |
| `RISK_REFRESH` | worker | Works out partners' fraud risk |
| `LEARNED_FRAUD_TRAIN` | worker | Trains the learned fraud score when it is due |
| `REPORT_SCHEDULES` | web | Builds and emails scheduled reports |
| `SYSTEM_ALERTS` | web, worker | Tells staff when a part stops or falls behind; `off` only in tests |

## Worker: when

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `CONNECTOR_TICK_SECONDS` | worker | 30 | A round of every job this often | not a number of 1 or more |
| `CONNECTOR_SYNC_MINUTES` | worker | 15 | Reading new data from the platform (a connector may say otherwise) | as above |
| `CONNECTOR_FULL_SYNC_HOUR_UTC` | worker | 3 | Hour of the nightly full re-read; `off` for none | not 0–23 or off |
| `STATS_REFRESH_MINUTES` | worker | 5 | Updating the report totals | not a number of 1 or more |
| `STATS_REBUILD_HOUR_UTC` | worker | 2 | Hour of the nightly rebuild of the last 35 days; `off` for none | not 0–23 or off |
| `INTEGRITY_CHECK_HOUR_UTC` | worker | 1 | Hour of the nightly check that the money adds up; keep it before the rebuild; `off` for none | not 0–23 or off |
| `TIER_SETTLEMENT_MINUTES` | worker | 15 | Looking for periods to settle | not a number of 1 or more |
| `IDENTITY_CHECK_SECONDS` | worker | 600 | Asking the identity provider about checks under review | as above |
| `PAYOUT_CHECK_SECONDS` | worker | 300 | Asking the payout provider about payouts sent | as above |
| `BROADCAST_EMAILS_PER_MINUTE` | worker | 120 | Partner-news emails a minute, after all other emails; match the mail provider's limit | as above |
| `FX_RATES_SOURCE` | worker | none (`ecb` in the Coolify file) | `ecb` fetches the European Central Bank's daily rates; empty or `off`: rates are entered by hand (in Coolify an empty value means the default, so write `off`) | not ecb, off or empty |

## Email and messages

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `EMAIL_SERVICES` | web, worker | | `back-office`: the services that send email are set in Admin → Email services (several free plans, tried in order; step 5.8), so the server needs no mail settings of its own. The `SMTP_*` settings are then the last resort when every service fails, or empty | not `back-office` or empty |
| `EMAIL_ONLY_TO` | web, worker | | Staging: only these addresses and `@domains` (comma-separated) get email, so test data never emails a real partner. Others are not sent, and the email log says why | |
| `SMTP_HOST` | web, worker | none | The mail server; wins over Resend. With services in Admin → Email services, it is tried after them | neither this nor `RESEND_API_KEY` set (unless `EMAIL_SERVICES=back-office`) |
| `SMTP_PORT` | web, worker | 587 | Its port | not a port |
| `SMTP_USER`, `SMTP_PASSWORD` | web, worker | none | Its sign-in (the password is a secret) | |
| `SMTP_SECURE` | web, worker | true on port 465 | `true` for TLS from the start | not true/false |
| `RESEND_API_KEY` | web, worker | none | Or Resend's API (a secret) | |
| `EMAIL_FROM` | web, worker | | The sender of every email: `Funded Beyond Partners <partners@…>` | missing |
| `RESEND_FROM_EMAIL` | web, worker | | The sender, when `EMAIL_FROM` is not set | |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | web, worker | none | Web push keys; without them push is off and notifications still show in the app. The private key is a secret | |
| `VAPID_SUBJECT` | worker | the app address | `mailto:` or `https:` contact for the push services | |

The Telegram bot's token, the Slack and Discord channels, the payout and identity providers, the
trading platform's credentials and the email services' sign-ins are entered in the back office
(Integrations, Email services), kept encrypted, not here.

## Files and uploads

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `FILE_STORAGE` | web | `local` | `local` (the two folders below) or `s3` (one bucket for every web server: needed before a second web server, OPEN-ITEMS 4.20) | not local or s3 |
| `DOCUMENT_STORAGE_DIR` | web | `.data/documents` (image: `/data/documents`) | Partners' documents, encrypted; back it up (RUNBOOK part 4) | |
| `CREATIVE_STORAGE_DIR` | web | `.data/creatives` (image: `/data/creatives`) | Banners and videos, public at `<app>/cr/<id>`; back it up | |
| `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | web | | The bucket with `FILE_STORAGE=s3` (the secret key is a secret) | any missing with s3 |
| `S3_ENDPOINT` | web | AWS | Another S3-compatible service's address | |
| `S3_PATH_STYLE` | web | | `true` for most self-hosted services | not true/false |
| `S3_PREFIX` | web | | A folder inside the bucket | |

## Live switches (off unless `true`)

Refused when not `true`, `false` or empty. They let a copy of the database on a test server never pay,
check or send anything for real.

| Setting | Programs | What it allows | Also refused when |
|---|---|---|---|
| `PAYOUTS_ALLOW_LIVE` | web, worker | Live payout providers (otherwise only their simulator) | |
| `IDENTITY_ALLOW_LIVE` | web, worker | Live identity checks | |
| `APPS_ALLOW_LIVE` | web | The chat, tag manager and CRM apps for real (otherwise the local simulator) | |
| `AI_ALLOW_LIVE` | web, worker | AI reports through the real provider | `ANTHROPIC_API_KEY` missing |
| `ANTHROPIC_API_KEY` | web, worker | The AI provider's key (a secret) | |
| `FRIENDS_ALLOW_CASH` | web, worker | Cash as a refer-a-friend reward: ask the lawyer first (OPEN-ITEMS 2.8) | |

## Monitoring (RUNBOOK part 4)

| Setting | Programs | Default | What it does | Refused when |
|---|---|---|---|---|
| `LOG_LEVEL` | all | `info` | `debug`, `info`, `warn`, `error` or `silent`. Logs are JSON lines on standard output, without personal data | another value |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | web, tracker, api, worker | none | Where traces and metrics go (OTLP over http, e.g. `http://collector:4318`); nothing is sent without it (OPEN-ITEMS 1.31) | not an http(s) address |
| `OTEL_EXPORTER_OTLP_HEADERS` | web, tracker, api, worker | none | Headers for the collector, e.g. its key (a secret) | |
| `OTEL_TRACES_SAMPLER_ARG` | web, tracker, api, worker | 1 | The share of traces sent, 0 to 1 | not 0 to 1 |
| `OTEL_METRIC_EXPORT_INTERVAL` | web, tracker, api, worker | 60000 | Milliseconds between metric exports | under 1000 |
| `DEPLOYMENT_ENVIRONMENT` | web, tracker, api, worker | | `production` or `staging`, sent with every trace and metric | |
| `SERVICE_NAME` | all | set by each program | The program's name in its log lines | |
| `APP_VERSION` | web | set in the image | The commit the image was built from (CI passes `GIT_SHA`), shown on System health; do not set it by hand | |

## Backups (RUNBOOK part 4)

| Setting | Programs | Default | What it does |
|---|---|---|---|
| `DATABASE_BACKUPS` | web, backup | our own | `managed` when the database provider keeps the database's backups with point-in-time recovery: then only the files are copied by `backup`, and System health does not ask the database about its change log |
| `BACKUP_DIR` | backup | `/backups` | Where the backups are kept on this server |
| `BACKUP_FILES` | backup | `/files/documents /files/creatives` | The folders copied each night |
| `BACKUP_KEEP_DAYS` | backup | 14 | Full copies kept here (the copies away follow the storage's own rules) |
| `BACKUP_HOUR_UTC` | backup | 1 | Hour of the nightly full copy |
| `BACKUP_TEXT_KEEP_DAYS` | backup | 30 | Nightly readable copies of the database (`text/<stamp>.sql.gz`, plain SQL from `pg_dump`) kept here; `0` turns them off |
| `BACKUP_COPY_COMMAND` | backup | none | The command that copies `BACKUP_DIR` away from the server (rclone, restic or the provider's tool, with its own secrets); without it System health warns that the backups are on this server only |
| `BACKUP_COPY_MINUTES` | backup | 5 | How often the change log is copied away |
| `RESTORE_TO`, `RESTORE_FILES_TO` | restore.sh | `latest` | The moment to bring the database back to, and where to unpack the files |
| `RESTORE_THEN` | restore.sh | | `stop` (the `restore` service): once the database is open, stop it so the server's own database service takes over; otherwise it keeps running (a drill) |
| `RESTORE_WAIT_MINUTES` | restore.sh | 240 | How long the restore may take before it gives up |

## For tests and the simulators only

Refused in production unless every address of the install is on this machine (the tests of the
images): they send alerts, messages and checks to a stand-in instead of the real service.

| Setting | What it does |
|---|---|
| `ALERT_EXTRA_HOSTS` | Extra addresses allowed for Slack and Discord alerts |
| `PUSH_EXTRA_HOSTS` | Extra hosts allowed for web push |
| `TELEGRAM_API_URL` | The Telegram API's address (the simulator) |
| `POSTBACKS_ALLOW_PRIVATE_NETWORKS` | Lets postbacks reach local servers |
| `TRACKER_DEV_LANDING` | The tracker's own test landing page |
| `AI_SIMULATOR_URL`, `APPS_SIMULATOR_URL`, `IDENTITY_SIMULATOR_URL`, `PAYOUT_SIMULATOR_URL` | Where the simulators answer (on this machine only) |
| `IDENTITY_SIM_WEBHOOK_URL` | Where the identity simulator sends its answers |
| `FB_CLI_PRINT_INVITE_LINK` | `create-admin` prints the invitation link instead of only emailing it |
| `MT_SIM_ALLOW_PRODUCTION` | Lets the simulator start in a production image |
| `MT_SIM_HOST`, `MT_SIM_PORT`, `MT_SIM_TOKEN`, `MT_SIM_WEBHOOK_URL`, `MT_SIM_WEBHOOK_SECRET`, `CLAMD_SIM_PORT` | The simulator's own settings |

Never in production at all: **`PSEUDO_TRANSLATION`** (puts marks around every text to find the
untranslated ones; refused even on localhost).

## Development and the tests

Not read by the programs in production: `POSTGRES_PASSWORD`, `DB_NAME` and `DB_PORT` (docker
compose), `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_AFFILIATE_EMAIL`,
`SEED_AFFILIATE_PASSWORD` (`scripts/seed.ts`), `TEST_BASE_URL` and `MAILPIT_URL` (the tests),
`ENV_FILE` and `TAG` (`scripts/test-images.sh`). `NODE_ENV` is set by the images. Funded Beyond's
website keeps **`FRIENDS_WIDGET_KEY`** on its own server for the refer-a-friend widget (the back
office shows how); the programs here do not read it.
