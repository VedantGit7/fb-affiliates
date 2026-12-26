# What we need from Funded Beyond for steps 5.6 and 5.7

Written 2026-12-20 for phase 5 (`spec/REFFERQ-TO-100.md` §10). Step 5.6 tries each outside service in its sandbox; step 5.7 rehearses moving your data from the old affiliate tool. This page says, for each, what to create, what to send or enter, and where it goes.

## How to hand things over (please read first)

- **Never send a key, password, token or webhook address by chat or email.** Enter it yourself on the screen named below, on the staging system, or put it in the server’s secret store for the few that live on the server. The screens keep secrets encrypted and never show them again.
- **Sandbox or test accounts first, never live ones.** Each provider below has one.
- **Your yes, per provider, before the first call.** A sandbox counts as a real outside service. The live switches (`PAYOUTS_ALLOW_LIVE`, `IDENTITY_ALLOW_LIVE`, `AI_ALLOW_LIVE`, `APPS_ALLOW_LIVE`) stay off until go-live (step 5.9).
- **Tell us which ones you use at all.** Skip every row you don’t need; nothing breaks.
- **Some providers call us back** (marked “calls us back”). They need a staging server that the internet can reach over HTTPS, which waits on the hosting choice (OPEN-ITEMS 1.5). The others only need our server to call out, and can be tried from the development machine.

## Step 5.6: outside services in their sandboxes

For each service we:
- check the details you entered;
- run one payment, check or message from start to finish;
- check its webhooks and their signatures, where it has them;
- check what happens when it fails or answers late;
- write the go-live steps into the runbook.

### Paying partners

These are only for the payout methods you want paid through a provider. Any method can also stay manual, with a CSV export and "mark as paid". Decide which methods go through a provider (OPEN-ITEMS 3.31).

| Service | What to create | What we need (as the screen names it) | Where it goes | Notes |
|---|---|---|---|---|
| **PayPal Payouts** | At developer.paypal.com: a sandbox **business** account with Payouts switched on, and a REST app on it. Also two or three sandbox **personal** accounts to receive test payouts. | **Client ID**, **Secret**. The receiving sandbox emails can be told to us; they are not secret. | Payouts → Settings → Payout providers → PayPal (Sandbox) | Calls out only |
| **Wise** | A sandbox business account (sandbox.transferwise.tech) with a funded sandbox balance, in EUR for SEPA payouts. | **API token**, with permission to make transfers. **Business profile ID**. | Payouts → Settings → Payout providers → Wise (Sandbox) | Calls out only. It pays Wise accounts, and SEPA in euros to an IBAN. |
| **NOWPayments** (crypto) | A sandbox payout account. Turn on two-factor sign-in with an authenticator app, and keep the setup key. | **API key**, **Account email**, **Account password**, **2FA secret** (the authenticator setup key; without it each payout must be confirmed in NOWPayments by hand). | Payouts → Settings → Payout providers → NOWPayments (Sandbox) | Calls out only. Their payout API may ask for our server’s IP address to be added to an allowed list. Send test wallet addresses for the coins you will pay in. |

### Identity checks

| Service | What to create | What we need | Where it goes | Notes |
|---|---|---|---|---|
| **Sumsub** | A Sumsub account in **sandbox** mode, an app token for it, and a webhook in Sumsub pointing at the address our screen shows. | **App token**, **Secret key**, **Webhook secret** (the secret of the webhook you add in Sumsub). The names of your **check levels** for individuals and for companies (examples: `basic-kyc-level`, `basic-kyb-level`). | Admin → Compliance → Identity checks | **Calls us back** (webhook). Also decide who must pass a check (OPEN-ITEMS 3.34). |

### Where sales come from (besides Match-Trader, which is step 5.5)

| Service | What to create | What we need | Where it goes | Notes |
|---|---|---|---|---|
| **Stripe**, only if Stripe takes your challenge payments | A Stripe account in **test mode**. In Stripe → Developers → Webhooks, add an endpoint at the address our connector screen shows, with the events it lists (successful payment or checkout, refunds, disputes). | The endpoint’s **signing secret** (starts `whsec_`). | Admin → Integrations → Add connector → Stripe (Sandbox) | **Calls us back.** Your checkout must put the trader’s ID in the payment’s metadata as `trader_id`. Without it a payment cannot be tied to a partner, and the screen says so. |
| **TradeLocker**, only if you use it | A TradeLocker **Brand API** key for the demo environment. | **API key** and the API address. | Admin → Integrations → Add connector → TradeLocker | Calls out (we read sign-ups and closed trades). Your registration page must pass the click on to the user, as the connector screen explains. |

### Analytics (choose one, or none)

| Service | What we need | Where it goes |
|---|---|---|
| **Google Analytics 4** | **Measurement ID** (`G-…`) and a **Measurement Protocol API secret** (Admin → Data streams → your stream). Optionally the EU collection address. | Admin → Integrations → Website analytics |
| **Plausible** | The **domain** as set up in Plausible, and your own server’s address if you host it yourself. | same |
| **Matomo** | **Site ID** and your Matomo’s **address**. An **auth token** is optional; with it, Matomo can tell the visitor’s country. | same |

All of them call out only. The privacy notice must mention it (legal item 2.5).

### Messages and alerts

| Service | What to create | What we need | Where it goes | Notes |
|---|---|---|---|---|
| **Telegram bot for partners** | A bot made with @BotFather. Its name and picture are yours. | The **bot token**. | Admin → Integrations → Telegram bot | **Calls us back**: Telegram sends partners’ messages to our server, so it needs the public HTTPS address. |
| **Slack** staff alerts | In Slack: an app for your workspace with Incoming Webhooks on, and one webhook for a channel **only staff can read** (alerts name partners). | The **webhook address**. Treat it as a secret. | Admin → Integrations → Staff alerts | Calls out only |
| **Discord** staff alerts | Channel settings → Integrations → Webhooks → New webhook, on a staff-only channel. | The **webhook address**. Treat it as a secret. | same | Calls out only |

