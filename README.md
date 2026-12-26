# Funded Beyond Affiliates

Affiliate and IB platform for the Funded Beyond prop firm. The specification is in `../spec/` (`SPEC.md`, `STACK.md`, `REFFERQ-TO-100.md`).

## Layout

| Path | What |
|---|---|
| `apps/web` | Next.js 16 admin + affiliate portal |
| `apps/tracker` | Click tracker (Hono): tracking links `/r/<code>`, banner views `/i/<code>`, site script `/t.js` |
| `apps/api` | Events API `POST /v1/events` and platform webhooks (Hono, OpenAPI at `/openapi.json`) |
| `apps/connector` | Connector worker (platform syncs, retries, exchange rates) and the Match-Trader simulator |
| `packages/ingest` | The event pipeline: store once, attribute, convert currency (`@fb/ingest`) |
| `packages/engine` | The commission engine and payment cycle: plans, qualification, CPA and RevShare, hold, refunds and clawbacks, cycles, approval, ledger and payouts (`@fb/engine`) |
| `packages/db` | Prisma 7 schema and client (`@fb/db`) |
| `packages/shared` | Code shared by apps: permissions and roles, payout-method checks, encryption at rest, tracking and attribution rules |
| `packages/platforms` | Trading-platform and payment-provider adapters (Match-Trader, TradeLocker, Stripe, Events API). Add a platform: one file in `src/adapters/`, one line in `src/registry.ts` |
| `packages/api-contract` | The public API's routes, scopes and schemas. After a change: `pnpm --filter @fb/api-contract generate:sdk` |
| `packages/sdk` | TypeScript client for the public API ([README](packages/sdk/README.md)) |
| `packages/mcp` | MCP server: AI assistants read reports with a scoped key ([README](packages/mcp/README.md)) |
| `packages/ui` | Design tokens: **the theme kit goes in `packages/ui/src/tokens.css`** |
| `docs/PROJECT.md` | **Project record**: phases, work done, work remaining |
| `docs/WORKLOG.md` | Dated log of every change |
| `docs/upstream` | Refferq's original docs, kept for reference |

## Run locally

Requirements: Node 24, pnpm 10 (`npm i -g pnpm@10`), Docker.

```bash
cp .env.example local.env              # then fill in the values
docker compose --env-file local.env up -d db valkey mailpit
pnpm install
set -a; . ./local.env; set +a          # load env into the shell
pnpm db:generate && pnpm db:migrate && pnpm db:seed
pnpm --filter @fb/web dev -- -p 3100   # http://localhost:3100
pnpm --filter @fb/tracker dev          # http://localhost:3200 (tracking links)
pnpm --filter @fb/api dev              # http://localhost:3300 (Events API, webhooks)
pnpm --filter @fb/connector dev        # the connector worker
pnpm --filter @fb/connector dev:simulator  # http://127.0.0.1:4010 (Match-Trader simulator)
```

To change the database schema, edit `packages/db/schema.prisma` and run `pnpm db:migrate:dev`. This creates a new migration in `packages/db/migrations`; commit it with the change.

Mailpit (dev email inbox): http://localhost:8025

**Sign-in** uses Better Auth.
- Set `BETTER_AUTH_SECRET` (32 or more random characters) and `BETTER_AUTH_URL` in `local.env`.
- Staff (admin) accounts must turn on two-factor authentication at `/account/security` before they can use the back office.
- **In production, set how the real client IP is found**, or sign-in rate limits can be dodged. Set one of these:
  - `TRUSTED_PROXIES`: the IP ranges of your own proxies or load balancers.
  - `TRUSTED_IP_HEADERS`: a header your edge always overwrites, for example `cf-connecting-ip` behind Cloudflare.
- **Staff can be limited to approved addresses** (the office, a VPN) at the bottom of **Staff & roles**. It is off until you switch it on, and needs one of the two settings above in production.
  - Locked out? Set `STAFF_IP_ALLOWLIST=off` on the server and restart the web app, sign in, correct the list, then remove the setting.
- Without either, Better Auth trusts a single-value `x-forwarded-for` header, and the app logs a warning at startup.

**Languages.** The portal, sign-up, emails and the Telegram bot are in English, plus any language switched on at **Program settings → Portal languages**. The back office is in English.
- Translations are JSON files in `packages/i18n/messages/<language>/`: `portal.json` (screens), `server.json` (labels and messages from the server) and `mail.json` (emails, notifications, bot). The English text is the key.
- In the portal write `tr('English text')` (`useT()` from `@/components/i18n`). `pnpm --filter @fb/i18n extract` lists texts without a translation; a unit test fails while there are any.
- Start the web app with `PSEUDO_TRANSLATION=1` (never in production) to see every translated text between ⟦ and ⟧: whatever has none is still English.
- To add a language: copy the `es` folder, translate the values, and add it to `PORTAL_LANGUAGES` in `packages/i18n/src/index.ts` and `FILES` in `packages/i18n/src/server.ts`. `extract --missing <language>` prints what is left.

