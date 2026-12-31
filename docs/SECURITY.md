# Security

What protects what in the Funded Beyond partner system, every address that answers without a
sign-in or takes calls from outside, and what a penetration tester should look at. Written in step
5.2 (REFFERQ-TO-100 §10). How to set and check the settings named here: [RUNBOOK part 2](RUNBOOK.md#2-security-settings-and-checks).
Values of settings never appear in this file.

## 1. The parts and what each protects

| Part | Faces | Protected by |
|---|---|---|
| **Web app** (`apps/web`, Next.js) | staff, partners, sub-users, advertisers, the public API, webhooks | the proxy (`src/proxy.ts`) on every request, each route's own permission check, Better Auth sessions |
| **Tracker** (`apps/tracker`) | visitors' browsers, partners' sites, the TLS proxy | no sign-in by design; brand-host checks, per-address limits, body caps, fixed headers |
| **Events API** (`apps/api`) | Funded Beyond's site and back end, Match-Trader, advertisers | HMAC signatures per connector, failed-attempt and per-connector limits, a 1 MB body cap |
| **Worker** and **connector** | nothing (no address of their own) | they only call out; outside addresses are checked against private networks |
| **Database** | the apps only | not published; brand separation inside the database client (§4) |

## 2. The web app's proxy, in order

`src/proxy.ts` runs on every request except Next's own build files and the files in `public/`
(logos, service worker). Before step 5.2 it also skipped any address ending like a picture or a
script, so `/partners/x.png` reached the page with a brand header the visitor chose; now only
`_next/static/`, `_next/image`, `favicon.ico`, `brand/` and `sw.js` skip it (test: *security ›
runs its checks on every page*).

1. **Identity headers sent by the client are removed** (user, role, staff role, permissions,
   sign-in-as, API key, brand). Only the proxy sets them (tests: *auth › ignores spoofed identity
   headers*, *is not fooled by an address that looks like a picture*).
2. **The brand** comes from the host or the brand cookie, checked against the brands the person may
   work in (*brands* tests).
3. **Cross-site writes are refused** (`Origin` / `Sec-Fetch-Site`) on `/api/`, except webhooks,
   `/api/track/` (retired) and the public API, which carry their own proof (*security › CSRF*).
4. **A content security policy with a fresh nonce** on every page; file addresses (`/cr/`, `/ck/`)
   get a policy that runs nothing (sandbox). Fixed headers: `nosniff`, `X-Frame-Options: DENY`,
   `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, HSTS over https.
5. **The areas**: `/admin` and `/api/admin` need a staff role with permissions and, for staff, a
   second step (TOTP or passkey; `STAFF_2FA_REQUIRED`); `/affiliate` a partner or sub-user;
   `/advertiser` an advertiser, who reaches nothing else; staff may be limited to a list of network
   addresses (`staffMayUse`). Sign-in-as (impersonation) is audited; it may be read-only, and it never
   changes the partner's sign-in, payout methods, payout requests, team members or API keys.
6. **Each admin route checks its own permission** (`requirePermission`) as well.

The access test (`tests/api/access-matrix.test.ts`) walks every route file and proves, for every
method of every route: anonymous callers get 401 on all guarded routes; partners get 403 on every
admin and advertiser route; staff get 403 on advertiser routes; a staff role with only
`dashboard.view` reaches only the two routes it should; and the list of public routes is exactly
the table in §3. A new route is covered without changing the test; a new public route fails it
until it is added there and here.

## 3. Every address without a sign-in

### Web app

| Address | Who may call it | What it reveals | Limit | Input | Test |
|---|---|---|---|---|---|
| `/api/auth/*` (Better Auth) | anyone | whether sign-in worked; the same answer for a password reset whether or not the account exists | sign-in 5/min, email code send 3/min, code sign-in 5/min, TOTP and backup code 5/min, passkey 10/min, password reset 3/min, others 100/min, per address | JSON; passwords 10–128 characters; sign-up is off here | *auth › rate limiting*, *public-limits › sign-in and password reset* |
| `/api/auth/register` | anyone | that the application was received | 5 an hour per address | the application form, checked field by field | *security › limits applications per address* |
| `/api/auth/application`, `/api/auth/join` | anyone | the form's fields and agreements; only the inviter's first name | 60 in 10 min per address | `country`, `type`, `sub`, `invite` (cut to 64/32) | *public-limits › join and application checks* |
| `/api/auth/help` (6.71) | anyone | nothing: the same reply and a reference whether or not the address has an account; staff get a notice | 5 an hour per address | `email`, `problem` (one of five), `message` (500), `ref` (12) | *sign-in-trouble › the browser check and the help form* |
| `/api/auth/browser-check` (6.71) | anyone | nothing: a reference; adds a line to the sign-in record of the account with that address | 20 in 10 min per address | `email` (254) | *sign-in-trouble › the browser check and the help form* |
| `/api/auth/logout`, `/api/auth/me` | the caller's own session | the caller's own name and role | Better Auth default | none | *auth* |
| `/api/unsubscribe` | holder of a signed link | nothing but done / not valid | 60 in 10 min per address | the signed token, `on` | *public-limits › unsubscribe* |
| `/api/page-view` | anyone, when site analytics is on | nothing (always 204) | per address; over the limit it is ignored, so the limit cannot be seen from outside | JSON, schema-checked | *analytics-tag* tests |
| `/api/health` | anyone | `{ ok, db }` only, `no-store` | none (one `SELECT 1`; keep it behind the HTTPS proxy) | none | *public-limits › health* |
| `/api/marketplace`, `/api/marketplace/<page>`, `/partners`, `/partners/<page>`, `/partners/picture/<id>`, `/sitemap.xml`, `/robots.txt` | anyone | only published, live marketplace texts, categories and countries; no offer IDs, settings or payouts | none of their own: put them behind the CDN cache (OPEN-ITEMS 6.31) | page address, language | *marketplace* tests |
| `/cr/<id>` | anyone | a creative's file or a competition's picture, by its unguessable ID | the download counter moves once an hour per address (5.2) | the ID (10–40 letters and digits) | *marketing › serves the file publicly…* |
| `/ck/<id>` | anyone | a content-kit banner that may be shown | none (a file) | the ID | *content-kit* tests |
| `/r/<code>` | anyone | forwards an old-style link to the tracker | none (no database write) | the code | *access-matrix* inventory |
| `/api/v1/*` (public API) | an API key, per its scopes | what the scopes allow, in the key's brand | per key (`X-RateLimit-*` headers) and failed keys per address | JSON, schema-checked, body capped | *public-api* tests |
| `/api/webhook/identity/<provider>` | the identity provider, signed with the webhook secret | nothing (401 / 404 / 503) | 600 in 10 min per address | signed body, 256 KB | *public-limits › identity check webhook*, *identity* tests |
| `/api/webhook/telegram` | Telegram, with the bot's secret header | nothing | refusals 60 in 10 min per address | Telegram updates, 64 KB | *public-limits › Telegram webhook* |
| `/api/docs`, `/api/track/conversion`, `/api/webhook/conversion`, `/api/webhook/refund` | nobody | 410 | — | — | *security › retired legacy writes* |

### Tracker (`apps/tracker`)

| Address | Who | Reveals | Limit | Input | Test |
|---|---|---|---|---|---|
| `GET /r/<code>`, `/o/<offer>/<code>`, `/s/<code>`, `/f/<code>`, `GET /` on a partner's domain | visitors | a redirect to the brand's site, or to an allowed host (deep links checked: http(s), no user info, host on the brand's list) | clicks over `TRACKER_RATE_LIMIT_PER_MINUTE` (120) per address are not recorded; the visitor is still sent on | code, query parameters | *tracker › follows deep links only to allowed hosts*, *stops recording clicks…* |
| `POST /c` | pages on the brand's own hosts (CORS by `Origin`) | the click ID for that page | the click limit; **body read at most 4 KB** (5.2: it used to read it all, then check) | JSON as text | *tracker › POST /c* |
| `GET /i/<code>` | partners' sites (a banner pixel) | a 1×1 picture | views over `TRACKER_VIEW_LIMIT_PER_MINUTE` (300) not counted | code | *tracker › impressions* |
| `GET /t.js` | websites | the site script and attribution window | none (static) | none | *tracker › site script* |
| `GET /_domains/check?domain=` | **the TLS proxy only** (on-demand certificates) | whether a domain is served | none: block it at the edge for everyone else (RUNBOOK part 2) | a domain, 253 characters | *tracker › only answers the certificate check…* |
| `GET /health` | anyone | ok | none | none | *tracker* |
| `GET /_dev/landing` | tests only: exists only when `TRACKER_DEV_LANDING=1` or outside production | a stand-in page | — | — | *config* test |

Every tracker answer carries `nosniff` and `X-Frame-Options: DENY`, redirects included; nothing sets
`Cross-Origin-Resource-Policy`, because other sites load the script and the pixel. The route list is
fixed by *tracker › answers only on the addresses SECURITY.md lists*.

### Events API (`apps/api`)

| Address | Who | Reveals | Limit | Input | Test |
|---|---|---|---|---|---|
| `POST /v1/events` | Funded Beyond's back end, HMAC with a time per connector | accepted / rejected per event | `API_RATE_LIMIT_PER_MINUTE` (600) per connector; `API_FAILED_REQUESTS_PER_MINUTE` (30) failures per address, then turned away even with a good signature | up to 100 events, 1 MB, schema-checked | *api › security*, *limits requests per connector* |
| `POST /webhooks/<platform>/<connector>` | Match-Trader and other platforms, signed | accepted / rejected | as above | the platform's payload, 1 MB | *api › webhooks* |
| `POST /leads/<offer>/status` | the advertiser, signed (HMAC with a time) | accepted / refused | as above | status update | web *leads* tests |
| `GET /friends/widget.js`, `/friends/widget`, `/friends/me`, `POST /friends/view` | the refer-a-friend widget on the brand's site; a trader's view only with the website's signature | the trader's own referral view | 120 views a minute per address; failures turned away | signed token | *friends* tests |
| `GET /openapi.json`, `GET /health` | anyone | the API's own description; ok | none | none | *api* |

Every answer carries `nosniff`; all but the widget frame carry `X-Frame-Options: DENY`. The widget
frame sets `frame-ancestors` to the brand's sites instead, plus its own nonce CSP and
`Referrer-Policy: no-referrer`. The route list is fixed by *api › answers only on the addresses
SECURITY.md lists*.

## 4. Sign-in kinds

| Kind | How | Held where | Tests |
|---|---|---|---|
| **Staff** | email and password, then TOTP or a passkey (required unless `STAFF_2FA_REQUIRED=false`, which a production server refuses on a real address) | Better Auth session cookie, 7 days, refreshed daily; staff roles and permissions in the database | *auth*, *staff-access*, *access-matrix* |
| **Partners** | email and password, or an email code | the same cookie | *auth*, *access* |
| **Sub-users** (a partner's team) | invited by the partner; their own sign-in; the partner's data within the rights the partner gave | the same cookie | *access* |
| **Advertisers** | a login made by staff; its own portal only | the same cookie | *advertiser-portal* (refused by every staff and partner route) |
| **API keys** | `Authorization: Bearer`; hashed in the database, shown once; scopes and per-key limits; revocable | the database (hash only) | *public-api*, *developer-kit* |
| **Sign-in-as** | staff with the permission open a partner's view, read-only or full; the proxy blocks the partner's sign-in, payout methods, payout requests, team and API keys, and audits each use | a second session marked as impersonation | *access*, *staff-access* |

**Cookies.** Session cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` with a `__Secure-` name
whenever `COOKIE_SECURE` is not `false` (default in production); a production server on an https
address refuses `COOKIE_SECURE=false`. The brand cookie is `HttpOnly`, `SameSite=Lax`, `Secure` over
https, and only names a brand the person may use. The tracker's attribution cookies are readable
by the site script on purpose (they hold no secret). Sessions of a suspended partner are refused at
creation; a password reset ends every session.

**Brand and data-scope separation.** Every read and write on a brand's table is limited to the brand
being worked in by the database client; a row naming another brand is refused, and a unit test fails
when a new table is not marked (OPEN-ITEMS 6.25). Staff limited to some partners, countries or
brands see only those. *brands › sweeps every admin and affiliate route* tries to cross a brand
with a second brand's data and fails; partners never see what advertisers pay (6.26).

## 5. Uploads and the virus scanner

| Upload | Types (read from the bytes, not the name) | Size | Scanned |
|---|---|---|---|
| Partner documents (compliance) | PDF, JPEG, PNG, WebP | 10 MB | yes; encrypted at rest |
| Creatives (banners, videos, files) | per kind, e.g. a banner is PNG, JPEG, GIF or WebP; never HTML or SVG | 25 MB | yes |
| Competition and marketplace pictures | as banners | 25 MB | yes (through the creative store) |
| Payment imports (CSV) | text | 2 MB | no (read, never kept as a file) |

With `UPLOAD_SCAN=clamav` every file goes to ClamAV (`CLAMAV_HOST`, `CLAMAV_PORT`) before it is
kept: an infected file is refused (422) and a scanner that cannot be reached refuses the upload (503)
instead of letting it through. A production server refuses to start unless `UPLOAD_SCAN` is set to
`clamav` or, on purpose, `off`. Files are served with `nosniff`, a sandbox CSP, and as attachments
unless they are pictures or video.

Next.js holds a request's body in memory up to `proxyClientMaxBodySize` (26 MB, so 25 MB creatives
arrive whole; at the default 10 MB, larger ones failed until step 5.2). The HTTPS proxy in front caps
bodies per address (RUNBOOK part 2), so only the upload routes can send that much.

## 6. Settings a production web server refuses to start without

`apps/web/src/lib/production-settings.ts`, checked when the server starts (unit tests beside it):

- `BETTER_AUTH_URL` — the public address, https unless it is this machine;
- `BETTER_AUTH_SECRET` — at least 32 characters;
- `TRUSTED_PROXIES` or `TRUSTED_IP_HEADERS` — without one, every visitor shared one limit, so anyone
  could lock everybody out of sign-in (OPEN-ITEMS 3.2, closed by this check);
- `UPLOAD_SCAN` — `clamav`, or `off` on purpose;
- on a real address: `COOKIE_SECURE` not `false`, `STAFF_2FA_REQUIRED` not `false`.

The tracker and the Events API take the visitor's address from the connection itself when no
trusted proxy is set, so they are safe without the setting (behind a proxy they need it to see
visitors apart).

## 7. Dependencies

- **Licences:** `node scripts/check-licenses.mjs` (CI) reads every production package's licence and
  fails on anything but MIT, Apache, BSD, ISC and as-permissive licences (MIT-0, 0BSD, Zlib, BlueOak,
  Unlicense, CC0, Python-2.0, CC-BY for browser data). The Inter font is under the SIL Open Font
  Licence, which covers only the font and lets apps embed it (allowed by name; Funded Beyond to confirm, OPEN-ITEMS 1.48).
  Step 5.2 removed the two that did not pass: **sharp** (Next's optional picture resizer, which
  bundles libvips under LGPL-3.0; pictures are now served as they are) and **elkjs** (EPL-2.0, used
  only by Prisma Studio's screen; `prisma studio` no longer works, the Prisma command line does).
  **lightningcss** (MPL-2.0) is reached only through the test runner and is in no image; the script
  names it and RUNBOOK part 2 checks the images.
- **Known vulnerabilities:** `pnpm audit --prod --audit-level high` (CI). Step 5.2 found 9 (4 high,
  4 moderate, 1 low: `effect`, `mysql2` and `domutils` reached through optional extras of form,
  sign-in and email libraries, and `hono`) and fixed them all by raising the versions
  (`pnpm-workspace.yaml` overrides, `hono` ^4.13.26).

## 8. Known limits, accepted for now

- `/api/health`, the marketplace pages and `/_domains/check` have no rate limit of their own: they
  are cheap reads, and the CDN or the edge protects them (RUNBOOK part 2).
- A draft competition's picture is served at `/cr/<id>` to whoever knows its ID (unguessable, and the
  picture is meant to be published).
- Deep links and landing pages may be `http://` as well as `https://` (some partner landing pages
  are); the host must still be on the brand's list.
- `/api/page-view` answers 204 even over its limit, so the limit is tested inside, not from outside.
- The content security policy allows `'unsafe-inline'` styles (needed by the UI library); scripts
  need the nonce.

## 9. What a penetration tester should look at

Test against a staging install with its own data, never production. Points worth the most time:

1. **The proxy and the access test's assumptions.** Try identity and brand headers on every kind of
   address, unusual encodings (`%2e`, double slashes, trailing dots, upper case) of `/api/admin`,
   `/admin`, `/advertiser`, and addresses ending like files. Every admin route must check its own
   permission too.
2. **Brand and scope crossing.** Two brands, staff limited to one brand or some partners, partners
   with sub-users: change IDs in every request (partners, payouts, documents, creatives, reports,
   exports) and look for any row of the other side.
3. **Sign-in.** Second-step bypass for staff (session before the step, passkey flows, backup codes),
   sign-in-as limits (sign-in, payouts, team, keys; read-only mode), password reset and invite links (reuse, expiry,
   another brand's host), session fixation, cookie flags over https.
4. **Limits from many addresses.** With the real proxy and `TRUSTED_*` setting, confirm the visitor's
   address cannot be chosen by the client (`X-Forwarded-For` from outside).
5. **Signatures.** Events API, lead status and identity webhooks: replay (time window), body changed
   after signing, another connector's secret, very large and endless bodies.
6. **The tracker as a redirector.** Deep links, partner domains, `/o/` and `/s/` codes: any way to
   send a visitor to a host not on the brand's list; cookie scope on partner domains.
7. **Uploads.** Files whose bytes and names disagree, polyglots (a PNG that is also HTML), huge
   pictures (dimensions), archives; that served files never run (`/cr/`, `/ck/`); scanner down.
8. **Outgoing calls.** Postbacks, alert channels, apps and advertiser lead systems: try private and
   link-local addresses, redirects to them, and DNS that changes between check and call.
9. **Stored text.** Staff texts shown to partners (marketplace, emails, broadcasts, the friends
   widget) and partners' texts shown to staff: HTML and script in every field.
10. **Exports and reports.** CSV injection (cells starting with `=`, `+`, `-`, `@`) in partner-supplied
    names.