### AI (reports and the content kit)

| Service | What to create | What we need | Where it goes | Notes |
|---|---|---|---|---|
| **Anthropic** | An account at console.anthropic.com with billing. | An **API key**, which goes on the server as `ANTHROPIC_API_KEY`, with `AI_ALLOW_LIVE=true`. Then, on the screen: provider, model and a **monthly limit** (example $50). | Server secret store; then Admin → AI reports → Settings | Calls out only. **This costs real money even while testing**, so we need your yes and a budget for the test. |

### Outside apps in the portal (each optional)

| App | What we need | Notes |
|---|---|---|
| **Crisp** support chat | The **website ID** | Runs in the partner’s browser |
| **Intercom** support chat | The **app ID**, and its **identity verification secret** if partners should be recognised | same |
| **Google Tag Manager** | The **container ID** (`GTM-…`), and every outside address its tags load from | Check the tags yourself first: they run on partner pages. |
| **HubSpot** CRM sync | A **private app token** with the contacts read and write scopes | Calls out from our server |

All of these go in Admin → Apps. Before any of them is switched on, the privacy notice must say what each receives (OPEN-ITEMS 1.39, legal items 2.10 and 2.13).

### Summary: the decisions we need from you for 5.6

1. Which services you use. Strike out the rest.
2. Which payout methods go through a provider, and which stay manual (3.31).
3. Who must pass an identity check (3.34).
4. Your yes for each service before its first sandbox call, and for AI a test budget.
5. The hosting choice for a staging server (1.5), for the services that call us back.

## Step 5.7: moving from the old affiliate tool

### First, tell us about the old tool

- **Which tool it is**, or whether it is spreadsheets, and whether it can export CSV files or has an API.
- **What it holds:** sub-affiliates (who recruited whom), promo codes tied to partners, several currencies, different deals per partner.
- **The old link addresses and their format**, for example `go.example.com/abc123` or `?ref=CODE`. Old links must keep working after the move: we keep the old codes, and the old link domain must then point at our tracker, or redirect to it.

### Then send these exports

**How to send them:**
- CSV in UTF-8 with a header row. Your tool’s own export is fine: we map its columns.
- Put the files in a folder on this machine **outside the project**, for example `D:\Funded Beyond Affiliate System\import-data\`. Don’t email them: they hold personal data.
- They are never put in the repository.

**For the first rehearsal**, a full export or a sample of about 50 rows of each kind is enough. Before the final move, everything is exported again from the same moment.

| # | Export | Our columns (* = needed) | Also useful | Notes |
|---|---|---|---|---|
| 1 | **Partners** | `email`*, `name`*, `referral_code` (their old code, kept so old links work), `country` | Status (active or blocked), join date, their manager, group, tags, **the deal they are on** (plan name and start date), **who recruited them** (sub-affiliates) | The importer has no column yet for who recruited whom; step 5.7 adds it if you have sub-affiliates. **Don’t send** payout account details, passwords, tax forms or ID documents: partners enter those again here, and accept the agreement at their first sign-in (3.8). No invitations go out until you choose. |
| 2 | **Links and campaigns** | `partner`* (code or email), `short_code` (the old code), `url` (landing page), `name`, `campaign`, `s1`–`s5` (sub-IDs) | — | Landing pages must be on your allowed sites (Admin → Links settings). |
| 3 | **Traders** | `trader_id`* (**the same ID Match-Trader uses**), `partner`*, `email` (stored only as a hash), `country`, `signed_up_at` | — | This ties each existing trader to their partner, so their future purchases pay that partner. |
| 4 | **Past events** (sign-ups, purchases, refunds) | `type`*, `external_id`*, `occurred_at`*, `trader_id`*, `amount`, `currency`, `product_id`, `order_id`, `promo_code`, `partner`, `email`, `country` | Tell us how far back (for example 12 months) | For history and reports. They **earn no commission** unless you choose that, because they were already paid in the old tool, and partners get no emails for them. Refunds need the purchase’s order ID. |
| 5 | **Opening balances** | `partner`*, `amount`* (in USD, negative if they owe), `note` | — | What each partner is owed at the moment of the move, from the same moment as the final export. |
| 6 | **Promo codes**, if partners have their own | Code, partner, discount | — | Step 5.7 adds this kind if needed. |
| 7 | **Totals to check against** | Per partner, on the export date: traders, sales, commission earned, paid and owed | — | We compare our import with these to the cent. |

### What happens with them

1. We map your columns onto the importer (Admin → Data → Imports). Each file is checked row by row first, and nothing is written until the check is clean. Files are split into 2,000-row pieces.
2. We import into a **staging copy** in this order: partners, links, traders, events, balances.
3. We compare the result with your totals. Every difference is explained or fixed, and the mapping is corrected.
4. **Two rehearsals in a row with no unexplained difference.** We time them, so the move day can be planned.
5. **The cut-over plan:**
   - the day the old tool stops taking changes;
   - the final export;
   - the import;
   - the old link domain pointed at us;
   - invitations to partners, and what partners are told in advance: the agreement and tax form at first sign-in (3.8), and copying banner codes again (3.39).

   Every import can be undone if a rehearsal or the move goes wrong.

### Summary: what we need from you for 5.7

1. The old tool’s name and how it exports.
2. The exports above (start with partners, links and traders), placed in the folder outside the project.
3. The old link format and domain.
4. Whether there are sub-affiliates, partner promo codes, several currencies, or different deals per partner.
5. The totals per partner from the export date.
6. How far back past events should go.