**Staff roles.** Each staff account has one role: super admin, affiliate manager, risk and compliance, marketing, finance, or analyst (read-only).
- What each role may do is defined in `packages/shared/src/permissions.ts`.
- Every `/api/admin/*` handler starts with `requirePermission(request, '<permission>')`. A unit test fails if one does not.
- Super admins invite staff at **Staff & roles** (`/admin/team`). The invitee gets an email to choose a password, then sets up 2FA.
- The seed's admin is a super admin.

**Encryption at rest.** Payout details and connector credentials are encrypted with the keys in `DATA_ENCRYPTION_KEYS` (`id:base64key` pairs; make one with `openssl rand -base64 32`). The first key encrypts and all keys decrypt, so to rotate, put the new key first. Keep the keys in a secrets manager with a backup: without them those values cannot be read.

**Ledger.** `ledger_entries` is append-only. The database refuses changes and deletes, so corrections are new entries, and an affiliate's balance is the sum of their entries.

**Tracker.** Partners' links are `<TRACKER_URL>/r/<code>?c=<campaign>&s1=<sub-id>&url=<deep link>`.
- The tracker records the click and redirects to the website with `fbp_cid` (click ID) and `fbp_ref` (partner code), and sets them as cookies for the attribution window (brand setting, default 60 days).
- `sl=<code>` in a link is a smart link: the page is chosen by country, device, language and share. Banner codes load `<TRACKER_URL>/i/<code>?cr=<creative>`, a one-pixel image that counts views (no cookie).
- The website loads `<TRACKER_URL>/t.js`, which keeps them in first-party cookies and adds them to registration links (`data-decorate-hosts`) and to form fields named `fbp_cid` / `fbp_ref`.
- Links to a trading platform's registration page get that platform's parameters. They come from the platform connector's `settings.registration`, e.g. `{"hosts":["register.example.com"],"params":{"cid":"{click_id}","aff":"{ref}"}}`, or the platform's default. Macros: `{click_id}`, `{ref}`, `{campaign}`, `{creative}`, `{s1}`–`{s5}`.
- Settings: `IP_HASH_SECRET` (required; IPs are only stored hashed), `TRACKER_COOKIE_DOMAIN`, `TRACKER_COUNTRY_HEADER`, `TRACKER_DEFAULT_LANDING_URL`, `TRACKER_DATACENTRE_RANGES`, `TRACKER_VIEW_LIMIT_PER_MINUTE`, and the same `TRUSTED_*` client-IP settings as the app. In development, links land on `http://localhost:3200/_dev/landing`.

**Events and connectors.** Every event (sign-up, purchase, refund, chargeback, challenge passed or failed, funded, trader payout) goes through `@fb/ingest`, whatever sent it. It is stored once per source, type and ID, so retries are safe.
- **Match-Trader** (or the simulator): in **Admin → Integrations**, add a connector with the API base URL, set `apiToken` and `webhookSecret`, then activate it. Give Match-Trader the webhook URL shown on the card. The worker syncs every `CONNECTOR_SYNC_MINUTES` (default 15) and fully every night; **Sync now** queues a run at once.
- **Stripe:** add a connector, set `webhookSecret` (the endpoint’s signing secret) and choose whose trader IDs the payments carry, then activate it. Give Stripe the webhook URL and the events shown on the card. The checkout must set `trader_id` in its metadata (also read: `click_id`, `referral_code`, `promo_code`, `product_id`, `type=reset`).
- **TradeLocker:** set the API base URL and `apiKey`, and which accounts count (live, demo or both). It reports sign-ups and closed trades; purchases come from Stripe or the Events API.
- Both have simulators at `http://127.0.0.1:4010/stripe` and `/tradelocker` (a registration page that leads to a checkout page; test values are in `apps/connector/src/simulator/`).
- **Public API:** make a key under Admin → API or portal → API, then `curl http://localhost:3100/api/v1/me -H "Authorization: Bearer $FB_API_KEY"`. The document is at `/api/v1/openapi.json`.
- **Website analytics:** Admin → Integrations → Website analytics. The simulator stands in for all three services at `http://127.0.0.1:4010/analytics` (needs `POSTBACKS_ALLOW_PRIVATE_NETWORKS=true`, development only).
- **Partner news:** Admin → Partner news. The connector worker sends it, at most `BROADCAST_EMAILS_PER_MINUTE` a minute.
- **Telegram bot and staff alerts:** Admin → Integrations. In development set `TELEGRAM_API_URL=http://127.0.0.1:4010/telegram` and `ALERT_EXTRA_HOSTS` (see `.env.example`) and the simulator stands in for Telegram, Slack and Discord. Leave both empty in production.
- **Simulator:** `MT_SIM_TOKEN` is the token to set on the connector; point it at the API with `POST http://127.0.0.1:4010/_sim/config {"webhookUrl": "http://localhost:3300/webhooks/match_trader/<connector id>", "webhookSecret": "<same as the connector>"}`. Try it from the tracker's dev landing page ("Register on the Match-Trader simulator"). Control endpoints are under `/_sim/` (see `apps/connector/src/simulator/app.ts`). Development only.
- **Events API** (your website or checkout): add an "Events API" connector; its signing secret is shown once. Send `POST <API>/v1/events` with headers `X-FB-Connector: <connector id>` and `X-FB-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>`. The schema is at `<API>/openapi.json`.
- **Currencies:** amounts are converted to the brand's base currency at the event date. Set `FX_RATES_SOURCE=ecb` for daily European Central Bank rates; an event in a currency with no rate waits until one exists.

**Commissions.** The engine (`@fb/engine`) runs as each event is processed. A purchase earns under the plan in force for the trader's affiliate: campaign, then affiliate, partner group, country, then the brand default ("15% of the first purchase" until you change it). Commissions are PENDING for the hold period (the plan's, else the brand's 14 days). The connector worker then marks them READY. Refunds and chargebacks reduce them in proportion; a paid one is clawed back in the ledger. Manage plans, assignments and the hold period in **Admin → Commission plans**.

**Payouts.** Affiliates are paid monthly (default), weekly or ad hoc. The connector worker closes each due cycle at 00:00 UTC on the cycle day (Admin → Payouts → Settings), collecting READY commissions into one payment per affiliate; staff can also "Run due cycles" or an ad hoc cycle. In **Admin → Payouts**, approve (the commissions go to the ledger), hold, adjust, override, move to the next cycle or reject; then export the batch CSV, pay, and mark payments paid (one by one, or by uploading the CSV with `status` and `reference` filled in). Payments under the method minimum or without a payout account carry over. Partners add payout methods in **Portal → Payouts**; a method added after their first is held for 72 hours (setting) and announced by email. `PAYMENT_CYCLES=off` stops the worker from closing cycles.

**Email** goes through SMTP when `SMTP_HOST` is set (Mailpit in development). Otherwise it goes through Resend when `RESEND_API_KEY` is set. With neither, it is only logged, which is allowed in development only.

## Production image

```bash
docker build -f apps/web/Dockerfile -t fb-affiliates-web .                        # the app
docker build -f apps/web/Dockerfile --target migrate -t fb-affiliates-migrate .   # migrations job
docker build -f apps/tracker/Dockerfile -t fb-affiliates-tracker .                # the tracker (port 3200)
docker build -f apps/api/Dockerfile -t fb-affiliates-api .                        # Events API and webhooks (port 3300)
docker build -f apps/connector/Dockerfile -t fb-affiliates-connector .            # the connector worker
```

Run the migrations job first, with `DATABASE_URL` set. Then start the app with its runtime settings: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATA_ENCRYPTION_KEYS`, `SMTP_*`, and `TRUSTED_PROXIES` or `TRUSTED_IP_HEADERS`.

The app listens on port 3000, and Docker checks `/api/health`. The browser-facing URLs are set at build time with `--build-arg NEXT_PUBLIC_APP_URL=https://...` `--build-arg NEXT_PUBLIC_TRACKER_URL=https://...` and `--build-arg NEXT_PUBLIC_API_URL=https://...`. The API and the connector worker need `DATABASE_URL` and `DATA_ENCRYPTION_KEYS`.

To try the whole stack locally (migrate, then web on http://localhost:3100, the tracker on :3200, the API on :3300 and the connector worker; add `--profile sim` for the simulator on :4010):

```bash
docker compose --env-file local.env --profile app up --build
```

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm build
```

## Tests

```bash
pnpm test                              # unit tests in every package (no services needed)
```

The API and end-to-end tests run against the real app, database and Mailpit. Before running them:
1. Start the Docker services.
2. Load `local.env` into your shell.
3. Build, then start the app on port 3100 (`pnpm --filter @fb/web start -p 3100`), the tracker on port 3200 (`TRACKER_SETTINGS_CACHE_SECONDS=0 pnpm --filter @fb/tracker start`), the API on port 3300 (`pnpm --filter @fb/api start`) and the simulator on port 4010 (`pnpm --filter @fb/connector start:simulator`).

Then run:

```bash
cd apps/web
pnpm test:api                          # Vitest API tests (tests/api)
pnpm test:e2e                          # Playwright end-to-end tests in installed Chrome
cd ../tracker && pnpm test:api         # tracker against the database (no server needed)
pnpm --filter @fb/ingest test:api      # event pipeline, commission engine and payment cycle against the database
pnpm --filter @fb/api test:api         # Events API and webhooks (in-process)
pnpm --filter @fb/connector test:api   # simulator, sync, worker (in-process)
```

To use Playwright's own Chromium instead, run `npx playwright install chromium` and set `PW_CHANNEL=chromium`. The tests create their own users with random emails and remove them afterwards.
