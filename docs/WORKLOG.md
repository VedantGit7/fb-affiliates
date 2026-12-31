# Work log

This log has dated entries, newest first. Each entry says what changed, how it was checked, and what is still open.
The current state of the project is in [`PROJECT.md`](PROJECT.md).

---

## 2026-12-31: Promo codes (6.70) and sign-in troubleshooting (6.71) on staging at `a634c5b`

- Pushed `a634c5b` (with the docs commits `7732c06`, `376869a` and 6.70 `3cad5d4`); CI passed (check, integration, images).
- The first staging deployment failed while pulling: GitHub's registry had not finished publishing the new postgres image. Nothing had been stopped. A minute later the image was there and the second deployment worked. The runbook says so now.
- Health and HSTS fine; System health shows `a634c5b` for every program; migration `0065` applied (the sign-in record settings read 90 days and 5 tries).
- Tested on staging, without sending any email:
  - A failed sign-in with an unknown address gives a *Ref*; Troubleshoot finds it, partly hidden.
  - Test partner *vd1*: the Access tab says *Their invitation email did not go out* (staging sends only to one address), and offers *Send the invitation again* and *Correct their email address*; the record is empty because it started today.
  - The delete preview says *Removed for good*; cancelled, nothing deleted.
  - The *A newer link was sent* page at phone width.
  - A help request from the sign-in page reaches staff as a bell notice that opens Troubleshoot.
  - Coupons opens with Codes, Requests and Settings.
- Not yet in production (waiting for the go-ahead).

## 2026-12-31: Why someone cannot sign in, Troubleshoot, deleting partners (6.71), built and tested locally

On staging since the same day (entry above). Raised after an invited partner chose a password and later could not sign in, and nobody could tell why.

- **A sign-in record:** every sign-in step with a plain reason, the site, the device and browser, a shortened address and a *Ref*. Never the password. An unknown address is kept hashed and partly hidden, and tied to the account it most likely meant (a typo, Gmail dots). Kept 90 days (a setting), in the data export, removed by the erase. Migration `0065_sign_in_events`.
- **Why can't they sign in?** on the partner's Access tab: a verdict, the facts, the record, and one-click fixes (send the invitation or a new password link, a message to copy, correct the email, turn off two-step sign-in), each audited.
- **Troubleshoot** page: search by email, name, partner code, *Ref*, promo code or sale ID; known problems with what to do; record settings.
- **For partners:** a *Ref* on every error; a hint after two wrong passwords; separate pages for a used, replaced or ended link; *Open this page in your browser* when the browser does not keep the sign-in; *Having trouble signing in?* reaches staff with the diagnosis. Staff are alerted after 5 failed tries in 30 minutes (a setting). English and Spanish.
- **Delete partner** (*Danger zone*, permission *Delete partners*): removed for good when nothing is attached, then *Invite again*; closed and erased when they have history; refused while money is owed, a payment is in progress, they are in another brand, or partners sit under them in the binary tree. *Cancel* on the Invited tab.
- **Checked:**
  - Tests: unit (web 1008, shared 479, mail 52, i18n 15), the web API suite with the new `sign-in-trouble.test.ts` (her case step by step), the new e2e spec and the sign-in, staying-signed-in, partners, add-sub, languages, menu and system specs (19).
  - Hands-on at 800px and phone width, with her case staged: an old link, a password chosen, a typo address, two wrong passwords from Instagram's browser on an iPhone. The Access tab says *Wrong password 2 times*, names the device and the other address, and offers *Send a new password link*.
- **Fixed along the way:**
  - A help request hid the real reason in the verdict.
  - Times mixed local and UTC; now UTC throughout.
  - Step names read like successes on a failure (*Signed in with password*); now *Sign-in with password: Wrong password*.
  - The browser check could add lines to anyone's record; it now needs a sign-in that worked from the same connection in the last 5 minutes.
  - The two new public routes are on the reviewed list (SECURITY.md).
- **Open (6.71):** 5.149–5.153 (the record starts now; no unblock button; correct email for partners only; how unknown addresses show; the binary tree blocks removing for good).

## 2026-12-31: Promo code system (6.70), built and tested locally

Not yet on staging or production.

- **Partners ask for codes** on *Promo codes*: the code is checked as it is typed, the discount, dates and uses stay within the limits, and a note goes with it. The request shows *Waiting for approval*, *Approved* or *Declined* with the reason, and can be changed or cancelled while it waits. The partner gets an email and a bell notice in English or Spanish.
- **Masters make codes for their subs** on *Sub-affiliates*: one sub, several, a group or all, from a pattern such as `{FIRST}10`, previewed with each line's problem. The same approval rule applies, and the master sees each sub's code with uses, traders won and net sales. A sub hears when a code is made for them.
- **Staff**, on *Coupons*:
  - *Codes* shows real use counts, a searchable partner picker, and bulk create by pattern, group, tag or CSV file.
  - *Requests* lets staff approve (changing the code if needed) or decline with a reason.
  - *Settings* holds the rules: whether partners may ask, whether approval is needed, whether masters may make codes, the limits, the code format and blocked words. A partner's own limits sit on their page.
  - Add partner and Add sub-affiliate take an optional code.
  - A bell notice and a daily-summary line cover waiting requests. Limited-scope staff work only on codes of their partners. Everything is audited.
- **Crediting fix:** a paused, ended, not-yet-started or used-up code no longer credits its partner. The sale goes to the link or referral code, and the reason is kept.
- Migration `0064_coupon_requests` adds a table and columns with defaults, so the previous commit runs with it.
- **Checked:**
  - Tests: the web API suite, ingest 188, the unit tests (web 995, shared 479, mail 26, i18n 15), `coupons.test.ts` 15, and the coupons, notifications, subs, partners, languages and add-sub e2e specs.
  - Hands-on as staff and a master at 800px and phone width; the emails in the local mail catcher.
- **Fixed along the way:**
  - Changing a code without naming a partner cleared its partner (only in the new code).
  - The staff notice is sent after the answer. With many staff it had made a master wait about 2.5 s per code.
  - The public API's `currency` field is accepted.
  - The Ends date fits on a phone, and plural wording reads right.
  - Two tests that broke on today's date or on test order (`plans-v3` dates moved to 2035/2036; the notifications spec accepts *My language*).
- **Open (6.70):** no commission rate per code; codes for partners only; a refunded sale still counts as a use.

## 2026-12-31: Production at 5350004 (6.67 to 6.69)

With Funded Beyond's yes, production moved from `e50798d` to `5350004`.

- Before: `backup.sh now` made the full copy and the readable copy of the database and the copy of the files on the server, then **failed to copy them away**: Backblaze B2 answered *Access Denied* when the backup tool opened its settings file in `fb-affiliates-production-backups`. System health already showed the full copy away failing since 2026-12-30 about 11:49 UTC; the 15-minute copy of changes still goes there. The restore point `before-5350004` was then made on its own. Logged as OPEN-ITEMS 1.57 for Funded Beyond (the key is theirs to check).
- `IMAGE_TAG` set to `5350004…` in Coolify (checked after a reload: the new value, not the old one), then Redeploy. The new web app answered within about 70 seconds.
- After: the three health addresses answer; System health shows web, tracker, API and worker at `5350004` (migrations 0060 to 0063 ran); the only item not OK is the full copy away. HSTS: `curl -sI https://affiliates.fundedbeyond.com/login` shows `strict-transport-security: max-age=63072000; includeSubDomains` (closes the last check of 6.58 and 6.67).
- Read-only look as staff in Chrome: the daily summary card (off), the partners list with the sign-up answer filter, Payment settings with *Ask before approving* on and *Send on approval* off. Nothing saved, nothing sent.

## 2026-12-31: Quick wins, easier navigation and staff and partner improvements on staging

Pushed the 6.67, 6.68 and 6.69 commits and put staging on `5350004`.

- The first CI run failed on two things that only an empty database or the whole tree shows: the first-steps API test expected a partner to exist already (it now makes its own), and one line of the plans browser test was not formatted. Fixed in `5350004`; CI then passed (check, integration, images; in the images job two browser tests passed on a retry: advertiser portal, wrong passwords).
- Staging: the three health addresses answer; System health shows web, tracker, API and worker all at `5350004` (migrations 0060 to 0063 ran). HSTS: `curl -sI` on the portal and back office now shows `strict-transport-security: max-age=63072000; includeSubDomains`; the tracker and API addresses do not send it (as built); production does not send it yet (it runs `e50798d`).
- Walkthrough on staging as staff at 800 px and phone width, saving nothing: the daily summary card (left off, so no real email goes out), *My menu* (opened, closed without saving), the partners list with the *Sign-up answers* filter and column, *Payouts → Settings* with *Ask before approving* on and *Send on approval* off. No sideways scroll.
- Open: production release (needs the owner's yes), then HSTS on production.

## 2026-12-31: Staff and partner improvements (built locally, not yet released)

The rest of the improvements list (OPEN-ITEMS 6.69; closes 4.46, 4.50, 4.56, 4.106 and 4.107, and the two left-opens of 6.67 and 6.68).

**Changed**

- *My menu* in the account menu: each staff member hides pages from their own menu (`users.hidden_menu_pages`, `PUT /api/admin/menu {mine}`); pages the owner hid show greyed there. *Invite your team* counts staff of this brand.
- Team-member and advertiser invitation links last `invite_link_hours`; both emails say how long (Spanish updated).
- The tracker, API and worker images take `GIT_SHA` as `APP_VERSION` and report it in their heartbeat; System health shows each program's version and notes servers on different versions.
- Daily summary by email: a card on *Notifications* (`/api/admin/digest`, `users.digest_hour`), the worker job `staff_digests` (`apps/connector/src/staff-digest.ts`, `STAFF_DIGESTS`), the editable email `staff_digest`. Lines come from `DIGEST_LINES` in `@fb/shared/notifications`, each with its permission; counts follow the data scope and brands.
- Partners get `sale_in_review` and `sale_rejected` emails with the reason (16 Spanish texts), under the new email choice *A sale of mine goes to review or is rejected*.
- *Payouts → Settings*: *Ask before approving* (on) opens a confirmation with the partner and amount or the total; *Send on approval* (off) sends through the providers for staff with `payouts.execute` (`src/lib/auto-send.ts`, up to 20 at once).
- The partner import takes `plan` (name or ID of an active plan). The partners list has a *Sign-up answers* column, an `answer` filter (traffic source, expected sales, questions with choices) and the answers in the CSV export (`src/lib/partner-answers.ts`).
- Migrations `0062_my_menu` and `0063_staff_digest` (columns only).

**Found by the tests**

- A full API run failed twice on a custom role that had no permissions for a moment. The custom-role cache could keep a read that started before a role was saved, so a new role could be unknown for up to 30 seconds. A read overtaken by a change is no longer kept (`src/lib/access.ts`, test `role-cache.test.ts`); the new payouts test makes its role through the app.
- The shared notification-choices test needed the new email choice; the summary card's list started each item with a capital.

**Checked**

- Typecheck (shared, db, mail, ingest, ops, connector, web), Biome on every changed file, i18n (es: 2725 translated, 0 missing), `next build`; no drift after 0063.
- Unit tests: shared 473, mail 52, ingest 191, ops 35 (versions per program), connector 46 (the summary: hour in the brand's time zone, role and scope, once a day, none when nothing waits, off), web 980.
- Web API suite: 646 passed, 6 skipped. New cases: one's own menu, invitation hours for team and advertisers, sale emails queued with the reason, send on approval for finance and not for an approver, the plan column, sign-up answers in the list, filter and export. One timing test (sign-in limits) failed once under load and passed on its own; nothing here touches it.
- Browser tests, the whole suite: 93 passed, 1 skipped, 2 failed; both pass on a rerun (5 of 5). The finance test expected one part of a split payment in the new confirmation, which shows the whole amount ($500.00) and now checks that; the too-many-wrong-passwords test is the same timing case as above. The menu test now also covers *My menu*.
- The worker sent the summary to the local mail catcher ("9 things wait for you": applications, documents, payments to send, with the brand's date).
- Walkthrough at 800 px and phone width: the summary card (turned on, saved, then off again), *My menu* (hid a page for one person only, then put back), System health versions (tracker and API show theirs), the two payment switches, the partners list filtered on "YouTube" with the new column; partner Mara Master at phone width in English and Spanish (the new email choice, on by default). Local settings, languages and her language were put back.

**Open**

- The summary counts but does not list items, has one hour a day and is in English. Text answers are not filtered. Sale emails go only to active partners. HSTS to check with `curl -sI` once released. Not pushed.

## 2026-12-30: Easier to find your way (built locally, not yet released)

The second batch of the improvements list (OPEN-ITEMS 6.68; closes 4.105).

**Changed**

- *Program settings → Staff menu*: the owner unticks pages the programme does not use (`brands.hidden_menu_pages`, `/api/admin/menu`, audited). The menu follows at once and offers *Show N hidden pages*; hidden pages still open by link and through the search. Dashboard, Program settings and Settings cannot be hidden.
- Search in the header (Ctrl+K): pages by title, group or other words, hidden ones marked, and partners by name, email or code. The menu, the setting and the search share `src/lib/admin-nav.ts`.
- *First steps* on the staff dashboard (`/api/admin/setup-guide`, `src/lib/setup-guide.ts`): seven steps read from the data, marked by hand where the data cannot tell, hidden and shown again from Program settings (`brands.setup_guide`).
- *Your first steps* on the partner dashboard (`/api/affiliate/first-steps`, `components/affiliate/first-steps.tsx`): five steps from their own data, in English and Spanish (25 texts), hidden and shown again from their Settings page (`affiliates.first_steps`); not for team members.
- Migration `0061_menu_and_first_steps` (three columns with defaults).

**Found by the tests**

- The data-scope guard test flagged the two new staff routes; both are listed as programme settings (the setup guide reads counts only).
- The header button was labelled "Search pages and partners", which clashed with the Countries page's own *Search* field in a browser test (and would for a screen reader too); it is now "Find pages and partners (Ctrl+K)" and still shows *Search*.
- The partner browser test left the Settings page before the save had finished; it now waits for the button to change.

**Checked**

- Typecheck (web, db, connector), Biome on every changed file, i18n (es: 2709 translated, 0 missing), `next build`; no drift after 0061.
- Unit tests: web 977, including the menu list (every page has a permission; the fixed pages cannot be hidden; search words).
- Web API suite: 644 passed, 6 skipped, including 7 new cases (who may read and change the menu, refused pages, the audit, the owner's steps marked and hidden, a partner's steps from their data).
- Browser tests, the whole suite: 95 passed, 1 skipped, including the new menu and partner first-steps test.
- Walkthrough: staff at 800 px (the first-steps card, Ctrl+K finding Loyalty by "gold" and Mara Master by name, Enter opening her page, Staff menu hiding two pages and the menu following) and at phone width (search with a hidden page marked); partner Mara Master at phone width in English and in Spanish (marked a step, hid the list, showed it again from Settings). Her language, the portal languages, her first steps and the menu were put back afterwards.

**Open**

- One menu for all staff (no per-person menu). The team step counts staff in every brand. Not pushed.

## 2026-12-30: Quick wins (built locally, not yet released)

Seven small changes to screens staff already use (OPEN-ITEMS 6.67; closes 4.103, 4.104, 5.13 and 6.58).

**Changed**

- *Assign a plan* and the plan simulator pick the partner from the searchable partner list (name, email or code); staff without `affiliates.view` still type a code or ID.
- A partner's *Plans* tab has *Change plan* (`change-plan-dialog.tsx`, with the plan list moved to `plan-picker.tsx`) and *End now* on their own assignments. A start of "now" is sent as the exact time, so it follows a plan given earlier in the same minute (found by the browser test).
- *Send invitations again* on the Invited tab is one request, `POST /api/admin/affiliates/invitations` (up to 200, four at a time; per-partner reasons; each audited). The single and bulk routes share `resendCheck`.
- Reminder before an invitation link ends: worker job `invite_reminders` (`INVITE_REMINDERS`), brand setting `invite_reminder_hours` (default 24, 0 = off; migration `0060_invite_reminder`), email `partner_invite_reminder` (Spanish added), sent with the new `sendEmailOnce`.
- Staff invitation links last `invite_link_hours` too; the staff email and `create-admin --print-link` say how long.
- System health shows the commit (`APP_VERSION`, from `GIT_SHA` in CI's web image build).
- HSTS is set in `src/proxy.ts` at run time when the address is https.

**Checked**

- Typecheck, Biome and i18n (es: 2684 translated, 0 missing); `next build`.
- Unit tests: shared 473, mail 26, connector 19, web 969. Connector database test for the reminders (due, not yet, gone, reset link, has a password, off).
- Web API suite: 637 passed, 6 skipped, including new cases for staff link hours, the reminder setting and the bulk send (scope, password, unknown IDs, limits).
- Browser tests: plans (with Change plan and End now), plan types, plans v3, subs, add-sub (with the bulk send) and back office: 11 passed.
- HSTS: a second local instance with an https address sent `strict-transport-security: max-age=63072000; includeSubDomains` on `/login` and `/api/health`; the plain-http one sends none.
- Walkthrough as staff at 800 px and phone width: the Invited tab's reminder row (off and on again), *Change plan* with its plan search (cancelled), System health's version line, and *Assign a plan* finding a partner by name (closed without assigning).

**Open**

- Team and advertiser invitations still last an hour. Only the web image carries its commit.
- Not pushed: staging and production get it after Funded Beyond's yes; then check HSTS with `curl -sI`.

## 2026-12-30: Dubai first and the Invited tab on staging

Pushed `268e0ec..e08ffa0` (6.64, 6.65, 6.66 and the docs). The first CI run (`9e872f7`) failed in `back-office.spec.ts`: Partners opened on *Invited* without a tab in the address; fixed in `e08ffa0` (see below), and its CI run passed (check, integration, images; in the image job one sign-in limit test had flaked once and passed on retry). Staging redeployed by hand in Coolify at `e08ffa0`; migration 0059 applied (the partner settings answer with 72 hours and AE).

**Checked on staging (nothing saved or sent):** Partners opens on Active; the *Invited* tab lists the three partners added on 2026-12-28, each with "No working link" (their old one-hour links), and shows the settings card; *Add a partner* starts at AE +971 with "50 123 4567" and has the new fields. *Send again* was not pressed, as it would email real addresses. The browser pane refuses service workers on staging and production alike (CI's install test passes in Chrome).

**Production, same day:** full copy `20261230T105811Z` (database, readable copy and files, 121.2 MB, copied away) and restore point `before-e08ffa0`; `IMAGE_TAG` set to `e08ffa0…` (checked after a reload) and Redeploy (1 min 14 s, no errors). Read-only checks: migration `0059_invite_link_hours` finished, the brand reads 72 hours and AE; the three health addresses answer 200 (database up); signed out, the admin API answers 401. The back office itself was not opened on production (the pane is not signed in there). Rollback: `IMAGE_TAG` back to `268e0ec…` (0059 only adds two columns with defaults, so the older release runs on it).

**Checked on production through Claude in Chrome (signed in as staff; nothing saved or sent):** Partners opens on Active (12 active, 2 suspended, 3 invited); the Invited tab lists the three partners without a password, each "No working link", with the settings card (72 hours, AE +971); *Add a partner* and *Add a sub-affiliate* start at AE +971 with "50 123 4567" and show every new field; the master list has 14 partners with a search box and badges on the 2 not active; an invited partner's page shows the banner with *Send the invitation again*; no console errors. Chrome's window would not resize and the site refuses to load in a frame (its clickjacking guard), so the phone width was not checked there (it was checked locally on the same code).

**Found there and fixed locally (not yet released):** when no earlier invitation is on record, the banner read "Invited, no password yet. the link no longer works." with a small *t*; the second sentence now starts with a capital (`invitation-banner.tsx`).

**Banner fix released to staging:** pushed `1a065b7..e50798d` (CI passed: check, integration, images), staging redeployed at `e50798d`; an invited partner's page there reads "Invited, no password yet. The link no longer works." **Banner fix in production, same day:** full copy `20261230T114903Z` (128.1 MB, copied away) and restore point `before-e50798d`; `IMAGE_TAG` set to `e50798d…` (checked after a reload) and Redeploy (1 min 24 s, no errors; no migration). The three health addresses answer 200; in Chrome, Partners opens on Active and an invited partner's banner reads "The link no longer works." Rollback: `IMAGE_TAG` back to `e08ffa0…`.

**Still open:** the three invited partners on production have no working link ("Send again" emails them; Funded Beyond's call).

---

## 2026-12-30: Dubai first, the add form's other details, and the Invited tab

Funded Beyond asked for phone fields to start at Dubai's code and example, for all eight suggested improvements to the add forms, and for an *Invited* tab on Partners.

**Built:** phone fields start at UAE +971 with the example "50 123 4567" (`DEFAULT_PHONE_COUNTRY`, `phoneExample`, `splitPhone` in `@fb/shared/countries`; the first code is a setting, `brands.default_phone_country`). The add form (`add-partner-dialog.tsx`, two columns from 640 px) adds country of residence (following the phone code until chosen; compliance worked out at once), company, Telegram, group (with its payment frequency), manager (with a manager-history row), tags (those in use offered), language (`user.locale`, when more than one is offered), a searchable plan list and a plan start day; a debounced duplicate check (`/api/admin/affiliates/duplicates`: email blocks, phone and company warn, out-of-scope partners unnamed); its lists come from `/api/admin/affiliates/add-options`. Invitations: the link lasts `brands.invite_link_hours` (1 to 168, default 72; stretched in `sendResetPassword` only for partner invites; the `partner_invite` email says how long, in English and Spanish); `/api/admin/affiliates/[id]/invitation` (GET state, POST send again, ending older links, audited `partner.invitation_sent`, 409 once they have a password); a banner with *Send the invitation again* on the partner's page; the *Invited* tab (`invited=1`, count `INVITED`) with an Invitation column, *Send again* per row and for a selection, and the settings card (`invitation-settings.tsx`, through `/api/admin/partner-settings`). The phone picker (`components/phone-field.tsx`, now shared and translated) is also on the admin Details tab and the partner's Settings page (whole row). The partner CSV import takes `master`, `phone` and `company`. Migration `0059_invite_link_hours`.

**Checked:** `countries.test.ts` (2 new: splitting a saved number back into code and number, the example numbers; shared 473); new `partner-invitations.test.ts` (5: the other details saved, the group's payment frequency, the manager history, a plan from a later day, the invitation in Spanish, each bad value refused with nothing made; duplicates by email, phone and company, a staff email, a partner out of scope unnamed, partners refused; link hours 1 to 168 and the first phone code, the email saying "24 hours", a reset link still one hour; sending again ends the older link, audited, the Invited list and count, 409 once a password exists, out of scope 404; the CSV `master` column with a master higher up in the file, a bad phone, an unknown master and someone as their own master refused, two levels deep in the tree, the master told, undo); the whole API suite 635 passed, 6 skipped (14 files needed the local simulator, which was not running at first; they passed once it ran; one test changing the programme's languages raced another file's and was narrowed); web units 967 (the add form's lists counted as programme settings in the data-scope check); mail 52, i18n 15 (Spanish complete, 2680 texts); e2e: `add-sub.spec.ts` (new: UAE +971 and "50 123 4567" first, country following the phone code, the company warning, a plan found by searching and started three days later; new Invited tab test: the link, *Send again*, the old link ended, the banner on the partner's page) and `apps`, `languages`, `notifications`, `partner-comms`, `leftovers`, `subs`, `network`: 22/22; typecheck and Biome clean; `next build`. In the pane as staff at 800 px: added a partner with "050 123 4567" (saved as +971501234567, country UAE filled in), company, a tag and *Default: 15%* from 2027-01-05, the summary saying the link works for 3 days; the Invited tab with its settings and the row (sent, works until), *Send again*; the banner on the partner's page; the Details tab phone (moved to a whole row after the walk showed the number box cramped) saved as +971507654321. At 375 px the Invited tab and the add form are one column. As partner Mara in Spanish (offered for the check, then put back): the phone starts at her country (DE +49, example "1512 34567"), "emir" finds Emiratos Árabes Unidos +971, saved as +971559876543 (cleared again).

**CI then caught** that Partners opened on *Invited* when the address had no tab (it fell back to the second tab in the list, which had been Active): it now falls back to Active by name, and the Invited browser test checks it; `back-office.spec.ts` and the other Partners-list browser tests pass again (20/20).

**Still open:** release (push, CI, staging, production with a backup first; migration 0059), the items left open in OPEN-ITEMS 6.66.

---

## 2026-12-30: Phone and plan in the add forms; the binary Under list

Funded Beyond asked for the binary card's typed *Place … under* code to use the partner list too, and for *Add partner* to take a phone number with its country code and an optional commission plan.

**Built:** *Add a partner* and *Add a sub-affiliate* are now one form, `components/admin/add-partner-dialog.tsx` (`mode: 'partner' | 'sub'`; the page's own add-partner form is gone). **Phone** (optional): `components/admin/phone-field.tsx`, a searchable country-code list (country name, ISO code, or "+91" / "91") next to the number; it starts from the browser's country; the form shows "Saved as +…" before saving, or what is wrong. `@fb/shared/countries` gained `callingCode`, `searchPhoneCountries` and `phoneFromParts` (the national 0 dropped except where the country keeps it, as in Italy; a number typed with its own + or 00 wins); calling codes for 244 countries. **Commission plan** (optional): shown to staff with `plans.manage`; the active plans of the brand, "The programme’s usual plan" by default; the server checks the right and that the plan is active, then assigns it to the new partner from now in the same transaction as the account (audited with the phone). **Binary:** *Under* is the partner picker (the partner left out of their own list); the binary route now refuses a parent outside the staff member's data scope (404, as an unknown code).

**Checked:** `countries.test.ts` (3 new: codes, search, building the number; shared 471); `add-sub.test.ts` (phone and plan saved and assigned from now, audit, a bad phone or an archived or unknown plan refused with nothing made, both optional; binary placement under a partner out of scope refused); the whole API suite 630 passed, 6 skipped (12 needed the local API service, which was not running at first; they passed once it ran); web units 961; e2e `add-sub.spec.ts` (new: Add partner with "+44" picked, a too-short number refused, "07946 000000" saved as +447946000000, a plan picked), `network.spec.ts` (binary through the list), `subs.spec.ts`, `leftovers.spec.ts` (Add partner by invitation): 8/8; typecheck and Biome clean; `next build`. In the pane as staff at 800 px: Add partner with India +91 picked from the browser, "098765 43210" shown as +919876543210, plan *Default: 15%* chosen; the new partner's Plans & campaigns shows the plan "assigned to this partner"; their binary card placed them left of Mara through the list. At 375 px the sub form is one column and the code list searches ("spain" → Spain +34).

**Still open:** release (push, CI, staging, production with a backup first), OPEN-ITEMS 6.64 and 6.65.

---

## 2026-12-30: Staff add sub-affiliates under a master

Funded Beyond asked for *Add sub-affiliate* next to *Add partner*: the same name and email, plus a *Select master* list of all partners with a search box. Their answers to the plan: every partner in the list whatever their status, the master told in the portal (no email), and both extras (an *Add a sub* button on a partner's Sub-affiliates tab with that partner chosen, and *Change master* using the same list instead of a typed code).

**Built:** `components/admin/partner-picker.tsx` (a searchable list on the server, `GET /api/admin/affiliates/lookup?q=&exclude=`: name, email, company or code, every status, 20 at a time, newest first, only partners in the staff member's data scope, `affiliates.view`); `components/admin/add-sub-dialog.tsx` (name, email, master; *Add another* keeps the master; a link to the new partner). `POST /api/admin/affiliates` takes an optional `masterId`: a master outside the staff member's scope or unknown is refused (400) and nothing is made; the account, `setMaster` (`via: 'STAFF'`, reason *Added by staff*, by the staff member) and the binary placement are one transaction; the audit row names the master; the master gets an in-portal notice in their language (`notifySubAddedByStaff`). Staff-added subs show *added by the team* (Spanish *añadido por el equipo*) and skip the master's approval. Partners → *Add sub-affiliate*; on the Sub-affiliates tab, *Add a sub* and *Change master* with the list (the partner is left out of their own list).

**Checked:** new `tests/api/add-sub.test.ts` (6: added under the master with tree, history, audit, notice in Spanish, no email to the master, the invitation; a suspended master accepted and an unknown one refused; without a master as before; the search by code and by email, every status, `exclude`; a manager with assigned partners sees and may choose only theirs; a partner gets 403) and the whole API suite (629 passed, 6 skipped; the first run's 17 failures were the tracker not running locally, and passed once it ran); web units 961, engine 118, i18n 15; new e2e `add-sub.spec.ts` with the changed `subs.spec.ts` 3/3; typecheck and Biome clean; `next build`. In the pane as staff: Partners → *Add sub-affiliate*, searched *Mara*, added *Walk Picked Sub*; on Mara's tab *Add a sub* opened with Mara chosen and added *Walk Tab Sub*; *Change master* moved Walk Tab Sub under Walk Picked Sub and back. As Mara: both subs on Sub-affiliates (the second at level 2 while moved), two notices *… was added as your sub-affiliate*. At 800 px the master's full name showed and Reason was squeezed, and on a phone both fields ran past the card: the two fields now stack below 1024 px and may shrink, checked again at 800 px and 375 px (no sideways scroll on the portal page either).

**Still open:** release (push, CI, staging, production with a backup first), OPEN-ITEMS 6.64. The binary card's *Place … under* still takes a typed code.

---

## 2026-12-30: Staying signed in after closing the browser

Funded Beyond had to sign in again after every closed tab or browser, on several computers. **Found:** the sign-in itself was kept: production's sessions table holds every staff sign-in since 12-28, each valid for 7 days, and a probe in a real Chrome (local, also with production's secure `__Secure-` cookies) showed a 7-day cookie after the password, after the two-step code and after browsing, still signed in after a simulated restart. But `/` always sent people to `/login`, and the sign-in page always showed the form, without looking at the session; so opening the site looked like being signed out. (A first reading that blamed the browser was wrong: the sessions table's last-used time only moves when a session is renewed, once a day.)

**Built:** `lib/signed-in-home.ts`: when the session is valid and the account active, `/` and `/login` send the person to their home, or to the `next` page when it is in their own area (`landingFor` in `lib/safe-next.ts`; another area would refuse them and send them back to sign-in, a loop). The form still shows for an account that is not active and for staff away from the approved addresses (`/login?refused=address`). The client form moved to `app/login/login-form.tsx` unchanged; `app/login/page.tsx` is now the server check in front of it.

**Checked:** unit tests for `landingFor` (web units 959); new e2e `stay-signed-in.spec.ts` (a partner through the page, then a restart: `/`, `/login`, `/login?next=/affiliate/subs` and `/login?next=/admin` land in the portal; suspended, the form shows; staff through the page with a two-step code, then a restart: `/` and `/login?next=/admin/partners` land in the back office) with `auth.spec` and `access.spec`: 8/8. Typecheck and Biome clean. In the pane, `localhost:3100/` took a partner signed in two days earlier straight to the portal.

**Released to staging:** with Funded Beyond's yes, pushed `268e0ec`; CI run 52688550920 passed (check, integration, images); staging redeployed in Coolify (finished). In the pane, still signed in as staff, `affiliates-staging.fundedbeyond.com/` and `/login` opened the back office; from outside, signed out, `/` answers 307 to `/login` and `/login` 200.

**Released to production:** Funded Beyond said to release. From Coolify's terminal on production's `backup` container: `backup.sh now` (full copy `20261230T061554Z`, readable copy and files, 107.6 MB kept, copied away to B2) and `pg_create_restore_point('before-268e0ec')` (9/D80014D0). `IMAGE_TAG` set to `268e0ec…` (one `IMAGE_TAG`, checked after a reload) and Redeploy: finished. `affiliates.`, `go.` and `affiliates-api.` health 200; signed out, `/` answers 307 to `/login` and `/login` 200. The pane's production tab was signed out, so the signed-in reopen was not tried there (no password sign-in by Claude); the same image passed it on staging.

**Still open:** Funded Beyond to try it on production (sign in, close the browser, reopen the site), OPEN-ITEMS 6.63.

---

## 2026-12-28: Sub approval and partner splits in production

Funded Beyond said to release. From Coolify's terminal on production's `backup` container: `backup.sh now` (full copy `20261228T181648Z`, readable copy and files, 25.3 MB, copied away to B2, 9 s) and the restore point `before-56e741d`. Then `IMAGE_TAG` set from `c37495e…` to `56e741de2ad46d10bb1a5f259d82509713895586` and Redeploy (about 1.5 min, finished); every container is new, `migrate` exited before the programs started, and `_prisma_migrations` lists `0057_sub_approval_by_master` and `0058_master_splits` as finished. The three `/health` addresses answer 200 (`{"ok":true,"db":"up"}`). Not checked signed in on production (the pane had no production sign-in). Undo: `IMAGE_TAG` back to `c37495e…` and Redeploy (both migrations only add, and the old commit runs with them), or restore to `name:before-56e741d`.

---

## 2026-12-28: Sub approval and partner splits on staging

Funded Beyond said to push. Ten commits pushed to `main` (`c37495e..56e741d`); CI passed (checks, integration, images built, tested and published as `:56e741d` and `:main`). Staging redeployed in Coolify (2 min 14 s, success): `migrate` ran `0057` and `0058` (the web, tracker and API only start once it succeeds), and the three `/health` addresses answer 200. Then, with Funded Beyond signed in as staff (read only, nothing saved): Partners → Approval queue shows *Partners approve their sub-affiliates* on and *Partners set their subs' split* off (the defaults); a partner's Sub-affiliates tab shows the new card *Splits … sets* beside *Split with master*, also at 375 px with no sideways scroll; the new staff calls answer. Then the partner's side, as Funded Beyond suggested: the switch turned on, staff signed in as the test partner VEDTES-6096 with full access (Partner → Access; audited, one hour), and on Sub-affiliates the card *Your share of your subs' commission* showed their one sub. 10% for all subs showed "10% to you · your share for all subs"; a group *Staging test* at 12% with the sub in it showed "12% to you · group Staging test"; the sub's own 5% showed "5% to you · their own share". At 375 px nothing in the card stuck out. Afterwards the three choices were cleared, the partner session ended and the switch turned off again, so staging is as before (the history keeps the test rows, and the sub may have had the split emails). Production still runs `c37495e`.

---

## 2026-12-28: Partners set the split with their subs

Funded Beyond asked how a partner shares commission with their subs today (only staff can set a split, per sub, or the plan's overrides pay the master) and chose: **staff set the highest share**, and the partner picks **per sub, for all at once or by group**, with every option easy to use.

**Built:**

- A switch on **Partners → Approval queue**, *Partners set their subs' split*, with the **highest share** (20% unless changed; `settings.manage`; audited as `PARTNER_MASTER_SPLITS_CHANGED`). Off by default. On a master's **Sub-affiliates** tab, the card *Splits … sets* shows what they chose and lets staff give that partner a highest share of their own (`affiliates.manage`, audited).
- On the partner's **Sub-affiliates** page, the card *Your share of your subs' commission*: a share **for all subs** (new subs included), **groups** with a share each (make, rename, change, remove; at most 50), and **each sub** with a group menu, a share of their own and what applies now and why (*their own share*, *group …*, *your share for all subs*, *set by Funded Beyond*, *capped at …%*). Tick several subs (or *Select all shown*, with a search) to put them in a group, give them a share or clear it at once.
- The most specific choice wins (own, then group, then all), none goes above the highest share, and 0 means no split. Choices become ordinary splits from the moment they are saved (source *set by the master*), so commissions, refunds and reports work as with any split; what was made before keeps its share. Declined or closed subs get none.
- A sub whose share changes gets the email *Your commission share with … changed* (`split_changed`, an account email, editable) and a notice; an applicant still waiting is not emailed.
- A split staff set by hand stays staff's (the partner sees it as *set by Funded Beyond* and cannot change it) until staff press **Let the master decide** on the sub's split card. Turning the switch off ends the partners' splits and keeps their choices for when it is on again; lowering a highest share lowers the splits above it at once. A sub moved to another master loses the old master's choices.
- `GET/POST /api/affiliate/sub-splits` (the portal's *Sub-affiliates* permission; audited as `partner.sub_splits_changed`), `GET/PUT /api/admin/master-splits`, `GET/PUT /api/admin/affiliates/{id}/split-choices` (highest share, hand back). Migration `0058_master_splits` adds the switch, the highest shares, the partner's choices, the groups table and who set each split; subs who already had a split are marked as set by staff.
- Spanish for every new partner text, email and answer.

**Checked:** typecheck (21 of 21), Biome, every unit test (web 957, engine 118 with 2 new ones for choosing and capping a share, mail 52, shared 468 and the rest), the API tests (web 623 with 11 new ones: the switch and its permission, the share for all with the email and audit, group over all and own over group, 0 as none, the partner's and the programme's highest share, the staff split that stays until handed back, removing a group, someone else's sub or group 404, switching off and on, declined and waiting subs, moving to another master), and the browser tests (89; a new one turns the switch on as staff, sets a share for all, makes a group, puts two subs in it at once and gives one their own share at 1280, 800 and 375 px, then checks the partner's profile as staff). The two tests that fail beside other runs (a Spanish sign-in limit in the browser, a System health notice) passed alone. **Walkthrough** on localhost as the partner Mara Master (two subs, one waiting for approval, one declined applicant): 8% then 10% for all, a group *Leaders* at 15% with Lucía in it, 25% refused for Marta (*Enter a share from 0 to 20%*), 6% saved as her own share; at 800 and 375 px with no sideways scroll; the whole card in Spanish; as staff the switch at three widths, the partner's choices and the sub's split history (*set by the master*). **Found and fixed:** the first save counted the declined applicant too and emailed him (declined and closed subs now get no split and no email; a waiting applicant gets the split but no email); a staff split *from today* was refused when the partner had changed it earlier that day (it now starts at once); the highest-share field gave an error 500 on a word instead of a number; on a phone the bulk *Put in group* button stuck out of its bar.

**Still open** (open item 6.62): the release; planning a partner's split for a later date; the sub seeing their split history in the portal.

---

## 2026-12-28: Partners approve the sub-affiliates who apply under them

Funded Beyond saw a partner's Sub-affiliates page with someone waiting and asked that the partner can approve them, not only staff. Chosen: **the partner or staff** decide (whoever is first), staff are told when a partner decides, and it is a switch; **flagged applications** (applied from another country than the one given) go to the partner too, with the flag shown.

**Built:**

- A switch on **Partners → Approval queue**, *Partners approve their sub-affiliates* (on by default; `settings.manage`; audited as `PARTNER_SUB_APPROVAL_CHANGED`). Migration `0057_sub_approval_by_master` adds `brands.sub_approval_by_master`.
- On the partner's **Sub-affiliates** page, a card *Waiting for your decision* lists people who applied through their sub or invite link and are still pending: name, company, individual or company, country, the warning *Applied from …* when the sign-up came from another country, website, traffic sources, the answers to the sign-up questions, and the date. No email, phone, address or tax details. **Approve** activates them at once (the welcome email, the sign-in, the history as with staff). **Decline** asks for a reason (kept for Funded Beyond, not shown to the applicant), then sends the usual not-approved email.
- With the switch off, the card is *Waiting for approval* without buttons, and the call answers 403.
- `POST /api/affiliate/subs/{id}`, behind the *Sub-affiliates* permission of the partner portal: only the applicant's own master (others get 404), only while pending (a second decision, or one after staff decided, gets 409: the status is checked under the row lock). In the audit log with `by: master`.
- The partner is told when someone applies under them: the email *Someone applied to join under you* (`sub_application`, an account email, editable in the email templates) and the bell. Staff with `affiliates.approve` get a notice in *Applications* when a partner decides.
- Spanish for every new partner text, email and answer.

**Checked:** typecheck (21 of 21), Biome, every unit test (web 951, shared 468, engine 116 and the rest), the API tests (web 612 with 6 new ones for this: approve, decline with a reason, someone else's applicant 404, a second or late decision 409, the switch off 403, the flagged applicant, the emails and notices), and the browser tests (87; a new one approves one applicant and declines another at full width, 800 px and 375 px, then turns the switch off as staff). Two package tests and one browser test failed only while the local worker ran beside them, and passed alone. **Walkthrough** on localhost: a partner with three applicants (one flagged as applying from Nigeria): the card, the warning, Approve at phone width (the applicant became active, the welcome email went, every staff account with approval rights got the notice, one audit row `by: master`), Decline through the dialog (Decline stays off until a reason is typed; the reason is stored, the not-approved email went); the page in Spanish; the staff switch at 1280, 800 and 375 px, no sideways scroll; with it off the partner sees *Pendiente de aprobación* without buttons. **Found and fixed:** with the switch off the warning still said *Check before you approve*; it now stops after the country. The Spanish approval message no longer assumes a gender.

**Still open** (open item 6.61): the release to staging and production; a partner's team member with *Sub-affiliates* access can decide too.

---

## 2026-12-28: P5 step 5.8, production is up

Funded Beyond said "start production" and chose **open to everyone** (no invite-only sign-up).

**Checked first:** the server (from staging's backup container, read only) has 8 cores, 25 GB of 31 GB memory free and 369 GB of 387 GB disk free, load 0.36: room for production's about 12 GB beside staging and the LMS. The image for `c37495e` (the commit staging runs, CI run 52281151449) is published and readable without a sign-in.

**Set up in Coolify** (project *Funded Beyond Affiliates*, environment `production`): resource `fb-affiliates-production` from the public repository, branch `main`, Docker Compose, `/deploy/coolify/docker-compose.yml` (the scan picked the root file again and was changed by hand), the `coolify` network on `hostinger-mumbai-2`. Settings: the lines of `deploy/coolify/production.env` with `IMAGE_TAG` set to the full commit `c37495ee…`, so production changes only on purpose. Coolify's developer view shows the secrets it makes in plain text, and they appeared in a screenshot once; before the first deploy all five (`SERVICE_PASSWORD_64_POSTGRES`, `SERVICE_REALBASE64_32_DATAKEY`, the three `SERVICE_HEX_64_*`) were replaced with new random values of the same form, made in the browser and never shown; a reload checked by fingerprint that Coolify kept the new ones. Domains: `affiliates.` (web, 3000), `go.` (tracker, 3200), `affiliates-api.` (api, 3300); the three `www.` copies Coolify adds were removed with *Also delete the DNS record* unticked (it is ticked by default). The three DNS names already pointed at Cloudflare (proxied); a made-up name does not resolve, so there is no wildcard.

**Deployed** in under a minute: `migrate` ran and stopped, web, tracker, API, worker, backup, ClamAV and the database are running. From outside: the three health addresses answer 200 (`{"ok":true,"db":"up"}` for the portal); `/` sends to `/login`; the security headers are there (CSP with a nonce, `X-Frame-Options: DENY`, nosniff, referrer and permissions policies); **no** `X-Robots-Tag`, so search engines may index production, while staging still sends `noindex, nofollow`; going to the server directly instead of through Cloudflare times out for all three names (the firewall group); staging still answers 200.

**Found:** neither copy sends `Strict-Transport-Security`. The web app adds it only when `APP_URL` starts with `https`, and Next reads `headers()` when the image is built, where CI has no `APP_URL` (open item 6.58). Cloudflare's *Always Use HTTPS* still sends every plain visit to https.

**Then:** Funded Beyond made the first admin in the web container's terminal (so the invitation link stayed with them; the first try failed only because the `< >` around the example values were typed too, which the shell reads as a file) and signed in with two-step sign-in. In their Chrome, Admin → Brands → Funded Beyond → Edit: Portal address `affiliates.fundedbeyond.com`, Tracking address `go.fundedbeyond.com`, saved; `/robots.txt` now names `https://affiliates.fundedbeyond.com/sitemap.xml`. System health: web, tracker, Events API, worker and database work, every queue is empty, the change log is copied each minute, the nightly money check adds up; the only two gaps are no email service yet and the nightly copy kept only on the server.

**Email for production:** in ZeptoMail (the account the LMS uses), a new agent `fb-affiliates-production` on `fundedbeyond.com`, not sandbox. ZeptoMail ticks *Apply all sender addresses under the associated domains to this Agent* by default; it was unticked, so the agent sends only as `no-reply@fundedbeyond.com`, which now lists atlas-lms-staging, fb-affiliates-staging and fb-affiliates-production (the LMS's agent kept). In Admin → Email services: *Other (SMTP)* "ZeptoMail", `smtp.zeptomail.in:587` (STARTTLS), user `emailapikey`, sends as `no-reply@fundedbeyond.com`, no limits; Funded Beyond pasted the agent's *Password 1*. *Send test email*: the agent's log shows it **Delivered** to the signed-in admin; switched on, *Sending*. System health no longer lists email. Funded Beyond chose no Brevo for production for now (the form was filled and cancelled; no SMTP key made).

**Copies away for production:** Funded Beyond made the B2 bucket `fb-affiliates-production-backups` (private, prior versions kept 30 days), a key for that bucket only (read and write) and a new restic password, and typed the three secrets into Coolify; checked by length only (keyID 25, key 31, password 23; no spaces or quotes). Set in Coolify: `RESTIC_REPOSITORY=s3:https://s3.eu-central-003.backblazeb2.com/fb-affiliates-production-backups`, copy `restic backup --quiet --host fb-production /backups`, cleanup `restic forget --quiet --host fb-production --keep-within 30d --prune` (Sundays), every 15 minutes. Redeployed (under 2 min). In the backup container: `restic init` made repository `1f3bcec25e`; `backup.sh copy` took 6 s (6.3 MiB, the size of `/backups`); `restic restore latest` into a scratch folder and `diff -rq` against `/backups`: identical, 33 files; `restic check`: no errors; `backup.sh now`: full copy, readable copy and files in 9 s, *copied away: true*, two snapshots. System health now reads **Everything works**.

**Outside watch for production:** three Better Stack monitors, the same settings as staging's (every 3 minutes from four regions, an incident after 1 minute, recovery after 3, email to the account owner, certificate checked): *Production portal* (`https://affiliates.fundedbeyond.com/api/health` must contain `"db":"up"`), *Production tracking links* (`https://go.fundedbeyond.com/health`) and *Production Events API* (`https://affiliates-api.fundedbeyond.com/health`), any non-2xx answer alerts. All three showed *Up* within 3 minutes. The alert email path was already tested on staging (2026-12-27) and uses the same account, so no test monitor was made. The free plan now holds six monitors.

**Production walkthrough (read only, nothing saved):** from outside, `/login`, `/register`, `/forgot-password`, `/reset-password` and `/unsubscribe` answer 200; `/`, `/start`, `/admin` and `/affiliate` send to sign-in; unknown pages and unknown tracking codes 404; the events API refuses a call without a key (401); `/partners` is 404 because the marketplace is off. As a test partner Funded Beyond invited (the invitation email was *Sent* through ZeptoMail): all 23 partner pages render with their heading, no error and no sideways scroll; the Links page gives `go.fundedbeyond.com/r/VDT-1FE8`; one visit to it answered 302 to `fundedbeyond.com/?fbp_cid=…&fbp_ref=VDT-1FE8` and the dashboard showed *Clicks 1* seconds later (tracker → events → worker → reports). As the super admin (two-step sign-in): all 42 staff pages and the security page render the same way; System health *Everything works*. At 800px and 375px the public pages fit; the signed-in pages were not narrowed on production (Chrome's window could not be resized) — the same release was checked at both widths before. Found nothing to fix. The test partner and its click are open item 6.60.

**Still open** (open item 6.59): the database password and data key into the password manager; the test partner (6.60). Until step 5.5 connects Match-Trader, no sales are counted.

---

## 2026-12-28: P5 step 5.8, ZeptoMail sends email for staging too

Funded Beyond asked for Zoho as a second email service. Zoho Mail's free plan has no SMTP sending, so this is ZeptoMail, Zoho's transactional service, in the account the LMS already uses (India region, prepaid credits shared with the LMS, auto top-up off). Set up in Chrome: a separate agent `fb-affiliates-staging` with its own SMTP token; the already verified `fundedbeyond.com` linked to it (no new DNS records); the LMS's sender `no-reply@fundedbeyond.com` shared with our agent, as Funded Beyond chose (ZeptoMail lists an address once; the LMS's agent stays on it). Funded Beyond pasted the token into Email services; the service is second after Brevo, sends as `no-reply@fundedbeyond.com`, with no limits (their choice). *Send test email* reached the signed-in admin's mailbox, *Delivered* in the agent's log; then switched on. No code change: the service is added as *Other (SMTP)*. Steps in `RUNBOOK.md` part 8 item 7; open item 6.49.

---

## 2026-12-28: P5 step 5.8, staging backups copied to Backblaze B2

Funded Beyond chose Backblaze B2 for the copies away (free 10 GB, no card, a different company from Cloudflare; open item 1.50).

**Found and fixed first:** the copies away were never cleaned up, so B2 would fill and then refuse new copies; the production settings named a weekly prune that nothing ran. `BACKUP_PRUNE_COMMAND` now runs after the nightly copy has gone away, on `BACKUP_PRUNE_WEEKDAY` (default Sunday); a failed cleanup is logged and retried and the backup still counts; `backup.sh prune` runs it by hand. `BACKUP_COPY_MINUTES` now reaches the backup service too. Checked in `postgres:17-alpine` with stand-in commands (cleanup on its day, not on another day, a failed cleanup keeps the backup good, a failed copy skips the cleanup). Committed (`0754596`), not pushed yet (6.57).

**Set up on staging:** Funded Beyond made the B2 account, the bucket `fb-affiliates-staging-backups` (EU Central; the server is in Mumbai), its 30-day keeping of prior versions and a key for that bucket only, and typed the key and the restic password into Coolify (only their lengths were checked). The repository address, copy command, 15-minute interval and weekly cleanup were set in Coolify; staging redeployed, health 200. In the backup container: `restic init`, a first copy (58 MiB, 12 s), a restore from B2 into a scratch folder that matched `/backups` file for file, both nightly dumps unpacking, `restic check` with no errors, the scratch folder removed, and a full backup ending *copied away: true*. Steps in `RUNBOOK.md` part 8 item 9.

**Published:** with Funded Beyond's yes, pushed up to `86e858b`. CI run 52273528768 failed in the image job on a test that had passed before: a lead's routing steps of one send share one time, so ordering them by time alone could list "A failed" after "on to B". The admin lead page could show them swapped the same way; both now order by time, then id (`bcd31a5`). The next run (52278887434) found two more: Biome wanted that line split, and the public API test's random address once landed on the one the key-guessing test had just blocked for a minute; the guessing test now uses its own range, 203.0.113.x (`c37495e`). Lead distribution passed five runs in a row and the public API test 23 of 23 locally.

CI run 52281151449 then passed (check, integration, images); staging redeployed with `c37495e`, all three addresses answer 200 and noindex is still sent. In the new backup container: 15-minute interval, Sunday cleanup keeping 14 days; `backup.sh prune` against B2 took 5 s and kept all 8 snapshots (6.57 closed).

**Still open:** production gets its own bucket and key.

---

## 2026-12-28: P5 step 5.8, Brevo sends email for staging

Funded Beyond signed in to a Brevo account of its own (not the LMS's) and asked for it to be set up.

**Done in Brevo and Cloudflare:** `mail.fundedbeyond.com` added by hand; Funded Beyond added its `brevo-code` TXT and two DKIM CNAMEs (DNS only) in Cloudflare; checked against Cloudflare's own name server; Brevo verified all records and shows the domain *Authenticated*. Sender `partners@mail.fundedbeyond.com` added and verified. Funded Beyond made the SMTP key and added the service on staging. Steps in `RUNBOOK.md` §8 item 7.

**Found and fixed:** the first test emails were refused (*451 Invalid from*). Two causes: the sender was not yet added in Brevo, and our code sent through a service with no From when neither the brand nor the service set one, which was every test email and every email of a brand on the installation's sender. A service now falls back to `EMAIL_FROM`, with a test. Staff saw only "Something went wrong": the route answered 502, which Cloudflare replaces with its own page; the five routes that report an outside service's failure now answer 424 with the reason. Mail package tests: 25 unit and 26 database tests pass; typecheck and Biome pass. Committed here (`7e59d98`), not pushed (6.56); the Brevo service's *Send as* is set meanwhile, so staging sends.

**Checked on staging:** *Send test email* went through and Brevo was switched on. At Funded Beyond's request `EMAIL_ONLY_TO` in Coolify also allows one outside test mailbox (6.55; the address is not written here); staging redeployed, health 200. A test partner applied with that mailbox and was approved in the back office: the email log shows "Application received" and "Welcome to the Funded Beyond partner program" sent through Brevo, plus the "Email: fine again" alert to staff. Funded Beyond confirmed both partner emails arrived in the inbox, not spam. Waiting alerts from before go out on their next try.

**Partner portal walked on staging (6.53, closed):** signed in as the test partner (password made in the page, never shown); all 22 `/affiliate/*` pages at 800 px and at phone width (375 px) load with no error, no missing page and nothing wider than the screen, and the phone menu opens. The default link `go-staging…/r/<code>` answered 302 to `fundedbeyond.com` with a click ID and the partner's code, and the partner's Reports showed 1 click for the day.

**Published:** pushed to `main` (`bfb77c2`, with `7e59d98`); CI run 52256444540 passed (check, integration, images); staging redeployed from the new images, health 200 on all three addresses, `X-Robots-Tag: noindex` still sent.

**Still open:** Mailjet's review (6.49); take the test mailbox out of `EMAIL_ONLY_TO` afterwards (6.55).

---

## 2026-12-27: P5 step 5.8, hands-on test as staff and as a partner

Funded Beyond asked for a full test of the system the way people will use it: as an admin, and as a partner, every page and flow. Done on this computer on a new, empty database (`fb_manual`), with the Match-Trader simulator, the PayPal simulator and the local mail catcher, so nothing reached a real service. Signed in in the built-in browser: the owner on `localhost:3100`, partners on a second copy of the web app at `127.0.0.1:3101` (separate cookies). Passwords and the authenticator secret were made inside the page and never shown.

**Flows done, end to end**

- **Setup as owner:** Program settings, the Match-Trader (simulator) connection, two commission plans (15 % default, 20 % "Partner standard"), the PayPal (simulator) payout provider, partner payment requests, invoice company details.
- **A partner from application to payment:** Lucía applied in Spanish; staff approved her with a reason (kept in her history); welcome email in Spanish. Plan assigned; her dashboard shows 20 %. A short link with campaign and sub-ID.
- **Sales:** a trader came through her link and bought a $299 challenge ($59.80 commission); a second used her promo code on a $499 challenge less 10 % ($89.82). Right on both dashboards, Traders, the country map and Top partners. A refund on the platform reversed the first commission at once, with an email in Spanish.
- **Money:** a PayPal method; a tax form (PDF) uploaded, opened and approved by staff; an ad hoc cycle, an adjustment with a reason, approval, sending through the PayPal simulator, *paid* after the provider check; the email, invoice `SB-2026-000001`, a statement that balances to $0.00; the money check on System health: all 5 checks pass. A second payment later checked the new send confirmation.
- **Other features:** partner news in English and Spanish (arrived in her portal in Spanish), a banner and its embed code with her link, a postback to the simulator's receiver (arrived signed, with click ID, sub-ID, event, commission and order), a sub-affiliate through her link (placed under her, level 1), a staff member invited as Affiliate manager (forced to turn on two-step sign-in first; her menu leaves out staff and settings pages, `/admin/team` sends her back, and sending payouts is refused with 403 `payouts.execute`), a trader moved to another partner with a reason (history kept). The bell showed staff each new application and the tax form.
- **Every page:** all 37 back-office pages and all 23 partner pages load with no failed request or error; the partner pages are in Spanish (a checker that walks the page's text found only the payment status, fixed below).

**Fixed** (found by the test)

- **Coupons:** making a code for a partner by referral code failed with a server error (500, the code was stored as an ID); the field takes the code (any case) or the ID, an unknown code is refused with its name, and the form shows the server's message. Editing a code now saves a changed partner.
- **Sending payouts asks first:** *Send through providers* and a single transfer open a confirmation listing each partner, account, provider and amount, saying whether real money moves (a live provider) or not (a test account). Cancel sends nothing.
- **Partner payment statuses** were shown in English on the Spanish portal; each now has its text and translation (*Pagado*, *Aprobado, pendiente de pago*, *Pasa al siguiente ciclo*…).
- The payout page no longer says a new method is held "for 0 hours" when the hold is off.
- **CSV exports:** a negative amount (-100.00) got the apostrophe meant to stop spreadsheet formulas; plain negative numbers now come through as numbers (unit test).
- Smaller: the registration-hosts message says a port is not allowed; the Portal address example shows `affiliates.fundedbeyond.com`.

Each fix was checked again in the rebuilt app. Recorded as open, none blocking: 4.103–4.107 and 5.147–5.148 (the plan cannot be changed from the partner page; no name search when assigning a plan; a first-steps guide for a new owner; no staff email for new applications; no confirmation on approving a payment; partners cannot make promo codes; the postback amount is empty unless staff share sale amounts).

**Tests:** typecheck of every package and the linter pass; every package's unit and database tests pass; the web app's 950 unit tests and 606 API tests (6 skipped) and the 84 browser tests pass. The payouts browser test now goes through the new send confirmation (Cancel sends nothing, *Send it* sends). The run found two test faults, fixed, not the app's: the Telegram test expected an English reply from a Spanish-speaking partner while another test file had left Spanish on for the brand (it now accepts either; the race between the two files that switch Spanish on is 6.54), and the advertiser API test left its invoice settings behind (first number 7) when the brand had none, so the browser test's first invoice was numbered `-0007`; it now removes the settings it created. The two re-run after the fix, in order, pass. (The first full run had the web app, tracker, Events API and simulator stopped, so those API and browser tests could not reach them; they were run again with the services up.)

**Published** with Funded Beyond's yes: the nine local commits pushed to `main` (scanned first for private addresses and secrets: none); CI run 52117754426 passed (check, integration, images) and published the images for `b8ee8b9`; staging redeployed from Coolify (1 min 48 s, database healthy, migrations run). From outside: the three health addresses 200, `X-Robots-Tag: noindex, nofollow` still sent.

---

## 2026-12-26: P5 step 5.8 (first part), deploying staging

Steps 5.5–5.7 wait for the Match-Trader sandbox (expected 2026-12-28). Funded Beyond chose: their own KVM 8 server (next to the LMS) with Coolify, Cloudflare DNS on `fundedbeyond.com`, the portal at `affiliates.`, tracking links at `go.` and (our pick, to match) the Events API at `affiliates-api.`; staging with `-staging` after the first word; several free email services that switch when one runs out; a public repository for now, images built on GitHub only.

**What changed**

- **`deploy/coolify/docker-compose.yml`**: one file for both environments. The database (our image with the backup scripts), `migrate` (runs once), web, tracker, API, worker, the backup service, the virus scanner (`CLAMAV_REPLICAS`), and the restore service (a profile). Coolify makes the secrets once and keeps them (`SERVICE_PASSWORD_64_POSTGRES`, `SERVICE_REALBASE64_32_DATAKEY`, `SERVICE_HEX_64_*`). The visitor's address and country come from Cloudflare's headers. Memory limits per service.
- **`deploy/coolify/staging.env` and `production.env`**: no secrets; staging sends email only to `@fundedbeyond.com` and runs without the scanner; production uses one commit's images.
- **`deploy/backup/Dockerfile`**: `fb-affiliates-postgres`, Postgres 17 with the backup scripts, restic and rclone.
- **CI** (`.github/workflows/ci.yml`): after the images pass their checks on `main`, they are published to `ghcr.io/<owner>/fb-affiliates-*` with the commit and `main` tags.
- **One web image for every environment:** `NEXT_PUBLIC_*` empty at build; the back office reads `TRACKER_URL` and `API_URL` when it runs (Program Settings asks the server for the tracker's address).
- **Email services** (Admin → Email services; migration 0056, tables `mail_providers` and `mail_provider_usage`): any number of SMTP services up to 10, in order, with presets (Brevo, Mailjet, SMTP2GO, Resend, other). Each email is counted against the service's daily allowance before it is sent, in one step, so two senders never go past it; the monthly allowance pauses the service until the 1st. A quota error pauses it until tomorrow (or the 1st), a refused sign-in for an hour, a busy service for 5 minutes, and the next service sends; a refused recipient is final. When all are used up the email waits (the outbox puts it back without counting a try). The server's own `SMTP_*` / Resend settings are the last resort. The sign-in is encrypted and never shown; the audit log never holds it. *Send test email*, *Try it again now*, the order, the switch (a real service only with its sign-in). System health shows each service, warns when one is paused and when all are used up. `EMAIL_ONLY_TO` keeps staging from emailing anyone else.
- **RUNBOOK part 8 A**: what runs where, what Funded Beyond does once, the order (look at the server first, CI, Cloudflare, Coolify, only Cloudflare reaching the server, the first admin, email services and their DNS records, the outside watch, backups away), how to check, a release, how to undo.
- `DEPLOY.md`: `API_URL`, `EMAIL_SERVICES`, `EMAIL_ONLY_TO`, and the address settings updated.

**How it was checked**

- Tests: the mail package (unit 4, database 7: limits and switching, 12 sends at once against a limit of 5 give exactly 5, the monthly pause, quota / connection / sign-in failures, refused recipient, all used up keeps the email queued), the Email services API (2: permissions, write-only sign-in, encrypted row, test email through the local mail catcher, order, resume, audit, delete; a real service is refused without its sign-in), the start check (8), the deploy docs (3: every setting in the Coolify file is described, and both settings files fill every required one, with no secret in them). Typecheck of every package and the linter pass. **The full suite:** every package's tests pass; the web app's 949 unit tests and 612 API tests (with the web app, tracker, Events API and simulator running) pass. **Fixed** by it: the new routes are listed as staff settings (no partner data), and the usage table belongs to a brand through its service.
- Walkthrough (`tests/e2e/email-services.spec.ts`) at 800 px and phone width: added a service from the Brevo preset, sent a test email (arrived), switched it on, saw the use (1 of 300 today), added a second and moved it up, saw it in System health. **Fixed** after looking at the screenshots: on a phone the card's details were squeezed beside the switch; they now run under the name at full width.
- **Fixed:** a production build refused to send to a local mail catcher (STARTTLS required); TLS is now required for every host but this machine's.
- **The Coolify file run locally** (a stand-in for Coolify: the six images built from this tree, the file with Coolify's own keys and the virus scanner taken out, ports on this machine, made-up secrets in the scratchpad): from empty volumes `migrate` applied all 56 migrations and exited 0; web, tracker and API turned healthy; the first admin was created with `create-admin.mjs --print-link`, the invitation arrived in the mail catcher (allowed by `EMAIL_ONLY_TO`), the admin set a password and turned on two-step sign-in; System health showed everything working, the change log copied and the first nightly copy made; Program Settings showed the tracker's address from the server's settings. Pages fit at 800 px and phone width. **Fixed:** the backup service started before the migrations and logged a missing table once; it now waits for them. Removed afterwards with its volumes.

**Published** with Funded Beyond's yes: the public repository `github.com/VedantGit7/fb-affiliates` (branch `main`, on top of Refferq's history), after a last scan of every file.

**The first runs on GitHub** (CI had only run on this computer before) found three things, fixed: Refferq's `.gitignore` left out our `scripts/` folder (the CI helpers, the load test and the image test), so it is now tracked and linted; the images job's build needed `DATABASE_URL` for Prisma's config; the integration job's settings did not say which proxy to trust (`TRUSTED_PROXIES`), so the web app refused to start, as it should in production.

The third run passed the checks, every package's tests and all 612 API tests; four browser tests had a timing problem only fast machines show: a second "Plan created" or "Listing saved" message appeared while the first was still showing (the local walkthroughs take screenshots in between, which hid it). The tests now wait for the latest message (32 places). One stats test (a reassigned sign-up still counted for the old partner) failed on GitHub twice but never here: the test took "the first trader" of two without saying in what order, and Postgres returned the other one there, so the wrong trader was moved. It now takes the earliest sign-up. (A test fault, not the app's.) The fourth run also showed that eight browser specs signed in without their own visitor address, so on a busy run they shared the sign-in limit with everything before them and were refused; each sign-in now has its own address (in the apps spec only on its own calls, since that spec watches what the page asks of outside addresses). In the fifth run every test passed (check, integration, and the images with every test against them); publishing the images was refused for each package's first upload (GitHub's registry creates the package, then refuses that first write), so the publish step now tries each upload up to three times. The sixth run published all six images (`ghcr.io/vedantgit7/fb-affiliates-*`, tags `main` and the commit); its integration job showed two Events API tests drawing their test address from the same 250 values, with the failure limit counted per address: they now use different ranges. **The seventh run (commit `3628ce9`) passed every job**, and all six images were published for it, readable without a login. A read-only look at the server through the Hostinger connector (2026-12-27): KVM 8, Ubuntu 26.04; over a week about 6 of 32 GB memory, 9 of 400 GB disk, under 4% processor; its Hostinger firewall group already lets the web ports in only from Cloudflare. `fundedbeyond.com` is on Cloudflare and none of the six names exist yet. `staging.env` and `production.env` now name the image owner (`ghcr.io/vedantgit7/fb-affiliates`). Coolify, read only in the built-in browser where Funded Beyond had signed in: Coolify Cloud; server `hostinger-mumbai-2` reachable and validated (8 cores, 31 GB, Docker 29.10), proxy Traefik running with Let's Encrypt (status *Attention required* only because a Traefik update is offered); `hostinger-mumbai-prod` is an old entry that cannot be reached; the LMS is project *Atlas LMS* with `staging` and `production` (names like `staging-academy.fundedbeyond.com`). Nothing was changed.

**Staging deployed (2026-12-27).** Funded Beyond added the three DNS records in Cloudflare (proxied, to the server); they answer with Cloudflare's addresses. In Coolify Cloud, through the built-in browser where Funded Beyond had signed in: a new project *Funded Beyond Affiliates* (environments `staging` and `production`), and in `staging` a Docker Compose resource from the public repository on `hostinger-mumbai-2`, network `coolify`, file `deploy/coolify/docker-compose.yml` (the scan had picked the root development file). The `staging.env` lines were written into the developer view by a script that changed only those keys and reported only key names, so no generated secret was read; `IMAGE_PREFIX`, `IMAGE_TAG`, `CLAMAV_REPLICAS` and the memory sizes were added (Coolify does not list them). Domains: web 3000, tracker 3200, api 3300; the `www.` copies Coolify added by itself were deleted. The first deploy (commit `3628ce9`) pulled the images and finished: the database healthy, `migrate` completed, web, tracker, api, worker and backup started. Checked from outside: `/api/health` (`{"ok":true,"db":"up"}`), the tracker's and the API's `/health` all 200 with valid certificates; going straight to the server's address times out (the firewall); the sign-in and partner application pages render, also at phone width. The resource's name could not be saved (Coolify kept its own); the runbook now carries what Coolify asks on the way.

**After the first deploy (2026-12-27).** Funded Beyond saved the database password and data key in their password manager; the web container's terminal opened for the first admin (`--print-link`). Email: the Cloudflare zone already holds Microsoft 365 (inbox), ZeptoMail (the LMS) and a Brevo account verified for `fundedbeyond.com` that the LMS uses lightly; its sign-in was not found, so Mailjet was chosen to start, then all of email was put on hold while Microsoft 365 sign-in has trouble (open item 6.49). Staging now keeps search engines out: `searchEnginesAllowed()` (web) turns `/robots.txt` into `Disallow: /` and adds `X-Robots-Tag: noindex, nofollow` to every answer when `DEPLOYMENT_ENVIRONMENT` is not `production`; unit test; a local build run as staging showed both, run as production showed neither. Seen on the way: Cloudflare's managed robots.txt puts allow-all rules in front of the app's (the header still holds), and the brand's Portal address starts as `fundedbeyond.com`, so staff set it after the first admin (6.48). The Coolify resource is now named `fb-affiliates-staging`. The backup service took its first full copy at start (5.3 MB, database and files; kept on the server, 7 days), then nightly at 01:00 UTC. Then Funded Beyond made the first admin and set the brand's Portal and Tracking addresses (staging's robots.txt now names `affiliates-staging.fundedbeyond.com/sitemap.xml`), and the GitHub description became "Funded Beyond partner and IB platform" (the Refferq credit stays as the small note and the licence files, as decided). Funded Beyond asked about a smaller, text-only backup of the partners' data. The full copy plus change log stays (it restores to the minute; a nightly export alone could lose a day of sales and payouts), and a **readable copy** now comes beside it: `backup.sh` runs `pg_dump` (plain SQL, gzip) every night into `text/`, kept `BACKUP_TEXT_KEEP_DAYS` (default 30, `0` off), checked for pg_dump's closing line, listed by `backup.sh list`. Tested in the `postgres:17-alpine` image against the development database: 4.5 MB from 109 MB in 5 s; loaded into an empty database with no error, all 171 tables with the same counts. RUNBOOK part 4 now has *Restoring from the readable copy*; DEPLOY.md lists the setting. With Funded Beyond's yes, the seven commits were pushed; CI run 52069183036 passed (check, integration, images) and published the images for `50fa4a1`; staging was redeployed from Coolify (2 min). From outside: the three health addresses 200, `X-Robots-Tag: noindex, nofollow` on pages and APIs, the app's robots rules `Disallow: /`. From Coolify's terminal on the `backup` container, `backup.sh now`: full copy, readable copy and files in 2 s; the readable copy 60 KB beside a 4.6 MB full copy; `backup.sh list` shows it.

**The outside watch (2026-12-27).** Funded Beyond signed up to Better Stack (free plan) once Microsoft 365 worked again (it signs up only by an emailed link), then signed in in the built-in browser. Created there: *Staging portal* (`https://affiliates-staging.fundedbeyond.com/api/health`, alert when it lacks `"db":"up"`), *Staging tracking links* (`https://go-staging.fundedbeyond.com/health`) and *Staging Events API* (`https://affiliates-api-staging.fundedbeyond.com/health`), every 3 minutes, an incident after 1 minute, email alerts; all three *Up* within a minute. Not possible on the free plan: certificate-expiry alerts. *Send test alert* failed in the built-in browser pane (Better Stack's page blocks some of its own scripts there), so it is left for Funded Beyond's own browser. A fourth monitor made during sign-up duplicated the portal one; Funded Beyond removed it from their own browser (the pane cannot answer the page's confirmation), leaving the three. *Send test alert* failed in Funded Beyond's own browser too, so alerting was tested for real: a temporary monitor *ALERT TEST - remove me* on `https://affiliates-staging.fundedbeyond.com/alert-test-not-a-page` (404) went *Down* within a minute, the incident (404 from three regions) logged *Sent an email to*, and the email reached Funded Beyond; they removed the monitor, leaving the three staging monitors *Up*. Funded Beyond then wanted the alerts off the HR mailbox. Inviting a second person was not done: anyone who receives alerts is a paid Responder licence ($29 a month; the free plan covers only the account owner). Instead the account's own email was changed to the alerts mailbox they chose (kept out of this public repository), confirmed by them from that inbox; a second test incident on the missing page logged the email to the new address. RUNBOOK 8 A step 8 records the setup.

**The staging walkthrough (2026-12-27).** Signed in as the first admin in the built-in browser (Funded Beyond signed in), every back-office page was opened on staging at 800 px and at phone width (375 px): the dashboard and the 41 pages under `/admin` and `/account/security`. A script on each page waited for it to load and checked for sideways scrolling, anything wider than the screen outside a scrolling table, and error text (`something went wrong`, `not found`, `undefined`, `NaN` and the like): none on any page at either width. On a phone the menu opens as a drawer and closes again. System health shows every program, queue and the database working, the nightly money check adding up, and exactly the two known gaps: no email service yet (6.49) and the nightly copy only on the server (`BACKUP_COPY_COMMAND`, R2 still to do). Public pages: sign-up and forgot-password fit at phone width; `/partners` answers 404 on purpose while the marketplace is not published; `/start` sends a signed-in admin to the back office; `/affiliate` tells staff a partner account is needed. A visitor whose browser asks for Spanish gets English, because staging offers only English until Spanish is switched on (Program settings → Portal languages; open item 1.21). The dashboard's dates follow the viewer's browser (this browser is set to US). Not walked: the partner portal, since staging has no partner and sign-up needs email (6.53). Nothing was changed or sent.

**Still open** (OPEN-ITEMS 1.53–1.56, 3.67–3.69, 5.143–5.146, 6.44–6.45): the repository, Coolify resources, DNS and server look from Funded Beyond; the email accounts and the outside watch; checks only the real Coolify can do; staging redeployed by hand for now.

---

## 2026-12-25: P5 step 5.4, backups, restore and operations

**What changed**

- **Backups with Postgres's own tools** (`deploy/backup/`, the overlay `docker-compose.backup.yml`):
  - the database copies each finished part of its change log into the backups within a minute;
  - the new `backup` service makes a full copy every night (`pg_basebackup`) with an archive of the
    documents and creatives, keeps `BACKUP_KEEP_DAYS` of them, and copies everything away with
    `BACKUP_COPY_COMMAND` every 5 minutes;
  - it writes each result to System health. `DATABASE_BACKUPS=managed` leaves the database to its
    provider.
- **Restore** (`restore.sh`): to the last moment, a time or a named restore point, onto empty
  volumes only.
  - As a drill, it keeps running and copies nothing.
  - As the overlay's `restore` service, it stops when the database is open, files the new
    timeline's history with the backups, and hands over to the normal database service with backups
    on.
- **System health → Backups:** "the database's change log" (from `pg_stat_archiver`: off, failing,
  late, ok) and "the nightly full copy" (failed, late after 26 h, on this server only, ok). Both
  count as missing on a real install.
- **Programs refuse unsafe settings at start** (`packages/shared/src/start-settings.ts`, in the web
  app, tracker, Events API and worker). Each problem gets one log line: `not started, a setting is
  missing or unsafe: …`. Refused:
  - `PSEUDO_TRANSLATION` always;
  - the test-only settings (`ALERT_EXTRA_HOSTS`, `TELEGRAM_API_URL`, the simulator addresses …)
    unless every address of the install is local;
  - a missing or malformed `DATA_ENCRYPTION_KEYS` or `DATABASE_URL`;
  - on/off settings with another value (`EMAILS=false` used to leave emails on);
  - live switches not `true`/`false`, and `AI_ALLOW_LIVE` without its key;
  - bad numbers and hours, log levels and the OTLP address;
  - no way to send email; S3 without its settings; a short `IP_HASH_SECRET`.
- **`docs/DEPLOY.md`:** every setting by name, the programs that read it, its default, what it does
  and when a program refuses it. A test fails when the code reads a setting it does not name, and
  CI's image settings pass the check.
- **`apps/web/scripts/ops/money.ts`:** `fingerprint` (counts and sums of the money tables per
  brand) and `check` (the same after a restore, then every money check).
- **Fixed:**
  - a money check left "running" by a stopped program, or brought back from a backup, disabled
    "Check now" until the next night; it is now marked stopped after an hour when the page is read;
  - the walkthrough of System health waits longer on a load-sized database (`LOAD_WALK=1`).
- **RUNBOOK part 4** (backups, restore, monitoring and alerts):
  - the measured times and the time written down;
  - turning backups on, the restore drill and a real restore;
  - logs, traces and metrics, the outside watch, who is told about what, how long data is kept, and
    how to undo each.

**Measured** (a tenth of launch-plus-a-year: 1.45 GB, 2 million clicks, 122,396 events, 27,434
commissions, 501 payments)

- **Nightly full copy:** 58 s (362 MB). The change log was copied within a minute while 15 sales a
  second came in.
- **Drill restores onto an empty container:**
  - to a restore point before a payment run: 51–55 s;
  - to one after it: 55 s;
  - to the last moment: 60 s.
- **The real-server route** (fetch the backups back, restore onto empty volumes, start the normal
  database): **69 s**. Its backups were on again at once (timeline 2), and the next full copy was
  recorded on System health.
- **After every restore:** the same counts and sums as the fingerprint taken at that moment, and
  every money check passed (16–170 s).
- **Written down:** open within 1 hour and checked within 1½ hours at full size, at most 6 minutes
  of changes lost (to confirm: 1.51).

**How it was checked**

- **Unsafe settings, on the built programs:**
  - the tracker refused `PSEUDO_TRANSLATION` and missing or malformed keys;
  - the Events API refused `ALERT_EXTRA_HOSTS` and `TELEGRAM_API_URL`;
  - the worker refused `EMAILS=false`, `AI_ALLOW_LIVE` without its key, `PAYOUTS_ALLOW_LIVE=yes`
    and no mail;
  - the web app refused `PSEUDO_TRANSLATION`, `REPORT_SCHEDULES=no` and `COOKIE_SECURE=false` on
    https;
  - each exited with code 1 and named the setting, while a correct setup started.
- **New tests:**
  - the start check (8 tests);
  - DEPLOY.md names every setting, and CI's image settings pass (2);
  - System health's backups lines (4);
  - a stopped money check no longer blocks the page (web API).
- **Browser walkthrough** of System health (`system.spec.ts`) on the restored server at 800 px and
  phone width: the Backups card green ("Copied up to just now", "Made 34 minutes ago (955.4M)").
  Screenshots were looked at.
- **Full run on the dev database:** typecheck and lint pass (no errors; the warnings are from
  before this step).
  - Unit tests of every package: web 939, shared 467 (with the start check and the DEPLOY.md
    test), engine 116, and the rest.
  - API tests: ops 33, ingest 187, mail 18, stats 26, tracker 39, Events API 28, connector 22,
    web 604 (6 skipped).
  - Every browser test: 85 passed.

**Still open**

- New:
  - 1.50 (where the backups go, and with what tool), 1.51 (confirm the restore targets), 1.52 (how
    long to keep old data);
  - 3.66 (turn backups on, full-size drill on staging);
  - 5.140–5.142 (limits);
  - 6.42 (leftover test rows in the dev database), 6.43
    (`money.ts`, the DEPLOY.md test).
- Updated: 1.31, 3.9, 3.52, 3.54, 3.56, 3.57.
- Closed: 3.7, 3.14, 3.16, 3.51, 3.53, 3.58, plus two problems found in this step.
- The test stacks (about 12 GB) were removed at the end at Funded Beyond's request.

---

## 2026-12-24: P5 step 5.3, load and resilience

**What changed**

- **A database the size of launch plus a year** (`scripts/load/fill.sql`, `empty.sql`, `apps/web/scripts/load/setup.ts`): 5,002 partners, 502,000 traders, 20,060,004 clicks growing month by month to 2.5–2.9 million, 1.19 million platform events; daily totals built for all 366 days (13.9 million rows). Our own load driver (`scripts/load/drive.mjs`, no new dependency): clicks across several trackers with failover, signed event batches sent again with the same IDs after a 5xx or no answer, connections reused as a load balancer does. `check.ts` counts what arrived: missing, stored twice, commissions doubled.
- **Indexes** (migration 0055): clicks by partner and time, partial indexes for clicks with a short link or smart link, traders by click, commissions by trader, platform events by connector and time.
- **Sales pipeline:** 97 queries and 66 ms of database time an event before; fraud rules read a partner's sales once; a CPL plan's sign-ups alone take the partner lock, and every `FOR UPDATE` that did not need to block foreign keys is now `FOR NO KEY UPDATE` (56 places): 24 sign-ups for one partner at the same moment deadlocked or timed out, now each is stored once (new API test). Referral codes are looked up exactly first.
- **Pages:** the partner dashboard (23 s → 0.7 s), partner links (38 s → 0.7 s), staff partner list (11 s → 0.3 s), creatives (25 s → 0.05 s) and a report's drill (110–190 s → 0.19 s; counting stops at 10,000, “More than 10,000 rows”) read the daily totals or one pass; the staff dashboard reads the period once with grouping sets (11.3 s → 2.4 s); a partner's link analytics reads its clicks once for totals, days and breakdown (9.7 s → 2.1 s).
- **Jobs:** the daily totals rebuild goes month by month, each month in its own transaction (one transaction for a year failed at 60 minutes), and its last step may now wait for the worker's ordinary refresh (with Prisma's 5 seconds a night's 13-minute rebuild was thrown away). Competition standings read only the sources their KPIs need and find the partners with results in one query (232 s → 17.5 s for 5,001 entries). The payment run's closing update is one statement (246 s for 5,001 partners). Publishing a competition answers at once and works out the standings afterwards (it took over 5 minutes); its Partners tab says “Working out the standings…” and reads them again when they are in.
- **Worker:** the long jobs (daily totals, competitions) run beside the other jobs, so a 20-minute rebuild no longer holds up emails, payouts and the retry of waiting events (new connector test). Job results that cannot be written while the database is down are kept and written with the next round (a competition run looked stuck after an outage).
- **Monitoring:** each server can be named (`INSTANCE_ID`), so System health counts servers of a program and says when one of them stops.
- **Tracker:** during a database outage it still sends the visitor on with the partner's code.
- **Phone layout in Spanish:** the links page's results row, the link analytics dialog and the dashboard's top-list cards were wider than a phone; fixed.
- **RUNBOOK part 3** (capacity and what to do when a part is slow or down), with what one server of each part carries.

**Measured** (one 8-core computer, Docker 8 GB)

- One tracker: 200 clicks/s, p50 24 ms, p95 475 ms, none dropped. One Events API: about 20 events/s (three: 27.6/s with the computer full); 50/s needs about 5 API and 6 database cores (5.131). Both at once for 5 minutes: 105 clicks/s and 19.6 events/s, nothing missing or doubled.
- Daily totals: ordinary refresh 0.2–26 s, nightly 35 days 13 min, every day 64.5 min. Payment run 246 s. Standings 17.5 s.
- `clicks` stays one table: at 20 million rows a click is written in under a millisecond.
- **Stopped on purpose under traffic:** one tracker of two, the worker, one web server of two (all at once), then the database for 2 minutes and for 4½ minutes. After each, `check.ts` found every event stored once and no commission doubled (8,065, 3,867 and 2,369 events); every click with an ID stored. System health opened an incident for each stopped part within about 4 minutes and told staff, and closed it when the part was back; the database stop sent “Database: does not answer” and “answers again” emails; every program reconnected by itself.

**How it was checked**

- Full run on the dev database: typecheck and lint pass; unit tests of every package (web 939, shared 457, engine 116 with the new KPI-sources test, …); API tests: ops 29, ingest 187, mail 18, stats 26, tracker 39, Events API 28 (with 24 sign-ups at once), connector 22 (with long jobs beside the rounds), web 603 passed and 6 skipped; 84 browser tests pass. Three failed on the first run: two from two test brands left on the dev database by earlier interrupted runs (removed), and the competitions test caught the Partners tab showing 0 points after publishing (fixed above); all three pass again.
- New tests: job results that cannot be written are reported and kept, and one job's repeated runs are written once (ops); the long jobs run beside the rounds without a second copy (connector); the three page and job timings and the walkthrough on the full database (`tests/load`, `capacity.spec.ts`).
- Browser test `capacity.spec.ts` (3 passed) on the full database with screenshots at 800 px and phone width, looked at: staff dashboard, a drill “More than 10,000 rows”, System health, the biggest partner's dashboard and link analytics in English and Spanish.

**Still open**

- New: 3.65 (size the install and measure staging), 4.101 (less work per event, if 50/s), 4.102 (monthly totals for long staff views), 5.131–5.139 (limits measured), 6.40 (load tools). Updated: 1.47 (volumes still to confirm), 4.20 (shared storage before a second web server), 4.31 and 4.8 (measured). Closed: 4.86 (standings), and 6.41: the load database was deleted on 2026-12-25 at Funded Beyond's request (`scripts/load/fill.sql` builds it again).

---

## 2026-12-24: P5 step 5.2, security review and hardening

**What changed**

- **Reviewed:** every address that needs no sign-in or takes outside calls (web app, tracker, Events API: webhooks, the public API, the lead API, the marketplace and its pictures, the refer-a-friend widget, sign-in and password reset) and every sign-in kind (staff with two steps, partners, sub-users, advertisers, API keys, sign-in-as), with brand and scope separation, headers and CSP, cookies, uploads and the scanner, and the dependencies. **`docs/SECURITY.md`** records what protects what, each public address with who may call it, what it reveals, its limit, its input and its test, the accepted limits, and what a penetration tester should look at. **RUNBOOK part 2** says how to set and check it, and how to undo it.
- **A production web server refuses to start** without the settings that keep it safe, and names the missing one (`lib/production-settings.ts`, run from `instrumentation-node.ts`): `TRUSTED_PROXIES` or `TRUSTED_IP_HEADERS` (without one, every visitor shared one sign-in limit, so anyone could lock everybody out: OPEN-ITEMS 3.2), `BETTER_AUTH_URL` over https, a 32-character `BETTER_AUTH_SECRET`, `UPLOAD_SCAN` chosen, and on a real address no `COOKIE_SECURE=false` or `STAFF_2FA_REQUIRED=false`. The image compose file and CI's settings set `TRUSTED_PROXIES=127.0.0.1/32`.
- **The proxy skipped addresses ending like a file** (`.png`, `.js`, `.css`…) outside `/api`, `/admin` and `/affiliate`, so `/partners/x.png` reached the page with a brand header the visitor chose. Now only Next's build files and `public/` skip it.
- **Tracker and Events API:** every answer now carries `nosniff` and `X-Frame-Options: DENY` (the friend widget's frame keeps its own `frame-ancestors`); `POST /c` read any body whole before checking its 4 KB cap, now it stops reading at 4 KB. Inventory tests fix both apps' addresses.
- **Creatives over 10 MB failed** although the form promises 25 MB: Next keeps at most `proxyClientMaxBodySize` of a body (10 MB by default) when the proxy runs; set to 26 MB, and the HTTPS proxy caps other addresses (RUNBOOK part 2). A creative's **download counter** could be raised without limit; it now moves once an hour per address.
- **Dependencies:** `pnpm audit` found 9 known vulnerabilities (`effect`, `mysql2`, `domutils` through optional extras, and `hono`), all fixed by raising versions. Two copyleft libraries were installed: **sharp** (Next's optional picture resizer, LGPL libvips, in the web image) and **elkjs** (EPL, Prisma Studio's screen, in four images); both are left out (pictures are served as they are; `prisma studio` no longer works). **`scripts/check-licenses.mjs`** and `pnpm audit --prod --audit-level high` run in CI.
- **New tests:** `access-matrix.test.ts` (every route, every method: anonymous 401, partners 403 on staff and advertiser routes, staff 403 on advertiser routes, a dashboard-only role reaches only its two routes, the public list exact); `public-limits.test.ts` (password reset gives the same answer for any address, then 3 a minute; email codes; second-factor codes; join and application checks; unsubscribe; Telegram and identity webhooks; health); proxy, large-upload and download-count cases; `production-settings.test.ts`; the shared headers helper; the browser test `security.spec.ts` at 800 px and phone width.

**How it was checked**

- Web API tests against the rebuilt app: 603 passed, 6 skipped (587 in 5.1). Tracker 38, Events API 27, unit tests of every package, typecheck and lint (1328 files) pass; licence check and `pnpm audit` clean.
- The built web server started without `TRUSTED_PROXIES` stops with `not started, a setting is missing: TRUSTED_PROXIES…`.
- Browser test (4 passed) with screenshots at 800 px and phone width, looked at: sign-in stopped after too many wrong passwords in English and Spanish, the password reset message for an unknown address, *Where staff can work from*, a 12 MB banner uploaded.
- **On a clean install from the rebuilt images** (all five built from scratch; none holds sharp, libvips, elkjs or lightningcss): the first-run test, ingest 187, ops 28, mail 18, stats 26, Events API 27, connector 21, tracker 38, web API 603 (6 skipped), 82 browser tests (17.4 minutes) and the built worker's 6 tests all pass, and no test reached the real website. The first image run found two tests racing others on an empty install (the access test's staff refused while the staff-access test had limits on; the health test counting the running app's own "worker has not started" email); both now look only at their own data (OPEN-ITEMS 6.27), and the rerun passed.

**Still open**

- New: 1.48 (two licence choices to confirm), 1.49 (a penetration test), 3.63 (the HTTPS proxy's caps and rules), 3.64 (RUNBOOK part 2's checks on the real install), 5.128 (`prisma studio`), 5.129 (addresses without their own limit), 5.130 (an experimental Next setting), 6.38 (listing a new public address), 6.39 (the licence check's "not shipped" list). Closed: 3.2, 6.24, 6.25, 6.26, 6.28, 6.29, 6.31.

---

## 2026-12-20: P5 step 5.1, built from its images, proved by CI

**What changed**

- **Images built from scratch** (`docker build --no-cache`), all five: migrations, web, tracker, Events API, worker.
  - The **web image could not be built** since step 4.1: its install step did not copy `telemetry`, `ai`, `api-contract`, `sdk` and `mcp`, so Next could not find their dependencies. Added.
  - Next’s **type check ran out of memory** at Node’s default heap; the build step now sets `--max-old-space-size=4096` (OPEN-ITEMS 5.126).
  - The web image had **no writable folder for creatives**: the default `.data/creatives` is under `/app`, which the app user cannot write. It now makes `/data/creatives` and sets `DOCUMENT_STORAGE_DIR` and `CREATIVE_STORAGE_DIR`.
- **`scripts/check-dockerfiles.mjs`**: fails when an image does not copy a workspace package its app needs (manifests before the install, sources before the build). Proved by removing one line on purpose.
- **`docker-compose.images.yml`**: the whole system from the images, every service in one shared network namespace (as in a pod), an in-memory database that is empty at each start, its own Mailpit, the simulators; the worker only with the profile `worker`. Uploaded files are shared with the tests in `.data/images/`.
- **`scripts/test-images.sh`**: starts it, makes the first super admin with the image’s own `create-admin` command, runs the new browser test `first-run.spec.ts` (invitation → password → two-step sign-in → dashboard and System health), every database, API and browser test, then the `WITH_WORKER=1` tests on the built worker.
- **CI** (`.github/workflows/ci.yml`): the check job runs the Dockerfile check and a syntax check of the script; the integration job gets the web push keys (made per run by `scripts/ci-vapid.mjs`), the virus-scanner stand-in and the country header, and now runs the `mail` and `stats` database tests, which it never ran; a new **`images` job** builds every image and runs `scripts/test-images.sh` with settings and secrets made for that run only.
- **Tests on the images were sent to the real website.** With no landing address set, a production tracker sends links to https://fundedbeyond.com (right for a real install), and the development stand-in `/_dev/landing` exists only outside production. Five browser tests therefore opened the real home page during the first full run (plain page loads, nothing filled in or sent). The tracker now takes `TRACKER_DEV_LANDING=1`, which serves the stand-in and makes it the default; only `docker-compose.images.yml` sets it (OPEN-ITEMS 6.37), with unit tests for all four cases.
- **Tests that only passed on a well-used database,** found because this one was empty: the plan test’s sales could fall before the offers’ start (rounded down to the minute); the competition worker test read the shown state, which turns to “review” as soon as the end passes, instead of the worker’s change; the refer-a-friend worker test relied on a platform connection left by other tests and now makes its own (the simulator). The news test’s email went to the development Mailpit: the image run now gives tests its own Mailpit’s SMTP port (1026).
- **`docs/RUNBOOK.md`** started, with its first part: building the images, proving them, checking and undoing. The later steps add theirs.
- **Fixed on the way:** two nested `<main>` landmarks on every back-office and portal page (the sidebar box is now a `<div>`); a network test that failed when a random ID contained “500”; tests that start a receiver now take `TEST_RECEIVER_HOST`.

**How it was checked**

- On a clean install from the images everything passes: the first-run test, 341 database tests in the packages (ingest 187, ops 28, mail 18, stats 26, Events API 25, connector 21, tracker 36), 587 web API tests (6 skipped), 78 browser tests (1 skipped, 17.4 minutes) and all 6 tests on the built worker, exit 0; CI’s check job (install, lint, the Dockerfile check, generate, typecheck, unit tests, build) passes step by step here too.
- Screenshots of the first run at 800 px and phone width (invitation, dashboard, System health on an empty install, which rightly shows the worker as not started before the worker tests) were looked at.
- **CI’s check job, step by step on this machine:** install, lint (1322 files; it caught the new compose file’s layout, fixed), the Dockerfile check, the script’s syntax check, Prisma generate, typecheck and the unit tests of every package: all pass. The integration job runs the same database and API tests from source; here they ran against the images instead.
- The CI workflow was parsed, and its settings step was run to check the file it writes. The first run on GitHub waits for a remote and Funded Beyond’s yes (OPEN-ITEMS 3.1, 1.47).

**Still open**

- 3.1, the first CI run on GitHub. New: 5.126 (memory to build the web image), 5.127 (image sizes), 6.34–6.37 (how to run the images for tests, test receivers, the Dockerfile check, the test landing switch).

---

## 2026-12-20: Phase 5 planned (launch readiness)

**What changed**

- `spec/REFFERQ-TO-100.md` §10: the phase 5 build order, nine steps in three groups. **A**, which needs nothing from Funded Beyond: 5.1 built from its images and proved by CI, 5.2 security review and hardening, 5.3 load and resilience, 5.4 backups, restore and operations. **B**, each when its input arrives: 5.5 Match-Trader sandbox, 5.6 outside providers in their sandboxes, 5.7 moving from the old tool, rehearsed. **C**, the launch: 5.8 launch setup and acceptance (a launch check on the System page, guides, an acceptance script), 5.9 go-live and the first weeks. Each step says which open items it takes and when it is done. New rules: nothing goes to a real outside service (a sandbox included) or is pushed without Funded Beyond’s yes; no production secret in the repository; each step writes its part of `docs/RUNBOOK.md`.
- `docs/P5-INPUTS.md` (new): what Funded Beyond creates, enters and sends for step 5.6 (each outside service: account, the fields as the screens name them, where they go, whether it calls us back) and step 5.7 (the old tool’s exports, mapped to the importer’s columns, and how the rehearsal runs). Read from the providers’ settings and `apps/web/src/lib/imports.ts`, so the names match the screens.
- The plan’s “What we need from Funded Beyond” is now §11, with what P5 needs. `PROJECT.md` has the P5 row and checklist (and the P4 row now says done); OPEN-ITEMS has 1.47 (launch volumes for the load test, and the yes for a GitHub remote).

**How it was checked**

- Every item in OPEN-ITEMS §1–3 and §6, and the non-optional ones in §4, was read and placed in a step or left where it is; the existing importer (step 2.8), Dockerfiles and CI workflow were looked at so that no step plans work already built.

---

## 2026-12-20: P4 step 4.15, Learned fraud score (phase 4 complete)

**What changed**

- **The model** (`@fb/shared/learned-fraud`, no database, no outside library): what is known about a sale (the rules that fired, its amount, time from the click and from the trader’s sign-up, no click, first purchase, the click’s country against the trader’s, the partner’s age, the share of the partner’s earlier decided sales that were rejected, the trader’s earlier sales), turned into inputs for the signals staff choose; logistic regression with both kinds weighted equally and a little shrinkage, trained by plain gradient descent, so the same cases give the same model and it stores as a few numbers; a score from 0 to 100; the three inputs that moved a score most, **in words** (“Bought 4 minutes after the click (raises it)”); how well an order of scores separates confirmed from cleared sales; the settings with their limits and examples; and why a model cannot be switched on.
- **Data** (migration `0054_learned_fraud`, both new tables with `brand_id`): the brand’s settings (off, watching or on; points it adds at most; review score; confirmed and cleared sales needed; train every so many days; signals; the model that scores sales; the last scheduled try) and the trained models (version, who or what trained it, signals, the numbers, how many confirmed, cleared and kept-out sales, and both orders on the kept-out sales). Each scored sale keeps its learned score, reasons and model.
- **The engine** (`@fb/engine` learned-fraud): `assessEvent` scores a sale with the rules, then the learned model. Watching stores the score; on, it adds a reason “Learned fraud score” worth up to the set points and, from the review score, holds the sale (`heldFor` “learned”). It never rejects. `trainModel` (needs at least 10 of each kind; a new model scores sales at once unless the score is on, where staff choose it), `useModel` (going back is choosing an older one; while on, the model must qualify), `setLearnedMode` (on only with a model that qualifies), `compareWithStaff`, and the worker’s `trainDueModels` (new job *learned*, first tick of each hour).
- **Staff:** Sale review → **Learned score**: off, watching or on with what each does; how many sales staff decided and what switching on needs; why the model is not ready; how its scores compared with staff decisions; the settings; the models, with *Train now*, *Use this model* and *Go back to this model*. The **review queue** shows a sale’s learned score, whether it watched or added points, and its reasons, next to the rules. Routes `GET/PUT /api/admin/fraud/learned`, `POST …/train`, `PUT …/mode`, `PUT …/model`; strict input; audited (`fraud.learned_settings_changed`, `fraud.learned_trained`, `fraud.learned_mode_changed`, `fraud.learned_model_used`).

**How it was checked**

- `packages/shared`: 7 tests on **made-up cases**: it learns made-up fraud and orders sales it never saw correctly more than 90% of the time; the same cases give the same model, which stores and reads back; only chosen signals are used and an unknown fact counts as usual; reasons come in words, strongest first; the order measure; every setting checked; switching on needs enough cases and a better result than the rules.
- `packages/ingest`: 9 tests against the database, on made-up sales in a brand of their own with the rules switched off: training refused with too few cases, then trained and measured (kept-out order above 90%, the rules below 75%); off scores nothing; **watching stores the score and reasons and changes nothing**; switching on refused with 200 needed, allowed with 50; **on adds at most the set points, holds from the set score and never rejects** (points and review score changed and seen on the next sale); a clean sale earns as usual; the comparison with staff; while on a new model waits, staff choose it and go back; the worker trains when due and not before, and not at all with 0 days.
- `apps/web` API: 5 tests: permissions (finance and marketing refused; risk sees and changes); every setting checked, saved, shown again and audited; training refused without cases and done with them (the model beat the rules); switching on refused until enough cases, watching allowed, audited; the review queue shows the learned score.
- `tests/e2e/learned-fraud.spec.ts`: staff change the settings and a signal, train, watch, switch on, train again, choose the new model, go back to the first, make the numbers stricter (it no longer qualifies; switching on is refused), and see a held sale’s learned score in the queue. 800 px and phone width; the screenshots were looked at (fixed: after an action the screen turned read-only; the chosen mode button was greyed out).
- The fraud, quality, worker-health and access tests were run again. Full run: unit tests 1,660 passed; API tests 934 (927 passed, 6 skipped, 1 failed) across ops, ingest, mail, stats, tracker, api, connector and web; browser walkthroughs 76 passed and the 2 in the brands walkthrough failed. All three failures were races with the running worker (6.30): it sent a partner-news email before the mail test did, and its integrity check looked at the new engine test’s brand, so the brand could not be removed and the brands walkthrough found a second brand. The test now clears those rows the way the other brand tests do; the leftover test brand was removed; with the worker paused, the mail test (8), the new engine tests (9) and the brands walkthrough (2) passed. Typecheck and lint first found a doubled field and formatting in the new test files; both fixed, typecheck clean and lint 0 errors after.

**Still open**

- Switching it on when you have the cases (1.46), more for the learned score (4.100), its limits (5.125), deployment (6.32) and a timing test to watch (6.33). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-19: P4 step 4.14, Partner marketplace

**What changed**

- **Data** (migration `0053_marketplace`, both tables with `brand_id` and in brand scope): the brand’s marketplace settings (published or not, the page’s texts per language: heading, introduction, title and description for search engines; categories with names per language; the filters visitors get; the picture) and its listings (an offer or another brand, the page address, published or not, the order, texts per language: title, summary, page text, title and description for search engines; categories; whether to show the offer’s countries; a picture).
- **The rules** (`@fb/shared/public-marketplace`, no database): addresses (lower-case letters, digits and hyphens; some kept for the directory itself; made from a title), texts and their lengths, categories, the filters, and `hiddenBecause`: a listing is shown only when the marketplace and the listing are published and an offer is active, public and its advertiser active, or a brand is open and partners may join it.
- **Public pages** (no sign-in): `/partners` (the directory, with a plain form for the filters, so it works before scripts load) and `/partners/<address>` (a listing’s page), with staff’s titles and descriptions for search engines, canonical addresses on the brand’s own domain when set, and sharing cards; `/sitemap.xml` (the published pages only) and `/robots.txt` (the marketplace only; the `robots.txt` left from the Refferq copy, which pointed at Refferq’s hosted site, was removed); `/api/marketplace` and `/api/marketplace/<address>` (the same as JSON, by `?lang=`); pictures at `/partners/picture/<id>`, served only while what shows them is published. Every one of them goes through `listingsOf` and `hiddenBecause`.
- **Apply:** a listing’s page tells the person what they can do. A visitor: become a partner, or sign in and come back. A signed-in partner of the brand: **apply with one click** (`POST /api/affiliate/marketplace/<address>`, the offer request the portal makes, without questions) or **join the brand with one click** (the same join as the brand switch, in the other brand, audited, staff told); offers with questions, open offers, requests already made and accounts waiting are each said so.
- **Staff:** Marketing → Marketplace: publish; texts in English and Spanish with lengths; the picture; the filters; categories (a removed category leaves the listings that had it); listings in order (move up and down), each with what it lists, its address (or made from the title), texts, texts for search engines, categories, countries shown or not, published and its picture; each hidden listing says why. Routes `GET/PUT /api/admin/marketplace`, `POST /api/admin/marketplace/listings`, `PUT/DELETE /api/admin/marketplace/listings/{id}`, `PUT /api/admin/marketplace/listings/order`, `PUT/DELETE` pictures; strict input; audited (`marketplace.settings_changed`, `marketplace.listing_created/changed/deleted`, `marketplace.order_changed`, `marketplace.picture`). New permissions **see the marketplace** and **change the marketplace** (managers and marketing; read-only roles see it).
- Partners’ words on the pages are in Spanish too (32 new texts).

**How it was checked**

- `packages/shared`: 5 tests (addresses, texts per language and lengths, categories, filters only when shown and in staff’s order, and every reason a listing is hidden).
- `apps/web` API: 6 tests. Staff settings: finance cannot see them, read-only staff cannot change them, bad addresses, kept addresses, unknown categories, a missing English title, a search title too long and the brand itself refused; the same offer or address twice refused; audited. **Nothing is visible without signing in until published** (the directory, a page, the JSON and the sitemap). Once published: only published, live listings, in staff’s order (changed and seen), in Spanish where written and English where not; filters work only when staff show them; a removed category leaves the listings; an advertiser that stops being active takes its offers off; private and paused offers are 404 by their own address. Pages for search engines: staff’s title, description and canonical address in the page; a changed address and texts are used at once and the old address is gone; countries shown and hidden; the sitemap lists exactly the published pages; `robots.txt` is ours. Pictures are served only while published. One click: a visitor gets sign-up and 401; a partner applies (request waiting, a second click refused, the page says it waits), an open offer needs no request, an offer with questions is sent to the portal, a hidden one is 404, and joining the sister brand makes the partner’s account there waiting for approval, without a second sign-up.
- `tests/e2e/marketplace.spec.ts`: staff write the page in English and Spanish, add a category, publish, list a public and a private offer in the browser (the private one says why it is hidden); a visitor sees only the public one, filters by category, opens its page (countries, sign-up), cannot open the private one by its address, and reads both pages in Spanish; a signed-in partner applies with one click and staff see the request. 800 px and phone width; the screenshots were looked at (fixed: the category rows now have their own labels and do not wrap into each other; the Find button sits beside the filters).
- Full run: typecheck clean; unit tests 1,643 passed; API tests 920 (914 passed, 6 skipped) across ops, ingest, mail, stats, tracker, api, connector and web; 77 browser walkthroughs passed. Lint found two errors in the new category rows (labels not tied to their fields); they now use labels with field ids, lint has 0 errors (the warnings are in older files), and the marketplace walkthrough and API tests passed again.

**Still open**

- Your marketplace setup (1.45), more for the marketplace (4.99), its limits (5.124) and the security review of the public pages (6.31). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-19: P4 step 4.13, Lead distribution

**What changed**

- **Data** (migration `0052_lead_distribution`, every new table with `brand_id` and in brand scope): distributions (name, what happens when nobody takes a lead, hours to wait, whether to refuse a country no rule takes, the partners’ texts per language), their rules (the advertiser’s offer, priority, weight, position, countries, calling hours or the offer’s, caps a day and a month, on or off) and a routing log per lead (chosen, turned down, failed, waiting, nobody, with every rule’s verdict). An offer’s lead setup may point to a distribution; a lead keeps its distribution, rule and the offer it went to; a try keeps the offer it was sent to. New lead state **UNPLACED** (no advertiser took it) and refusal **no_route**.
- **The decision** (`planRoute` in `@fb/shared/lead-distribution`, no database): rules are looked at by priority, then order; a rule is skipped when turned off, when its offer does not take leads now (paused, no address, forwarding off, its advertiser not active), when it already had the lead, for the country, a full month or day cap, or outside its hours (its own, else its offer’s); of the top priority that is left, the rule furthest behind its weight’s share of today’s leads is chosen (ties go to the earlier rule). The answer lists every rule with its verdict and, when nobody can take it now, when the next one opens.
- **Routing** (in the worker’s `leads` job): a lead of a routed offer is routed when it is picked up, under a lock per distribution, with facts read from the database (`routingFacts`: each rule’s leads held today and this month, chosen today, its offer ready or not, the brand’s day and month). It is then sent with the chosen offer’s address, format, key, answer rule, timeout and retries. Turned down or failed (out of tries): logged, and the lead goes back to be routed again without that rule. Nobody: waits for the next opening (up to the hours set) or is kept. Unclear stays unclear. Statuses come to the status address of the offer the lead went to. Staff can send an UNPLACED lead again (it starts over with the rules as they are now).
- **The simulator** (`simulateRoute`, `POST /api/admin/leads/distributions/{id}/simulate`): the same facts and the same decision for a country and a moment, nothing written; then, as if each chosen advertiser turned the lead down, the next step, until nobody is left.
- **Lead reports** (`leadReport`, `GET /api/admin/leads/report?by=partner|offer|advertiser&from&to`, and `GET /api/affiliate/leads/report` for a partner’s own per offer): received, taken, refused, duplicates, sent, turned down, moved on (counted at the advertiser that let the lead go), nobody took, problems, sales (statuses that mean a sale) and sales of sent leads, in the brand’s days (30 by default, a year at most).
- **Staff routes** `GET/POST /api/admin/leads/distributions`, `GET/PUT/DELETE /api/admin/leads/distributions/{id}` (strict input; every rule checked and named in the error; offers must have a lead setup; rules not in the distribution refused; delete refused while an offer uses it or leads wait for it; audited `leads.distribution_created/changed/deleted`; *view leads* to look, *manage leads* to change); the offer’s lead route takes `distributionId`; the lead list filters by the offer a lead went to; a lead shows its routing log with offer and advertiser names.
- **Screens:** Network → Leads now has the **lead report** (per partner, offer or advertiser; stacked rows when narrow) and **lead distribution** (each distribution with its rules and today’s counts against caps; an editor with rules in order, move up and down, countries, caps, on or off, calling hours of its own or the offer’s, what happens when nobody takes a lead, refusing at once, partners’ texts in English and Spanish; and the simulator). The offer’s Leads card has “Who gets this offer’s leads”. The lead list shows “offer → advertiser’s offer”; a lead shows “Where it was sent, and why”. The partner’s **Contactos** page shows “No advertiser took it” with the brand’s text, and a **lead report** per offer (without advertiser names), in Spanish.
- The public API’s lead state lists UNPLACED; the SDK was regenerated. The worker’s heartbeat counts leads moved on, waiting and kept.

**How it was checked**

- `packages/shared` decision: 11 tests (priority; every reason to skip; no country; caps with when they open; calling hours; weights 3:1 share 6 and 2 of 8 leads; the same facts give the same answer; ties; nobody with no opening; refusing at once; rules checked; texts in the lead’s language).
- `packages/ingest` against local test advertisers, on a clock of its own: 5 tests. **The simulator and the real decision agree in every tested case:** ten leads (weights 2:1, an advertiser that turns everything down, a daily cap that fills, a country only a lower priority takes, after hours with waiting) were each simulated first, then sent by the worker; every decision the worker logged is the simulator’s step for step (the same rules, the same verdicts), and each lead ends where the simulator’s step said (sent to the same rule, waiting until the same time, or kept). Also: an advertiser out of tries then one that turns the lead down, then nobody (kept, with the brand’s Spanish text); a rule added and the lead sent again goes only to it; statuses accepted from the offer the lead went to and not from the entry offer; refusing a country at once, in the lead’s language, and keeping it instead when that is off; three workers at once never fill a daily cap of 3 twice, and the next day it takes leads again; the report per partner, offer and advertiser (received, taken, refused, duplicates, sent, moved on, sales).
- `apps/web` API: 5 tests (bad rules refused with the rule named; finance may look, not change; made and audited; an offer chooses it, a wrong one refused; the simulator by country code, with every rule’s verdict; a real lead refused at once in Spanish, another sent to A, turned down, then sent to B, with its routing log and names; rules changed and the change used at once, rule ids kept, a rule of another distribution refused; delete refused while in use; reports for staff and the partner’s own without advertiser names; bad periods refused).
- `tests/e2e/leads-distribution.spec.ts`: staff make a distribution in the browser (two rules, a cap, keep for staff, the partners’ Spanish text), run the simulator for Spain (A, then B, then nobody) and France (no rule takes the country), choose it on the offer; the partner sends a Spanish and a French lead; the Spanish one is turned down by A at the simulator and sent to B, the French one is kept; staff see “→ B” in the list and the routing log in the lead; the report per advertiser and partner; the partner, in Spanish, sees “Ningún anunciante lo aceptó” with the brand’s text and their report. 800 px and phone width; the screenshots were looked at (fixed: long offer names in the rule editor pushed the page wider than a phone, the report’s columns are stacked rows when narrow, the simulator’s date field fits, and the partner report’s headings are plural in Spanish).
- Full run: typecheck and lint clean (lint errors 0; the warnings are in older files); unit tests 1,623 passed; API tests 914 (908 passed, 6 skipped) across ops, ingest, mail, stats, tracker, api, connector and web; 76 browser walkthroughs passed. One test failed in the run, “a 5xx is tried again after the set wait, then sent once”: the running worker picked up its lead between taking and sending it, because the lead tests used the real clock. They now use a clock of their own in 2031 (as the new distribution tests do), and passed twice with the worker running.

**Still open**

- Your distribution setup (1.44), more for leads and distribution (4.97, 4.98), the limits in 5.123. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-19: P4 step 4.12, Lead API and forwarding

**What changed**

- **Data** (migration `0051_lead_api`, every table with `brand_id` and in brand scope): lead settings per brand (fields, statuses, days kept, consent age), consent wording with versions, a lead product per offer (rules, forwarding, signing in, answer rule, calling hours, retries, status secret and map), leads (state, encrypted details, hashes for duplicates, consent, tries, next try, lease), tries and status changes.
- **Partners send leads** with an API key that has `leads:write`: `POST /api/v1/partner/leads` (and `GET /partner/lead-products`, `/partner/leads`, `/partner/leads/{id}` with `leads:read`), in the OpenAPI document and the SDK. Checks in order: the offer is one the partner may promote and takes leads; required fields and their types (email, phone with the country code, country, choices); the country and phone rules per country; the visitor’s consent (given, no older than the hours set, the current wording’s version); duplicates (email, phone or either, within days, among the offer’s, the advertiser’s or every lead); caps a day and a month, for all partners and per partner. Duplicates and caps are checked under a lock per offer, so two leads sent at once never both pass. A refused lead answers **422** with `reason` and `field`, is kept for the counts without details; a repeat of the partner’s own `partner_lead_id` returns the same lead (`again: true`).
- **Forwarding** (worker job `leads`, every tick): per offer, address (checked like postback addresses), method, JSON or form body, field mapping (lead fields, macros such as `lead_id`, `phone_e164`, `consent_at`, sub IDs, or fixed values; dots nest JSON), headers, API key in a header or a signed JWT (the secret is write-only and encrypted), how the answer is read (taken when a field is one of some values, their ID, why not), calling hours (always, business hours or custom windows in a time zone) and retries (tries in all and minutes before each). Each send is **leased and recorded before it goes**; an answer that never came leaves the lead **unclear** for staff, unless the offer says the advertiser ignores a lead ID it already had (then it is sent again with the same Idempotency-Key); stuck sends are recovered; an answer that comes after we stopped waiting still marks the lead sent. Staff can send a lead again or mark it arrived.
- **Statuses from the advertiser:** `POST /leads/{offerId}/status` on the Events API, signed with the offer’s status secret (shown once), with their lead ID or ours and their status word, mapped to the brand’s statuses (each with a meaning: still open, taken, turned down, a sale).
- **Privacy:** names, emails and phones encrypted; erased after the days set (in batches of 1,000 per tick); partners see them masked; staff need *view lead details* and each look is audited.
- **Staff screens:** **Network → Leads** (filters by offer, state, partner and ID; counts per state; a lead’s details, tries with the advertiser’s answer, statuses; send again, mark arrived, set a status), **Network → Lists → Leads** (fields with English and Spanish names, type and required; statuses with meanings; consent wording in English and Spanish with its version; days kept; consent age), and a **Leads card** on each offer (rules, forwarding, signing in, answer, calling hours, retries, status address and secret, status map, a sample request with the key hidden). The lists show a caption above each control when narrow and a header row when wide.
- **Partner portal:** **Contactos** in the menu (only when an offer takes leads): how to send, the consent text and version, per offer the countries, duplicate rule, their caps and the fields to send, a sample request to copy, and their leads (masked, with state, refusal reason and the advertiser’s status), all in Spanish.
- **Advertiser simulator** at `/advertiser` (modes: takes, fails, turns down, slow, drops the answer; a log of calls and leads), so forwarding is tried only locally.
- New permissions *view leads*, *manage leads*, *view lead details*; new API scopes `leads:read`, `leads:write`; health and heartbeats know the `leads` job.

**How it was checked**

- `packages/shared` lead rules: 20 tests (unknown and missing fields, fields an offer needs as well, email and international phones, countries and phone rules, the brand’s own select, number and date fields, consent given, recent and of a known wording, mapping with macros, fixed values and nesting, headers we set ourselves refused, answer reading, calling hours across time zones, weekends and summer time, retry waits, status map, masking).
- `packages/ingest` intake and forwarding against a local test advertiser: 21 tests (details encrypted; the same partner ID sent twice, even at once, makes one lead; a refused lead keeps no details; countries, duplicates and caps follow staff changes; a partner cap holds under parallel load; a private offer does not exist for a partner not let in; mapping with `phone_e164`, the Idempotency-Key and a signed JWT; a 5xx tried again then sent once; turned down is final, out of tries is failed; nobody there is tried again; an answer that never came leaves the lead unclear and it is not sent again; a dropped connection to an advertiser that ignores repeats is sent again and kept once; a stopped sender is recovered by the lease, a slow one left alone; a late answer settles the lead without a second send; two senders at once send each lead once; staff send a failed lead again; calling hours; statuses through the map; details erased after the days set).
- `apps/web` API: 11 tests (settings edited and audited, read-only for finance; addresses and headers checked; the key write-only and absent from GET, audit and the sample; status secret; a partner’s lead products; the key flow with 201, a repeat, 422 for fields, duplicates, consent and country, a read-only key refused, a private offer 404, bad input 400; a partner cap; masking and isolation between partners; delivery to the simulator; signed status updates refused unsigned or wrongly signed and mapped when signed; lead details refused to finance and audited for admins; set a status; send again refused when not allowed; a refused lead keeps no details).
- `tests/e2e/leads.spec.ts`: staff change the lead fields, statuses, consent wording (its version goes up) and days kept; set up an offer’s rules and forwarding to the simulator with an API key, see the sample request with the key hidden, make a status secret; the partner, in Spanish, finds **Contactos**, sees the new consent wording and fields, sends a lead with an API key; the lead reaches the simulator; staff find it in Network → Leads, open it and see its tries. 800 px and phone width; the screenshots were looked at (the field and status lists now show captions when narrow, the offer’s mapping rows are compact, the sample shows the body as JSON, and the lead tables fold onto two lines on phones).
- Full run: unit 1,600 tests in 19 packages (web 896, shared 431, engine 113 and the rest), API 898 tests in 8 packages (6 more skipped), 74 browser walkthroughs, typecheck of 21 packages and lint clean. It found, and this step fixed: two offer lead routes that let a staff member in on *view network* instead of starting with a permission check (they now need *view leads*, and the offer page shows the Leads card only to those who have it); the public API test’s partner key lacked `leads:read` (the read of one lead is now checked against the contract in the lead test, where a lead exists); and three older tests that raced the running worker: the live dashboard test (the worker works out a new partner’s risk within a tick, which counted as a change; its partners are now marked as done), the stats time-zone test (its clean-up now removes the worker’s integrity checks first, so its brand no longer stays behind and trips the brands walkthrough) and one loyalty test (it passes when run again; see OPEN-ITEMS 6.30). Each failing file was run again and passes.

**Still open**

- Your lead setup (1.43), the legal side of passing leads (2.9), more for leads (4.97: paying per lead, polling statuses, a test send, lead reports, leads in the advertiser portal; distribution is step 4.13), the limits in 5.122, the security notes in 6.29, tests that race the worker (6.30). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-19: P4 step 4.11, Network: offers in the portal and advertiser accounts

**What changed**

- **Offers in the partner portal** (NET-3): a new menu item **Offers** (`/affiliate/offers`), shown when there is an offer for the partner. Each offer shows its title, description and terms in the partner’s language (English when a language is empty, the offer’s name when there is no title), the partner’s own payout per goal, countries, caps with what is used, category and landing page, each only if staff show it. A search and a filter (all, may promote, may ask for). The partner’s state on each: may promote it, open to every partner, waiting for an answer, turned down (with the reason), or may ask. Asking opens the offer’s questions; missing or wrong answers are shown under the question in the partner’s language. Once let in, the partner’s `/o/<offer>/<code>` link is shown with a copy button. All texts in Spanish.
- **Per offer, on its page (Marketplace card):** how partners join (*every partner may promote it*, *partners ask and are let in at once*, *partners ask and staff decide*; new offers ask and staff decide), the title, description and terms per portal language, what the card shows (payouts, countries, caps, category, landing page), and up to 20 questions (a written answer, yes or no, or one of 2 to 30 choices; each with its text per language and whether it must be answered). Saved together and audited. The tracker and the engine now let a partner promote a public offer only when it is open or they were let in.
- **Network → Partner requests** with a count of those waiting: who asked, for which offer, when, and their answers in English; **let in** or **turn down** with a reason the partner reads (or take a partner out again). The partner is told in their language (a notification with the offer’s title in their language). New permission *decide partner requests* (affiliate managers).
- **Advertiser accounts** (NET-1 login): a new role for advertiser logins. On the advertiser’s page, **Portal logins**: add a person (name, email; they get an email to choose a password, “Your advertiser login for …”), send the invite again, remove. The advertiser signs in on the normal sign-in page and lands in **its own portal** (`/advertiser`, English): results charged and their amount, results not charged, by offer and goal, its offers with what each goal costs and how much of the caps is used, the newest 500 results, and **Invoices** with what is open and PDF downloads; plus its own sign-in and security page. It is **refused by every staff and partner route** (and sent to its portal from their pages).
- **What advertisers see** is the brand’s choice (Network → Lists): which partner brought a result (nothing, the partner’s code, or name), the trader’s country, the trader’s id, results not charged and why, and caps. Never what partners are paid or the margin.
- **Staff sign in as an advertiser** (new permission *sign in as advertisers*: affiliate managers and super admins), from the login’s row: read-only, needs two-step sign-in and every partner in scope, audited when it starts and ends, with a banner and a way back to the advertiser’s page.
- **Network transactions** (Results and margin tab): filters by advertiser, result, invoiced or not, and partner code; the invoice of each result; a CSV download.
- **Advertiser invoices** (NET-6, new permission *bill advertisers*: finance and super admins), on the new **Invoices** tab: totals billed, paid, open and overdue; a new invoice for an advertiser and a period is **previewed** (lines per offer and goal, a refund line for results billed before) and then issued; numbered per year without gaps with the brand’s prefix and first number (`ADV-2026-0001` by default); due after the brand’s payment terms; with the brand’s notes and footer, the issuer from Payouts → Settings and the advertiser’s billing address, email and tax ID (new fields on the advertiser); a PDF. Money received is recorded (never more than is open) and the invoice is paid when it is all in. The latest invoice can be cancelled with a reason while nothing is paid on it; it stays, marked cancelled, and its results are billed again. A result is billed once; a refund after billing is taken back on the next invoice, which is never below zero. Prefix, first number, terms, notes and footer are edited in Lists, with an example of the next number.
- Migration `0050_network_portal` (offer joining, texts, shows and questions; partner requests; advertiser logins; advertiser invoices and payments with checks; billing fields; the invoice on network results). No new dependencies.
- Found by the walkthrough and repaired before anything was saved: the network offers were first put at `/api/affiliate/offers`, which already served the dashboard’s **Offers for you** (boosts and bounties, from step 2.3, staged but not committed), and the dashboard showed a network offer as a broken bounty. The network offers now have their own address (`/api/affiliate/network-offers`) and the boosts route is exactly as it was.

**How it was checked**

- Unit tests: texts per language, what a card shows, the questions staff write and the answers partners give, who needs to be let in, what advertisers see, invoice numbers per year from the first number, what is open (21 in the offers file).
- `apps/web/tests/api/advertiser-portal.test.ts` (13, against the running system): staff set the marketplace (a question without English refused, audited); a partner in Spanish sees the offer’s Spanish texts and their own payouts only, the tracker refuses their link until they are let in, missing and wrong answers are refused, a second request is refused while one waits; staff read the answers, turn the partner down with a reason (the partner is told in Spanish, with the reason), then let them in (told in Spanish; the link works; audited); automatic joining lets a partner in at once, an open offer needs no request; staff add a login (an email already used is refused), the invite email leads to a password and a sign-in; **every staff, partner, notifications and brands route (every method) refuses the advertiser login**, staff and partner pages send it to its portal, and neither partners nor staff open the advertiser’s portal; the portal shows only its own offers and results, without partner amounts or the margin, and follows the brand’s changes to what advertisers see; signing in as the advertiser is refused to analysts, read-only for a super admin, audited at start and end, and returns to the advertiser’s page; the results tab filters, shows the invoice and downloads a CSV; invoices are refused to analysts, previewed by finance, issued with the brand’s prefix, first number, terms, notes and footer, never billed twice, downloaded as a PDF by staff and by the advertiser (only its own); a refund after billing waits until the next invoice is above zero, numbers never skip; an older invoice or a paid one cannot be cancelled, a cancelled one is billed again under the next number; a payment over what is open is refused and the invoice is paid when it is all in.
- Existing tests updated: offers they use are now set open to every partner (new offers ask first).
- `tests/e2e/advertiser-portal.spec.ts`: staff set an offer to ask-and-decide with a Spanish title and a question; the partner, in Spanish, finds **Ofertas** in the menu, sees their payout and not the advertiser’s, is told in Spanish that an answer is missing, asks; staff see the waiting count and the answer and let them in; the partner gets their link and it works; staff set what advertisers see and an invoice prefix (the example number follows), add billing details and a login; the advertiser chooses a password from the invite, sees its results with the partner’s name and without partner amounts, and is sent back to its portal from staff and partner pages; staff preview and issue an invoice with the new prefix, record a part payment and download the PDF; the advertiser sees the invoice and what is open; the results tab finds the result by partner code with its invoice; staff sign in as the advertiser (read-only banner) and come back, audited. 800 px and phone width; the screenshots were looked at (on phones the invoice and portal totals now sit two per row).
- Full run: typecheck of all 21 packages and lint clean; unit tests in every package (web 875, shared 411, engine 113 and the rest); API tests against the running system in every package (web 566, ingest 152 and the rest); browser tests 74. The first full run found five things, all repaired and rerun green: a type error in the new unit test; the advertiser invite email had no Spanish (now translated, like every email a person outside staff gets); the marketplace endpoint refused a partial set of “what the card shows” (missing ones are now shown); the ingest finance test could not remove its temporary brand when the worker’s integrity check had looked at it (it now removes those rows first, as the others do), and the brand it left behind made the one-brand browser test fail (removed). Then the finance, advertisers, advertiser portal, mail and three browser specs were rerun, all passing.

**Still open**

- Your marketplace and advertiser setup (1.42), advertiser invoice legal questions (2.15), more for advertisers (4.96: the portal in other languages, emailed invoices, credit notes, currencies, API keys, full-access sign-in, goal names per language), the limits in 5.121. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-19: P4 step 4.10, Network: advertisers, offers and goals

**What changed**

- **Admin → Network** (NET-1, NET-2, NET-4, NET-5), in the menu under Marketing, with new permissions *see the network* (affiliate managers, finance) and *manage the network* (affiliate managers). Four tabs: advertisers, offers, results and margin, and lists. Every change is audited with before and after.
- **Lists the brand edits:** advertiser statuses (name, and whether an advertiser in it may send results; a status in use cannot be removed, and one must send results), advertiser fields of the brand’s own (text, number, date or a list of choices; required or not; checked when an advertiser is saved), and **offer categories** (the list of verticals, closing OPEN-ITEMS 4.82). Our values (active, paused, closed) are examples.
- **Advertisers:** name, company, website, status, notes, own fields, caps per day and month and a monthly budget over all their offers, contacts (one main), their offers, and a **results connection**: an Events API connection tied to the advertiser, created paused with its signing secret shown once. Results from it count only for that advertiser’s offers: the offer named in the result, else the offer the trader’s click came by; anything else is refused with a reason. Its traders are kept apart from the brand’s own.
- **Offers:** advertiser, category, description, status (new offers start paused), public or private (partners let in by their code), countries, landing pages per language (“default” for the rest; https only), a link pattern with macros (`{landing}`, `{click_id}`, `{partner_id}`, `{offer_id}`, `{sub1}`…`{sub5}`, `{country}`, `{lang}`) checked when saved, a fallback page, caps per day and month, a monthly budget and hold days (else the brand’s). **Goals:** a key the advertiser sends, the event that reaches it, once per trader or every time, and two amounts of the same result: what the advertiser pays and what the partner gets, each fixed or a percentage of the sale (percentages only for events with an amount). The goal dialog previews both and the margin on a sample sale, and asks to confirm; the change applies to results from then on. A goal’s key is fixed once it has results, and such a goal is switched off rather than removed.
- **Offer links:** `/o/<offer>/<partner code>` on the tracking address records the click with its offer and sends the visitor to the landing page for their language with the macros filled in. A paused or archived offer, an advertiser whose status does not send results, a private offer the partner is not let into, a country the offer does not take, or a full cap sends the visitor to the fallback page (or a short page in English and Spanish).
- **The engine:** a result of an advertiser’s offer pays the matching goal’s partner amount as a commission of the new type *Offer goal* (no plan or bounty), the masters’ overrides on it as usual, and books a **network result** with what the advertiser pays, the partner amount, the overrides and the **margin** (advertiser = partner + overrides + margin, also a database check). Refunds take back the same share of each; a rejected commission gives its amount back to the margin. Results past a cap or budget, or refused (paused offer or advertiser, private offer, country), are kept with the reason and pay nothing. Caps count in the brand’s time zone. The results tab lists them by date and offer with the totals.
- **Partners** see their own payout only; the commission type reads *Objetivo de oferta (red)* in Spanish (the other commission types in report rows are now translated too).
- Migration `0049_network_offers` (network settings, advertisers and contacts, offer categories, offers, landing pages, goals, access, network results with the margin check; the offer on clicks and events; the advertiser on connections). No new dependencies.

**How it was checked**

- Unit tests: link patterns and macros, landing page by language, payouts fixed and by percentage, margins and refunded shares, goal matching (named, first only), caps and budget messages, statuses and fields lists (13).
- `packages/ingest/tests/network.test.ts` (4): each goal pays its own payout with a master’s 10% override and the margin adds up, also after a half and a full refund and a rejection; a repeated result is not booked twice; caps, budget, private offers, countries and a paused advertiser refuse with their reason; an advertiser’s result without its offer, or for another advertiser’s offer, is refused, and the brand’s own connection still pays its plans.
- Tracker: the offer link redirects with the macros filled in, by language, and sends visitors to the fallback page when the offer cannot take them.
- `apps/web/tests/api/advertisers.test.ts` (against the running system): statuses, fields and categories changed on their API and seen where used (a required field refused, a status’s own name in the refusal note, a renamed category on the offer list); an advertiser with fields, caps, a contact and a connection turned on in Integrations, the secret never shown again; an offer with landing pages and goals (a bad macro and a percentage on a sign-up refused); a click by the offer link, a sign-up and a first deposit from the advertiser’s connection: **every amount adds up**, also after a half refund, and the results totals add up; a changed payout is used for the next result and audited with before and after; an advertiser on hold and a full cap stop the link and refuse results; **every portal route, after these sales, shows neither the advertiser amount nor the margin**, and the partner’s commission keeps only their payout; managers change the network, finance and analysts only look.
- `tests/e2e/advertisers.spec.ts`: staff add a category, an advertiser with a contact and its connection (secret shown once), and an offer with a landing page and a goal (margin previewed, then confirmed); a visit by the partner’s offer link and a first deposit from the advertiser show in the results tab with the margin; the partner, in Spanish, sees their payout and never the advertiser’s amount. 800 px and phone width; the screenshots were looked at.
- Found and repaired on the way: the fraud review queue showed what a held offer result would earn under the partner’s commission plan; it now shows the goal’s partner payout, which is what approving pays. (Fast test traffic from one address is held for review like any other; the tests approve it as staff would.)
- Found by the full run and repaired: the review queue showed held sales in the currency of whichever brand the database returned first (with a second brand in EUR, “€30.00” for a USD sale); it now uses the brand being worked in. Three tests that make a temporary brand could not remove it when the worker’s integrity check had looked at it meanwhile; they now remove those check rows first.
- Whole suite: typecheck clean; Biome 0 errors; every unit suite passes (web 849, shared 403, engine 113); API tests against the running system: web 545 passed (6 skipped), ops 28, ingest 152, mail 18, stats 26, tracker 36, API 25, connector 21; browser tests 73 of 73, including the new network walkthrough (69 in the full run, the other 4 after the repairs below). The first full run also failed in places that were repaired and run again: the new network routes did not start with the plain permission check the house rule asks for (now they do, then the full-scope check); three tests could not remove their temporary brand (see below), which also left a brand that made the brands walkthrough and the review screens’ currency fail; one health test saw an email that had waited 30 hours while the mail container was stopped (it went out once the worker ran). Two did not repeat and stay noted: the live-updates test fails when another test refreshes every partner’s compliance at the same moment (it passes alone; OPEN-ITEMS 6.27), and the ingest network test failed once in a rerun and passed the 9 times after (cause not found).

**Still open**

- Your network setup (1.41), more from the network (4.95), the known limits in 5.120; offers in the portal, advertiser accounts and invoices are step 4.11. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-18: P4 step 4.9, Brands and business units

**What changed**

- **Admin → Brands** (ROL-4): a card per brand and a new-brand dialog. Everything about a brand is edited there and audited with before and after in that brand’s log: name, open or closed, colour and logo, portal address, tracking address (each used by one brand only, and not the same for both), base currency (refused once the brand has commissions or ledger entries), countries partners may join from (sign-up from another country is refused with a plain message), email sender name, address and reply address (emails of the brand now go out from them), unit level names, and how partners of other brands join. The last open brand cannot be closed. New permissions: see brands, manage brands.
- **The brand being worked in:** staff choose it in the header (only brands they may work in; the choice is checked on every request, a cookie set by hand is ignored); the portal finds it by the address, else by the partner’s choice in the portal’s brand switch. Tracking links find it by the tracking address, and a click or a banner view counts for the partner’s own brand.
- **Brands kept apart in the database client:** every read, change and delete on a brand’s table reaches only the brand being worked in, new rows are written into it, and a row naming another brand is refused; tables that belong to a brand through a parent (campaigns, notes, payment parts…) are filtered through it. SQL written by hand in reports, KPIs and the dashboard names the brand. Scheduled reports, AI summaries and the CRM sync run in their own brand; live numbers run across brands. Emails, notifications, webhooks and the audit log carry the brand.
- **One sign-in, an account per brand:** a partner’s account now belongs to a brand (one per brand), with its own code, plan, approval and balance. From the portal a partner joins another brand (apply, or at once if that brand allows it); staff of that brand approve it there. Suspending one brand’s account leaves the sign-in and other brands working; signing in is blocked only when no brand’s account is active. A partner’s team member belongs to that partner’s brand.
- **Business units:** a tree per brand, up to six levels, with level names staff choose (e.g. Region › Desk); add, rename, move (not under itself or too deep) and remove (only when empty). A partner is put in a unit on their page; the partners list filters by unit, with the units below it. **Staff limits:** Admin → Team → Data scope now also takes the brands a staff member works in and the units they are limited to (and everything below them); the last unrestricted super admin cannot be limited.
- With one brand nothing changes: no brand switch anywhere, and every screen as before.
- Migration `0048_brands_and_units` (brand settings, business units, staff brands and units, account status per brand, brand on notifications, API keys, saved views, report schedules and files, emails, webhook deliveries and the audit log). No new dependencies.

**How it was checked**

- Unit tests: every one of the 143 tables is a brand’s, a brand’s through a parent, or the installation’s (exactly one), and every parent path ends at a brand’s table; the brand helpers keep a query in their brand until it has run.
- `apps/web/tests/api/brands.test.ts` (12 tests against the running system): **a second brand full of marked data, and every back-office route (130+) and portal route (40+), also with each of the second brand’s IDs, shows nothing of it**; the second brand’s data is there when working in it; the database guard reads only the current brand, stamps new rows and refuses another brand’s; a partner applies to a second brand, waits, is approved there (and not visible from the first), has their own code and balance, and a suspension there leaves their first brand working; a brand closed to other brands refuses; each brand setting changed on its API and seen where it is used (portal name and colour, unit level names, audit before and after); partner counts per brand; currency locked once money exists; a taken address refused; units built, moved (no loops), removed only when empty, and a manager limited to a unit sees its partners and those below and nothing else; staff limited to brands cannot switch.
- `tests/e2e/brands.spec.ts`: with one brand, no switch in the back office or portal; staff make a second brand on the screen, set its unit levels and join rule, switch to it in the header and add a unit; its partners list is empty; a Spanish partner sees the switch, applies, waits, is approved, works in the second brand under its name and goes back to the first unchanged. 800 px and phone width; the screenshots were looked at.
- Found and repaired on the way: brand helpers ran a query after leaving their brand (Prisma queries run when awaited), so the brands screen counted 0 partners for the first brand; the edit-brand dialog was wider than a phone; the staff screen listed units of brands the viewer does not work in; brand changes were logged in the brand where staff stood instead of the brand changed.
- Whole suite: typecheck clean; Biome 0 errors (after fixing one in the new brand helpers); every unit suite passes (web 809, shared 390); API tests against the running system: web 540 passed (6 skipped), ops 28, ingest 148, mail 18, stats 26, tracker 34, API 25, connector 21. The package tests first failed because their own helpers made partners whose brand account stayed pending (the account status is now per brand), so nothing was credited to them; the helpers now give the account the sign-in's status, and one webhook test that relied on the order of two rows written in the same millisecond now picks its row by type. Browser tests 72 of 72, including the new brands walkthrough.

**Still open**

- Setting up a second brand (1.40), a second company’s terms (2.14), a brand’s own addresses and sender in DNS (3.62), more from brands (4.94), the known limits in 5.119. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-18: P4 step 4.8, Third-party apps

**What changed**

- **Admin → Apps** (APP-1), one tab per app, each with its own switch and saved on its own, audited with before and after (stored secrets only as “replaced” or “removed”). New permissions: see apps (marketing, managers, analysts) and manage apps (marketing).
- **Support chat:** Crisp or Intercom, the account ID (checked against the provider’s format), whether the chat is told the partner’s name, email and partner ID, and Intercom’s identity verification secret, kept encrypted and never shown again. **Tag manager:** the container ID, the other addresses its tags use (https only), and whether the partner ID and country go to the data layer (never names or emails). Both are chosen per audience (partners, partners’ team members), countries and pages from a list of portal pages.
- **Never, whatever is set:** outside scripts do not load in the back office, on sign-in and password pages, on payouts, settings, documents, team, API keys or postbacks, or while staff are signed in as a partner. The content security policy of a page opens only for the apps that are on there; with every app off it is unchanged. Moving to a page with another set of outside scripts (or none) loads the page again, so a script never stays on a page it may not be on.
- **CRM sync (HubSpot):** which fields go and into which HubSpot property (email always, to find the contact), which partner statuses and countries, how often. Only partners whose fields changed are sent, in batches of 100; each run is kept (sent, unchanged, failed, error), with send now, send everyone again and test the token. The token is kept encrypted. An erased partner is deleted in HubSpot too (its GDPR delete).
- **Guided tours:** tours for partners or staff with steps (page, what the step points at, title and text in each portal language) and a version; each person sees a tour once per version, can skip it, and can show it again from Help. The portal and back-office menus carry markers the tours point at.
- **Help chatbot:** answers only from help texts staff write (for partners, staff or everyone, in each portal language), in the person’s language, and names the texts it used; when no text shares a word with the question it says it does not know without asking the AI; an answer with a number not in the texts used, a text it was not given, a link or an email is thrown away and “I do not know” is shown. A daily limit per person; a question with an email address is not sent. It uses the AI settings, limit and History of step 4.6 (runs of kind “help”); the provider’s fallback model after a refusal is on.
- **Privacy:** the Privacy notice tab says what each app receives, worded from the settings; partners see the apps that are on under Settings → Apps on this portal (in Spanish too). Tours seen are in the data export and deleted on erasure.
- **Live switch:** without `APPS_ALLOW_LIVE=true` the scripts and HubSpot calls go to the local simulator (`APPS_SIMULATOR_URL`, which must be on this machine); the simulator gained stand-in chat and tag manager scripts that report what they were given, and a HubSpot contacts API.
- Migration `0047_third_party_apps` (app settings, tours seen, CRM contacts and runs). No new dependencies.

**How it was checked**

- `packages/shared` apps tests (14): blocked and chosen pages, audience and country, the policy per page (live, simulator, nothing when off), ID and selector checks, texts per language, the help chatbot’s candidate texts, the privacy list.
- `apps/web/tests/api/apps.test.ts` (20 tests against the running system and the simulators): permissions; with every app off no script, tour or chatbot and no outside address in the policy of any page; 17 kinds of wrong settings refused; audit with before and after, and none for a save that changes nothing; chat only on the chosen page and country, from the simulator, with the policy open only there; the Intercom secret never shown, stored or audited in clear, and partner details only when asked; the tag manager without the email; nothing outside while staff are signed in as the partner; CRM fields, only changes, errors kept and retried, erasure deleting the contact; tours once per version and in the partner’s language; the chatbot citing its texts, in Spanish, “I do not know” without the AI, five made-up bad answers never shown, no question with an email sent, staff and partner texts kept apart, the daily limit, and off for partners.
- `tests/e2e/apps.spec.ts`: with every app off, ten pages of the portal and back office ask nothing of another address; staff set each app on its screen (a wrong container ID refused with the reason) and send to the CRM; a Spanish partner is taken through the tour across two pages, gets the simulator chat on the dashboard and the tag manager on Reports, and on Payouts the page is loaded again without them; the chatbot answers in Spanish and says when it does not know; Settings lists the apps. 800 px and phone width; the screenshots were looked at.
- Found and repaired on the way: a tour lost its place when the page was loaded again (the saved step was cleared before it was read); the audit hid the “secret changed” note (now named so it shows); a question with an email address got a server error instead of a plain message; AI history could not open once the help chatbot had been used.
- Whole suite: typecheck clean; Biome 0 errors (after formatting one line); every unit suite passes (web 652, shared 390); API tests against the running system 525 passed in web (6 skipped) plus every other package, after restarting the tracker and API services, which had stopped (the 3 tests that needed them then passed); browser tests 69 of 70, and the one failure was found by the suite: AI history crashed on help-chatbot runs, whose stored facts are help texts rather than report figures. Fixed (history now shows the help texts given), a check added to the apps walkthrough, and both the AI reports and apps walkthroughs then passed.

**Still open**

- Accounts and privacy wording (1.39), provider contracts and cookie consent (2.13), the live switch on the server (3.61), more providers and features (4.93), the known limits in 5.118. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-18: P4 step 4.7, AI content kit

**What changed**

- **Portal → Content kit** (BEY-18, shown while staff have it on): a partner picks what to make (social post, post on X, ad text, Telegram or WhatsApp message, email, banner), the language, the offer and the tone, and for banners the design and size. The AI writes it, or they start blank. They edit it, then copy it, download it (.txt; banners as SVG or as a PNG drawn in their browser at double size) or copy an embed code for a hosted banner. Made today and AI today are shown against their limits. All texts in Spanish too.
- **Always in what leaves:** the partner’s tracking link and the risk wording for the language and the audience’s country (a country’s own wording first, then the language’s), added after their words by the server at the moment it leaves, so a changed wording is used from then on. They are shown but cannot be edited, and a language with no wording cannot be used. Nothing can be copied, downloaded or embedded while it has a problem.
- **Checks:** forbidden phrases (accents and punctuation ignored, whole words) are refused in every save; the AI’s text must also only use numbers from the offer and the allowed claims, hold no link or email, fit the kind’s length and come in the expected form, or it is kept as blocked in AI history and the partner gets a plain message.
- **Banners** are drawn from our templates (three layouts) as SVG with the registered logo file embedded unchanged, the headline, the button, the link and the full wording; text that does not fit is cut, never the link or the wording. Hosted banners at `/ck/…` are served only while they may be used, with the strictest security policy.
- **Admin → Content kit:** *Made by partners* (filter by status, removed ones too, within the staff member’s partners; open one to see it, the AI’s text and its cost; approve, reject or withdraw with a note; withdrawal makes a hosted banner disappear at once). *Settings*, each section saved and audited with before and after: on/off, staff approval before use (an edit after approval needs it again), daily limits, tones and their AI guides, instructions for the AI, allowed claims per language, forbidden phrases, risk wording per language and country (English for every country required), offers with title and details per language, code and last day, kinds of text and their length, banner sizes, banner templates with colours (a contrast check refuses unreadable ones and shows a live preview) and logo, and names in each portal language.
- The AI requests are AI reports runs of kind “content”: same provider, model, prices, monthly limit and History as step 4.6; the provider’s fallback model after a refusal is on.
- New permissions: see, manage and approve content (marketing all three, managers and risk see and approve, analysts see), and the portal permission to use the kit. A partner’s pieces are in their data export and deleted when they are erased.
- Migration `0046_content_kit`. No new dependencies (PNG is drawn by the browser, so no image library).

**How it was checked**

- `packages/shared` content-kit tests (11): forbidden phrases, choosing the wording, composing text, banners in every size and template with the logo, link and whole wording, escaping, cutting, contrast.
- `apps/web/tests/api/content-kit.test.ts` (19 tests against the running system and the AI simulator): off means nothing is sent; permissions and validation; every section saved and audited; the AI gets the offer, claims, tone and instructions and no partner details; link and the current wording always added, a country’s own wording used; made-up bad AI answers (two forbidden claims, 95%, $500k, a link, an email, no JSON, too long, a banner without headline or with a long button, a refusal, a provider error) are never shown and are kept as blocked; a partner cannot save a forbidden claim in English or Spanish or a text that is too long; limits; the SVG holds the logo file byte for byte and the wording; approval, rejection with a note, an edit after approval going back to draft, withdrawal (hosted banner 404, no use, no edit), removed pieces and staff scope; AI history; export and erasure.
- `tests/e2e/content-kit.spec.ts`: staff change a setting in every section on screen (with a too-pale colour refused); a Spanish partner has the AI write a post and a banner, is stopped by a forbidden claim, copies the text (link and wording at the end) and downloads a 1456×180 PNG; with approval on, risk staff approve and then withdraw, and the partner sees the note. 800 px and phone width; the screenshots were looked at.
- Found and repaired on the way: the AI simulator’s content answer was hidden by a variable of the same name; banners got the page security policy (now the strict file policy); a save that changed nothing was audited because the database keeps keys in its own order; the portal menu showed the kit while it was off; kinds, tones and designs had no Spanish names (now a field per portal language); “Usado 1 veces”; design and size could still be changed on a withdrawn banner.
- Whole suite: typecheck clean; Biome 0 errors; every unit suite passes (web 639, shared 376); API tests against the running system 508 passed in web (6 skipped) plus every other package; browser tests 67 of 67 after two fixes found by the suite (the data-scope check wanted the shared scope helpers in the new staff routes, and the banner preview was checked before it had loaded); the content-kit browser walkthrough then passed twice in a row.

**Still open**

- The lawyer’s risk wording and the example claims and offers (1.38), the partner agreement (2.12), the server (3.60), more formats (4.92) and the known limits in 5.117. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-18: P4 step 4.6, AI reports

**What changed**

- **Ask a question** (AI-2): staff in Admin → AI reports → Ask, and partners on their Reports page once staff switch it on. The AI chooses one report of totals from the list the person may open (the same reports as the MCP server) and a period; it never writes a query. The report then runs with the asker’s own access, so a partner’s answer can only use their own rows and a manager’s only their partners. The answer shows where it comes from, its figures and the rows it used. Partners get it in their portal language, with Spanish texts.
- **Scheduled summaries** (AI-1): a report, a period compared with the one before, the figures, tone, length, extra instructions, daily, weekly or monthly at an hour, and staff recipients who may see AI reports and the owner’s partners. Run now, pause, change, remove (kept as archived once it has run). Each run is emailed (`ai_summary`) and kept in History.
- **What the AI gets:** totals only. Partners, sub-IDs and managers are placeholders (`{{PARTNER_1}}`) that are put back in the answer; names, emails and payout details are never sent, and a request that would hold an email address is stopped.
- **The check** (cannot be switched off): every number in the text must be in the report, rounded as written; placeholders and cited rows must exist; it may not name a partner the reader may not see. A text that fails is kept as blocked with the reason, is never shown or sent, and staff see the AI’s text with each number marked. Partners only see a plain message.
- **Settings** (all editable, audited with before and after): on or off, provider (the simulator or Anthropic) and model, prices, a monthly limit with a preview when it is raised, whether staff and partners may ask, and instructions added after our fixed rules. Spending this month is shown. Each request is priced from its tokens and is not made if it could take the month over the limit.
- **The provider** is behind an adapter (`@fb/ai`) on the official Anthropic SDK; it is used only with `AI_ALLOW_LIVE=true` and a key, and runs against a local simulator otherwise. The provider’s fallback model after a refusal is switched on.
- New permissions: see, ask and manage AI reports (managers and finance see and ask, analysts ask). Partners’ questions are in their data export and cleared when they are erased.
- Migration `0045_ai_reports`. New dependency `@anthropic-ai/sdk` (Apache-2.0). New settings `AI_ALLOW_LIVE`, `ANTHROPIC_API_KEY`, `AI_SIMULATOR_URL`.

**How it was checked**

- `packages/ai` (9 tests): placeholders, reading numbers (dates, money, percentages, percentage points), the check, the figures and their changes.
- `apps/web/tests/api/ai-reports.test.ts` (19 tests against the running system and the AI simulator, with made-up wrong answers): a false number, a wrong percentage, an unknown placeholder, a row that is not there and another partner’s code are all held back and never emailed; a partner’s answer uses only their own rows and a number true only with another partner’s data is held back; what the simulator received holds placeholders and no partner name, code or email; refusals, provider errors, the limit, live AI being off and the off switches stop before anything is sent; settings, summaries and their changes are audited; roles and limited staff; the schedule; the data export and erasure.
- `tests/e2e/ai-reports.spec.ts`: staff change every setting on its screen and see it used (the model and instructions the AI gets, the prices, the higher limit after its preview, partners’ box); ask; see a wrong answer held back; set up a summary with its figures, tone, length, schedule and recipients, run it, change it, read its history, pause and remove it; the limit stops a question. An analyst can ask but not change settings; marketing has no AI reports. A partner asks in Spanish and loses the box when questions are closed. 800 px and phone width; the screenshots were looked at.
- Found and repaired on the way: the current SDK sends the key as a bearer token, which the simulator first refused; the summary editor listed every figure and every staff member in one long list (now the report’s own figures first, and lists that scroll); a column header showed “country”; “percentage points” was English on Spanish screens; the question box cut its text on phones.
- The whole suite was run: 1,266 unit tests, 789 API and database tests and 64 browser tests. All browser and API tests passed. One unit test failed: it allowed analysts only to look and export, and analysts may now also ask the AI (which changes nothing). It was widened and passes. Biome found one line to wrap, which was fixed. Typecheck and Biome now have no errors (warnings only).

**Still open**

- The AI account (1.37), the privacy notice about AI (2.11, 2.10) and the server settings (3.59). Known limits of the check in 5.113–5.116. The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-17: P4 step 4.5, trader refer-a-friend

**What changed**

- **The widget** (RAF-1, BEY-15): a trader sees their link and code, buttons to share, what each product gives, their friends and their rewards, on your website or trader dashboard. Friends are only numbers (“Friend 3”). The website’s server signs who is looking; without a valid signature nothing is shown, and browsers refuse the widget on websites staff have not listed. The same numbers can be read as data (`/friends/me`) for a design of your own.
- **Links that cannot be forged** (RAF-2): a friend’s link goes through the tracker, which adds a signed value (`fbp_friend`). The site script puts it into your forms and the sign-up brings it back. A changed, made-up or expired value is refused, and staff see why. A friend can also type the trader’s code at checkout, if you allow it.
- **Rewards:** per product, for the trader, the friend or both: a discount, challenge credit or cash, with a waiting time, a smallest sale, how many purchases per friend count, and limits per trader and month and in all. The database allows one reward per purchase and side, so nothing can be given twice. A refund or chargeback takes them back and switches the code off. Optionally the friend gets something off at once with the trader’s code.
- **Giving them:** staff approve, or it happens by itself. Discounts and credit become one-use codes on the trading platform, or your website books the credit (webhook). Cash is off until the lawyer has answered.
- **Who takes part:** only buyers or everybody, partners and their traders or not, countries on both sides, and blocking one trader.
- **Own fraud rules** for people who invite themselves and for rings: same payment details, email, device, name or address, friends who share something, chains, many friends at once, many refunds. Held purchases have their own tab under Sale review.
- **Admin → Refer a friend:** rewards, friends, traders (with “Change code” and “Block”), a report of its own with CSV, the rules with what they would cost, the widget with a live preview, and the set-up with the two pieces of code for your website. New rules count from a date you choose, never change what was earned, and wait for a second person when approval of plan changes is on. Settings, texts, colours and fraud rules count at once. Everything is in the audit log.
- **Apart from partners** (RAF-3): own tables, own report, own permissions (see, manage, approve). Nothing here writes commissions, the ledger or who a trader belongs to.
- Webhooks `friend.joined`, `friend_reward.given` and `friend_reward.taken_back`; the Events API takes `friend_token` and `friend_code`; staff are told when rewards wait. A trader’s data export contains their part, and erasing a trader stops their link.
- Migration `0044_refer_a_friend`. No new dependencies. New settings `FRIEND_REWARDS` and `FRIENDS_ALLOW_CASH`; the tracker now needs `DATA_ENCRYPTION_KEYS` as well.

**How it was checked**

- `packages/shared` (35 tests): code patterns, signatures, texts, rules. `packages/ingest/tests/friends.test.ts` (25 tests against the database), the tracker, the API service and the connector with the simulator: from the link to a code that works once, and back after a refund.
- `apps/web/tests/api/friends.test.ts` (17 tests, and one with the real worker and simulator): each part saved and used, wrong input refused in plain words, rules that count from a date, the second person, roles and limited staff, approval, held purchases, the report, blocking, privacy. **Partner commissions and the ledger have the same number of rows before and after.**
- `tests/e2e/friends.spec.ts`: staff change every setting on its screen and the new value is seen where it is used, including in the widget on another website; then a friend follows the link, signs up and buys, both rewards are approved and given once, and a refund takes them back. English and Spanish, 800 px and phone width. The screenshots were looked at.
- In the running system the real worker turned a purchase into two codes on the simulator and switched the code off after the refund.
- Found and repaired on the way: the cost preview and the report had their money columns cut off on small screens; long Spanish words were broken in the middle; “1 friends”; cut-off names in the list of texts.
- The whole suite was run: 1,244 unit tests, 770 API and database tests and 61 browser tests, and the refer-a-friend test with the real worker running. 60 of the 61 browser tests passed in the first run; the tracking test failed because the site script now also reports a friend’s link. Its expectation was corrected, and it passes since. Typecheck and Biome have no errors (warnings only).

**Still open**

- Your own rewards (1.35) and putting the widget on your website (1.36). Codes on the real Match-Trader wait for the sandbox (4.87), cash for the lawyer (2.8). The tracker’s new setting before launch (3.58). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-17: P4 step 4.4, competitions

**What changed**

- **Admin → Competitions** (GAM-2): staff make, copy, publish, change and cancel competitions themselves. Days in a time zone of choice; points for any KPI from the dictionary except commission, with a weight, also below 0; how ties are settled (share the money, all get the whole prize, who got there first, or more of another KPI); any number of prizes for a place or a range, in money, in words or both; points needed to win; the hold on prizes; whether masters earn on them.
- **Who takes part:** everybody it is for, partners who press “Take part”, or only those invited; limited to partners, groups and countries. Results count from the first day or from when a partner joined.
- **Texts and looks:** name, description, rules text and picture, with a field per portal language. They change at once. Once it is published, a change of the scoring, prizes or last day needs a reason, which partners read next to what it was before.
- **Standings** are worked out every few minutes from the source rows. A refund takes its points off again, also after the last day until the prizes are approved, and sales in review count once they are approved.
- **Penalties and disqualification** with a reason only that partner reads; both can be taken back.
- **Preview:** what is in the form over past days: who would have won what, and the cost. Nothing is written.
- **Approval:** staff approve exactly the ranking they looked at (if it moved meanwhile they are asked to look again), with a second person when approval of plan changes is on. Money prizes become ordinary commissions (`PRIZE`) with hold, payment, ledger and their own place in reports. The database allows one per partner and competition. “Check the ranking again” works a finished ranking out from the sales once more.
- **Repeating:** weekly, monthly or quarterly rounds, each with its own standings, made some days ahead and published by staff or by themselves.
- **Portal → Competitions** (PRT-15) and a card on the dashboard: place and points, the leaderboard, prizes, how points are counted, rules, what changed, joining and leaving. Others appear with a nickname or as “Partner 12”, without their points, unless staff allow names or points.
- **Messages** when a competition opens, changes or is cancelled, when a partner wins or is disqualified, and to staff when prizes wait: email, notification and push; the wording is under Admin → Emails.
- “Net revenue” on the dashboards is now “Net sales”, like everywhere else.
- Migration `0043_competitions`. No new dependencies.

**How it was checked**

- `packages/shared` (18 tests): points, ties, shared prizes, rounds, nicknames. `packages/ingest/tests/competitions.test.ts` (11 tests against the database): partial refunds, time zones, joining, penalties, approval pressed twice at once, a second prize for the same partner refused by the database, the ranking worked out again after a later refund, rounds made once. **The preview equals the real result.**
- `apps/web/tests/api/competitions.test.ts` (11 tests, and one with the real worker): every setting saved and read back, wrong input refused in plain words, no name, code, email or points of others in what a partner receives, the second person, staff with a limited scope.
- `tests/e2e/competitions.spec.ts`: staff change each setting on its screen and the new value is seen on the partner’s page or where staff use it; a whole competition from draft to paid prizes; invitation, joining, leaving and cancelling; English and Spanish, 800 px and phone width. The screenshots were looked at.
- In the running system the real worker moved a round that was over to review, opened the next one and sent the emails.
- Found and repaired on the way: the form was cut off on a phone; a partner’s own row on the leaderboard did not show the prize of their place; “1 points”; sales in review of partners without an entry yet were not mentioned before the approval.
- **An older fault, found by the whole suite:** staff who pressed “Back to the back office” while the partner’s dashboard was still loading were signed out (5 of 10 tries). A late request of the ended session cleared the new session’s cookie. Looking a session up no longer clears cookies (`apps/web/src/lib/session-cookies.ts`); signing out still does, and the daily renewal still works. 10 of 10 tries pass since, and `tests/api/auth.test.ts` has a test for each of the three.
- The whole suite was run: 1,191 unit tests, 717 API and database tests and 59 browser tests, all passing, and the competition test with the real worker running. In the first run one browser test failed (the sign-out above); after the repair all web tests were run again. Typecheck and Biome have no errors (warnings only).

**Still open**

- Your own first competition (1.34), and the speed with thousands of partners in one competition (4.86). Rules for prize competitions per country are still with the lawyer (2.10). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-17: P4 step 4.3, loyalty levels

**What changed**

- **Admin → Loyalty** (GAM-1): loyalty plans that staff make and change themselves. Levels: any number, with name, icon, colour, text and order. For each level what it takes to enter and to stay (any KPI from the dictionary except commission, all or any of the conditions) and what it gives: extra RevShare points, an extra amount per CPA, an extra percentage, a bonus (the first time, every time, or each period), or a commission plan of its own. For the plan: months or quarters, over how many of them results count, grace before moving down, one level or straight to the right one, what happens at the start, the hold on bonuses, who takes part, and whether partners are told.
- Every name and text has a field per portal language. They change at once; conditions and rewards count from a date staff choose (the next period unless they pick another) and never from the past. When approval of plan changes is on, the start and every change of the rules wait for a second person.
- **Preview:** what is in the form, saved or not, worked out on up to 12 past months: who would have been where, and what it would have cost. Nothing is written.
- **Deciding:** the worker places partners when a plan starts and decides after each period. It writes only the difference, checks the last period again every day for late sales and reviews, and never touches a bonus staff refused. Staff can give a partner a level and hold it, for good or until a date, with a reason.
- **Rewards are ordinary commissions** (`LOYALTY` on a sale, `LOYALTY_BONUS` for a level): they go through the hold, approval, payment, ledger, refunds and recalculation like the rest, have their own column in reports and statements, and masters earn on them.
- **Portal → My level** (PRT-15) and a card on the dashboard: the level, progress to the next, what it takes to stay, what would happen if the period ended now, every level’s rewards, what they have earned, changes of the rules that are coming, and the history. The menu entry shows only for partners in a plan.
- **Messages** when a level is reached, lost or at risk: email, notification and push, each can be turned off; the wording is under Admin → Emails.
- A KPI that a loyalty plan uses cannot be archived.
- Bronze, Silver and Gold are only the example in a new draft. Nothing runs until staff start it.
- Migration `0042_loyalty_levels`. No new dependencies.

**How it was checked**

- `packages/ingest/tests/loyalty.test.ts` (14 tests against the database): moving up and down, grace, bonuses once, hold → payment → ledger, master’s share, quarters, corrections by the difference, levels held by staff, rules from a date, a removed level, a level’s commission plan, two plans, recalculation. **The preview’s cost equals what is then written,** with twin partners.
- `apps/web/tests/api/loyalty.test.ts` (10 tests, and one with the real worker): every setting saved and read back, wrong input refused in plain words, the second person, data scope, the partner’s page, the totals in reports equal to the commissions.
- `tests/e2e/loyalty.spec.ts`: staff change each setting on its screen and the new value is seen on the partner’s page or where staff use it, in English and Spanish, at 800 px and phone width.
- In the running system the real worker decided November for a test partner, wrote the $100 bonus and sent the email, which was read.
- Found and repaired on the way: cancelling a planned end did not work; when nothing ran between a plan’s start and the end of its first period, partners got their level a day late; the form was cut off on a phone (now repaired for every form); three labels had no Spanish text (a new test looks at such labels); long level names were broken in the middle.
- The whole suite was run once: 1,151 unit tests, 693 API and database tests, 57 browser tests and 4 with the real worker running. Two unit tests failed because they did not know the new message choice and the level’s own text; they were repaired and pass when run again. Typecheck and Biome have no errors (warnings only).

**Still open**

- Your own levels (1.33), extra rates on CPC, formula and IB plans (4.84), and one name for net sales (4.85). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-17: Plan changed, everything in the next steps is editable

Asked for by Funded Beyond. Steps 4.3 to 4.15 now each list what staff can change on an admin screen, with one rule for all: names and texts change at once, conditions and amounts from a chosen date, and what was already earned or paid never changes. Plan only, no code (`spec/REFFERQ-TO-100.md` §9).

---

## 2026-12-17: P4 step 4.2, live numbers and clear earnings

**What changed**

- **Dashboards change by themselves** (BEY-2): partner, IB and staff. The web app looks every two seconds, only while somebody has a dashboard open, for new clicks, sign-ups, sales, commissions and payments, brings the report totals up to date, and tells the dashboards that show those partners. The message carries no numbers: the page asks its normal API again, so permissions, data scope and hidden columns are decided where they always were. A green dot says “Live”; without the connection the page refreshes every minute and says so.
- **Portal → Earnings** (BEY-1): “if a trader buys this, you earn this much” for every challenge, first and later purchase, and a calculator for any price, country and campaign. It runs the commission engine itself without writing anything, so plan, product rules, conditions, boosts, tier and the master’s share are all in it. When something pays nothing, it says why in plain words. The dashboard shows a few.
- **Earnings by month** (BEY-3): earned, taken back by refunds, adjusted, paid and owed at the month’s end, and what became of each month’s commission (on hold, released, paid, still unpaid). CSV and PDF. The total always equals the statement plus what is not on it yet; if it ever did not, it would be logged.
- **Program settings** (SET-1): first or last click, how long a click counts, promo code against click, repeat clicks, the name of the link parameter (old names keep working), and the time zone of report days. After a change of zone the totals are built again. **Lists** (SET-7): traffic sources in the sign-up form, reasons offered when staff refuse something, and partner tags.
- **World map** on the staff dashboard (ADM-9) by sign-ups, first purchases or net revenue, with the same numbers as a table. Outlines from Natural Earth (public domain), stored in the project.
- **Repaired: letters missing in PDFs,** invoices and reports included, since step 2.7. The library that cuts the font down put letters in the wrong place. The text inside the file was right, so the tests had not noticed; now a test compares the drawn letters. No invoice has been issued to anybody yet, and they are drawn anew at each download.
- Also repaired: when a refund took back a paid commission, the ledger entry had the time of the server instead of the time of the run; the Spanish check did not see texts the server writes.
- Migration `0041_live_numbers_and_settings`. No new dependencies.

**How it was checked**

- `apps/web/tests/api/earnings.test.ts` (13 tests): for CPA with product rules, RevShare, RevShare on all purchases less fees and in euros, hybrid with a boost and a master, tiers, a campaign’s own plan, countries, CPL with a cap, CPC, formula and high-water mark, the amount shown equals the commission then written. Earnings by month equal the statement and the balance after every step of a sale, a payment, a refund, a bonus and a payment that came back.
- `live.test.ts` (5 tests): the partner and their manager are told within seconds, other partners and staff who may not see the partner are not. `program-settings.test.ts` (7 tests), plus tests of the tracker with another parameter and time zone, the map and the PDF font.
- Browser test `tests/e2e/live-earnings.spec.ts` at 800 px and phone width, in English and Spanish.
- In the running system a sale was on the partner’s open dashboard after 2 to 4 seconds. The pages were looked at; a cramped calculator, two tables cut off on a phone, and a wrong note for fixed-amount plans were repaired. The PDF was drawn with Chrome’s PDF engine and looked at.
- The whole suite was run once: 1,109 unit tests, 668 API and database tests, 56 browser tests and 3 with the real worker running. Three failed because of the tests themselves (a missing date, a second “Save changes” button on the page, a heading matched too early); they were repaired and pass when run again. After that only the month names and spacing of the earnings table were changed. Typecheck and Biome have no errors (warnings only).

**Still open**

- The attribution rules and time zone to launch with (1.32), the proxy’s settings for live dashboards (3.57), a list of verticals (4.82) and downloads in other languages (4.83). The full list is in `OPEN-ITEMS.md`.

---

## 2026-12-17: P4 step 4.1, proof and monitoring

**What changed**

- **Every movement has two sides** (BEY-4). What a partner earns, is adjusted by or is paid is booked against an account: commissions, adjustments, payout fees we pay, owed to partners, sent to partners, payout fees. The database writes the second side itself, whoever writes the entry, and refuses one that does not add up to zero. Existing entries got theirs in migration `0040_proof_and_monitoring`. A fingerprint on each entry shows whether anything in it was changed later.
- **The check**, every night at 01:00 UTC (`INTEGRITY_CHECK_HOUR_UTC`) and with “Check now”: two sides, balances, commissions, payments with their parts and invoices, and the daily report totals. It shows each difference with the partner, the record, what it should be and what it is. It corrects only report totals.
- **Admin → System health** (BEY-22, permission “See System health”: super admins and finance): web app, tracker, Events API, worker, database, the queues, every data source and 27 background jobs, with when each last did its work; what went wrong lately; what the accounts of the books add up to.
- **Alerts** by email, bell, push, Slack and Discord when a part stops, falls behind or fails again and again; a reminder after a day, and a message when it works again. The web app and the worker both watch, so either notices when the other is gone. What another part caused is not reported separately. When the database is away, the web app writes to the last known people directly.
- **Worker:** each job stands alone. Before, one that failed stopped all jobs after it in that round. Payouts and identity checks no longer hide their own failure.
- **Logs** (`LOG_LEVEL`) are JSON lines without emails, addresses, keys or tokens; about 60 `console` calls were replaced, one of which printed recipients. **Traces and metrics** (OpenTelemetry) are sent only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
- **Partners’ own domains** are looked up every half hour until they work and once a day after that; the partner is emailed when one becomes active or has not worked for a day. Texts in English and Spanish.
- New packages `@fb/telemetry` and `@fb/ops`; new code gets its brand from `lib/current-brand.ts`.

**How it was checked**

- The whole suite passes: 1,083 unit tests, 636 API and database tests, 53 browser tests and 3 with the real worker running; typecheck and Biome have no errors (warnings only). New: 28 tests of the check, the health states, the alerts and the domains; one for jobs that fail alone; 3 over HTTP and 1 in the browser.
- In the running system: the tracker was killed (reported after 4 minutes), a ledger row was changed by hand (found by the nightly check, reported 2 minutes later), the worker was killed (reported by the web app), and the database was stopped (8 staff emailed without it, and again when it was back). Each got its “Solved” message.
- Traces and metrics of the built programs reached a local collector, with no email or address in them.
- The System health page was looked at 800 px and phone width, with and without problems.

**Still open**

- Where traces and metrics go (1.31); an outside uptime check, fixed server names and who hears about problems before launch (3.54–3.56); real provider fees (4.81); limits 5.90–5.94; notes 6.13–6.15.

---

## 2026-12-17: Phase 4 planned

**What changed**

- No code. Phase 4 is split into 15 steps in four groups (`../../spec/REFFERQ-TO-100.md` §9; checklist in `PROJECT.md` §4), each with what “done” means.
- Every requirement of phases 1 to 3 without a step of its own was looked up in the code. Some parts of phase 1 were never built (ledger check, monitoring, live dashboards, earnings preview, earnings by month, a screen for the attribution rules). They are now steps 4.1 and 4.2, before anything new.
- COMM-5 (Telegram and other channels) was already done in step 3.10.

**Still open**

- Questions for Funded Beyond (1.23–1.30) and the lawyer (2.8–2.10), and the missing parts (4.79–4.80), are in `OPEN-ITEMS.md`.

---

## 2026-12-17: P3 step 3.11, security and languages

**What changed**

- **Where staff can work from** (ROL-6), Admin → Staff & roles: an optional list of addresses and ranges. When it is on, staff elsewhere cannot sign in, are sent to the sign-in page if they already are, and their API keys stop, unless a key has its own list. Partners are not affected. The page shows your own address, refuses a list that would lock you out or is too wide, and cannot be switched on before the server knows its proxies. Refused sign-ins and changes are in the audit log. A list that cannot be read refuses staff; `STAFF_IP_ALLOWLIST=off` on the server is the way back in.
- **Languages** (SET-6), Admin → Program settings → Portal languages: the partner portal, sign-in and sign-up, the built-in emails, the notices (bell, push, Telegram) and the Telegram bot with its command list are also in **Spanish**. It is off until staff switch it on. New visitors get it when their browser asks for it; anybody can choose on the sign-in pages, and partners in Settings. Dates, countries and currencies follow the language.
- New package `@fb/i18n`: the English sentence is the key, other languages are files, a missing text shows in English. `pnpm --filter @fb/i18n extract` lists what is missing, and a test fails if a language is not complete. About 1,980 texts.
- Not translated: the back office, agreements, the API reference, exported files, PDF invoices and whatever staff write themselves.
- An address that does not exist now shows our own page in the visitor’s language.
- Migration `0039_staff_access_and_languages`. New dependency `intl-messageformat` (BSD-3-Clause).

**How it was checked**

- `apps/web/tests/api/staff-access.test.ts` (7 tests): who may change the list, wrong and too wide addresses, locking yourself out, sign-in and open sessions from elsewhere, API keys, partners, the way back in. `tests/api/languages.test.ts` (9 tests): switching on and off, sign-up, emails, notices, the bot, what happens when a language is switched off.
- Unit tests in `packages/i18n` (every text of the portal has its translation, with the same placeholders) and `packages/mail`.
- Browser test `tests/e2e/languages.spec.ts`: a visitor and a partner go through every page, tab and list in Spanish at 800 px, and every page at phone width too, and it looks for English left over and for buttons that stick out; a Spanish applicant’s answers; the address list and the page that refuses.
- Live: the built system ran with each translated text marked, and every page, list and dialog was opened as the demo partner to find texts that were not marked. Screenshots were read through.
- **A security gap closed** (older than this step, found while re-reading the gate in `proxy.ts`): addresses ending in `.png`, `.js` and the like skipped the gate, also under `/api/admin`, so identity headers made up by the sender reached the routes. Nothing could be read or changed with it, because each such route then needs a real record ID. The gate now covers everything under `/api`, `/admin` and `/affiliate`; a test in `auth.test.ts` keeps it so.
- Fixed while testing: the unsubscribe page gave a server error; a Spanish applicant’s “Sí” to a yes/no question was sent as “Sí” instead of “Yes”; on a phone a button ran out of its card, and buttons hid the partner’s link on the home page and in the link builder (in English too); spaces lost before “(optional)”; about 60 texts still in English.
- Whole suite: 1,062 unit tests, 604 API and database tests and 52 browser tests pass, and so do the three that need the built worker. After the last two layout fixes (the partner’s home page and the link builder) the language and link browser tests were run again, not the whole suite. The Docker images were not built.

**Still open**

- Which languages partners need and a native reader for the Spanish (1.21), whether staff are limited to addresses (1.22), and agreements in other languages (2.7). The full list is in `OPEN-ITEMS.md` (1.21–1.22, 2.7, 3.52–3.53, 4.76–4.78, 5.85–5.89, 6.12; 4.5, 4.29 and 4.74 closed).

---

## 2026-12-13: P3 step 3.10, partner communications

**What changed**

- **Partner news** (COMM-2), Admin → Partner news. A segment is made of status, group, tag, country, manager and up to five conditions on results (clicks, sign-ups, sales, net sales, commission; in the last days or in total). The page counts who is in it at once. The text is written per language, with the partner’s name and code filled in and one button; partners without their language get English. Preview, a test to oneself, then send now or at a time; a scheduled one can go back to a draft, a running one can be stopped.
- The worker sends it: who gets it is worked out when sending starts, each partner is queued once even if the worker stops half-way, and news leaves after all other emails at a set pace. Staff who see only their own partners reach only those. If the sender has lost the permission by then, nothing is sent.
- Partners see news by email, under the bell and on a new **News** page. “Program news and offers” turns the emails off; every email has a one-click unsubscribe that needs no sign-in and can be undone.
- **Telegram bot** (BEY-16): staff save the token in Integrations; partners connect it from their settings with a link that works once, for 10 minutes. It sends the notifications they choose (many at once become one message) and answers /balance, /today, /sales, /help and /stop. It stops when they block it, disconnect, are suspended or are signed out everywhere. Staff signed in as a partner cannot connect it.
- **Slack and Discord**: channels with their own choice of staff alerts, a test button and pausing. Failed alerts are tried again; a dead address tells staff under the bell.
- New permissions `broadcasts.view` and `broadcasts.send`. Migration `0038_partner_communications`. No new dependencies.

**How it was checked**

- `apps/web/tests/api/partner-comms.test.ts` (19 tests): segments, languages, stopping, scheduling, roles and data scope, unsubscribing; the bot’s setup, one-time links, forged calls, answers, groups, suspended partners, outages, blocking; channels’ addresses, delivery once, retries, dead addresses, pausing.
- `packages/mail/tests/broadcasts.test.ts` and unit tests for the segment, text, address and message rules in `packages/shared`.
- Browser test `tests/e2e/partner-comms.spec.ts` at 800 px and phone width: staff write and send news, the partner reads it and unsubscribes from the real email; a partner connects the bot; staff add, test and pause a channel.
- Live: the built web app, worker, simulator and the development mail server were run together; the worker sent the news, the Telegram messages and the Discord alert by itself.
- Fixed while testing: with the Telegram column, notification labels overlapped the switches on a phone; a button in partner settings ran into the next card at 800 px; a long email address ran out of its card.
- Whole suite: 1,041 unit tests, 587 API and database tests and 48 browser tests pass. The three tests that need the built worker (`WITH_WORKER=1`: news with Telegram and alerts, payouts, identity checks) pass too, run on their own.

**Still open**

- The bot’s token (1.19), the alert channels (1.20) and the rules for marketing emails (2.6) wait for Funded Beyond and the lawyer. The full list is in `OPEN-ITEMS.md` (1.19–1.20, 2.6, 3.49–3.51, 4.71–4.75, 5.80–5.84, 6.10–6.11; 4.28 closed).

---

## 2026-12-12: P3 step 3.9, public API and developer kit

**What changed**

- **The public API** (API-1) under `/api/v1`: 28 calls. Staff: partners (and their status), traders, commissions, events, payments, promo codes, reports with their lists. Partners: balance, payments, statement, commissions, traders, reports, links, campaigns, promo codes, creatives. Every request and every answer is checked against one definition, from which the OpenAPI document is made (`/api/v1/openapi.json`). It answers through the same handlers as the screens, so the same permissions, data scope, hidden columns and agreement rules apply.
- **Keys** (Admin → API, portal → API): stored as a hash, shown once; chosen scopes, optional address list, end date (a year at first), calls per minute. A key acts as its owner: suspended, signed out everywhere, demoted or without two-step sign-in, and it stops. Partners make their own (account owner only); staff who see every partner can revoke anyone’s. Staff signed in as a partner cannot touch them. Changes made with a key are in the audit log with the key’s ID.
- **Usage**: calls per day, busiest routes, latest calls and why they were refused; kept for 90 days.
- **Not possible with a key:** anything that moves money, payout accounts, commissions, plans.
- **TypeScript client** (`packages/sdk`, BEY-17): one typed function per call, made from the OpenAPI document; repeats reads after short outages, never changes; goes through pages. **MCP server** (`packages/mcp`): AI assistants get exactly the read calls the key allows.
- **Website analytics** (API-5): Google Analytics 4, Plausible or Matomo behind one adapter each, off at first. Our server sends the page view; no outside script, no cookie. Never counted: the back office, pages with one-time codes, staff signed in as a partner, browsers that ask not to be tracked. Only `utm_` values stay in an address; IDs are removed.
- Keys from Refferq’s old screen are turned off by migration `0037_public_api` (there were none). Its API Analytics page became the Usage tab.
- New dependencies: `@modelcontextprotocol/sdk` (MIT, bundled into the MCP server), `hono` and `@hono/zod-openapi` in the web app (already used by the API service).

**How it was checked**

- Unit tests: the contract (every call has a scope of its side, changes need a write scope, nothing about money can be changed, the client’s types are current), the client, the MCP server, the analytics adapters.
- `apps/web/tests/api/public-api.test.ts` (23 tests): every call against its definition; wrong, paused, revoked, expired keys; missing scopes; address list; limits; forged headers; suspended and demoted owners; other partners’ data; the usage and audit logs. `developer-kit.test.ts`: the client and the built MCP server with real keys. `analytics-tag.test.ts`: what each service gets, and what is never sent.
- The client was also built and used from a separate project outside the repository.
- Browser test `tests/e2e/public-api.spec.ts` at 800 px and phone width: staff and a partner each make a key, call the API, see the calls and the reference; a team member has no API page; analytics switched on and off.
- With the real system running (web, tracker, API, simulator), the built MCP server was started the way an assistant starts it and answered from a real key; revoking the key stopped it at once. The worker was restarted on the new build.
- Fixed while testing: sales in report lists had no scope that opened them (`sales:read` added); saved analytics settings did not reach the pages at once; a HEAD request without a key got a server error instead of 401; a squashed column and a cut-off example on the new screens.
- Full run: typecheck and Biome clean; 977 unit tests, 560 API and database tests and 45 browser tests pass, plus the 2 tests that need the live worker. Two tests failed in the full run and pass now: the list of staff settings routes did not know the new analytics route, and the new HEAD check ran against the build from before its fix. After that fix the unit tests, the new API tests and the new browser test were run again, not the whole suite.

**Still open**

- Publishing the client and the MCP server (1.17) and the choice of an analytics service (1.18) wait for Funded Beyond. The full list is in `OPEN-ITEMS.md` (1.17–1.18, 2.5, 3.46–3.48, 4.65–4.70, 5.74–5.79, 6.8–6.9; 4.23 closed).

---
## 2026-12-12: P3 step 3.8, more data sources

**What changed**

- **Stripe** (EVT-8), for when the trading platform cannot call our API: signed webhooks at `/webhooks/stripe/<connector>` (5-minute tolerance, several signatures while a secret is rolled). A paid Checkout session is a purchase (or, as a setting, every successful PaymentIntent); bank payments count when they arrive; free checkouts and subscriptions do not. Refunds count once they succeed, disputes when the money is taken. The checkout says who bought in its metadata (`trader_id`, `click_id`, `referral_code`, `promo_code`, `product_id`, `type=reset`). Names and addresses are not kept with the event.
- **Whose trader IDs**: a payment provider has no traders of its own, so staff choose the platform, and the connector cannot be switched on before that.
- **Payments that need a look**: one without a trader ID, test payments on a live connector (refused, so Stripe sends them again), a dispute won and a refund that failed show in the staff bell (new notice kind “Data sources”); setup problems also show on the connector until the next good payment.
- **TradeLocker** (MTR-8), the second trading platform: sign-ups with the click from the user’s comment, and closed trades for IB records, by sync. Staff choose live accounts, demo accounts or both. It sells no challenges, so purchases come from Stripe or the Events API.
- **Imports** say whose trader IDs the file has (“Trader IDs are from”); an unknown platform is refused.
- **Fixed:** the refund or chargeback of a challenge **reset** was never matched to it, so its commission was not reversed. A refund also no longer has to name the trader: it takes the purchase’s.
- Simulators for both under `/stripe` and `/tradelocker` (port 4010). No migration, no new dependency.

**How it was checked**

- Unit tests for both adapters (signatures, currencies without cents, what counts as a sale, refund and dispute states, live against test mode; TradeLocker paging, weekly windows and errors).
- `apps/connector/tests/data-sources.test.ts`: both simulators with the real API code and database (7 tests): sync twice, one trader from two sources, repeated webhooks, refunds of a purchase and a reset with their commissions, disputes, a refund before its purchase, notices, wrong mode, wrong secret.
- API tests for switching connectors on, their settings and the import’s platform.
- Browser test `tests/e2e/data-sources.spec.ts` at 800 px: staff add both connectors; a trader follows a partner’s link, registers at TradeLocker and pays through Stripe; the partner sees $44.85, then $0.00 after the refund; staff see the events, the payment without a trader ID and the notice, and import a TradeLocker trader. Nothing scrolls sideways.
- With the real worker running: a TradeLocker connector switched on and synced with “Sync now” from the screen; its user and closed trade arrived.
- Fixed while testing: the list of webhook events was squeezed into a narrow column, and a long payment ID ran over the field next to it.
- Full run: typecheck and Biome clean (one formatting slip fixed after it), 944 unit tests, 526 API and database tests, 42 browser tests, all passed; the 2 tests that need the live worker were run with it.

**Still open**

- Funded Beyond confirmed TradeLocker as the second platform on 2026-12-12 (1.15 closed). Neither provider was tried for real (3.42, 3.43). The full list is in `OPEN-ITEMS.md` (1.16, 3.42–3.45, 4.61–4.64, 5.70–5.73; 4.18 closed).

---
## 2026-12-12: P3 step 3.7, smart links and impressions

**What changed**

- **Smart links** (TRK-11): one link with rules, read from the top. A rule can ask for countries, devices (desktop, phone, tablet) and browser languages; the first one that fits decides, and a rule with nothing chosen fits everyone and has to be last. A rule sends visitors to one page or splits them between up to ten by share (the same visitor keeps the same page, without a cookie). When no rule fits, or the pages of a rule are hidden or not allowed, the visitor goes where the link would go anyway. Pages come from the landing-page catalogue, the website, or an address on an allowed site.
- Staff make smart links for every partner in **Links & domains → Smart links**; partners see those, and make their own, in **Links → Smart links**. Either can be chosen in the link builder and kept in a short link (`?sl=<code>`). Each page shows its clicks, sign-ups (with the share of unique clicks) and buyers; the analytics window also takes a smart link, and breaks any link down by language.
- A smart link that was used is turned off instead of removed, and a page swapped for another starts its own count, so results are never mixed. A team member limited to some campaigns can use smart links but not change them or see their results.
- **Banner views** (TRK-12): the embed code now carries a one-pixel image from the tracker (`/i/<code>`). It sets no cookie and keeps no person, only daily counts per partner, creative, campaign, s1 and country. Bots, prefetches and floods from one address are not counted. Partners and staff see views and the **click-through rate** per creative (clicks on the embedded banner over its views); both are also report measures, with the rows behind them, and can be used in KPI formulas.
- **Favourites and “New”** (MKT-5): a star on each creative, kept per person; a “New” badge for 14 days from when partners could first see it; filters for both. Staff see how many people marked each one.
- **Staff view of one partner’s links** (OPEN-ITEMS 4.21): the partner’s Links tab has analytics for all links, a campaign or a short link, and their smart links, to look at only.
- A creative with views is hidden instead of deleted, like one with clicks.
- Migration `0036_smart_links_and_impressions`; new tracker setting `TRACKER_VIEW_LIMIT_PER_MINUTE` (default 300).

**How it was checked**

- Unit tests for the routing rules (order, unknown country or language, share, keeping the same page) and the embed code; tracker tests for smart links and views (8 new); stats tests that the daily totals match the source rows and the KPI engine, also for views written later.
- API tests: 12 in `apps/web/tests/api/smart-links.test.ts` (who may make and change them, every refused rule, results per page and per partner, limited team members, staff looking at one partner, views and click-through rate, the report and its rows, favourites, “New”).
- Browser test `tests/e2e/smart-links.spec.ts` at 800 px with the real tracker: staff make a smart link and upload a banner; a partner copies the link, makes their own and a short link; a phone and a computer follow the same link to different pages; the banner is placed on a page from its copied code, seen four times and clicked once; both sides see 4 views and 25%; turned off, the link goes to its usual page. Nothing scrolls sideways.
- With the real tracker and worker running, views sent to the pixel reached the daily totals on the worker’s next refresh (every 5 minutes).
- Fixed while testing: the landing-page list did not show that a page had just been put in a smart link until reload; page names were squeezed to a few letters at 800 px, so the share moved under the name and the conversion beside the sign-ups.
- All suites pass: typecheck; lint; unit and package tests 240 shared, 104 engine, 5 payouts, 8 identity, 19 platforms, 102 ingest, 21 stats, 28 mail, 25 connector, 40 tracker, 19 api, 504 web; API 330 web (32 files); browser 41 at 800 px (one needs the tracker started with `TRACKER_SETTINGS_CACHE_SECONDS=0`, as in CI, and was run again that way).

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.39–3.41, 4.57–4.60, 5.65–5.69; 4.19 and 4.21 closed).

---
## 2026-12-12: P3 step 3.6, onboarding depth

**What changed**

- **Sign-up fields** (ONB-1): Compliance → Application form → **Sign-up fields**: phone, website, address, social profiles, traffic sources and expected sales, each not asked, optional or required, for everyone or only individuals or companies, with staff’s own label and hint. The answers are kept on the partner and shown on their Compliance tab (**Application**).
- **Questions by country and type** (ONB-6): a question can be asked only of applicants from chosen countries, or only of individuals or companies. A required question nobody was shown is not asked for.
- **The country someone applies from** (ONB-6): with `SIGNUP_COUNTRY_HEADER` set, the form starts with that country, a country that refuses sign-ups is refused by address too, and when it differs from the country given the application is not approved automatically and staff see a warning.
- **Identity checks** (ONB-5): new package `@fb/identity` with Sumsub behind one interface. Compliance → **Identity checks**: add an account (Simulator, Sandbox or Live, keys, levels), test it, switch it on; keys are encrypted and never shown again; live needs `IDENTITY_ALLOW_LIVE=true`. Compliance profiles get an **Identity check** item. The partner presses **Verify my identity** on their Compliance page and shows their ID on the provider’s own page. The result comes by signed webhook (`/api/webhook/identity/sumsub`) and is read back from the provider, never taken from the webhook; the worker asks about checks whose webhook was lost. Verified, asked again with the reason, or refused: the partner gets an email and a notification. An approval sets the **verified name** used by the payee lock. Staff are told about a refusal, and when the ID is from another country; they see every check and can **Ask the provider again**.
- **Virus scanning**: documents and creatives are scanned by ClamAV before they are stored (`UPLOAD_SCAN=clamav`). An infected file is refused; while the scanner cannot be reached every upload is refused. A document records what scanned it and when.
- **S3 storage**: documents (still encrypted first) and creatives go to the local disk or any S3-compatible bucket (`FILE_STORAGE`), with our own small signed client (no new dependency), so several web servers can run.
- The connector simulator also stands in for Sumsub (`/identity`), an S3 bucket (`/s3`) and ClamAV (port 3311). No real provider was called.
- A person and a company are checked separately: a partner verified as a person who becomes a company is asked for a company check (and can go back without a new one).
- **The built worker could not send email** (found while running it for this step; older than it): `nodemailer` and `resend` were not in its own dependencies, so every email it tried, such as retries, reminders and scheduled reports, stayed queued. The web app sends most emails itself, which hid it. Fixed, and the worker, API and tracker builds now stop when a package they import is missing.
- **The production images did not build**: the Dockerfiles did not copy `packages/payouts` (since step 3.5) and `packages/identity`. Fixed for the web app, API and worker; all three were built.
- Migrations `0034_onboarding_depth` and `0035_identity_check_partner_type`. New settings are described in `.env.example`; docker-compose has a `clamav` service (profile `scan`).

**How it was checked**

- Unit tests: the S3 signature against AWS’s published example; sign-up fields and questions; the identity item; three-letter country codes; 8 for the Sumsub adapter (signed requests, how each review reads, webhook signatures); 5 for the new simulators.
- API tests: 11 in `apps/web/tests/api/onboarding.test.ts` (fields and questions by type and country; a closed country refused by address, automatic approval held when countries differ; the provider account, its write-only keys and who may change it; verified by webhook with the verified name set; asked again, then approved with an ID from another country and staff told; a forged webhook refused; a person who becomes a company asked again; a lost webhook settled by the worker’s pass; an account with checks kept; infected files refused, clean ones marked, uploads refused while the scanner is down; S3 store, read and delete).
- Browser test `tests/e2e/onboarding.spec.ts` at 800 px: staff choose the fields, add and switch on Sumsub, and ask for the check in a profile; someone applies from Italy giving Malta; staff see it; the partner verifies on the provider’s page and comes back verified; staff see the check and the name. Nothing scrolls sideways.
- With the real worker running, a check whose webhook was lost was settled on its next pass, the verified name set and the email sent (kept as `tests/api/identity-worker.test.ts`, run with `WITH_WORKER=1`). With the web app on `FILE_STORAGE=s3` against the simulator, creatives and documents went to the bucket and the compliance browser test passed.
- Fixed while testing: a person’s approval counted for their company; saving only some sign-up fields was refused; a refused check from another country told staff only one of the two things; the worker hid why a provider could not be asked; staff were offered “Upload for them” on an identity check; a partner who came back verified was told to wait; nothing on the check itself said the ID was from another country; the sign-up error was out of sight above the longer form.
- All suites pass: typecheck; lint; unit and package tests 221 shared, 104 engine, 5 payouts, 8 identity, 19 platforms, 102 ingest, 18 stats, 28 mail, 25 connector, 32 tracker, 19 api, 493 web; API 318 web (31 files); browser 40 at 800 px.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (1.13–1.14, 3.33–3.38, 4.53–4.56, 5.61–5.64, 6.6–6.7; 4.6 and 4.51 closed).

---
## 2026-12-11: P3 step 3.5, payouts straight from the system

**What changed**

- **Payout providers** (FIN-8): new package `@fb/payouts` with one interface (test, send, check) and three providers: **PayPal Payouts** (batch per transfer, the transfer id as `sender_batch_id` and `PayPal-Request-Id`), **Wise** (quote, recipient, transfer with a `customerTransactionId`, funded from the balance; methods Wise and SEPA in EUR) and **NOWPayments** crypto payouts (verified with the 2FA code when its secret is given). Each was built from the provider’s public documentation and tried only against a local **payout simulator** (`/payouts` on the connector simulator, port 4010), like Match-Trader. Real provider APIs were not called.
- **Provider accounts**: Payouts → Settings → **Payout providers**: add an account (provider, name, Simulator, Sandbox or Live, address, credentials), test it, switch it on, edit or remove it. Credentials are encrypted and never shown again (“Saved: leave empty to keep it”); a new or changed account starts off. Live accounts cannot be switched on unless the server has `PAYOUTS_ALLOW_LIVE=true`. Audited, with credential names only. Each payout method gets a **Paid through** choice: a provider account that pays it, or CSV export and mark paid.
- **Sending**: To send tab: “Send with PayPal” per payment (with its environment) and **Send through providers** for every payment shown; a sent part shows “Sent through PayPal, waiting for it”, with **Check now**, and cannot be marked paid by hand meanwhile. One transfer row per attempt (`payout_transfers`; its id is the idempotency key; at most one queued, sent or paid per part). The worker sends queued transfers and asks about sent ones every `PAYOUT_CHECK_SECONDS` (default 300); a paid transfer marks the part paid with the provider reference and, when every part is paid, the payment, with the usual partner email and webhook. Refused or failed transfers leave the part to send again and notify staff (new staff category “Payouts”); a NOWPayments answer that was lost waits for staff instead of being sent twice.
- **Payee lock** (FIN-9): partners have a **verified name**, set by staff when approving an ID or company document (“Name on the document”) or on the partner’s Compliance tab (**Verified name**, with each payout account’s match). A new payout account whose holder is not that name is refused; payments to an existing one are held at approval (“payee lock: …”) and not sent. Partners see their verified name, the holder name prefilled, and a flag on accounts in another name. Names are compared by words, ignoring case, accents, punctuation and company legal forms, a middle name may be left out.
- Migration `0033_payout_providers` (provider accounts, transfers, the verified name, each account’s match, the method’s provider).

**How it was checked**

- Unit tests: 6 for name matching (`packages/shared/src/payee.test.ts`), 5 for the providers (`packages/payouts`), 10 for the payout simulator (`apps/connector/src/simulator/payouts.test.ts`).
- API tests: 7 in `apps/web/tests/api/payouts.test.ts` (provider accounts: who may change them, write-only credentials, the test, live refused; a PayPal part sent, checked and paid with the partner told; a refused send and a bounced payment, each left to send again; a lost NOWPayments answer waiting for staff, by hand refused while it is with the provider; Wise paid, an unsupported method skipped; the worker job sending and checking when due; the payee lock refusing an account in another name and holding a payment to one).
- Browser test `tests/e2e/payouts-providers.spec.ts` at 800 px: staff add PayPal on the simulator, test it, switch it on and choose it for PayPal; send a payment from To send, see it waiting, check it and see it paid; approve an ID document with the name on it, see the Verified name card flag an account; the partner sees the flag and is refused a new account in another name. Nothing scrolls sideways.
- Walkthrough at 800 px with the screenshots (provider dialog and list, waiting and paid transfer, the approve dialog with the name, the Verified name card, the partner’s flagged account and refused new one).
- Fixed while testing: a sent transfer was saved before its provider reference (the database check refused it); a bank name with a middle name the ID lacks failed the lock (middle names may now be left out on either side); the Verified name card repeated the method (“Wise · Wise · …”).
- All suites pass: typecheck; unit 205 shared, 104 engine, 5 payouts, 19 platforms, 102 ingest, 18 stats, 28 mail, 20 connector, 32 tracker, 19 api, 476 web; API 300 web (29 files); browser 38 at 800 px. The real worker (PAYOUT_CHECK_SECONDS=20) sent a queued PayPal transfer to the simulator and settled the payment on a later tick.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (1.12, 3.30–3.32, 4.48–4.52, 5.56–5.60).

---
## 2026-12-11: P3 step 3.4, customer quality rules

**What changed**

- **Customer quality rules** (DRM-1): Sale review (was Fraud review) → **Customer quality rules**. Staff with `fraud.manage` add rules: which sales they hold (a customer’s first purchase, any purchase, a reset), conditions (countries, product types, a minimum sale, partner trust levels; none means any), a window (1 hour to 30 days), a check (refunds and chargebacks reaching a percentage of the sale, or fewer than N trades opened) and what happens when it fails (review or reject), with an optional message for partners. Each rule reads as a sentence, shows how many sales it holds, can be switched off, changed or deleted. Audited (`quality_rule.created`, `.updated`, `.deleted`).
- **Holding a sale**: after the fraud check, a sale a rule matches waits until the longest matching window ends, earning nothing and not counting toward tier KPIs; postbacks and partner emails wait too. When the window ends the worker checks what the customer did in each rule’s window: a sale that passes is released (it earns as if just processed, with any refunds since); one that fails goes to the review queue, or is rejected if the rule says so. Staff and the partner are notified.
- **Review queue**: tabs **To decide**, **Customer check running** (sales still inside a window, with when it ends; staff may decide sooner), Approved, Rejected; a filter for fraud or customer-quality holds. A quality hold shows its rules, and once checked each rule as Passed or Failed with what was found. Rejecting asks why (for staff) and what the partner is told (else a standard message, or the rule’s own). The queue warns when part of a held sale was refunded since. A quality rejection does not count against the partner’s fraud risk. The dashboard counts only sales to decide.
- **Partners told why** (OPEN-ITEMS 4.2): Traders page → **Held and rejected sales**: each sale in a customer check (the rule’s message and when the check ends), in review, or rejected in the last 180 days (what staff wrote), and per trader “1 sale being checked · 1 rejected”. A notification (new partner category “A sale of mine goes to review or is rejected, and why”) links there. Fraud scores and reasons are not shown to partners.
- Migration `0032_quality_rules` (the quality rules, with their checks; the review’s window end, rules as they were and the message for the partner).

**How it was checked**

- Unit tests: 10 in `packages/engine/src/quality-rules.test.ts` (rule input tidied and checked, events and conditions matched, refund and trading checks at their limits, rule and partner texts, the longest window, rules read back).
- API tests: 10 in `apps/web/tests/api/quality.test.ts` (who may see and change rules; rules checked; made, switched off and audited; held sales earn nothing and do not count toward tier KPIs; the waiting tab and the fraud/quality filter; the partner’s message and window end without fraud scores; when the window ends one released and paid, one to review with what was found, one rejected by its rule with the rule’s message; notifications to the partner and staff; staff rejecting with a message for the partner, the partner’s risk untouched, the partner’s list and trader counts; releasing a sale early; a deleted rule holding no new sales while held ones keep it).
- Browser test `tests/e2e/quality.spec.ts` at 800 px: staff add a rule in the dialog, see the waiting sale with its window end, the failed one with what was found and the refund note, reject it with a message for the partner and see it under Rejected; the partner sees both sales with why on the Traders page and gets the notification. Nothing scrolls sideways. The fraud browser test passes with the renamed dashboard link.
- Walkthrough at 800 px with the screenshots (rule dialog and list, waiting and failed sales, the reject dialog, the rejected sale, the partner’s Traders page).
- Fixed while testing: the rule sentence read “from AQ of challenge” (now “First purchases of challenges from AQ”); the partner message read “counts once the customer has not refunded” (now “counts if, by then, …”); the review cards mixed 12/11/2026 and 13 Dec 2026 dates; “Earns the partner $30.00 if approved” ignored a refund since; the notification now opens the held sales on the Traders page.
- All suites pass: typecheck; shared 205, engine 104, platforms 19, ingest 102, stats 18, mail 28, connector 10, tracker 32, api 19, web unit 476, web API 300, browser 38 (worker stopped during the run, OPEN-ITEMS 6.3).

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.29, 4.44–4.47, 5.52–5.55, 6.5; 4.2 closed).

---
## 2026-12-11: P3 step 3.3, network depth

**What changed**

- **Split commission** (MT-4): on a partner’s Sub-affiliates tab, staff with `affiliates.manage` give a sub’s master a share (more than 0, less than 100%) of everything the sub earns, from a day (today or later), with a note; an upcoming split can be removed, the current one ended. Each commission the sub earns from then gets two split rows: minus the share on the sub, plus the share on the master (level 1). The programme pays the same; the master gets the share instead of their level-1 override on that sub. Split rows follow the commission they come from: matured, reversed on a refund and rejected with it, never rejected alone. A split ends when the sub’s master changes. Audited (`partner.split_set`, `partner.split_ended`, `partner.split_removed`).
- **Binary tree** (BEY-12): every partner can have a left and a right leg, separate from the master tree. Staff place a partner under a referral code on a free side, or at the bottom of the smaller (or left, or right) leg; loops and taken sides are refused; a partner with nobody below can be taken out. Partners who join through a sub or invite link are placed automatically when the programme says so (Partners → Approval queue → “Binary tree for new subs”: not placed, smaller leg, left, right).
- **Binary bonus**: a plan can pay a percentage of the weaker leg’s volume (net revenue of everyone below on that leg, or their traders’ trading volume) each week or month. Both legs plus what was carried in are paired; the rest is carried forward (optional, with a cap per leg); a cap per period is optional. The connector worker settles the last 2 ended periods with the other plan periods, writing only the difference, so running again changes nothing and refunds take back. Each period’s pairing is kept (`binary_periods`).
- **IB dashboard** (IB-6): Dashboard → **IB dashboard** for partners with an IB plan, trading clients or subs (a switch goes back). Over 7, 30 or 90 days: commission, clients’ volume and trades, lots, clients’ P&L; IB, sub-IB, split and binary amounts; a chart by day with one measure at a time (commission, volume, lots, P&L); clients by their platform ID and country; sub-IBs at any depth with their clients, lots, volume, what the partner earned and their split; the network map; binary legs with the running period. Numbers hidden from partners stay hidden.
- Partners see their split on Sub-affiliates (and masters the subs who split with them). Daily totals and reports have **Splits** (the share given, negative, and received) and **Binary bonus** measures; overrides no longer include split shares. Unilevel to N levels was already in place (step 2.4).
- Migration `0031_network_depth` (affiliate splits, the binary tree and its closure table, binary periods, the SPLIT and BINARY commission kinds with their checks, the plan’s binary rules, the brand’s placement setting, `split_cents` and `binary_cents` in daily totals).

**How it was checked**

- Unit tests: 10 in `packages/engine/src/network-rules.test.ts` (split shares of either sign rounded once, split percentages, pairing on the weaker leg with carry, carry added in, caps on the period and the carry and no carry-forward, a leg below zero after refunds, rules checked and read back, the plan in words, ISO weeks, period keys and ended periods).
- API tests: 8 in `apps/web/tests/api/network.test.ts` (a split needs a master, a share between 0 and 100 and a day from today, and `affiliates.manage`; the override until the split starts, then the split instead; an upcoming split removed, the current one not; daily totals of splits and overrides; a refund reversing both sides; a split side not rejectable alone, both rejected with the source; the split on both partners’ pages and the IB dashboard; the split ended by a change of master, audited; binary placement refused for loops, taken sides, unknown codes and view-only staff; automatic placement on the smaller leg and on sign-up; a binary plan paying September and October with the cap and carry, nothing on a second run, September taken back after a refund; daily totals of the bonus; the dashboard’s legs).
- Browser test `tests/e2e/network.spec.ts` at 800 px: staff set a split, place two partners on a master’s legs, see the map, make a plan with a binary bonus in the editor and choose where new subs go; the master opens the IB dashboard from the dashboard, switches to 7 days and to lots, sees clients, sub-IBs with the split, the map and the legs, and goes back; the sub sees their split. Nothing scrolls sideways, tables included.
- Walkthrough at 800 px with the browser test’s screenshots (split and binary cards, the master’s map, the binary bonus editor, the placement setting, the IB dashboard for 30 and 7 days, the sub’s page).
- Fixed while testing: the master’s split share counted as an override in the daily totals and the dashboard; splits now count at both ends and never as overrides. Rejecting a split row said “not found”; it now says to reject the source. Sub-IBs showed no trading until the daily totals were refreshed; they read the trades like the partner’s own figures. At 800 px the binary leg cards were cramped and the placement setting’s text squeezed; dates on the new screens read “11 Dec 2026” instead of 11/12/2026 beside 12/11/2026 date fields; plurals (“1 partner”, “1 client”).
- All suites pass: typecheck; shared 205, engine 94, platforms 19, ingest 102, stats 18, mail 28, connector 10, tracker 32, api 19, web unit 471, web API 290, browser 37.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.28, 4.40–4.43, 5.47–5.51; 5.45 updated: rejecting a partner’s IB day now rejects the masters’ open rows).

---
## 2026-12-11: P3 step 3.2, IB plans on trading data

**What changed**

- **IB plans** (IB-1): Marketing → **IB plans**. A plan has dated **versions** (in force from a date, with a note and who made it); a new version replaces the old one from its date, and old versions stay for history and recalculation. Archiving a plan ends its assignments now.
- **Records** (IB-2): each version has up to 20 records, each on one KPI of a closed trade (lots, volume, trades, spread, trading fees), paid **per unit** (with a divisor, e.g. $20 per $1,000,000 of volume), as a **percentage** (volume, spread, fees) or **once per trading account**, with **master rates** for each level above the partner.
- **Conditions** (IB-3): instrument groups (named sets of symbols, a new tab), account stage (Phase 1, Phase 2, Funded), the shortest trade in seconds, and countries allowed or excluded.
- **Assignments** (IB-4): every partner, a partner group, a partner or a campaign, from a date; a new one ends the previous one for the same target; the most specific in force at the trade’s close wins.
- **Trade simulator** (IB-5): sample trades (symbol, lots, volume, spread, fee, stage, time open, country, account) against a plan’s version on a date, showing what the partner and each master earn by record and why trades are not paid.
- **Settlement** (IB-7): the connector worker settles the last 3 ended UTC days with the other plan periods; **Settle & recalculate** previews and settles from an earlier day (`POST /api/admin/ib-settlement`). One commission per partner, plan, level and day (`kind = IB`, with the per-record totals in its calculation), held and approved like every other, into the same balance, statements, invoices and payments. Daily totals and reports have an **IB commissions** measure.
- **Trading report** (IB-6): Configure → **Trading report**, the referred traders’ closed trades by symbol, trading account, trader or partner, with trades, accounts, lots, volume, the traders’ profit, fees and spread, filtered by dates, stage, symbol and partner, within the staff member’s data scope, with a CSV.
- Trades now keep the **trading fee and spread** when the platform reports them (in the account’s and the base currency); the Match-Trader field names are an assumption until the sandbox (OPEN-ITEMS 1.11). The simulator reports both.
- Partners see their IB plan in words on the dashboard (“On trading: Earn $10.00 per lot + 50% of trading fees on your traders’ closed trades”).
- Migrations `0029_ib_plans` (instrument groups, IB plans, versions, assignments, the IB commission kind, fee and spread on trades, `ib_cents` in daily totals) and `0030_ib_master_levels` (a master’s IB row names the partner instead of a source commission).

**How it was checked**

- Unit tests: 10 in `packages/engine/src/ib.test.ts` (modes against KPIs, conditions one by one, per lot with two master levels, per million of volume and percentages of spread and fees, per trade with skipped reasons, once per account across runs, money KPIs waiting for the rate, rounding once at the end, the partner’s wording).
- API tests: 15 in `apps/web/tests/api/ib-plans.test.ts` (bad records and unknown groups refused, view-only staff refused; a plan with its first version; an assignment and an overlapping one refused; a day of trades paying the partner $55.38 and two masters $6.00 and $1.50 by record; running again changes nothing; a late trade pays only the difference; an account paid once across days; a blocked country pays nothing; a version from a past date and a recalculation that changes only the later day; settling refused without `commissions.adjust`; the simulator per level; the trading report by symbol, account and as CSV; daily totals equal to the IB commissions; the partner’s dashboard; archiving that keeps paid days).
- Browser test `tests/e2e/ib-plans.spec.ts` at 800 px: an instrument group, an IB plan with two records and master rates made in the editor, a new version, an assignment, the simulator, a settlement previewed and run; the partner’s dashboard; the trading report by symbol and by account. Nothing scrolls sideways, tables included.
- Walkthrough at 800 px with the browser test’s screenshots (groups, the plan editor, plans and versions, assignments, simulator, settlement preview, partner dashboard, trading report by symbol and account).
- Fixed while testing: masters’ IB rows broke the rule that every override names its source commission; they now name the partner instead (migration 0030) and mature like other commissions. Archiving a plan would have taken back days already paid on the next recalculation; it now ends the plan’s assignments instead and settlement goes by assignment dates. A version starting today said to recalculate; only ended days are mentioned now. At 800 px the versions table and the trading report’s last columns were cut off, the simulator’s trade fields were cramped, and the simulator showed amounts for masters that do not exist; all fixed, and the browser test now fails if any table scrolls sideways.
- All suites pass: typecheck; shared 205, engine 84, platforms 19, ingest 102, stats 18, mail 28, connector 10, tracker 32, api 19, web unit 466, web API 282, browser 35.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (1.11, 3.27, 4.36–4.39, 5.42–5.46); 4.16 and 4.17 are closed.

---

## 2026-12-11: P3 step 3.1, plan types and plan control

**What changed**

- **CPL plans** (COM-14): a fixed amount per qualified sign-up, paid on the `SIGNUP` event once per trader, with the plan’s country rules and conditions (“applies to: CPL”), and optional caps per day and month. They go through the same engine, ledger, holds, overrides and recalculation as CPA, and the simulator has “A sign-up”.
- **CPC plans** (COM-14): a fixed amount per unique click that is not a bot, settled per UTC day by the connector worker once the day ends (the last 3 days checked again), with caps per day and month. Each run writes only the difference from what was paid, as a commission dated the day’s end with the plan’s hold.
- **High-water mark** for RevShare and Hybrid plans (COM-19): a month’s loss is not charged to the partner; it is held back and taken from later RevShare until the cumulative total passes its previous peak. Monthly adjustments (`HWM_ADJUSTMENT`) are settled the same way.
- **Formula plans** (COM-20): commission written as a formula over the partner’s KPIs (the KPI dictionary’s safe expressions, e.g. `30% * netRevenueCents + 2500 * funded`), worked out per ended month or quarter; commission KPIs are refused; a negative result pays 0 unless allowed.
- **Preview of a period** in the plan editor (and `GET /api/admin/plans/:id/preview`): what a CPC day, a formula period or the high-water mark month by month pays a partner, and what is already paid.
- **Four-eyes approval of plan changes** (COM-13): a setting (“Plan changes need a second person”, `settings.manage`, audited). When on, creating, changing, archiving or restoring a plan becomes a request listing every changed field; someone with the new `plans.approve` permission (Finance has it) who did not ask approves it (applied then, audited with who asked and who approved) or rejects it with a note; the asker can cancel. One request per plan at a time; a request made out of date by another change cannot be approved. Approvers and the asker are notified in the app. Commission plans → **Approvals** tab.
- Partners see the new types in words (“Earn $5.00 for each new trader who signs up through your link (up to 2 a day)”). Daily totals and reports have CPL, CPC, formula and high-water mark measures.
- Migration `0028_plan_types` (new plan fields, the type check per type, `plan_change_requests`).

**How it was checked**

- Unit tests: 17 in `packages/engine/src/plan-rules.test.ts` (caps at the limit, CPL once per trader and by country, CPC within day and month caps, the high-water mark across a loss and a recovery, formulas: commission KPIs refused, rounding, negative results, missing KPIs).
- API tests: 10 in `apps/web/tests/api/plan-types.test.ts` (each type checked; CPL with the day cap and a blocked country; recalculation after a rate change; the simulator’s sign-up; CPC settled from clicks, again with nothing to add, then only the difference after a cap change; the high-water mark across September–November; a formula plan equal to the formula over the partner’s KPIs; daily totals equal to the commissions; the partner’s wording; approval switched on by `settings.manage` only, a request that its asker cannot approve, approved by Finance and applied, out of date, rejected with a note, cancelled).
- Browser test `tests/e2e/plan-types.spec.ts` at 800 px: a CPC plan with a cap and a formula plan made in the editor (a commission KPI refused), approval switched on, a change sent for approval and not approvable by its author, approved by a Finance user from the Approvals tab; a partner on a CPL plan sees it in words on the dashboard; the simulator pays a sign-up; the preview shows what yesterday’s clicks pay. Nothing scrolls sideways.
- Walkthrough at 800 px with the browser test’s screenshots: the CPC and formula editors, the plan list, the Approvals tab for the asker and for Finance, the simulator, the CPC preview and the partner dashboard. The worker was restarted and settles plan periods with the tiers.
- Fixed while testing: sign-ups at the same moment (batch imports) could all pass a CPL cap; they now count in the order they arrived, the same order recalculation uses. The editor sent `tiers: false` for plans without tiers; CPL, CPC and formula plans now refuse tiers and per-product rates, and changing a plan to one of those types clears its tiers. At 800 px the Approvals tab wrapped out of the tab bar; it wraps inside it now. The editor hid nothing for CPL, CPC and formula plans; purchase-only rules (minimum purchase, days to first purchase, product types) are hidden for them and not saved. Recalculation now also looks at sign-up events, so an older test’s event count went from 2 to 4.
- All suites pass: typecheck (12 packages), web unit 446, API 267, ingest 102, stats 18, engine 74, platforms 19, shared 205, mail 28, connector 10, tracker 32, api 19, browser 33 (the two specs changed after the full run were run again on their own).

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.26, 4.34–4.35, 5.36–5.41). The “Planned for” column now points the older items at P3 steps.

---

## 2026-12-11: P2 step 2.13, reports depth

**What changed**

- **Every named report** (REP-3). New lists: **Transactions** (purchases, resets, refunds and chargebacks), **Commissions** (each commission with its kind, earned and taken back), **Postback log** and **Payments**; new views: **Cohorts**, **Sub-affiliates** and **Statement**. Each report needs the permission its data needs (`transactions.view`, `commissions.view`, `payouts.view`; for partners the matching portal permission, and the whole account for a team member limited to some campaigns).
- **Partners open the rows behind their own numbers** (REP-1), and have their own lists, cohorts, sub-affiliates and statement. Staff-only columns (bot clicks, the partner) are left out for them.
- **Cohorts** (REP-4): traders by sign-up month, with buyers, first and repeat purchases, net sales or commission in each of the 12 months after, as a heat table, with a running total. They match the daily totals month by month.
- **Sub-affiliates** (REP-3): a master sees each sub with their sign-ups, purchases, net sales and the overrides earned on them; staff see every master (subs, direct subs, their results, overrides) or one master's subs with the subs' own commission.
- **Statement** (REP-3): a partner's ledger for the period with opening, added, taken off and closing balance (staff pick one partner).
- **Column permissions** (REP-5): Reports → **Columns** sets which measures partners and each staff role see. Hidden measures, and everything worked out from them, are left out of reports, the rows behind them, exports, scheduled reports and both dashboards; reports that need them are not offered. Migration `0027_reports` adds `report_column_rules`, `report_schedules` and `report_files`.
- **XLSX and PDF** (REP-2) beside CSV on every report and list: XLSX with number, money, percent and date formats, a frozen header and totals (written by our own code, no new library); PDF in A4 landscape with the period, totals and page numbers. Staff exports need `reports.export` and are in the audit log.
- **Scheduled reports** (REP-2): "Schedule" on any report emails it daily, weekly or monthly, at an hour (UTC), as CSV, XLSX or PDF, with a moving period (yesterday, last week, last month…). "Scheduled" lists them with Send now, Pause, the last file (kept 30 days) and Delete. The web server runs them once a minute (`REPORT_SCHEDULES`), each with its owner's access at that moment; a new staff email `scheduled_report` carries the file.
- New report periods everywhere: yesterday, last week, last 12 months.
- **Not done: monthly partitions for `clicks`** (see OPEN-ITEMS 4.31 for why and the plan).

**How it was checked**

- Unit tests: the XLSX file unpacked and checked (values, styles, escaping, frozen header, checksums), CSV and PDF, safe file names, hidden-column rules, when schedules run and which periods they may use (`apps/web/src/lib/report-export.test.ts`); the report catalogue and cohort metrics (`packages/shared/src/reports.test.ts`).
- API tests: 16 in `apps/web/tests/api/reports-depth.test.ts`, each new report against its source: the transactions list counts purchases + refunds + chargebacks of the totals; commissions add up to what was earned and taken back; each cohort month equals that month's daily totals; the subs' overrides equal the master's override total; the statement equals the ledger; partners' rows are their own and without staff columns; XLSX and PDF files and their audit; column rules hiding a measure from a role and from partners in reports, rows, files, options and dashboards; schedules made, sent now with the file attached, downloaded by their owner only, run when due, paused, resumed, deleted, and stopped when the owner loses access.
- Browser test `tests/e2e/reports-depth.spec.ts` at 800 px: cohorts with the metric and running total, the export menu and an XLSX download, sub-affiliates (every master, one master), the statement, transactions, scheduling a report and sending it now, the column settings; a master partner's sub-affiliates and statement, a sub opening their own clicks and cohort.
- Walkthrough at 800 px with the browser test's screenshots. Fixed while checking: the statement said "Loading…" (it has no data-as-of time) and showed "-$0.00"; a running total of buyers double-counted traders who bought in several months (no longer offered). The sub-affiliates table now shows the joining date without the time, so its numbers fit better at 800 px.
- All suites pass: typecheck (12 packages), web unit 440, web API 257, shared 205, engine 57, platforms 19, ingest 102, stats 18, mail 28, connector 10, tracker 32, api 19, browser 31 (the new report tests run again after the last fixes: 16 API, 3 browser).

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.25, 4.31–4.33, 5.34–5.35).

---

## 2026-12-11: P2 step 2.12, notifications and integrations

**What changed**

- **In-app notifications** (COMM-3, PRT-16). A bell for partners and staff with the unread count, the latest 30, "Mark all read", and a link to the choices; opening one marks it read and goes to the page it is about. Every partner email that has a notice (payments, account changes, documents, commissions, sign-ups, failing postbacks) also makes one, in the same words. Staff get notices for new applications (`affiliates.approve`), uploaded documents (`compliance.review`), payment requests (`payouts.approve`), fraud holds (`fraud.review`), failing webhooks (`integrations.manage`) and their task reminders, only for partners in their data scope. Choices per category (in the app, push), on the partner's Settings and on staff's own **Notifications** page; account and task notices cannot be turned off. One shared API, `/api/notifications`, for both. Migration `0026_notifications` adds `notifications`, `push_subscriptions`, `email_templates`, `webhook_endpoints` and `webhook_deliveries`, a language and notification choices on users, and drops Refferq's `Webhook` and `WebhookLog`.
- **Email wording per language** (COMM-1 editor). Admin → Emails → System emails → **Wording**: subject, heading, text, button label and small print per language (12 languages), with the placeholders that email can use (`{amount}`, `{firstName}`, …; unknown ones are refused), a live preview, and "Reset to default". Each person chooses the language of their emails; without wording in it they get English. Saving and resetting are audited.
- **Outgoing webhooks** (API-4) replace Refferq's. Admin → **Webhooks**: endpoints with the events they take (partner applied, approved, rejected, suspended, reactivated, terminated; trader signed up; commission created, reversed; payment sent, on hold, failed), a secret shown once (and "New secret"), pause, a test send of any event, and the delivery log with filters, the request and response, and **Resend**. Deliveries go through an outbox like postbacks: signed the same way (`X-FB-Signature`), the same delivery ID on retries, retried for about a day, private networks refused outside development. Platform events queue them in the same transaction (events older than 7 days do not); partner and payment changes queue them from the app. The worker sends them (`WEBHOOKS`).
- **Installable portal with web push** (BEY-16). A manifest (opens at `/start`, which goes to the staff or partner home), a service worker, and "Push on this device" with the list of devices. Pushes are signed with VAPID keys (`VAPID_*`, made with `pnpm --filter @fb/mail vapid-keys`) and carry no content: the device fetches the latest unread notification. Only known push services are accepted. The worker sends them (`WEB_PUSH`); devices that are gone are removed.

**How it was checked**

- Unit tests: categories, choices and push hosts (`packages/shared/src/notifications.test.ts`), webhook events and bodies (`webhooks.test.ts`), VAPID signing (`packages/mail/src/push.test.ts`), wording placeholders and overrides (`templates.test.ts`), the web helpers (`apps/web/src/lib/notifications.test.ts`), the proxy and impersonation rules.
- API tests: 9 in `apps/web/tests/api/notifications.test.ts` (a partner's notice listed, marked read, hidden from others; choices kept with required ones on; staff notices by permission and assigned partners; a new application notifying approvers; Spanish wording saved, previewed, used for a Spanish partner's email and notice, refused with an unknown placeholder or without permission, and reset; push devices refused for unknown hosts, moved to whoever signs in, removed; webhooks added with the secret once, a signed test, `partner.approved` queued on approval, retried, failed, resent, paused, a new secret, deleted). 2 in `packages/ingest/tests/webhooks.test.ts` (a sign-up, commission and refund queue one delivery each per endpoint, signed and sent; old events send nothing). 4 in `packages/mail/tests/notices.test.ts` (choices, status, links kept to this app, one push per person, gone devices removed, nothing sent without keys). The worker tick sends webhooks and pushes, and task reminders now make a notice (`apps/connector/tests/connector.test.ts`).
- Browser test `tests/e2e/notifications.spec.ts` at 800 px: the partner's bell, opening a notice, mark all read, the notification choices with the email language; staff adding a webhook (secret shown once), a test send in the log, Portuguese wording with its live preview, their Notifications page and bell; the manifest, service worker and start page.
- Walkthrough at 800 px with the browser test's screenshots: partner bell and Settings → Notifications, Admin → Webhooks (add, secret, log), the wording editor, staff Notifications. No page scrolls sideways (the test checks it).
- Fixed while testing: email wording could not use `{firstName}` for most emails, because the recipient's name was not in their data; queued emails now carry the name.
- All suites pass: typecheck (12 packages), web unit 414, API 241, ingest 102, stats 18, engine 57, platforms 19, shared 204, mail 28, connector 10, tracker 32, api 19, browser 29.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.22–3.24, 4.27–4.30, 5.31–5.33).

---

## 2026-12-11: P2 step 2.11, back-office depth

**What changed**

- **Notes and tasks on partners** (ADM-8, partner page → Notes & tasks). Notes are staff only (partners never see them, and no partner route reads them); a note can be pinned to the top; only its author edits the text; its author or someone with `affiliates.manage` deletes it (audited). Tasks have a title, details, a due date, the staff member they are given to (someone who can see that partner) and a reminder time; the worker emails the reminder once (`task_reminder`, `TASK_REMINDERS`), and a new reminder time sends it again. Anyone who writes notes completes or reopens a task; whoever made it or `affiliates.manage` deletes it (audited). New permission `affiliates.notes` (affiliate manager, risk, marketing, finance; reading needs `affiliates.view`). Everything follows the data scope. Migration `0025_back_office` adds `partner_notes` and `partner_tasks`.
- **Admin → Tasks**: yours (given to you, or made by you for nobody) or anyone's, open or done, overdue, due today or within 7 days, with counts; the dashboard shows "Your tasks due today or overdue".
- **API tab** (ADM-3): the partner's postbacks (event, where they go without the query string, on or paused), deliveries over 7 days with the success rate and the latest failure, and API keys on the account with "Turn off" (`affiliates.sign_out`, audited). The partner API with its own tokens is still to come (OPEN-ITEMS 4.23).
- **Configure → Countries** (SET-3): per country, whether traders from it earn partners anything ("Block traders"; the engine skips their purchases with the reason), its region and its default plan, with partner and trader counts and whether the compliance profile refuses applications from it. Several countries can be changed at once. **Regions** group countries (one region per country) and can carry a default plan; the engine's order is now campaign, partner, group, country, region, programme default. Commission plans offers a region as a target. `countries` and `regions` tables; changes are audited.
- **Bulk changes** (ADM-10): "Assign plan" on the partners grid (`plans.manage`) gives each chosen partner a plan of their own from a start time; "Bulk changes (CSV)" opens the importer on a new kind, **Changes to partners** (manager, group, tags to add and remove, country, plan with a date and whether it covers existing traders). Like every import it is checked first, and undo puts back fields still as the import left them and removes plans nothing replaced.

**How it was checked**

- Unit tests: the region level in `packages/engine/src/calc.test.ts`; the data-scope static test lists regions as programme settings.
- API tests: 7 new in `apps/web/tests/api/back-office.test.ts` (notes written, pinned, edited by the author only, deleted by the author or a partner admin and audited, read-only for analysts, closed to partners; notes and tasks kept to the data scope and tasks refused for staff who cannot see the partner; tasks added, listed for the assignee, overdue, due within a week, done by someone else, reopened, deleted and audited, the dashboard count; the API tab's delivery health without the partner's tokens, and a key turned off; regions named, renamed and kept once they had a plan; countries changed together and audited; a region's plan paying a partner from a country in it, and a blocked country's trader earning nothing; plans assigned to two partners from the grid; a CSV of partner changes checked, applied and undone). The worker's reminder is tested in `apps/connector/tests/connector.test.ts` (sent once, again after a new time, never for done tasks).
- Browser test `tests/e2e/back-office.spec.ts` at 800 px: notes pinned and edited, a task added with a reminder, done from Admin → Tasks, the API tab; a region added, a country put in it and its traders blocked, the region's default plan, the region on Commission plans, a plan assigned to two partners from the grid, and the CSV importer opened on partner changes.
- Walkthrough at 800 px with the browser test's screenshots: Notes & tasks, the task dialog, Tasks, the API tab, Countries, the default plan dialog, the bulk plan dialog and the importer. No page scrolls sideways (the test checks it). Partners see nothing new in this step; the API test checks they cannot reach notes.
- Fixed during the walkthrough: the Countries "Show" filter's first choice was cut off at 800 px ("In use" now). The test clean-up removes a partner's tasks before the users, because removing a staff author and the partner in one statement touches the same task row twice in Postgres.
- All suites pass: typecheck (12 packages), web unit 392, API 232, ingest 100, stats 18, engine 57, platforms 19, shared 184, mail 13, connector 9, tracker 32, api 19, browser 26.

**Still open**

- The full list for this step is in `OPEN-ITEMS.md` (3.21, 4.26, 5.28–5.30).

---

## 2026-12-10: P2 step 2.10, access and accounts

**What changed**

- **Roles editor** (ROL-1, Admin → Staff & roles). Built-in roles stay fixed; staff with `staff.manage` add custom roles: their own permissions, plus every permission of the roles they include, minus single permissions they leave out. The server refuses unknown permissions, a role that includes itself in a circle, keys that clash with built-in roles, and any role that would give more than the person saving it has. A role that is held or included elsewhere cannot be deleted. Every change is in the audit log with the permissions added and removed. Migration `0024_access_accounts` adds `staff_roles`.
- **Permissions are worked out once per request** in the proxy (built-in and custom roles, custom ones cached 30 seconds) and passed to every route; `requirePermission` and the pages read that.
- **Staff data scope** (ROL-3): each staff member sees all partners, their team's partners (managed by anyone with the same team name) or only the partners they manage, optionally limited to some countries. It applies to every staff list, detail page, report, drill-down, export and batch action (partners, commissions, payments and statements, invoices, compliance documents, fraud reviews, traders, emails, postbacks, plan assignments, promo codes, partner domains, invite links, the dashboard). Work on the whole programme (payment runs and exports, imports, mapping, syncs, recalculations, the finance summary, the audit log, API keys, Refferq's old routes) needs "All partners". A static test checks every staff route either uses the scope or is listed as programme settings.
- **Sign in as a partner** (ADM-6, partner page → Access): read-only (`affiliates.login_as`, affiliate managers) or full access (`affiliates.login_as_full`, super admins). The staff member needs two-step sign-in and the partner in their scope; the session lasts an hour, the staff session is kept aside and comes back when they press "Back to the back office". A banner shows who is signed in. Read-only blocks every change; full access still blocks the partner's password, two-step sign-in, passkeys, payout methods, team, code, payment requests and data erasure. Starting, ending and every change made are in the audit log under the staff member.
- **Sign people out** (ADM-11): "Sign out everywhere" for a partner (owner and team, `affiliates.sign_out`) and for a staff member (`staff.manage`) ends every session and turns off their API keys; audited.
- **Partner team members** (PRT-13, partner → Team): the owner invites people by email (`team_invite` email, they choose their own password), picks what each may use (dashboard, links and campaigns, creatives, reports, traders, commissions, payouts to view, promo codes, postbacks, sub-affiliates) and all campaigns or some. Limited to some campaigns, a member works with links, creatives and reports for those only. Members never get payments, payout methods, settings or the team. Suspend signs them out; remove closes their sign-in. Every partner route now names the permission it needs (checked by a static test), the menu shows only what the person may use, and a member waits for the owner when new terms must be accepted.
- **Passkeys** (BEY-20, `@better-auth/passkey`, MIT): add, name and remove passkeys on Security; "Use a passkey" on the sign-in page. For staff a passkey counts as two-step sign-in. Adding and removing are audited; passkey sign-in is rate-limited.

**How it was checked**

- Unit tests: custom roles and team permissions in `packages/shared/src/permissions.test.ts`; `apps/web/src/lib/access.test.ts` (every staff route uses the data scope or is programme settings, every partner route names a permission, the scope helpers) and `impersonation.test.ts` (what read-only and full access allow).
- API tests: 15 new in `apps/web/tests/api/access.test.ts` (a custom role built from the analyst role without payments and enforced; circles, unknown permissions and people without `staff.manage` refused; built-in roles fixed; assigned, team and country scope on lists, details, filters and batch actions; programme-wide work refused; sign in as a partner read-only and full, audited, money closed; permission, scope and active partner needed; partner and staff signed out with API keys off; a team member invited, choosing a password, limited to one campaign, refused elsewhere, suspended and removed; a taken email, another partner's campaign and money permissions refused).
- Browser test `tests/e2e/access.spec.ts` at 800 px: the roles editor, data scope, signing in as a partner and back, inviting a team member who then sees only Links and Reports, and passkeys added and used to sign in with Chrome's virtual authenticator.
- Walkthrough at 800 px with the browser test's screenshots: Staff & roles, the role dialog, the data scope, the partner's Access tab, the portal signed in as the partner with the banner, the partner's Team and invite dialog, the member's portal, Security with a passkey. No page scrolls sideways (the test checks it).
- Fixed during the walkthrough: the Staff table scrolled sideways inside its card with seven columns and three buttons per row; it now has person (status, two-step, last sign-in under the name), role with the partners seen, and one actions menu. A member limited to some campaigns saw an empty sub-ID table; it is hidden for them. The sign-in page's passkey button is "Use a passkey", so it does not clash with "Sign in".
- All suites pass: typecheck, web unit 374, API 225, ingest 100, stats 18, engine 56, platforms 19, shared 184, mail 13, connector 8, tracker 32, api 19, browser 24.

**Still open**

- Partner API tokens arrive with the partner API (OPEN-ITEMS 4.23). The full list for this step is in `OPEN-ITEMS.md` (3.20, 4.23–4.25, 5.23–5.27).

---

## 2026-12-10: P2 step 2.9, marketing tools and links

**What changed**

- **Creatives replace Resources** (MKT-1, PRT-11). Migration `0023_marketing_tools` copies Refferq's resources into a new `creatives` table, keeping their IDs so old clicks stay linked, and drops `resources`. The old APIs answer 410 and the old pages redirect.
- **Admin → Creatives** (`creatives.view`; changes `creatives.manage`): upload banners, videos, logos and documents, or write mailers (HTML with `{link}`, subject) and social posts. The file type is read from the bytes (PNG, JPEG, GIF, WebP, MP4, WebM, PDF, ZIP; no SVG or HTML), image size is read, 25 MB at most. Each creative has language, countries, landing page and tags, and shows clicks, unique clicks, sign-ups, buyers, commission and EPC for a period. A creative with clicks is hidden rather than deleted.
- **Public creative files** at `/cr/<id>` (stored under `CREATIVE_STORAGE_DIR`, default `.data/creatives`), embeddable from other sites (`Cross-Origin-Resource-Policy: cross-origin`, `sandbox` CSP, nosniff). `?download=1` downloads and counts. Documents are always downloads.
- **Partner → Creatives**: every creative with the partner's link built in (`cr=`, its landing page, a campaign and s1 chosen once for the page), banner embed code, post text, mailer HTML (sandboxed preview), downloads, a QR code, results and analytics. Filters by type, language and size.
- **Admin → Links & domains** (`creatives.view`; settings need `settings.manage`): tracking domain, website, other allowed hosts, and the switch for partners' own domains; a **landing-page catalogue** (TRK-10, MKT-4: name, address on an allowed host, language, countries, product, shown or hidden); **brand UTM templates**; **partners' domains** with check DNS now, activate, turn off and remove (audited).
- **Partner → Links** (BEY-8): pick a page from the catalogue or paste one; UTM fields with brand and own templates (`{campaign}`, `{s1}`–`{s5}`, `{partner}`); QR code (SVG and PNG) for every link; **analytics** for all links, a short link or a campaign: totals, clicks per day, breakdown by country, device, browser, OS, referrer host, landing page, UTM source, medium, campaign and sub-IDs, latest clicks and a live view refreshed every 15 seconds. UTM values on short links are stored and passed on by the tracker.
- **Partner → Campaigns** (PRT-10): add, rename, pause or archive campaigns; each shows results, the plan a new trader would earn under now, and the plan changes already scheduled.
- **Partners' own tracking domains** (BEY-9): off by default per brand. A partner adds one domain, adds a CNAME to the tracker and a TXT record `_fb-verify.<domain>`, then checks it (20 checks an hour); staff can also activate it. On an active domain the tracker serves `/` as the partner's link, `/r/` and `/s/` only for that partner, with cookies for that host only, and answers a TLS proxy's `ask` at `/_domains/check`. The programme's own hosts, and names under or above them, cannot be claimed.

**How it was checked**

- Unit tests: 10 new in `packages/shared/src/marketing.test.ts` (links, embed and mailer escaping, UTM macros, domain parsing) and 4 in `apps/web/src/lib/creative-files.test.ts` (file types from bytes, image sizes).
- API tests: 20 new in `apps/web/tests/api/marketing.test.ts` (permissions; upload checks; public file headers; partner links and stats per creative; landing pages limited to allowed hosts; UTM templates; analytics only for the partner's own links; campaigns and their plans; domains refused when reserved, checked by DNS, activated, turned off). Tracker: 4 new (partner domain routing, other partners' codes refused, UTM on short links, the `ask` endpoint).
- All suites pass: typecheck, web unit 189, API 210, ingest 100, stats 18, engine 56, platforms 19, shared 179, mail 13, connector 8, tracker 32, browser 23 (after fixing the partners test, whose `Campaign` field now has a UTM namesake).
- Walkthrough at 800 px with a temporary spec, as staff and as a partner: Creatives empty and filled, the creative dialog (banner upload, post, mailer, a missing subject refused), Links & domains with a landing page, a UTM template, the partner-domain switch and activating a domain; partner Campaigns, Links with the catalogue, a template, a short link, QR, analytics with live view, own domain from adding to active, Creatives with embed and text. No page scrolls sideways.
- Fixed during the walkthrough: the Direct link QR button and the landing-page picker stuck out of their cards; campaign names and short links broke a few letters per line in the results tables; the landing-pages table cut off its buttons; the social post text ran past its box; the campaign name field was squeezed.

**Still open**

- The tracking domain, hosting and an on-demand TLS proxy for partners' domains (OPEN-ITEMS 1.5, 3.18). The full list for this step is in `OPEN-ITEMS.md` (1.5, 3.17–3.19, 4.19–4.22, 5.20–5.22).

---

## 2026-12-10: P2 step 2.8, Match-Trader depth and imports

**What changed**

- **Trading data** (MTR-4). The connector reads closed trades with every sync (`/v1/prop/trades`, a shape we assumed and built into the simulator). Each trade is stored once (`trades`) with lots in hundredths and notional volume and profit in cents of the base currency at the close day's rate; a trade in a currency with no rate yet is counted and valued later by the worker. Trades are summed per trading account and day (`trading_days`). New report and KPI measures **Trades, Lots, Volume** (partners can add them too), a **trading** drill-down, tier and milestone KPIs that can use them, and a line per trading account on the trader page (trades, lots, volume, trader P&L, last trade). Trading counts for the trader's current partner.
- **Promo codes pushed to Match-Trader** (MTR-6). The worker creates or updates every code that changed on the brand's Match-Trader connector (`/v1/prop/discount-codes`, assumed), retries a failure after 15 minutes and skips a turned-off code that was never pushed. Promo codes show a **Platform** column (on the platform, waiting, failed with the reason, not pushed) with **Push now**; a pushed code cannot be deleted, only turned off. The simulator gives a pushed code's own discount at checkout and refuses a turned-off one.
- **Admin → Data operations** (`events.view` to look, new `data.manage` to change, super admin only by default):
  - **Needs attention**: events that failed, wait (no rate, refund before its purchase), found no partner, or carry a product we do not know; failed ones can be processed again.
  - **Field mapping** (MTR-7): which fields of the platform's trader record carry the click or partner code, per connector (dot paths, checked in order, or the platform's defaults); other platform IDs for each product (aliases), which link existing events and refresh the totals; **sync again from a date**.
  - **Imports** (EVT-7, BEY-14, TRK-13): CSV files of sign-ups and purchases, partners (old referral codes kept, optional invitation), traders (only those without a partner), links and campaigns (old short codes kept), opening balances, and trader moves. Each has a template and a column guide, is checked first (every row's error, nothing written) and then imported; up to 2,000 rows. Imported events go through the normal pipeline but send no emails or postbacks, and earn nothing unless "Work out commissions" is on; an event already received from any source is skipped. **Undo** removes what nothing has used since and lists what it kept; balances get an opposite adjustment; moved traders go back.
  - **Scheduled moves**: a trader move dated today happens at once, a later one is kept and applied by the worker on its day (`SCHEDULED_REASSIGNMENTS`); past dates are refused; moves can be cancelled.
- Worker steps `SCHEDULED_REASSIGNMENTS`, `PROMO_PUSH` and converting trades waiting for a rate. Migration `0022_trading_imports`.

**How it was checked**

- Engine database tests: 7 new in `packages/ingest/tests/data-ops.test.ts` (trades stored once and summed per day, a trade moving day, conversion and waiting for a rate, an import without commissions or notices, a product alias, scheduled moves applied and failing, promo push with create, update, failure and retry). Stats: 2 new in `packages/stats/tests/trading.test.ts` (trading totals reconcile with the trades and match the tier KPIs; a moved trader takes their trading days). Connector: 3 new against the simulator (trades synced once, a pushed code honoured at checkout and refused once turned off, mapped fields and sync from a date). All pass: ingest 100, stats 18, connector 8, engine 56, platforms 19, shared 169, tracker 28, mail 13.
- API tests: 7 new in `apps/web/tests/api/data-ops.test.ts` (who may look and change; traders checked then imported then undone; events imported once without commissions and undone; partners keeping old codes; moves today, later and in the past, and cancelling; product mapping with a clash; fields and sync again). All 190 pass. Unit tests: 176 pass, including the check that every admin handler starts with its permission.
- Browser tests: all 22 pass.
- Walkthrough at 800 px with a temporary spec, as staff and as a partner: every Data operations tab and view, choosing a CSV file, the check, the import, the undo dialog and result, Scheduled moves, Promo codes with the push status, the trader page with trading, and the partner's report measures (Trades, Lots, Volume offered). No page is wider than the window and no table scrolls sideways.
- Fixed during the walkthrough: the field box showed the platform's defaults as grey text that looked saved; "Import 1 rows"; the push status sat off-screen to the right on Promo codes (moved next to the discount); the Past imports table scrolled sideways and cut the date off (file name and status folded into other columns, the date wraps).
- Found while testing: the running worker shares the development database with the tests and sometimes changes a test's rows first (it delivers postbacks and settles tiers every 30 seconds here). With the worker stopped, ingest passed twice in a row and the browser suite passed in full. Recorded in OPEN-ITEMS 6.3.

**Still open**

- Match-Trader's trade, discount-code and partner-reference shapes are our assumption until the sandbox keys arrive (OPEN-ITEMS 1.1). The full list for this step is in `OPEN-ITEMS.md` (1.9, 1.10, 3.15, 3.16, 4.7, 4.16–4.18, 5.14–5.19, 6.3, 6.4).

---

## 2026-12-10: P2 step 2.7, finance depth

**What changed**

- **Approval stages** (FIN-3). Payment settings can turn on a Risk sign-off and a Marketing sign-off before Finance approves, each for every partner or only for chosen risk levels, and can require a different person at each stage. Risk signs off with `payouts.review_risk`, Marketing with `payouts.review_marketing`; only Finance (`payouts.approve`) approves. The approval list has a stage filter with counts, shows which sign-off a payment waits for and who signed, and has "Sign off all" next to "Approve all". Every sign-off is in the audit log.
- **Payment requests** (FIN-6). When the brand allows it, a partner with at least their default method's minimum ready can ask to be paid. This makes a one-partner ad hoc cycle that goes through the same review; one request at a time. Staff see "Requested by partner" on the payment.
- **Payout currency** (FIN-1). Each payout method lists the currencies it can pay in (set in payout settings; crypto pays in its coin). The partner picks one when adding a method. At approval the dollars are converted at that day's rate, and the ledger keeps both the USD and the payout amount. Rates come from the ECB through the worker; finance can enter or correct a rate in Payouts → **Exchange rates** (up to 30 days back), which lists the currencies still missing one. A payment in a currency with no rate cannot be approved until one is entered.
- **Split payments** (FIN-4b). When the brand allows it, a partner can split each payment across 2 to 4 methods with whole percentages. Each part is its own transfer: To send lists them, the CSV export has one row per part, and each is marked paid or failed on its own (also by CSV import with `part_id`). A share under its method's minimum, or on a method that was switched off, goes to the default method instead, and staff see why.
- **Payout-method confirmation** (FIN-7, FIN-4b). The first method is trusted. Any later one is confirmed from an email link (valid 7 days, can be resent every 2 minutes). Payments to an unconfirmed method are held and go back to approval as soon as it is confirmed. A method with a transfer still to send cannot be removed.
- **Self-billing invoices** (replace Refferq's). When a payment is fully sent, an invoice numbered SB-YYYY-NNNNNN is issued in the partner's name, with the supplier, customer, lines by commission kind, fees and each transfer frozen on it. If a transfer bounces later, the invoice is cancelled and a new one is issued for what was really paid. PDFs are made with pdf-lib and the Inter font (OFL, added to the notices). Admin → **Invoices** (`invoices.view`) lists and downloads them; the company's details printed on them are edited there (`invoices.manage`), with a warning while the address or registration number is missing. Partners see and download theirs on the Payouts page.
- **Partner Payouts page**: request a payment, a currency picker when a method pays in several, "Confirm from your email" with Resend, the split dialog (shows the total and refuses anything but 100%), each transfer of a split payment with its reference, the invoice on each payment, and an Invoices list. The staff partner page shows each method's currency, split share and whether it is confirmed.
- Migrations `0020_finance_depth` and `0021_payment_part_fee_payer`.

**How it was checked**

- Engine database tests: 5 new in `packages/ingest/tests/finance.test.ts` (stages and routing by risk level, a split into EUR and USDT at entered rates, a missing rate blocking approval, a bounced transfer cancelling and reissuing the invoice, bitcoin in satoshi, the unconfirmed-method hold, requests). All 93 pass.
- API tests: 3 new in `apps/web/tests/api/finance.test.ts` (confirmation through the real email, split, request, Risk sign-off and the permission per stage, a rate, approval into two currencies, the CSV per transfer, per-transfer import and marking, invoices for staff and the partner, company details). All 183 pass. Unit tests: 165 pass, including the check that every admin handler starts with its permission. Other packages: 169 shared, 56 engine, 19 platforms, 11 tracker, 8 mail.
- Browser tests: new `tests/e2e/finance.spec.ts` runs the whole flow in Chrome. The partner adds a USDT wallet and a euro bank account, confirms it from the email link, splits 60/40 (90% is refused) and requests a payment. Risk signs off. Finance enters the euro rate, approves, sends both transfers and downloads the invoice PDF. The partner sees both transfers and the invoice. All 22 browser tests pass; the payouts and roles specs were updated (the partner now sees what is sent, "60.00 USDT"; Marketing now opens Payouts to sign off).
- Walkthrough at 800 px, as each role, of every new screen: the currency picker, an unconfirmed method, the split dialog, the request card, the approval list as Risk, Marketing and Finance, the stage filter, Exchange rates with a missing rate and an entered one, To send with transfers, the Invoices page, the partner's details, payment settings and the partner's page after payment. No screen is wider than the window.
- Fixed during the walkthrough: coloured badges turned navy with unreadable text under the mouse (the shared Badge kept a hover background); the request card said "Nothing is ready to be paid yet" twice; each transfer of a split repeated the method name; invoice numbers wrapped over three lines; the rate form cut the date off; the request and split switches were squeezed into two narrow columns; on the partner's Details tab a long country name ran into the Phone field and pushed it down.
**Still open**

- The legal details for the invoices (company name, address, registration and tax numbers, and the invoice note agreed with the lawyer) are waiting on Funded Beyond. They are entered in Admin → Invoices → Company details.

---

## 2026-12-10: Country picker everywhere

**What changed**

- **One country list** (`packages/shared/src/countries.ts`): the 249 ISO 3166-1 codes with English names; search ranks an exact code, then names and common names ("UK", "USA", "Holland", "Deutschland", "Côte d'Ivoire" typed without accents), then name starts, then words, then text inside a name. "UK" is read as GB and "EL" as GR.
- **One picker** (`components/country-select.tsx`): a single-country and a multi-country picker built on cmdk and the Radix popover already in the project (no new dependency). It opens a search box, works with the keyboard, and Escape closes only the list, not the dialog around it. Multi-country picks show as removable chips.
- **Used on every country field**: sign-up; partner Settings; partner details (staff); payout bank country; the Partners, Traders and Reports filters; plan qualification countries, plan assignment by country, the plan simulator; payout-method countries; compliance profiles and application-form rules.
- **Checked on the server** (`lib/country-input.ts`): every API that takes a country refuses anything not in the list ("Choose a country from the list"). Old plans keep any code they stored; the event pipeline and the tracker's CDN header keep known codes only and drop the rest (a sale is never refused for a bad country).
- **A partner's country is locked once set.** It decides the compliance profile, tax form, payout methods and whether sign-up is refused, so a partner can no longer change it (`403 COUNTRY_LOCKED`). Partners without one choose it once in Settings. Staff change it on the partner's Details tab; compliance is re-checked at once and the audit log keeps the old and new country.
- **Sign-up suggests the country** from the browser's language (`en-GB` → United Kingdom, `he-IL` → Israel), with a note to change it. `en-US` is skipped, as it is every browser's default English and would wrongly ask for a W-9. No IP lookup.

**How it was checked**

- Unit tests: 11 for the country list (search, aliases, accents, locale suggestion, lists). All packages pass (161 shared, 162 web, 56 engine, 88 ingest database tests, and the rest).
- API tests (180 pass), 6 of them new: setting the country once; the lock; a staff change with its audit entry and W-9; sign-up refusing "XX"; filters; payout-method countries; the simulator.
- Browser tests (21 pass): sign-up picks Germany by typing "deutsch"; the sub-affiliate sign-up picks the UK by typing "UK"; the plan editor picks the United States by typing "usa".
- Walkthrough at 800 px of every changed screen: sign-up (search "isr", "uk"), partner Settings locked and not set, the bank-country picker inside the payout-method dialog, partner Details, the Partners filter, Traders, Reports, the plan editor, the assignment dialog, the simulator, payout settings, and the compliance profile and application form. No screen is wider than the window.
- Fixed during the walkthrough: the sign-up suggested United States for browsers set to US English; the plan qualification label was cut to "Pay only for traders from" (empty means every country).

**Still open**

- None for this change.

---

## 2026-12-10: P2 step 2.6, compliance and onboarding

**What changed**

- **Profiles by country** (ONB-6, BEY-6, `packages/shared/src/compliance.ts`, `packages/engine/src/compliance.ts`):
  - a profile lists agreements and documents (identity, proof of address, company documents, tax form, other); each item can be required or optional, apply to individuals, companies or both, be valid for N days, and hold payments;
  - a partner uses the profile listing their country, else the default (Partner Agreement and an automatic tax form, both holding payments); staff can pick a profile per partner; a country can be in one profile only; a profile can refuse applications (never the default).
- **Agreements** (ONB-2, ONB-7):
  - versions with drafts; publishing either asks everyone to accept again or is a correction; a later correction never excuses a skipped re-acceptance;
  - acceptance at sign-up and in a full-page gate before the portal; the partner API answers `403 AGREEMENT_REQUIRED` until then (the compliance routes stay open);
  - each acceptance keeps version, time, a keyed hash and the prefix of the IP, and the browser;
  - our own agreement text (11 sections), marked DRAFT FOR LEGAL REVIEW.
- **Documents** (ONB-4): PDF, JPEG, PNG or WebP (checked from the bytes), 10 MB at most, encrypted on disk behind a storage adapter (`DOCUMENT_STORAGE_DIR`, `DATA_ENCRYPTION_KEYS`); partners upload and replace their own; staff upload for them and can approve at once; review queue with approve (expiry date) and reject (reason the partner reads); emails `document_approved`, `document_rejected`, `document_expiring` (30 days before); staff downloads are audited.
- **Tax forms** (PRT-14, BEY-19): W-9 for US partners, W-8BEN for other individuals, W-8BEN-E for other companies, or a form fixed per profile, or a local form; a W-8 is suggested to expire on 31 December of the third year after signing.
- **Payments:** a payment is held (`compliance: …`) while a required item that holds payments is missing, in review, rejected or expired. The worker re-checks partners and sends expiry reminders (`COMPLIANCE_REFRESH`).
- **Application** (BEY-6): questions of seven kinds and auto-approve rules (countries, individual or company, answers); sign-up asks country, individual or company (company name), the questions and the agreement, and refuses blocked countries.
- **Permissions:** `compliance.review` and `compliance.manage`, both in the Risk role.
- **Screens:** Admin → **Compliance** (Documents, Profiles, Agreements, Application form); partner profile **Compliance** tab and header badge; Partners **Compliance** column, filter and CSV columns; dashboard "Documents to review"; portal **Compliance** page and agreement gate.
- **Deploy:** `documents` volume in docker-compose; the web image creates `/data/documents`; `.env.example` documents both new settings.
- `pnpm db:seed` gives its partners a country and makes them compliant. Deleting a partner removes their documents and files first.
- Migration `0019_compliance`.

**How it was checked**

- Unit and integration tests: shared 150 (23 new compliance-rule tests, encrypted-file tests), engine 56, platforms 19, mail 8, tracker 11, ingest 88 (new: a payment held for a missing tax form; existing partners in those tests are made compliant), web unit 162.
- API tests: 174 passing (9 new: the agreement gate and acceptance, uploads with encryption on disk and owner-only download, reject and approve with emails and the W-8 expiry, staff upload and type change, profiles and refused countries, the agreement tick at sign-up, auto-approve rules, versions 1 to 3, deleting a partner with documents). The compliance file ran twice in a row cleanly.
- Browser tests: 21 passing (2 new: gate → upload → reject → upload again → approve → Complete; a new agreement version accepted at the next visit). Sign-up tests now choose a country and tick the agreement.
- 800 px walkthrough of 18 screens (sign-up, agreement dialog, gate, portal Compliance and upload, dashboard, queue, approve and reject dialogs, profiles and editor, agreements and editor, application form, partner tab, Partners grid). Fixed: cramped rows in the queue, the partner tab and the portal (buttons now drop below the details); two cut-off select labels (tax form "automatic", now explained under the field; rule "Either").
- Bugs found and fixed: a W-8BEN still counted after the partner switched to company; a later correction could excuse a skipped re-acceptance; deleting a partner with uploads failed on a foreign key (and the partner's own uploads no longer record them as the uploader); the Next build warned that the storage path traced the whole project.

**Still open**

- The lawyer reviews the agreement text (section 11, law and courts, is left for them) and the tax-form rules before launch.
- Existing real partners see the agreement gate at their next sign-in, and their payments are held until they accept and send a tax form.
- An S3 storage adapter for several web servers; virus scanning of uploads; identity checks through a provider (Sumsub, ONB-5) are P3.

---

## 2026-12-07: P2 step 2.5, fraud rules and review queue

**What changed**

- **Rules** (FRD-2, BEY-10, `packages/shared/src/fraud.ts`, `packages/engine/src/fraud.ts`):
  - 14 rules of our own, each with a switch, points and settings per brand (`fraud_rules`); thresholds, bands and hold days in `brands.fraud_settings`;
  - sale rules: same IP as the partner, self-referral (email alias, name or payout details), VPN or data-centre IP, bots, click flooding, too-fast conversion, many sign-ups on one IP or device, country mismatch, disposable email, promo-code leak;
  - partner rules: refund rate, chargeback rate, payout details shared with another partner, sudden sales spike;
  - buyers and partners are compared by keyed hashes (`IP_HASH_SECRET`); only the buyer's email domain is kept in plain text. The Events API takes an optional `client` object (IP, user agent, device ID, payment fingerprint, proxy flag) and the trader's name; the raw copy keeps neither.
- **Scores and levels** (FRD-4): every purchase, reset, passed phase and funded account of a partner gets a score with its reasons; a partner's score adds the partner rules, their sales' average risk and rejected sales (capped at 100) and sets Low/Medium/High by two bands, unless staff lock the level with a reason. The worker refreshes stale scores (`RISK_REFRESH`).
- **Review before earning** (FRD-3, `packages/ingest/src/reviews.ts`):
  - a sale at or over the threshold for the partner's trust level (New 40, Standard 50, Trusted 80), or any from a High-risk partner, is held: no commission, postback or email;
  - approving runs it as if it had just arrived (a refund that came in meanwhile is applied too); rejecting needs a reason; rejected sales never earn and recalculation skips them; both are audited;
  - extra hold days by risk and trust (Medium 7, High 30, New 7, Trusted 0); payments to High-risk partners go on hold.
- **Permissions:** new `fraud.manage` (rules, thresholds, partner levels) in the Risk role; `fraud.review` decides sales.
- **Screens:**
  - Admin → **Fraud review**: queue (Waiting/Approved/Rejected, by partner, bulk approve and reject, what each sale would earn) and **Rules and thresholds**;
  - partner profile **Risk** tab and a risk badge in the header; Partners grid **Risk** column (sortable), **Fraud risk** filter and CSV columns; dashboard "Sales held for fraud review";
  - portal Traders: "N sales being checked".
- Migration `0018_fraud_rules_review`.

**How it was checked**

- Unit and integration tests: shared 124, engine 56, platforms 19, mail 13, ingest 87 (23 new fraud tests: one per rule, hold and approve with postback, reject and recalculation, refund during the hold, trust thresholds, high-risk routing, hold days, payment hold, partner score), stats 16, tracker 28, connector 5, api 19; web unit and API 316 (8 new fraud API tests); Playwright 19 of 19 (new `fraud.spec.ts`). Typecheck and Biome clean.
- 800 px walkthrough of the dashboard, queue, reject dialog, rules, Risk tab, Partners grid and filter, and the portal. Fixed: the review score drifting mid-card when the header wrapped; the Risk tab's reason box cut off at the card edge; the Risk column rendered after Country (off-screen); clipped "Medium or high risk" and "Automatic" labels.
- The Match-Trader attribution browser test's sale was held (sign-up 2 s after the click, and many traders on this machine's IP), which is the rules doing their job; that test now uses a Trusted partner.

**Still open**

- Match-Trader webhooks are not known to carry the buyer's IP or device; until they do, those rules rely on the click or Events API data.
- Partners are not told why a sale was rejected (they see its commission stay at zero); a partner-facing message can come with notifications (step 2.12).

---

## 2026-12-06: P2 step 2.4, sub-affiliates

**What changed**

- **The tree** (MT-1, MT-3, `packages/engine/src/overrides.ts`):
  - `affiliates.master_id` plus a closure table `affiliate_tree` (every ancestor of every partner, with the depth), so any depth is one indexed lookup;
  - `setMaster` moves a partner and everyone below them under one database lock, refuses a partner under themselves or under one of their own subs, and records the change in `affiliate_master_changes` (from, to, why, who);
  - deleting a partner joins their subs to nobody (a trigger).
- **Joining** (MT-1, BEY-6):
  - a partner's sub link `/register?sub=<code>` and invite links `/register?invite=<code>` (a name, optionally a number of uses and an end date; withdrawable; at most 20 working per partner);
  - staff invite links (Admin → Partners → Approval queue) can also approve people straight away (needs `affiliates.approve`) and put them in a partner group; staff can also make one on a partner's behalf;
  - **Invite only** switch next to auto-approve (`settings.manage`): sign-up without an invite link is refused, sub links stop working;
  - the sign-up page says who invited the person (first name only) or why a link no longer works (`GET /api/auth/join`, public, limited per IP); an invite's use is claimed atomically.
- **Overrides** (MT-2, MT-3, `packages/engine/src/override-rules.ts`):
  - a plan can pay overrides: a rate per level (up to 20 listed) and, optionally, one rate for every deeper level; on the sub's commission (every kind, either sign, corrections too) or on the sale's net revenue (once per sale);
  - an override is a commission of the master's on the same event (`tier_level` = levels up, `source_commission_id`), made when the sub's commission is made (sales, tier adjustments, recalculation corrections), at the master's own plan in force then; only active masters earn;
  - it stays pending until its hold is over **and** the sub's commission is approved for payment; a refund reverses both in the same proportion (clawback if paid); rejecting the sub's commission or payment rejects it; the ledger note says "Sub-affiliate override: CODE, level N";
  - partners get no new-commission email for overrides.
- **Simulator** (COM-15): every master above the partner with their override lines (or why they get none), the overrides together, the chain's total, and a warning when the overrides come to more than the partner's own commission.
- **Screens:**
  - plan editor: **Sub-affiliate overrides** (basis, levels with "Add level", deeper levels); plans list shows the rates;
  - partner profile: **Sub-affiliates** tab (master and the chain above, the overrides they earn, sub link, change or remove the master with a reason, the tree with each sub's sign-ups, first buys, net revenue, own commission and the overrides earned on them over a date range, invite links, master history);
  - portal: **Sub-affiliates** page (sub link, master, rates, invite links, tree with what the partner earned on each sub);
  - commissions list: "Override, level N (rate) on CODE's RevShare".
- **Reports:** new measure **Sub-affiliate overrides** (`override_cents`, partners can see it); the per-kind measures count the partner's own commissions only; "earned" includes overrides.
- **Migration** `0017_sub_affiliates`: tree, master changes, invites, `brands.invite_only`, plan `overrides`, commission source columns and CHECKs (a level-0 commission has no source, an override always has one), `daily_stats.override_cents`.

**How it was checked**

- Typecheck (12 packages), Biome (no errors), web build; migration applied.
- Tests:
  - unit: shared 114, engine 56 (new `override-rules.test.ts`), platforms 19, mail 13;
  - integration: ingest 64 (new `subs.test.ts`: the tree moves, refuses loops and keeps history; a three-level chain on a sale; a half refund reverses all three; overrides wait for the sub's approval and are paid in the master's payment with the ledger note; a full refund after payment claws back; rejecting cascades; corrections get overrides; deeper levels, net-revenue basis, inactive masters, the simulator chain and warning); stats 16 (overrides counted on their own and matching the source rows);
  - web unit and API 305 (new `subs.test.ts`: sub link and invite sign-up, used-up and withdrawn links, invite-only, staff invites that approve and group, permissions, master moves and refusals, staff and partner trees, plan override validation, the simulator chain);
  - end-to-end 18/18 (new `subs.spec.ts`: a plan with overrides, a partner's invite link used to sign up, the trees, moving the sub off and back, the simulator).
- **Walkthrough in the running system at 800 px** (staff: plan editor overrides, simulator chain, commissions list, Approval queue with invite-only and invite links, Sub-affiliates tab of a master and of a level-2 sub; partner: Sub-affiliates page and invite form; sign-up with a sub link, a bad invite and invite-only). No page scrolled sideways. Fixed:
  - the tree pushed the overrides column out of view and wrapped the partner details word by word (now four columns: sign-ups with first buys, the sub's commission under their revenue);
  - the portal's two cards sat side by side too early, breaking the sub link one character per line, and the rates ended with a stray line;
  - override rows in the commissions list also showed the raw rate ("0.1%");
  - the last override level box was narrower than the others; a group label wrapped in the staff invite form;
  - the plan form dropped empty last levels even with a deeper rate, which would have moved that rate up a level;
  - creating a plan ignored its overrides (only editing saved them).
- Walkthrough data removed afterwards (the test's own clean-up).

**Still open**

- Changing a master's rates does not change overrides already made; a recalculation of the subs' commissions makes corrections with overrides at the new rate.
- Overrides use the master's own plan only (not campaign plans); a master suspended at the time of the sale earns nothing on it later.
- Rebuild the daily totals once after migration `0017` so older days have `override_cents` (all 0 before overrides existed).

---

## 2026-12-06: P2 step 2.3, tiers, conditions, boosts and bounties, simulator, recalculation

**What changed**

- **Tiered rates** (COM-10, `packages/engine/src/tiers.ts`):
  - a plan can have tiers on a period KPI (calendar month or quarter, UTC): from a threshold, a CPA, a RevShare % and/or per-product rates;
  - *retroactive* (the tier's rate for the whole period) or *marginal* (only the sales above the threshold);
  - commissions are made at the plan's rate; once the period ends the worker books the difference as one `TIER_ADJUSTMENT` commission per partner and period (either sign), held and paid like any commission;
  - settling again books only the change since last time (late events, refunds); a period whose adjustment was rejected is skipped; the partner row is locked while settling;
  - tiers cannot use KPIs worked out from commissions; worker step `TIER_SETTLEMENT` / `TIER_SETTLEMENT_MINUTES` (default 15).
- **Conditions** (COM-11): AND/OR groups of KPI rules, each optionally for some kinds of commission only; 2.2 plans read as one AND group; the reason a condition failed is shown ("condition not met: refundRate 0.25 (needs ≤ 0.2, 90 days)").
- **Boosts and bounties** (BEY-13): Admin → **Boosts & bounties** (`/admin/promotions`; `plans.view`, changes `plans.manage`, audited):
  - a boost adds RevShare points and/or a CPA amount to sales inside its window, as a separate `BOOST` commission reversed with the sale;
  - a bounty pays a fixed amount once per partner, on the event that takes their KPI over the window to the target (`BOUNTY` commission and an award row);
  - for everyone, partner groups or named partners; paid promotions cannot be deleted and their paid terms are locked;
  - portal dashboard: **Offers for you** with a ticking countdown, bounty progress and the tier reached this period (`/api/affiliate/offers`).
- **Simulator** (COM-15): a tab in Commission plans; a sample event (purchase, reset, stage passed, funded, trader payout) for a partner gives each line now and at the tier reached so far, running boosts, skipped lines with the reason, and the hold. Level 0 only until sub-affiliates (2.4). Nothing is written.
- **Recalculation** (MTR-7): Admin → **Recalculation** (`/admin/recalculations`, `commissions.adjust`):
  - preview from a date (optionally until a date, one partner, one plan; at most 20,000 events) with every change, totals per kind and the run history;
  - apply writes each difference as a correction (same kind, same event, new revision, either sign) and settles tiers again for the months touched;
  - a fingerprint of the preview is checked again under locks: a stale preview is refused, applying twice does nothing; both steps audited.
- **Ledger and lists:** event-less commissions (tier adjustments, bounties) mature, reject and reach payments like the rest; the notes on negative amounts say what they were (tier adjustment, recalculation, payout deduction); the commissions list shows them with their period or revision.
- **Migrations:** `0015_tiers_conditions_promotions_recalc` (plan tiers, promotions and awards, recalculation runs, commission kinds, revision and period columns, CHECKs) and `0016_negative_reversals` (a refund can reverse a negative correction).

**How it was checked**

- Typecheck (12 packages), Biome (no errors), builds of web, API, connector and tracker; both migrations applied.
- Tests:
  - unit: all 11 packages pass (engine 51, with the new `calc-v3.test.ts`: periods, tier rules at the boundaries, retroactive and marginal settlement by count and by money, refunds, idempotence, AND/OR conditions, boosts); web 144;
  - integration: ingest 57 (new `plans-v3.test.ts`: tiers settled at the month and quarter boundaries, settling twice changes nothing, a late event and a refund settle only the change, a rejected adjustment is left alone, boost window and once-only bounty, simulator, recalculation preview/apply/apply-again/stale/negative corrections/refund of a correction, ledger notes), stats 15 (new `tiers.test.ts`: tier adjustments and promotions land on the right day and totals reconcile), connector 5, mail 5, API 19, tracker 17;
  - web API 150/150 (new `plans-v3.test.ts`: permissions, tiers and condition validation, promotions, simulator, recalculation);
  - end-to-end 17/17 (new `plans-v3.spec.ts`: a tiered plan with an OR group, a boost and a bounty for one partner, two sales, the simulator, a rate change recalculated and applied, the partner's offers counting down and the tier reached).
- **Walkthrough in the running system at 800 px** (staff: plan editor with conditions and tiers, plans list, bounty dialog, Boosts & bounties, Simulator, Recalculation preview and apply, commissions list; partner: dashboard offers). No page scrolled sideways. Fixed:
  - Boosts & bounties table: dates wrapped into five lines and the edit button was off-screen (shorter dates on one line, status under the name, audience under the dates);
  - Recalculation form: four fields squeezed in one row (two per row below large screens); the change table's partner column moved under the event so the change fits;
  - Simulator: boost amounts were shown in cents ("E2E boost: 1000"), now as money;
  - portal offer cards: the icon shrank next to long names.
- Walkthrough data removed afterwards (the test's own clean-up).

**Still open**

- Sub-affiliate levels in the simulator and recalculation come with step 2.4.
- An event more than one period late is only re-tiered by a recalculation (the worker looks at the last two finished periods).

---

## 2026-12-06: P2 step 2.2, KPI dictionary and plan engine v2

**What changed**

- **KPI catalogue** (`packages/shared/src/kpi.ts`, COM-16):
  - the built-in KPIs are the report measures (34), each marked "from data" or "worked out";
  - new measures: challenges failed, accounts closed, payment fees (staff only), milestone bonuses, payout deductions; new rates: refund rate, pass rate, funded rate, net after payouts and fees;
  - **formula KPIs** in our own expression language (no `eval`): numbers, `20%`, + − × ÷, brackets, KPI keys, min/max/abs/round/floor/ceil; division by zero gives 0; at most 500 characters, 200 tokens, depth 32;
  - formula KPIs may use each other; unknown KPIs, loops and clashes with built-in keys are refused with the KPI and character named.
- **Admin → KPI dictionary** (`/admin/kpis`, `plans.view` to see, `plans.manage` to change):
  - formula KPI cards with kind, "partners see it", formula and what uses it; add, edit, archive, restore (audited `kpi.created`, `kpi.updated`, `kpi.archived`);
  - a live preview while typing: the error, or the value for the whole programme over the last 30 days;
  - archiving is refused while an active plan or another KPI uses the KPI;
  - the built-in list with a search box.
- **Plans** (COM-17, COM-18):
  - **Net revenue for RevShare:** take trader payouts off, take payment fees off, fee % when the platform sends none. Fees lower the RevShare base. A trader payout makes a negative commission (`PAYOUT_DEDUCTION`) of the RevShare % of the payout, within the RevShare duration;
  - **Milestone bonuses:** passes phase 1, phase 2, any stage, or gets a funded account; a fixed amount; once per trader by default; the most specific rule wins;
  - **Partner KPI rules** in Qualification: any KPI with a minimum and/or maximum over the N days before the event (money in dollars, rates in %); checked live from the source rows; a failed rule means no commission, with the reason;
  - CPA-only plans keep no net-revenue options; unknown KPIs in rules are refused.
- **Payments:** a payment may now be negative (payout deductions); its approval books an `ADJUSTMENT` and the plan's "carry a negative balance" decides whether it carries over or is written off.
- **Events API:** `fee_cents` on PURCHASE and RESET (needs `amount_cents`, cannot exceed it); stored with its base-currency value.
- **Reports:** formula KPIs as columns (staff: all; partners: those marked for partners), sortable (the parsed formula becomes SQL), in CSV and totals.
- **Migration `0014_kpis_milestones_net_revenue`:** commission kinds `MILESTONE` and `PAYOUT_DEDUCTION`, event fee columns, plan options and milestones, five daily-total columns, the `kpi_definitions` table, and CHECKs (only deductions may be negative, fee % 0–100, KPI key format).

**How it was checked**

- Typecheck (12 packages), Biome (no errors), builds of web, API and connector; migration applied, `prisma migrate diff` empty.
- Tests:
  - unit: shared 114 (formula parser, evaluator, loops, KPI sets), engine 35 (new `calc-v2.test.ts`: milestones, deductions, fee base, KPI rules), web 139, platforms 19, mail 8, tracker 11;
  - integration: ingest 51 (new `plans-v2.test.ts`: milestone and net-revenue amounts reconcile with payments and the ledger, carry negative and write-off, KPI rules with built-in and formula KPIs), stats 12 (new `kpis.test.ts`: the new columns reconcile with the source rows, and the engine's live KPI counts equal the report totals), API 19 (`fee_cents`), connector 5, mail 5, tracker 17;
  - web API 144/144 (new `kpis.test.ts`: dictionary permissions, refusals, preview, dependants and plans in use, plan options, formula KPIs in staff and partner reports);
  - end-to-end 16/16 (new `kpis.spec.ts`: add a formula KPI with the preview, then a plan with fees, payouts, a bonus and a KPI rule).
- Daily totals rebuilt for all days on the dev database; every day reconciles with the source rows.
- **Walkthrough at 800 px** (script in the scratchpad), no sideways overflow or page errors:
  - staff: KPI dictionary in the menu, search, new KPI (preview shows the error for a typo, then the value), edit; a RevShare plan with fees and payouts off, two bonuses and two KPI rules, its summary line, reopened with everything kept; the dictionary shows "Used by plan", archiving is refused with the reason; the report by partner with the formula KPI, sorted by it, and the Measures picker;
  - partner: dashboard, reports with the partner KPI column; the picker offers the partner KPI and no staff measures; the KPI admin API answers 403.
  - Walkthrough plan and KPI removed afterwards.

**Fixed during the checks**

- Partner report responses held every value, including staff-only ones (bot clicks, payment fees and staff-only formula KPIs); the page showed only partner columns, but the data was in the response. Partner responses now hold only partner measures and partner KPIs (test added).
- The end-to-end tests' random test IP was set on the page, not on its context, so sign-ins made through `page.request` all came from one address and sometimes hit the 5-a-minute sign-in limit (a different test failed each run). Set on the context now; 16/16 after the change.

**Still open**

- Match-Trader webhooks do not send a payment fee; plans use their own fee % for those sales.
- Formula KPIs are checked per brand but the screens use the default brand only (as everywhere else today).
- Next: step 2.3, tiers, conditions, boosts, simulator and recalculation (they build on these KPIs).

## 2026-12-06: P2 step 2.1, Refferq's leftovers retired

**What changed**

- **Old tables dropped** (migration `0013_retire_refferq_leftovers`):
  - tables: referrals, conversions, payouts, commission_rules, transactions, email_templates, email_logs, scheduled_reports, saved_reports, programs, integration_settings, and their enums;
  - columns: `affiliates.balance_cents`, `clicks.referral_id`, `commissions.conversion_id` and `payout_id`, `ledger_entries.payout_id`, `partner_groups.commission_rate`, and Program Settings' 21 money and Refferq-only fields;
  - Refferq's own commissions (from its conversions, never in the ledger) are deleted first.
  - No code reads an old table now (checked by search; the schema no longer has them, so TypeScript would refuse it).
- **Portal Traders page** (`/affiliate/traders`, API `/api/affiliate/traders`), replacing hand-submitted Referrals:
  - the partner's own traders, newest first, with how they came (link, campaign and s1, or promo code), sign-up and first-purchase dates, purchases, net sales and commission net of reversals;
  - search by trader ID, "Buyers only", 50 per page;
  - only the platform's account ID and country are shown, never a trader's email or name;
  - `/affiliate/referrals` redirects there; the nav item is renamed.
- **Program Settings** rebuilt: programme and product name, website, portal address, company name and logo. Validated (a bad website address is refused with a message), audit-logged (`settings.program_updated`). The commission and payout fields were removed (they were never applied) and the card links to Commission plans and Payouts → Settings.
- **Programs screen removed** (Refferq's multiple programs; nothing used them).
- **Partners added by staff get an invitation** (`partner_invite` email, `/reset-password?invite=partner`) instead of a temporary password shown to staff. Duplicate emails get 409; `partner.created` is audit-logged.
- **Duplicate admin checks removed** from partners, profile, settings, webhooks and five other routes; the proxy and the permission check already do this.
- **Integration key retired**: its three endpoints answer 410 and its table is gone (it was never used, so encrypting it had no value).
- **`create-admin` in the production image**: `scripts/build-cli.mjs` bundles it into one file (`apps/web/cli/create-admin.mjs` in the image).
- Also removed: Refferq's `DatabaseService` (only the seed used it), its OpenAPI file at `/api/docs` (now 410), unused validators, the profile route's currency guess, the integration-key helper. The seed was rewritten (super admin and two active partners, no old tables). Profile now reports traders and buyers.
- Every retired endpoint still checks the permission first, then answers **410** with where to go instead.

**How it was checked**

- Typecheck (12 packages), Biome (no errors), builds of web, API, tracker and connector.
- Migration applied to the dev database; `prisma migrate diff` against the schema is empty.
- Tests: web API 136/136 (new `leftovers.test.ts`: own traders only, totals, filters, redirect, profile, Program Settings validation and audit, the full partner invitation through Mailpit to sign-in, the 410s and their permission checks); ingest 48, stats 9, mail 13, connector 5, API 18, tracker 28; unit tests (11 tasks); end-to-end 15/15 (new `leftovers.spec.ts`).
- One run of the ingest suite failed a postbacks test once (macros, unrelated to this step) while the connector worker was running against the same database; it passed alone and in two full reruns. Probably the worker picking up a queued row; to watch.
- **Production image**: built `apps/web/Dockerfile`; inside it, `node apps/web/cli/create-admin.mjs` created an admin in the dev database (over the compose network) and the invitation arrived in Mailpit. Test account removed.
- **Walkthrough at 800 px** (staff and partner; script in the scratchpad), all screens without sideways overflow or page errors:
  - staff: dashboard (no Programs or Referrals in the menu; `/admin/programs` is 404), Program Settings edit, save and reload, a bad website refused, Add partner → "invitation sent", Traders, Payouts, Integrations, Audit log, the new email's preview;
  - invited partner: email → "Choose your password" page with partner wording → password set → signed in to the portal → empty Traders page;
  - partner with data: dashboard, `/affiliate/referrals` → Traders (2 traders with totals), Buyers only, Payouts, Settings; the retired payouts API answers 410.

**Fixed during the walkthrough**

- Program Settings could not be saved: the page sent back `updatedAt`, which the server refuses. It now sends only the editable fields.
- The dev database's Program Settings row held Refferq's demo values ("BsBot's Affiliate Program", created by the old route's defaults); reset to Funded Beyond's. A fresh database gets Funded Beyond defaults.
- The Traders table hid Purchases, Net sales and Commission off to the side at 800 px. Narrow screens now show one card per trader; the table is used when there is room.
- `/affiliate/referrals` came back as 200 with a client-side redirect; it is now a real redirect.
- The invitation page's button said "Update password"; it now says "Set password" for invitations.

**Still open**

- Kept for later steps: `invoices.payout_id` (2.7), Program Settings' brand colours and terms text (2.6), the unused `CANCELLED`/`CLAWBACK` commission statuses, Refferq's staff webhooks (2.12).
- Many leftover "Test AFFILIATE" partners in the dev database from earlier interrupted test runs.
- Next: step 2.2, KPI dictionary and plan engine v2.

## 2026-12-06: P2 decisions from Funded Beyond

Answers received to three of the P2 questions. Recorded in `../../spec/SPEC.md` §9 and MT-3, `../../spec/REFFERQ-TO-100.md` §7 (steps 4, 6, 7), and `PROJECT.md` §2, §4, §7 and §8.

1. **Sub-affiliate tiers: no restrictions.** Step 2.4 builds:
   - unlimited depth, with a rate per level and an optional rate for all deeper levels;
   - an ancestor table for the tree;
   - cycle checks;
   - a simulator warning when overrides exceed the commission.
2. **Agreement and tax forms: "as per Track360".** The Track360 analysis shows this is done with per-country compliance profiles ("regulations") that list the agreements and documents a partner must complete, reviewed by compliance staff. Step 2.6 builds the same:
   - tax forms (W-9, W-8BEN/-E or local) are required items;
   - a missing one holds payments.
   - The agreement wording is our own, never copied from Track360, and needs Funded Beyond's lawyer before launch.
3. **Currencies: USD by default, any world currency as an option.** Step 2.7 builds:
   - all 162 ISO 4217 codes (from Node's `Intl`, no new dependency);
   - currencies allowed per payout method;
   - ECB rates where published, and finance-entered rates for the rest.

**Found while checking:** agreement acceptance (ONB-2) was planned for P1 but never built. Partners register without accepting an agreement today. It is now part of step 2.6, and existing partners will accept at their next sign-in.

**Still waiting on Funded Beyond:**
- the legal details for invoices (2.7);
- the tracking domain and hosting (2.9);
- Match-Trader sandbox access (2.8).

---

## 2026-12-06: P2 plan written

Asked: "Write the P2 plan". Phase 2 (Track360 depth) is now 13 steps, each with its spec IDs and what "done" means. The full text is in `../../spec/REFFERQ-TO-100.md` §7; the checklist is in `PROJECT.md` §4. Target score after P2: 84/100 (from 64).

**How it was built:** every SPEC requirement tagged P2 (66 rows, including split ones like FIN-3 and REP-2) was listed and checked against what P1 delivered.

- **Already done in P1:** TRK-9, TRK-10 (without languages), TRK-13 (one trader at a time), EVT-9, the FIN-4b hold, COMM-4, BEY-21, most of REP-1, and the Emails and Activity tabs. Partners can already turn on two-step sign-in.
- **P1 leftovers added:**
  - screens that still read Refferq's old tables (Admin → Referrals, analytics, old payout reads, portal Referrals) and the tables themselves;
  - the plain-text integration key;
  - `create-admin` outside the image;
  - Refferq's staff webhooks;
  - `clicks` partitioning.

**Order:** 2.1 retire Refferq's leftovers → 2.2 KPI dictionary and plan engine v2 → 2.3 tiers, conditions, boosts, simulator, recalculation → 2.4 sub-affiliates → 2.5 fraud rules and review queue → 2.6 compliance and onboarding → 2.7 finance depth → 2.8 Match-Trader depth and imports → 2.9 marketing tools and links → 2.10 access and accounts → 2.11 back-office depth → 2.12 notifications and integrations → 2.13 reports depth.

- Money logic comes first, because sub-affiliates, fraud and finance build on it.
- The report engine comes last, because it reports on everything before it.

**Waiting on Funded Beyond (defaults used until answered):**

| Question | Step | Default |
|---|---|---|
| Number of sub-affiliate tiers | 2.4 | 2 |
| Agreement text and tax forms | 2.6 | — |
| Invoice legal details and payout currencies | 2.7 | USD |
| Tracking domain and hosting | 2.9 | — |
| Match-Trader sandbox, for trading data and promo push | 2.8 | built on the simulator first |

**Next:** step 2.1.

---

## 2026-12-06: step 1.10, emails, audit log and security hardening (COMM-1, SEC-1..7)

Asked: "Start step 1.10". The last P1 step: the system now sends its own emails reliably, keeps an audit log that cannot be edited, and is hardened for production. **P1 is complete.**

**Built**

- **Data** (migration `0012_emails_audit_security`): `email_messages` (kind, recipient, status QUEUED/SENT/FAILED/SKIPPED, tries, next try, error, dedupe key, linked user and partner); `audit_logs` gains a shortened IP and new indexes; triggers make the audit log append-only (no update, delete or truncate; only the actor link may be cleared when a user is deleted).
- **`@fb/mail`**: 17 templates in code (HTML and text, brand colours), an outbox (queue, send at once, retry after 1, 5, 30, 120 and 360 minutes, then FAILED), dedupe keys, partner email choices honoured (SKIPPED when turned off), security emails stored without their data. Event emails (new trader, new commission, commission reversed) are queued from processed events no older than 7 days; partner status, payment and payout-method emails from the app.
- **Connector worker**: sends due emails (`EMAILS`), prunes old rate-limit windows every hour.
- **Admin → Emails** (`emails.view`; `emails.manage` to resend and test): totals for 30 days, the log (recipient search, kind and status filters, "Send again" for failed ones), and every system email with a preview (sandboxed frame) and "Send me a test" (to your own address, 5 per 10 minutes). The partner page's Emails tab shows that partner's emails. Refferq's template editor, `/api/test/email`, `lib/email.ts` and `lib/auth-emails.ts` are gone; the old template endpoints answer 410.
- **Admin → Audit log** (`audit.view`): who, action, record, dates; details per entry; shortened IP; "Show more"; CSV (audit-logged itself). Exports of statements and payouts are now logged too.
- **Rate limits (SEC-6)**: one Postgres limiter (`rate_limit_entries`) for Better Auth, applications, postback tests, test emails and data exports; the tracker (120 clicks per IP per minute; over it the visitor still lands) and the API (600 calls per connector per minute; 30 failed calls per IP per minute, 429 with `Retry-After`). IPs are hashed. Refferq's `checkRateLimit` is gone.
- **Browser security (SEC-4)**: CSP with a per-request nonce and `strict-dynamic`, security headers (nosniff, frame denial, referrer, permissions, COOP, HSTS on HTTPS), `X-Powered-By` removed, and a cross-site write check on `/api/*` (403 `CROSS_SITE`).
- **Secrets (SEC-1, SEC-2)**: the integration key is masked in every response; a generated key is returned once and never again.
- **IPs and personal data (SEC-7)**: IPs are shortened (/24, /48) in sessions shown to staff, API usage and the audit log. New permission `privacy.manage`: partner and trader **Personal data** cards (download JSON; erase with a typed confirmation and the rules in PROJECT.md §2); the portal's Settings has "Download my data".
- **`pnpm --filter @fb/web create-admin`**: creates the first super admin and emails the invitation (refuses if one exists, unless `--force`; resends for an invited address).

**Tests**: unit 307 (new: templates 6, security headers, audit redaction), database/API 210 (mail outbox 5: dedupe, choices, backoff to FAILED and resend, security email without its code, limiter; ingest 2 for event emails; API 2 and tracker 1 for rate limits; web `security.test.ts` 16: headers and nonce, CSRF, cookies, email admin, test-send limit, status email and resend, retired endpoints, audit redaction, CSV, append-only, permissions, a sweep of admin responses for secrets, register limit, shortened IPs, partner and trader export and erasure; auth: sign-in code email linked to the account without its code), Playwright 13 (new: email log, preview, audit entry for a status change, no CSP errors). Type-check passes; lint 0 errors (121 warnings, was 129). The permissions test now also finds handlers written as named functions.

**Walked through in the running system** (web, tracker, API, simulator, worker; Chrome at 800 px):

1. Staff: dashboard, Emails (log, filters, failed email, system emails, preview), Audit log (filters, details, CSV), a partner's Details with Personal data (download; erase confirmation), the partner's Emails and Activity tabs, a trader's Personal data, Staff & roles.
2. Partner: dashboard, Settings with "Download my data" (200, a JSON attachment), Payouts; the audit log and the staff privacy endpoints refuse the partner (403).
3. A cross-site POST is refused (403); 0 CSP errors on every page; no console errors, no failed requests, nothing wider than the window.
4. `create-admin`: refused with super admins present; created one with `--force`; the invitation arrived in Mailpit; a second run resent it. The test account was then removed.

**Found and fixed during the walkthrough**

- After setting up two-step sign-in, "Continue to dashboard" sent the user back to the setup page (the client reused a redirect cached before 2FA was on): it now loads the dashboard afresh.
- Admin → Emails at 800 px: the "Send me a test" button spilled out of its card, and long recipient addresses were cut off. Both now wrap.
- Sign-in code emails were not linked to the account, so they were missing from the partner's email history, data export and erasure, and test runs left them behind. They are now linked (a test checks it).
- The connector and API test suites left their event emails in the database; their clean-up removes them now, and the leftover rows were deleted.

**Still open**: Refferq's integration key is still stored in plain text (masked in responses); `email_templates` and `email_logs` are unused and wait to be dropped; `create-admin` runs from a checkout, not the production image; an audit retention period needs a decision. Next: the P2 plan.

---

## 2026-12-06: step 1.9, daily aggregates and core reports (REP-1, 2, 3, 6, 7, PRT-6)

Asked: "Start step 1.9". Reports and both dashboards now read daily totals built from the platform data, and every number can be opened to the rows behind it.

**Built**

- **Data** (migration `0011_daily_stats`): `daily_stats`, one row per UTC day, partner, campaign, sub-ID s1, country and product, with counts (clicks, unique and bot clicks, sign-ups, first purchases, purchases, resets, refunds, chargebacks, passes, funded, trader payouts) and money (revenue, refunds, trader payouts, commission earned, CPA, RevShare, reversed); `stats_state` ("as of", last run, last full run, last error). New indexes on the source tables for finding changed days. Deleting a partner deletes its totals.
- **Shared catalogue** (`@fb/shared/reports`): base and derived measures (net sales, commission after reversals, conversion, first-purchase rate, EPC, average order) with which ones partners see; groupings; which rows each measure comes from; the eight named reports (REP-3).
- **`@fb/stats`**: one SQL per source (clicks, sign-ups, events, commissions, reversals) used both to build the totals and to list the rows behind them. A refresh rebuilds only the days whose rows changed since the last run (10-minute overlap) in one transaction under an advisory lock; the first run builds every day. `reconcile` checks the totals against independent counts of the source rows.
- **Worker**: refreshes every 5 minutes and rebuilds the last 35 days once a night (`STATS_REFRESH`, `STATS_REFRESH_MINUTES`, `STATS_REBUILD_HOUR_UTC`); skips a run if another worker is refreshing.
- **Admin → Reports** (`reports.view`): Daily performance, Partner performance, Campaigns, Sub-IDs, Countries, Products, and the Clicks and Traders lists; period (presets or custom); up to two groupings; measures to choose; filters (partner, campaign, s1, country, product, manager, group, tag) with chips; sortable columns, totals, pages; clicking a value filters by it (or narrows the period); saved views; "Data as of" with "Refresh now"; CSV (`reports.export`, audit-logged, up to 10,000 rows). Each number opens a side sheet with the rows behind it, which can be exported too.
- **Portal → Reports** (PRT-6): the same screen limited to the partner's rows, measures and groupings (no partner, manager, bot clicks, passes, funded or trader payouts); CSV.
- **Dashboards**: KPIs, chart, countries and top partners read the totals; both show "Data as of".
- **Retired**: Refferq's saved reports, scheduled reports, report email and cohort endpoints answer 410. The portal's BETA badge on Reports is gone.

**Decided**: commission counts on the day of the sale that earned it and reversals on the day of the refund, so a day's sales and commission line up; refunds without a product take their order's product; days are UTC; only attributed rows are counted; Refferq's old commissions (no platform event) are left out.

**Tests**: unit 282 (shared 96 with 8 new report catalogue tests), database/API 184 (`@fb/stats` 9 new: totals match the sources measure by measure, row keys, freshness, changed days only, reassignment, two refreshes at once, skip when locked, first full build, partner deletion; web 96 with 13 new report tests: grouping, sorting, filters, CSV and its permission, drill-down, the Traders list, refresh and its cooldown, partner scope, partners kept out of staff reports, dashboard totals, retired endpoints), Playwright 12 (new: an analyst opens a partner's clicks behind a number; the partner sees their own reports without the staff-only ones). Type-check passes, lint 0 errors (129 warnings, was 147). A whole-database reconcile on the dev data matched.

**Walked through in the running system** (web, tracker, API, simulator, worker; Chrome at 800 px):

1. Staff: dashboard, every named report, grouping by country then day, the measures list, a saved view, a partner's clicks opened from a number, "Refresh now", CSV.
2. Partner: dashboard, Daily performance, Campaigns, Countries, Products, CSV; the admin reports API refuses the partner (403).
3. No console errors, no failed requests, nothing wider than the window.

**Found and fixed during the walkthrough**

- Report and drill-down tables wrapped dates, trader IDs and words letter by letter at 800 px: dates, numbers and headers now stay on one line and the table scrolls sideways; text wraps only between words.
- Neither dashboard said when its data was as of: both show "Data as of" now.
- A shared test clean-up failed now and then deleting users with manager history (two delete rules on one row in one statement): the history rows are deleted first.

**Still open**: partners cannot open the rows behind a number (staff only in P1); per-role hidden columns, cohort, scheduled and emailed reports are P2; the portal dashboard's top campaigns and sub-IDs are still counted live; a country map comes later.

---

## 2026-12-05: step 1.8, portal and admin (PRT-1..9, ADM-1..5, 7, 9)

Asked: "Start step 1.8". The partner portal and the back office now run on the platform data (traders, events, commissions, ledger). Refferq's own conversion paths are retired.

**Built**

- **Data** (migration `0010_partner_management`): statuses `REJECTED` and `TERMINATED`; `affiliate_status_changes` (from, to, reason, who) and `affiliate_manager_changes`; partner manager, tags (GIN index), address; staff Telegram and WhatsApp for the manager card; `saved_views`; `short_links` (and `clicks.short_link_id`); `brands.auto_approve_affiliates`; a payment frequency on partner groups.
- **Shared** (`@fb/shared/partners`): allowed status moves (a termination is final), reasons required to suspend, reject or terminate, action labels, tag rules, email choices with defaults, Telegram and phone checks.
- **Admin → Partners (ADM-1, 2, 4, 5):** grid with search and filters (status, manager, group, tag, country, dates), columns with KPIs, sorting, saved views, CSV export, batch status changes; the approval queue tab; auto-approve (Applying makes the partner active straight away when on).
- **Partner profile (ADM-3):** tabs Summary, Details (edit details, manager, group, payment frequency, tags; manager history; payout accounts), Links, Plans, Payments (with the ledger CSV), Traders, Postbacks, Activity and Emails. The tab is kept in the address. Status buttons ask for the reason.
- **Admin → Traders (ADM-7)** replaces Customers (`/admin/customers` redirects): list with filters, and a trader page with the partner and its history, the click, events, trading accounts and commissions. **Reassign** to another partner with a reason (later events credit the new partner; past commissions stay). **Enter an event** (EVT-9): purchase, refund, reset and others, processed like platform events.
- **Admin dashboard (ADM-9):** KPIs for a period against the period before (year to date compares with the same days last year), daily chart, the queues waiting for staff (by permission), top partners and countries.
- **Portal dashboard (PRT-1..3):** period, KPIs against the period before, chart, balance with the next payment date and payout account, manager card (email, Telegram, WhatsApp, photo), top campaigns and sub-IDs, the plan in force, the default link.
- **Portal → Links (PRT-4):** default and direct links; a builder (campaign, landing page checked against the allowed hosts, s1–s5) that makes tracking, direct and **short** links; results per short link, campaign and sub-ID. The tracker's `/s/<code>` resolves short links; direct links work through the site script, which asks the tracker to record the click.
- **Portal → Promo codes (PRT-5)** with their state, discount, dates and usage. **Profile (PRT-9):** details, email choices, links to password/2FA and payout methods.
- **Retired:** `/api/webhook/conversion`, `/api/track/conversion`, `/api/webhook/refund` and `/api/admin/commissions/mature` answer 410 with where to go instead. The portal's "Recent referrals" card is gone.

**Fixed along the way**

- A manual refund did not reverse a commission made from a Match-Trader purchase (the engine looked only in the same source). Manual events now match the same trader's purchase in any source.
- Finance staff got 403 entering manual events: finance now has `referrals.view` (read-only).
- Sub-IDs added to a short link's URL were dropped: they now fill the sub-IDs the link did not store.

**Tests**: unit 271 (shared 88 with 12 new partner tests, web 123 with 5 new period tests), database/API 162 (web 83 with a new partners file covering the grid, statuses, batch, auto-approve, details, activity, saved views, traders, dashboards, portal links, promo codes and account; ingest 42 with reassignment and manual refund tests; tracker 16 with short and direct link tests), Playwright 11 (new: a partner makes a short link; an affiliate manager suspends the partner with a reason; the profile tab is kept in the address; Customers redirects to Traders). Type-check 10/10, lint 0 errors (147 warnings, was 151), format clean.

**Walked through in the running system** (web, tracker, API, simulator, worker; Chrome at 800 px, staff and partner):

1. Staff: dashboard (30 days and year to date, measure switch), Partners grid, every profile tab, Details saved (a tag added), Traders list and trader page, the event and reassign dialogs, `/admin/customers` → Traders.
2. Partner: dashboard, Links (a landing page on another site is refused with the allowed hosts shown; a short link made with a campaign and `s1`), Promo codes, Profile.
3. No console errors, no failed requests, nothing wider than the window.

**Found and fixed during the walkthrough**

- KPI values overflowed their cards at ~800 px: two columns below extra-large screens.
- "new vs $0.00" under a KPI: now "None the period before".
- The short links table was wider than the window: narrower wrapping cells.
- The Customers redirect only worked in the browser: now a server redirect, and the old pages are deleted.

**Also found:** in the e2e tests, `page.setExtraHTTPHeaders` does not reach `page.request`, so API sign-ins share one rate-limit bucket. The new test sets the client IP on the browser context instead; the older tests still pass but could hit the limit when run many times in a row.

**Still open**: partner reports (PRT-6) come with 1.9; the email choices are used by the emails in 1.10; a country map and a risk filter come later; Refferq's `referrals`, `conversions` and `payouts` tables are no longer written and are dropped later.

---

## 2026-12-05: step 1.7, postbacks (API-2, API-3)

Asked: "Start step 1.7". Postbacks are server-to-server calls to a partner's own tracker when their traders sign up, buy or are refunded.

**Built**

- **Data** (migration `0009_postbacks`): `postbacks` (partner, brand, event, method, URL template, campaigns, encrypted secret, active, debug until) and `postback_deliveries` (one per postback and event: status, tries, next try, request, answer code, time, each try, debug answer); `affiliates.postback_amounts`.
- **Shared** (`@fb/shared/postbacks`): the 16 macros, template checks (scheme, port, host, macros only in the path and query, unknown macros), URL rendering (values URL-encoded), the POST body, sample values for tests, secrets, `signPostback`/`verifyPostbackSignature`, and the blocked address ranges.
- **Delivery** (`@fb/ingest`): `queuePostbacks` runs in the event's transaction after the commission is made (sign-up → sign-up; purchase → purchase, plus first purchase if it is the trader's first; reset → purchase; refund or chargeback → refund with the reversed commission as a negative number). Click ID and `s1`–`s5` come only from this partner's click. `deliverDuePostbacks` claims due deliveries with `FOR UPDATE SKIP LOCKED`, sends them signed with a 10 s timeout, checks every resolved address, retries after 1, 5, 30, 120, 360 and 1440 minutes, and keeps the start of the answer in debug mode. The connector worker runs it every tick (`POSTBACKS=off` stops it).
- **Portal → Postbacks**: add, edit, pause, delete; event, method, campaigns, URL with clickable macros and a live example call; secret shown once and rotatable; "Send test"; delivery log with filters, details of each try and "Resend"; macro and signature reference.
- **Admin → Postbacks**: totals (active, waiting, sent and failed in 24 h), delivery log for all partners (tests hidden unless asked), postbacks with pause and debug; "Share sale amounts" and counts on the partner page.
- **Also:** staff webhook test sends used `X-Refferq-*` headers while real sends used `X-Webhook-*`; both now use `X-Webhook-*`. The simulator has a postback receiver for local testing.

**Tests**: shared 76 (new template, rendering, signature and address tests), ingest database tests 40 (11 new: triggers, campaign filter, click macros, amount hiding, retries, 4xx not retried, redirects, blocked addresses, refunds, resend), web API tests 68 (12 new: permissions, validation, secret shown once, test send, rotate, resend, staff pause and debug, sharing). Lint 0 errors, typecheck 10/10, web 180/180, Playwright 10/10.

**Walked through in the running system** (web, tracker, API, simulator, worker; built-in browser):

1. Partner adds a "First purchase" GET postback pointing at the simulator receiver with `{click_id}`, `{s1}`, `{event}`, `{commission}`, `{currency}`, `{order_ref}`; the secret is shown once. "Send test" → 200 in 18 ms.
2. Trader opens `/r/DEMOA53A?s1=walkthrough-s1`, registers and buys the $99 challenge on the simulator. The receiver got one signed call with the click ID, `s1=walkthrough-s1`, payout 14.85 USD and the event ID.
3. Partner adds an "Every purchase" POST postback with debug on. Receiver set to answer 503 once; trader buys the $299 challenge: first try 503, second try exactly one minute later 200. The body had every macro; commission 0.00 (right for the first-purchase-only plan); amount empty; debug answer shown.
4. Receiver set to 404; trader buys the $499 challenge: failed after one try (not retried). "Resend" in the portal → sent.
5. Staff (2FA): Admin → Postbacks shows 2 active, sent and failed counts; tests hidden by default. Partner page: "Share sale amounts" turned on → the next purchase (a $79 reset) sent `amount: 79.00`.

**Found and fixed during the walkthrough**

- The partner's postback table squeezed the URL into a narrow column at ~800 px: now a stacked list.
- The "Example call" box appeared after the first macro click and pushed the chips down, so the next click missed: the box is always there with a fixed minimum height.
- The delivery log table hid the status and the details off-screen at ~800 px: now a wrapping list with an expandable detail panel.
- Macro chips had no accessible name: `aria-label` added.
- The staff Postbacks tab had its Active and Debug switches off-screen at ~800 px: now a stacked list, switches labelled; checked at 800 px (all four switches on-screen).

**Still open**: staff webhooks (API-4) are Refferq's code; a "first purchase" postback cannot be taken back if an earlier purchase arrives late (noted in PROJECT.md).

---

## 2026-12-05: walkthrough of the running system (after step 1.6)

Asked: check step 1.6 and everything built so far by running the affiliate system and using it, and do the same after every step from now on.

**Walked through** (web 3100, tracker 3200, API 3300, Match-Trader simulator 4010, connector worker; built-in browser, staff and partner accounts made for the demo):

1. Partner signs in; staff sign in, are made to set up 2FA, then sign in with an authenticator code.
2. Admin → Integrations: add a Match-Trader connector (simulator), set the token, webhook secret and registration host, activate it; the simulator's webhooks point at the API.
3. Trader side: partner link `/r/<code>` → dev landing page (click stored, registration link decorated by the connector settings) → simulator registration → buy the 50K challenge ($299). The event log shows the sign-up and purchase attributed to the partner; the duplicate webhook delivery was absorbed. A $44.85 commission (15%) appeared, pending 14 days.
4. Portal → Payouts: an invalid wallet is refused; a USDT (TRC-20) wallet is saved, masked, set as default; the "new payout method" email arrives in Mailpit.
5. The commission's maturity date was moved into the past (the only shortcut), and the connector worker matured it.
6. Admin → Payouts: ad hoc cycle → $44.85 under the $50 minimum → approve → **carried** to the next cycle. A second purchase ($99) made no commission, which is right for the default plan (first purchase only). Next ad hoc cycle → adjust +$10 with a reason → $54.85 → approve → export CSV (full wallet for the payer) → mark paid with a reference. Reports (by month, by method), statement, settings save, results import (bad rows reported, an already-paid payment refused).
7. Portal: dashboard, Payouts (paid $54.85, the carried cycle, statement), a second method held for 72 hours.
8. Admin: Partners list and detail, Commission plans, Customers, Staff & roles, Reports, Program Settings, browser console.

**Found and fixed**

- **Refferq's payout writes could pay a partner twice.** `POST /api/admin/payouts` marked APPROVED commissions PAID with an old `payouts` row and no ledger entry; `/payouts/auto` paid out the old balance counter. Both (and PUT/DELETE) now return 410 after the permission check; the read stays for history (`legacyPayoutsGone`).
- **Admin partner detail page** (`/admin/partners/[id]`) rewritten on the platform data. It had shown a blank name and email, a made-up 20% rate, 0 clicks and commissions, and a "Create payout" dialog that used the retired API. Now it shows the profile, clicks, leads, customers, revenue, earnings, paid; the plan in force; the balance by stage; payout accounts (masked, holds); commissions, payments and submitted leads. New `GET /api/admin/affiliates/[id]` (`affiliates.view`).
- **Partners list** showed old Refferq counters (0 leads, revenue fixed at 0, the old balance as earnings, clicks fixed at 0). Now computed from clicks, traders, events and commissions (`lib/partner-stats.ts`).
- **Portal dashboard:** total leads and conversion rate now count attributed traders. The banner said "15% commission on every paid challenge" from Refferq's rule; it now describes the engine plan that pays ("Earn 15% of each new trader's first challenge purchase", `planHeadline`).
- **Admin → Payouts:**
  - After "Run cycle", the payments table could show the previous cycle's rows (a slower stale request won); responses for a cycle that is no longer selected are now dropped.
  - "In approval" counted an adjustment a second time (it is already in the ledger).
  - A carried payment showed "No account".
  - Payout methods showed as raw keys in Reports.
  - "1 payments" and similar.
  - The statement repeated the reference on payment rows and on adjustments.
- **Layout:** on narrower windows (about 800 px) admin and portal pages ran off the right edge (the content area did not shrink next to the sidebar). Card headers with buttons now wrap.
- **Admin dashboard:** removed the made-up "+12%" and "+5" trend badges and the rupee icon on a dollar figure.
- Email subject and heading say "payout method" like the portal; the connector log says how many synced events were already received.

**Checked**

- Lint 0 errors. Typecheck 10/10. Build passes.
- Unit tests: web 108 (+1: plan headline), engine 21, shared 33, platforms 19, tracker 16, ingest 4.
- Database/API tests: web 56 (+2: retired payout endpoints; partner detail and list totals; plus an assertion that "in approval" leaves adjustments out), ingest 29, api 16, connector 5, tracker 11.
- Playwright 10/10. The sign-up test now expects the engine plan's wording on the banner.
- The fixes were checked again in the browser after rebuilding.

**Open**

- Refferq data still behind some screens, for step 1.8:
  - the admin dashboard (revenue, leads, top partners);
  - Customers (submitted leads only, not traders);
  - the portal's "Recent referrals";
  - Program Settings' commission rules, minimum payout and hold period, which the engine does not use.
- The sidebar uses buttons rather than links (no "open in new tab"), also for 1.8.
- Two back-to-back Playwright runs within a minute can trip the 2FA verify limit (5 a minute) for some tests; a single run passes.
- Demo data was left in the development database for further clicking around: `demo-staff-…` and `demo-partner-…@fb.test`, the simulator connector, and two cycles. Sign-ins are in the session scratchpad, not in the repository.

---

## 2026-12-05: P1 step 1.6, ledger and payment cycle

Asked: start step 1.6 (SPEC FIN-1..5, FIN-10: single-stage approval, all payout methods, saved payout accounts, CSV export and mark-paid).

**Changed**

- **Migration `0008_payment_cycle`:**
  - `payment_cycles` (brand, frequency, label unique per brand and frequency, cutoff, OPEN/CLOSED, who ran it; null = the scheduler) and `payments` (one per cycle and affiliate: status, collected commissions, adjustments, amount, fee, payout currency and amount, account used with its method and masked preview copied, reference, note, hold reason, who approved and paid, when exported).
  - `affiliates.payment_frequency` (MONTHLY default, WEEKLY, ADHOC); `brands.payment_cycle_day` (1–28), `payment_cycle_weekday` (1–7), `payout_account_hold_hours` (default 72).
  - `commissions.payment_id` and `ledger_entries.payment_id`.
  - CHECK constraints: amounts, currency format, and an approved, paid or failed payment must have an amount, a method and an approval time; a paid one a paid time.
- **`@fb/engine`:**
  - `cycle.ts` (pure, unit-tested): due cycle and label for monthly and weekly cycles (ISO weeks across year ends), next payment date, ad hoc labels, fee rules (fixed + %, paid by the company or the affiliate), why a payment carries over.
  - `payments.ts`: `closeCycle` / `closeDueCycles`, `previewPayment`, `approvePayment` (commissions to the ledger net of refunds, negative balance written off, then APPROVED to the default account, CARRIED, or ON_HOLD if the account is still held), `holdPayment`, `releasePayment`, `movePayment`, `rejectPayment`, `adjustPayment` (amount or override), `markPaid`, `markFailed`, `balanceSummary`. Each locks the affiliate first.
  - Refund reversals now lock the purchase's commissions, so a refund and an approval of the same commission cannot interleave.
  - `writeOffNegative` (the carry-negative rule inside a transaction that already holds the lock).
- **Connector worker:** step 7 closes the due cycles (`PAYMENT_CYCLES=off` turns it off; set in `local.env` and in the worker tests because they share the database).
- **Admin APIs** (permission-checked, audit-logged): `payment-cycles` (list; run due or ad hoc by referral codes), `payments` (list with previews and totals; approve many), `payments/[id]` (detail; approve, hold, release, move, reject, adjust, override), `payments/[id]/execution` (mark paid or failed, `payouts.execute`), `payments/export` (batch CSV with full details, `payouts.execute`), `payments/import` (results CSV), `payments/summary` (FIN-10 liabilities, paid by month and method), `payments/statement` (JSON or CSV), `payments/frequency`, `payment-settings` (`settings.view` / `settings.manage`).
- **Portal APIs:** `affiliate/balance`, `affiliate/statement` (JSON or CSV), `affiliate/payout-methods` (on and open to the partner's country, with the form), `affiliate/payout-accounts` (+ `[id]`: default, rename, remove; not while an approved payment uses it). New accounts after the first, or once payments exist, are held; every new account is announced by email.
- **Pages:** Admin → Payouts rebuilt (summary, cycles and approval, To send with export and upload, reports and statement, settings). Portal → Payouts rebuilt (balance by stage, next payment date, payout methods, payments, statement). The portal dashboard's balance cards read the ledger.
- `lib/csv.ts`: RFC 4180 writer and parser with a formula-injection guard.
- Test clean-up also removes payments and their empty cycles.

**Checked**

- Lint 0 errors (157 warnings, all in Refferq's older pages). Typecheck and build pass for every package.
- Unit tests: engine 21 (7 new), web 107 (3 CSV tests, plus the "every admin route starts with a permission check" test now covering the 10 new admin route files), shared 33, platforms 19, tracker 16, ingest 4.
- Database tests:
  - ingest 29. The 4 new payment tests cover: collect → partial refund in approval → adjust → approve into the ledger → paid → failed → collected again with the next commission; no account and under-minimum carry; a held new account → ON_HOLD → release → approve; hold, move to next cycle, override, reject; a negative balance written off; the scheduler closing a brand's monthly and weekly cycles once.
  - web 54, including 4 new: payout methods and accounts in the portal (validation, hold, default, other partners' accounts); an ad hoc cycle through hold, adjust, approve, export (full details, audit log), upload of results, statements, balances, summary, mark failed; settings and frequency; staff vs partner APIs.
  - api 16, connector 5, tracker 11.
- Playwright 10. New: a partner adds a USDT wallet in the portal; finance staff run an ad hoc cycle, approve and mark it paid with a reference; the partner sees it paid and in the statement.
- A fresh database from migrations 0001–0008 matches the schema.
- Docker images for the API, connector and web build.

**Open**

- Multi-stage approval (Risk → Marketing → Finance), payment requests (FIN-6), self-billing invoices (FIN-7), split payments and paying in other currencies are P2.
- Refferq's old payout APIs and `affiliates.balance_cents` are still there; they go with the old conversion webhook in 1.8.
- Delivering challenge credit through Match-Trader is manual until the platform integration supports it.

---

## 2026-12-04: P1 step 1.5, commission engine v1

Asked: start step 1.5 (SPEC COM-1..9, COM-12).

**Changed**

- **Migration `0007_commission_engine`:**
  - Refferq's `commissions` table is now also the engine's: event, trader, plan, plan version, tier, kind (CPA or REVSHARE), revenue base, reversed amount, how it was worked out (`calc`) and a reason. Conversion and user became optional; one commission per (event, tier, kind).
  - Lifecycle statuses READY, IN_APPROVAL, REJECTED and REVERSED (COM-7).
  - New `commission_reversals` table: one row per commission per refund or chargeback.
  - Also new: `brands.commission_hold_days` (default 14), `affiliates.country`, country plan assignments.
  - CHECK constraints for all of it, and the brand default plan ("15% of the first purchase", from 2026-01-01).
- **`@fb/engine`** (new package):
  - Pure rules, all unit-tested: exact percentage maths (integers, half up); product rule matching (product, then type + size, then type); qualification (minimum amount, allowed or blocked countries, product types or products, days from click or signup to the first purchase); CPA, RevShare and Hybrid with scope and duration; the plan in force (campaign → affiliate → group → country → default, with dates and "new traders only"); proportional reversal; carry-negative write-off.
  - Database side:
    - `applyEvent`: commissions for a purchase or reset, or reversals for a refund or chargeback. CPA and first-purchase RevShare are paid once per trader.
    - `matureCommissions`: PENDING → READY when the hold ends.
    - `rejectCommission`.
    - `settleNegativeBalance` (COM-12, for the payment cycle).
- **`@fb/ingest`:**
  - The engine runs inside each event's transaction, including for events attached to a trader later (retroactive attribution). A refund that was processed before its purchase was attributed is applied when the purchase gets its commissions.
  - Fixed a race: two first events of a new trader at once could fail on the trader's unique key; the second now retries.
- **Connector worker:** each tick also moves held commissions to READY.
- **Admin → Commission plans** (`/admin/plans`, nav "Commission plans"):
  - Plans: CPA, RevShare and Hybrid; scope and duration; hold days; carry negative; qualification; per-product rates. Every change bumps the version, and a plan in use cannot be archived.
  - Assignments: by campaign, affiliate (ID or referral code), partner group, country or brand default, with a start date, "existing traders too" and history. A new assignment ends the previous one; a later one blocks an earlier start.
  - The default hold period.
  - Commissions: status filter and search, totals per status, Reject with a reason.
  - New APIs: `api/admin/plans`, `…/[id]`, `api/admin/plan-assignments`, `…/[id]`, `api/admin/commissions`, `…/[id]/reject`, `api/admin/commission-settings`. All are permission-checked and audit-logged.
- Refferq's maturing route now only touches its own old rows; the admin commissions report copes with engine rows (no conversion).
- Wiring: `@fb/engine` in the web app (transpiled), the API and connector images, and the web image's install step.

**Checked**

- Lint 0 errors (157 warnings, all in Refferq's older pages). Typecheck and build pass for every package.
- Unit tests: engine 14 (new), web 94, shared 33, platforms 19, tracker 16, ingest 4.
- Database tests:
  - ingest 25. The 9 new commission tests cover: the default plan with its hold and idempotency; Hybrid with a per-product rate, and resets; qualification; plan choice by campaign, affiliate, group and country with dates and grandfathering; partial refund then chargeback → REVERSED; clawback of a paid commission in the ledger; a refund before attribution; hold maturity and reject; carry negative.
  - web 50, including 4 new plans and commissions API tests (validation, versions, assignment history and conflicts, archive guard, live commissions, reject, hold setting, permissions).
  - api 16, connector 5, tracker 11.
- Playwright 9:
  - The full Match-Trader path now also checks the default-plan commission ($44.85 PENDING on a $299 purchase).
  - New: staff create a Hybrid plan with a product rule in the UI and assign it to an affiliate.
- A fresh database from migrations 0001–0007 matches the schema.
- Docker images for the API, connector and web build.

**Open**

- Approval, ledger credit and payment of READY commissions are step 1.6 (done 2026-12-05).
- Refferq's old conversion webhook still makes its own commissions; it is retired in 1.8. Do not feed one sale to both.
- Recalculating past commissions after a plan change, the commission simulator (COM-15), tiers and milestones are P2.
- The real deals from Funded Beyond (SPEC §9 questions 2–4); the default plan applies until then.

---

## 2026-12-04: P1 step 1.4, Events API and Match-Trader connector (simulator first)

Asked: start step 1.4 (SPEC EVT-1..6, 10, 11; MTR-1..3, 5..7, 9, 10).

**Changed**

- **Migration `0006_ingestion`:** sync runs can be `QUEUED` ("Sync now"); `events.trader_platform`; new `fx_rates` table (US dollars per unit per day, checked currency code and positive rate).
- **`@fb/ingest`** (new package), one pipeline for every source:
  - `ingestEvent`: stored once per (brand, source, type, external ID); a duplicate returns the first result. Payloads are kept without personal data; the email only as a SHA-256 hash.
  - `processEvent`, in one transaction with the trader row locked: trader per platform; attribution with `attribute()` at the event's time (click, partner code, promo code; lifetime binding; inactive affiliates ignored; self-referral → IGNORED); currency conversion at the event date (rates up to 7 days old); product and trading-account linking; first purchase by occurrence time.
  - Out-of-order fixes: a late signup with the click attributes the trader's purchases after the click; earlier purchases before a promo code stay unattributed; refunds and chargebacks wait for their purchase and follow its affiliate and currency.
  - `processPending` retries waiting events and marks them FAILED after 7 days. ECB rate parser; `queueSyncRun` with an advisory lock; connector credential helpers (encrypted, bound to the connector).
- **`@fb/platforms`:** the Match-Trader adapter is now a folder: record shapes (assumptions marked), mapping, REST client with retries and paging, sync, webhook signing. Events API request signing (`signEventsRequest` / `verifyEventsSignature`).
- **`apps/api`** (new): `POST /v1/events` (signed, idempotent, up to 100 events, OpenAPI 3.1), `POST /webhooks/<platform>/<connector>`, `/openapi.json`, `/health`. Dependencies added: `@hono/zod-openapi` 1.6.4 (MIT; pulls `@asteasolutions/zod-to-openapi` and `openapi3-ts`, both MIT).
- **`apps/connector`** (new): the worker (`dist/worker.mjs`) and the Match-Trader simulator (`dist/simulator.mjs`).
- **Web admin → Integrations** (`/admin/integrations`, permission `integrations.view`; changes need `integrations.manage`, the event log `events.view`): connectors, event log, sync runs. New APIs `api/admin/integrations`, `…/[id]`, `…/[id]/sync`, `…/[id]/runs`, `api/admin/events`, `…/[id]`, `…/[id]/retry`, all audit-logged.
- Tracker dev landing: a link to the simulator's registration page.
- Wiring: Dockerfiles for `api` and `connector`; compose services `api`, `connector` (profile `app`) and `mt-simulator` (profile `sim`); CI starts the API and simulator and runs the ingest, API and connector database tests; `.env.example` has the new settings; `NEXT_PUBLIC_API_URL` for the admin.

**Checked**

- Lint 0 errors (157 warnings, all in Refferq's older pages); typecheck and build pass for every package.
- Unit tests: platforms 19 (new: Match-Trader mapping, webhook signatures, client retries and paging), ingest 4, shared 33, tracker 16, web 87.
- Database tests: ingest 16 (duplicates, lifetime binding, promo code vs click, bots and expired clicks, self-referral, out-of-order arrival, first purchase, refunds waiting for purchases, currency waiting for a rate and giving up, trading accounts, 9 parallel events for one trader); API 16 (signature checks: missing, unknown, paused, wrong secret, old, malformed, altered body; validation errors; idempotency; webhooks); connector 5 (simulator sync, 429/503 retries and a 401 failure, shuffled and duplicated webhooks through the API, registration page, worker scheduling and stale runs); tracker 11; web 46 (new: Integrations admin and permissions, secret shown once and accepted by the live API, rotation).
- Playwright 8 (new: partner link → tracker → website → simulator registration and checkout → webhooks (each sent twice) → one trader attributed with signup and first purchase → visible in Admin → Integrations, without the email).
- A fresh database from migrations 0001–0006 matches the schema.
- Docker images for the API, connector and tracker build (about 735 MB each); the API image answers `/health` and `/openapi.json`, and the simulator from the connector image refuses requests without its token.

**Open**

- Real Match-Trader record shapes, paths and webhook signature to confirm on the sandbox (MTR-9); registration parameters still unconfirmed (MTR-1).
- No admin page for exchange rates yet (ECB fetch or direct rows).
- The commission engine (1.5) will read `events`; until then the old Refferq conversion flow still runs beside it.

---

## 2026-12-04: Pluggable trading platforms (follow-up to step 1.3)

Asked: check how Track360 passes the click to the trading platform, and make it possible to add platforms besides Match-Trader later.

**Found**

- **Track360** (from our own reverse-engineering notes, `../../Track360-REA/REPORT.md` §5): each product has a URL pattern with macros (`{affid}`, `{campaign}`, `{clickid}`), e.g. `?aff={affid}&c={campaign}&cid={clickid}`. The broker's CRM or platform keeps those values, and conversions come back through ETL connectors or an inbound events API. Track360 does not rely on a site script.
- **Match-Trader** (public docs, 2026-12-04):
  - Account creation (Broker API v2, legacy Broker API, CRM-API marketing page) shows no affiliate, click or UTM field. Registration-page query parameters are not documented.
  - Lead source fields seen only in legacy webhook payloads: `leadDetails.source`, `accountInfo.leadDetails.source`. Broker API v2 trading accounts have a free-text `remarks`.
  - Broker API v2 has no webhooks (gRPC streams only); the legacy Broker API is deprecated at the end of 2026; the CRM-API offers webhooks or gRPC for CRM events. Shared sandbox: `broker-api-v2-mtruat.match-trade.com`.
  - Track360 is listed in Match-Trader's ecosystem, but how it receives data is not documented.

**Changed**

- New package **`@fb/platforms`**:
  - `PlatformAdapter` contract: key, name, how events arrive (webhook, stream, poll, push), the default registration hand-off, where the platform may keep the click (`attributionFields`), whether that is verified, and `normalize()` for events (filled in step 1.4).
  - Registration hand-off: hosts plus query parameters as templates with macros `{click_id}`, `{ref}`, `{campaign}`, `{creative}`, `{s1}`–`{s5}`. Validated with zod; empty values are left off; existing parameters are kept.
  - Attribution reader: finds our click ID or partner code in a bare value, a query string or `key:value` notes; only values shaped like our click IDs are taken.
  - Adapters: Match-Trader (marked unverified; default parameters `fbp_cid`, `fbp_ref` and UTM, reads `leadDetails.source` and `remarks`) and our Events API. Adding a platform = one adapter file plus one line in `registry.ts`.
- **Migration `0005_platforms`** (hand-written; Prisma's draft dropped the columns): `connectors.type` → `platform`, `events.source` → a key; `traders.platform` and `trading_accounts.platform` added; trader and account IDs now unique per platform; CHECK constraints on the key format; the `ConnectorType` and `EventSource` enums are gone.
- **Tracker:** loads each non-disabled connector's hand-off (its `settings.registration`, else the platform default); a direct link to a registration page (`url=`) gets that platform's parameters filled from the click; registration hosts are allowed deep links; `/t.js` carries the same rules, so the website needs no change per platform (`data-decorate-hosts` still works for extra pages). Unknown platforms and bad settings are skipped with a warning. New `TRACKER_SETTINGS_CACHE_SECONDS` (default 60; CI uses 0).
- Admin "Click tracking" card: the script tag no longer needs hosts.

**Checked**

- Lint 0 errors; typecheck and build pass for all six packages.
- Unit tests: 8 new in `@fb/platforms`, 33 shared, 16 tracker, 80 web.
- Tracker database tests: 11 (new: connector hand-off on a direct registration link, disabled and unknown-platform connectors ignored, rule in `/t.js`).
- Web API tests 42 (data-model test now covers per-platform trader IDs and the key check). Playwright 7 (new: the site script decorates a link with a connector's parameters).
- A fresh database from migrations 0001–0005 matches the schema.

**Open**

- Confirm on the Match-Trader sandbox which registration parameters are stored, and whether CRM-API webhooks carry them (MTR-1). Until then the Events API hand-off from the website is the dependable route.

---

## 2026-12-04: P1 step 1.3, the tracker service

**Changed**

- **Migration `0004_tracking`** (hand-written, so the existing click row is kept):
  - `referral_clicks` renamed to `clicks`. The raw `ip_address` column is gone. New columns: campaign, creative, sub-IDs `s1`–`s5`, IP hash and prefix, country, device, OS, browser, landing URL, unique flag, bot flag and reason.
  - `campaigns`: a partner's named traffic sources (`c=<key>` in links), unique per partner, with a URL-safe key check.
  - Brand tracking settings: landing URL, allowed redirect hosts, attribution window (1–365 days, default 60), model (last or first click), promo code beats click (default yes), duplicate-click window (0–1440 minutes, default 30).
  - Coupons get a foreign key to their partner. Plan assignments can target a campaign.
- **`@fb/shared/tracking`:** parameter and cookie names, sub-ID cleaning, link builder, campaign keys, the redirect allow-check, and `attribute()`: lifetime binding first, then promo code vs click by the brand setting, then a valid click, promo code, referral code. A click does not count if it is a bot, outside the window or in the future.
- **`apps/tracker`** (Hono on `@hono/node-server`, port 3200; esbuild bundle; own Dockerfile):
  - `GET /r/<code>`: looks up an active partner; reads campaign, creative, sub-IDs and deep link; records the click; redirects (302, `no-store`) to the landing page with `fbp_cid` and `fbp_ref` and sets both cookies (Lax, `Secure` in production, optional `TRACKER_COOKIE_DOMAIN`). Unknown or inactive partners and errors still land on the website.
  - Bots (crawler, link-preview, script and headless user agents, no user agent, configured data-centre ranges) are stored with a reason but get no click ID or cookies. Prefetches get a 503 so the real click is recorded; HEAD requests redirect without recording.
  - First-click brands keep a still-valid earlier click (cookie) and still record the new click for reports.
  - `GET /t.js`: the site script (window from the brand). `GET /health`. `GET /_dev/landing`: a stand-in website page, not served in production.
  - Own small user-agent reader and IPv4/IPv6 range code; no new licence risks (Hono, esbuild and tsx are MIT).
- **Web app:** `/r/<code>` forwards to the tracker with the same query. The conversion webhook takes `click_id` (old `attribution_key` still accepted) and ignores bot clicks. Click counts exclude bots. The admin program settings page has a new "Click tracking" card. Removed: `refferq-tracker.js`, `lib/fraud-detection.ts`, `/api/track/referral`, unused click helpers.
- **Config:** `.env.example` has the tracker settings. `IP_HASH_SECRET`, `TRACKER_URL` and `NEXT_PUBLIC_TRACKER_URL` were added to `local.env` (secret not printed). CI makes a random secret, starts the tracker and runs its tests. `docker compose --profile app` now starts the tracker too. `dist/` folders are git-ignored.
- `spec/REFFERQ-TO-100.md` said the tracker would use Fastify; corrected to Hono (as decided in STACK.md).

**Checked**

- `pnpm lint`: 0 errors. Typecheck and build pass for all five packages.
- Unit tests: 33 in `@fb/shared` (8 new for tracking), 16 in `@fb/tracker` (IP parsing, hashing, ranges, client IP without trusting forged headers, user agents, bots, prefetch), 80 in `@fb/web`.
- Tracker database tests (10): click recording, no raw IP stored, cookies, UTM pass-through, unknown/inactive partners, deep-link allow-list, duplicate clicks, bots, prefetch/HEAD, last vs first click including an expired click, creatives, `/t.js`, `/health`.
- Web API tests: 42 pass, now through the running tracker (portal link forwards; webhook attributes by click ID).
- Playwright: 6 pass, including the new one: tracking link → dev landing page → cookies set, registration link and hidden form fields filled, click stored.
- Tracker Docker image builds; the container answered `/health`, redirected an unknown code and hid the dev page in production mode.
- A scratch database built from migrations 0001–0004 matches the schema (empty diff).

**Open**

- Match-Trader's registration parameter names for the click ID (MTR-1): the script can rename them with `data-click-param` / `data-ref-param`.
- Purchase-time attribution moves into the Events API (step 1.4).
- Click table partitioning; tracker image size.

---

## 2026-12-04: P1 step 1.2, the core data model

**Changed**

- **Migration `0003_core_data_model`.** It is generated by Prisma, plus SQL that Prisma cannot express. New tables:
  - `brands` (ROL-4). One brand, `fb`, created by the migration. `brand_id` was added to users, affiliates, clicks, commissions, payouts, partner groups, programs, coupons and resources, and is on every new root table. Child rows belong to a brand through their parent.
  - `traders`: one per platform trader ID per brand. Email is stored only as a hash. Each trader has an attribution method and click.
  - `trader_attributions`: every change of a trader's affiliate.
  - `products`: the challenge catalogue (type, steps, account size, price).
  - `events`: every platform event (signup, purchase, refund, chargeback, stage events, trader payout).
    - The unique key is brand + source + type + external ID; this is the idempotency rule of EVT-4.
    - Each event stores the raw payload, FX rate, net base amount, status (including UNATTRIBUTED) and error.
  - `trading_accounts`: per challenge stage.
  - `commission_plans` (CPA, RevShare, Hybrid; scope, duration, qualification rules, hold days, carry negative, version), plus:
    - `commission_plan_product_rules`: per product, or per type and size;
    - `plan_assignments`: per affiliate, per partner group, or brand default, with effective dates.
  - `ledger_entries`:
    - signed amounts, with base and payout currency;
    - **append-only**: a trigger refuses UPDATE, DELETE and TRUNCATE. The one exception is a delete inside a transaction that sets `fb.ledger_maintenance`, used only by test clean-up;
    - an affiliate with entries cannot be deleted.
  - `payout_methods`: per-brand settings for the 14 launch methods (on/off, countries, currencies, minimum, fee rule, processing days).
  - `affiliate_payout_accounts`: encrypted details, a masked preview and a default flag.
  - `connectors` (Match-Trader or Events API; simulator, sandbox or live; encrypted write-only credentials) and `sync_runs` (kind, status, counts, first errors).
- **CHECK constraints:**
  - money cannot be negative;
  - RevShare is 0–100%;
  - each plan type must have its rates;
  - a plan assignment has at most one target and a valid date window;
  - ledger signs match the entry type, for example a payment is negative.
- **`@fb/shared/payout-methods`:** the details form for each method, with real checks:
  - IBAN mod-97;
  - SWIFT/BIC;
  - Tron Base58Check;
  - Bitcoin legacy, script, SegWit (bech32) and Taproot (bech32m);
  - Ethereum address shape. The EIP-55 mixed-case checksum needs Keccak, which Node lacks, so it is not checked.
  - Details are normalised and masked.
- **`@fb/shared/secret-box`:** AES-256-GCM encryption.
  - Each value is bound to its row as associated data, so a copied ciphertext will not decrypt.
  - Keys come from `DATA_ENCRYPTION_KEYS`: the first key encrypts, and every listed key decrypts, so keys can be rotated.
  - A key was generated into `local.env` (not printed) and is documented in `.env.example`. CI creates a random one per run.
- **Web helpers:**
  - `lib/payout-accounts.ts` checks, encrypts and saves an account, keeping exactly one default;
  - `lib/ledger.ts` returns the balance as the sum of the entries.
- `DEFAULT_BRAND_ID` is exported from `@fb/db`. `.env.example` now names the real dev database (`fb_affiliates_p0`).

**Checked**

- `pnpm lint`: 0 errors. Typecheck and build pass.
- Unit tests: 25 in `@fb/shared` (14 new: payout checks with real address and IBAN test vectors, encryption, tampering, key rotation) and 80 in `@fb/web`.
- Database tests (`tests/api/data-model.test.ts`, 12 tests):
  - brand defaults;
  - unique traders;
  - event idempotency, and the same ID from another source or type is accepted;
  - unattributed events are kept;
  - negative money is refused;
  - plan type and rate checks; one target per assignment, and date windows;
  - the ledger balance, signs, and refused UPDATE, DELETE and TRUNCATE;
  - an affiliate with ledger history cannot be deleted;
  - all 14 payout methods are present;
  - payout details are encrypted in the database (the raw column does not contain the address), masked and decryptable, and fail on another affiliate's row; there is one default; bad IBANs and disabled methods are refused;
  - connector sync runs.
- All API tests (42) and browser tests (5) pass against the rebuilt app.
- The three migrations applied to an **empty scratch database** give a schema identical to `schema.prisma`: 14 payout methods, the `fb` brand and both ledger triggers. The scratch database was dropped.

**Open**

- The app still runs on Refferq's referrals, conversions, commissions and payouts. The new tables are filled from step 1.3 (tracker) and 1.4 (Events API and Match-Trader). The engine (1.5) and ledger cycle (1.6) switch money over.
- Campaign-level plan overrides arrive with campaigns in the tracker step (1.3).
- Ethereum EIP-55 checksum validation needs a Keccak-256 implementation (a small dependency) if wanted.

---

## 2026-12-04: Phase 1 started; step 1.1 roles and permissions

**Plan**

- P1 checklist added to `PROJECT.md` (10 steps with spec IDs, from `spec/REFFERQ-TO-100.md` §6).
- `brand_id` on every record (ROL-4) moved to step 1.2, where the data model changes anyway.

**Changed**

- **New package `@fb/shared`** (`packages/shared`). It holds the permission catalogue (`src/permissions.ts`):
  - 36 staff permissions and 10 partner-portal permissions, named `area.action`;
  - 6 fixed staff roles: super admin, affiliate manager, risk and compliance, marketing, finance, analyst (read-only);
  - 2 affiliate roles: partner account owner and partner team member;
  - roles can include other roles and exclude permissions (ROL-1); staff and affiliate roles cannot mix (ROL-2); every staff role requires 2FA (ROL-5).
- **Database:** migration `0002_staff_roles` adds `users.staff_role`; existing admins became `super_admin`. Refferq's `team_members` table and its two enums were dropped. That list never created accounts or sent invites (it was empty).
- **Enforcement (SEC-8):**
  - the proxy passes the verified staff role to handlers as `x-user-staff-role` and strips any copy sent by the client;
  - all 85 handlers in the 34 `api/admin/*` and `api/test/*` route files now start with `requirePermission(request, '<permission>')` (`lib/permissions.ts`);
  - batch status changes on affiliates also need `affiliates.approve`;
  - a staff account with no role gets 403 `NO_STAFF_ROLE`.
- **Pages:** the proxy sends staff back to `/admin` from pages their role cannot open (`lib/admin-access.ts`), with a toast. The sidebar hides those links and shows the role under the user's name. The fake "3" notification count was removed.
- **Staff & roles page** (`/admin/team`, `api/admin/team`), rebuilt:
  - lists staff with role, status, 2FA and last sign-in;
  - invites by email: Better Auth's reset link with an invite email, then 2FA on first sign-in;
  - changes a role, takes effect at once;
  - suspends (signs the member out everywhere) or reactivates, and resends invites;
  - guards: you cannot change your own role or status; there is always at least one active super admin; every change is in the audit log.
- `/api/auth/me` returns `staffRole`, `staffRoleLabel` and `permissions`.
- The seed and `createCredentialUser` give new admins the `super_admin` role.
- CI runs `pnpm test` (unit tests in every package). The Dockerfile copies the new package's manifest.

**Fixed (found while testing)**

- **Admin payouts list never loaded** (500): it selected `name`/`email` on the affiliate, but those are on the user. A `(prisma as any)` cast hid the error from the compiler.
- **Creating a payout always failed:** the required `userId` (the payee) was never set. Also hidden by the cast.
- All `(prisma as any)` casts were removed (payouts, refunds, transactions). The compiler now checks those queries; the others had no hidden errors.

**Checked**

- `pnpm lint`: 0 errors. Typecheck passes and the build is clean.
- Unit tests: 11 in `@fb/shared` and 80 in `@fb/web`. They include a test that fails if any admin API handler does not start with a permission check, or names a permission that is not in the catalogue, and a test that every admin page has a permission.
- API tests: 30, 10 of them new for roles. They are run against the app on :3100 with real accounts that have 2FA on:
  - analyst reads but cannot create payouts or change settings;
  - finance pays but cannot change settings or creatives; marketing cannot see payouts;
  - a spoofed role header is ignored; a staff account with no role is refused;
  - the full invite flow: the email, the link, setting a password, and 2FA being required;
  - a role change takes effect at once; suspending revokes sessions;
  - self-change, duplicate and invalid-role requests are refused.
- Browser tests: 5 (new: a marketing user's sidebar hides Payouts and Staff, and typing `/admin/payouts` returns to the dashboard).
- Screenshots of the Staff & roles page and the invite dialog were checked.

**Open**

- Partner sub-user accounts (the affiliate roles exist in the catalogue) come with the portal work in step 1.8.
- The roles editor (custom roles) is P2. Data scope (ROL-3) is P2. IP allowlist (ROL-6) is P3.
- Invite links expire after 1 hour (Better Auth's reset-token lifetime). Expired invites can be re-sent from the page.
- Older handlers still repeat Refferq's own `role === 'ADMIN'` lookups after the permission check. These are harmless and are removed as each module is rebuilt.

---

## 2026-12-04: Brand theme applied (from the registered logos)

**Changed**

- **Colours** in `packages/ui/src/tokens.css`, taken from the logo SVGs, since the kit has no colour guide:
  - primary is the icon navy `#1D3266`;
  - text is the wordmark navy `#0A1F3D`;
  - greys, borders and the sidebar are tinted with the navy;
  - status and chart colours were chosen to sit with it;
  - there is also a matching dark theme.
- **Logos:**
  - copied unchanged to `apps/web/public/brand/`;
  - `components/brand/logo.tsx` provides `BrandMark` and `BrandLockup`;
  - shown on the sign-in, apply, password and security pages (lockup), in the admin and partner sidebars (square mark), and in emails (PNG lockup, absolute URL);
  - the site icon and Apple touch icon are the registered square mark.
- **Font:** Inter, self-hosted through `@fontsource-variable/inter` (OFL-1.1, recorded in `THIRD_PARTY_NOTICES.md` and `spec/STACK.md`). The runtime call to Google Fonts is gone. The wordmark is outlined artwork, so the brand typeface is unknown.
- **Emails:** Refferq's purple and green gradients replaced with the navy gradient; the white logo sits in the email headers. Brand values for emails live in `lib/brand.ts`.
- **Partner dashboard:** the banner changed from emerald/teal to the brand navy gradient.
- **Metadata:** title template and `themeColor`.
- Biome skips the brand artwork files, which must stay unchanged.

**Fixed**

- `app/layout.tsx` overrode `--primary` from the program setting `brandButtonColor` in Tailwind 3 format (`0 0% 0%`). That is invalid under Tailwind 4. No program settings row exists yet, so it never showed; after the first save, every primary button would have lost its colour. The override is removed. The layout is also no longer async and no longer queries the database on every page.
- `next build` logged Better Auth's "default secret" error four times, because Turbo's strict env mode hides the secret. `lib/auth.ts` now uses a placeholder only while `next build` runs. The Dockerfile no longer needs its own placeholder.

**Checked**

- Lint reports 0 errors; type-check and build pass with no auth errors.
- All tests pass: 40 unit, 20 API and 4 Playwright.
- Screenshots of the sign-in page, the partner dashboard (seed partner) and the staff 2FA page (seed admin) were reviewed. The seed passwords were read from `local.env` by the script and never printed.
- `/icon.svg` and `/apple-icon.png` are served and linked in the page head.
- A real sign-in-code email in Mailpit carries the logo, and its URL loads.

**Open**

- A brand font and colour guide, if Funded Beyond has them.
- About 180 hard-coded palette colours remain in Refferq's older pages (mostly status colours). They are converted to tokens as those pages are rebuilt.
- The admin dashboard was not screenshotted, because it needs a 2FA sign-in. Its sidebar uses the same `BrandMark` component, and the e2e test reaches it.

## 2026-12-04: Phase 0, part 3 (lint, Tailwind 4, production image, CI). Phase 0 complete

**Changed**

- **Biome** (0.11): the project went from 342 errors to 0.
  - Formatting, import order, `import type`, `node:` imports, optional chains, template strings, `parseInt` radix.
  - Unused imports, variables and parameters removed.
  - Markdown is excluded from formatting. Two shadcn ARIA rules are off for `components/ui`, where those roles are deliberate.
  - The Radix `Checkbox`, `Switch` and `RadioGroupItem` count as form controls.
  - 152 warnings remain, all in Refferq's older code (`any` types and `!` assertions).
- **Tailwind 4 review** (0.12):
  - About 100 classes renamed to their v4 names, in the official order so none is renamed twice: `shadow-sm`→`shadow-xs`, `shadow`→`shadow-sm`, `rounded-sm`→`rounded-xs`, `rounded`→`rounded-sm`, `outline-none`→`outline-hidden`.
  - `calendar.tsx` was skipped because it already used v4 names.
  - Buttons keep the pointer cursor.
  - No bare `ring` was in use, and the base layer already sets the border colour.
- **Database migrations:**
  - Baseline `packages/db/migrations/0001_init`, generated from the schema.
  - The dev database was diffed against the schema (no differences) and marked as applied.
  - New scripts: `pnpm db:migrate` (deploy) and `pnpm db:migrate:dev`.
- **Production image** (0.13), in `apps/web/Dockerfile`:
  - multi-stage, pnpm 10, Node 24 Alpine;
  - cached dependency layer;
  - Next standalone output;
  - non-root user (uid 1001);
  - `HEALTHCHECK` on the new `/api/health`;
  - a separate `migrate` target that runs `prisma migrate deploy` (975 MB, down from 1.83 GB once it installs only `@fb/db`);
  - no secrets in the image; build-time placeholders apply to one step only.
  - The app image is 322 MB.
- `.dockerignore` now keeps `local.env` and every `.env` file out of the build context.
- **docker-compose:**
  - the `app` profile runs `migrate`, then `web`;
  - the database name follows `DB_NAME` (default `fb_affiliates_p0`).
- **CI:**
  - `pnpm lint` added;
  - new `integration` job: Postgres and Mailpit services, migrations, build, start, API tests, Playwright in Chromium;
  - a random auth secret for each run;
  - artifacts are uploaded when a run fails.
- **Client IP:**
  - new `TRUSTED_PROXIES` setting (`lib/client-ip.ts`);
  - the app warns at startup in production when neither `TRUSTED_PROXIES` nor `TRUSTED_IP_HEADERS` is set.
- **Branding:**
  - visible "Refferq" text replaced (page title, menus, emails, API docs, test webhook);
  - unused Refferq files removed: `ModernUI`, `ModernComponents`, `NotificationCenter`, `carousel` (and the `embla-carousel-react` package), and the Refferq logos;
  - Refferq's old docs moved to `docs/upstream/`.

**Fixed**

- **Payout dialog:** clicking a commission's checkbox toggled it twice, so it did nothing. The row is now a `<label>`.
- **Emailed reports:**
  - partner-supplied names and emails were put into HTML unescaped, which allowed injected links in staff email;
  - the "attached as CSV" file was never attached;
  - recipients were not validated.
  - All three are fixed. Values are escaped by the new `lib/html.ts`, the mailer gains attachments, and recipients must be 1–20 valid emails.
- `/api/track/referral` reported "tracked" but saved nothing. It now stores a click.
- `/api/test/email`:
  - it reported success even on failure;
  - it sent to a fake address;
  - it threw on a missing user id.
  - It now sends to the signed-in admin and returns the real result.
- Four untyped `let` variables are now typed.
- Two `forEach` callbacks returned a value; they are now `for…of` loops.

**Checked**

- `pnpm lint` reports 0 errors; type-check and `next build` pass.
- **40 unit tests** pass. New ones cover `escapeHtml` and the client-IP settings.
- **20 API tests and 4 Playwright tests** pass against the dev server.
- **The production image** passes the same 20 API tests and 4 Playwright tests:
  - it ran on port 3101 against the dev database and Mailpit;
  - its health check reported healthy;
  - no env file is inside the image.
- The **migrate image** built the full schema in an empty scratch database, which matched `schema.prisma` exactly. The scratch database was then dropped.
- `docker compose --profile app config` is valid.

**Open**

- CI has not run on GitHub yet, because there is no remote.
- Production must set `TRUSTED_PROXIES` or `TRUSTED_IP_HEADERS`.
- The tracker's `Refferq.*` JavaScript API and the `X-Refferq-*` webhook headers are to be renamed in P1, together with the tracker.
- A command to create the first admin in production is to be added in P1.

## 2026-12-04: Phase 0, part 2 (auth, email, tests)

**Changed**

- **Auth is now on Better Auth 1.7**, which replaces Refferq's hand-written JWT and its code-only login.
  - Sign-in methods:
    - password (Argon2id; old bcrypt hashes still verify);
    - email one-time code;
    - TOTP 2FA, with 10 backup codes and "trust this device".
  - Sessions are stored in the database and sent in httpOnly cookies.
  - Pages: forgot password, reset password, change password.
- **Schema:**
  - new tables `sessions`, `accounts`, `verifications` and `two_factors`;
  - new columns `users.email_verified` and `users.two_factor_enabled`;
  - `users.password` and the `otps` table were removed.
  - The development database moved to `fb_affiliates_p0`. Prisma refuses to reset a database when an AI agent runs it, so we made a fresh database rather than bypass that.
- **Proxy (`proxy.ts`):**
  - checks the Better Auth session on every private route;
  - strips identity headers sent by clients;
  - only lets ACTIVE users through;
  - checks the role;
  - makes staff turn on 2FA first: pages redirect to `/account/security`, and APIs answer 403 `TWO_FACTOR_REQUIRED`.
- **Pages:**
  - new branded sign-in page (Password / Email code tabs, then a 2FA step);
  - apply page with a password;
  - `/account/security` (set up 2FA with a QR code and backup codes, turn 2FA off for non-staff, change password, sign out);
  - a "Security & 2FA" link in both menus.
- **Registration (`/api/auth/register`):**
  - inputs are validated with Zod;
  - it is rate limited;
  - it always creates a PENDING affiliate and never an admin;
  - it gives the same answer when the email is already registered.
- **Email:** one mailer, `lib/mailer.ts`.
  - It uses SMTP when `SMTP_HOST` is set, then Resend, then logging only.
  - It returns a clear result and never hides a failure.
  - In development, Mailpit catches every message.
- **New env vars:** `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `STAFF_2FA_REQUIRED`, `TRUSTED_IP_HEADERS`, `TEST_BASE_URL` and `MAILPIT_URL`. `JWT_SECRET` is no longer used.
- **Tests:**
  - Vitest `unit` and `api` projects;
  - Playwright (`tests/e2e`, using installed Chrome);
  - helpers for the database, the HTTP cookie jar, TOTP and the Mailpit inbox;
  - unit tests added to CI.
- **Other:**
  - Tailwind 4 variable classes `x-[--var]` changed to `x-(--var)` in 12 files;
  - `turbo.json` now passes `DATABASE_URL` to `prisma generate`.

**Fixed**

- **2FA bypass:** Better Auth's 2FA step covers password sign-in but not email-code sign-in. Email codes are now refused for staff and for anyone with 2FA turned on. The send endpoint answers the same way for every email, so it does not reveal who is staff.
- **Forged client IP:** rate limits read the client IP from the headers listed in `TRUSTED_IP_HEADERS`. *Corrected in part 3:* when that is not set, Better Auth still trusts a single-value `x-forwarded-for`, so the statement "only from `TRUSTED_IP_HEADERS`" was wrong. Part 3 adds `TRUSTED_PROXIES` and a startup warning.
- **Open redirect:** the redirect after sign-in (`?next=`) now accepts only paths on this site.

**Checked**

- `tsc` passes, and `next build` passes (76 pages).
- **35 unit tests pass.** They cover:
  - commission rate;
  - passwords;
  - safe redirect;
  - mailer choice;
  - proxy rules;
  - auth flags.
- **20 API tests pass** against the running app on localhost:3100, with Postgres and Mailpit. They cover:
  - applying, pending status and approval;
  - weak passwords and attempts to apply as an admin;
  - no way to tell whether an email is registered;
  - public sign-up turned off;
  - a wrong password;
  - role checks and header spoofing;
  - suspended users and logout;
  - the httpOnly cookie;
  - the full staff 2FA flow, including backup codes;
  - email codes, which are refused for staff;
  - rate-limit 429 answers;
  - clicks with no fake lead;
  - webhook auth, attribution, commission and audit.
- **4 Playwright end-to-end tests pass in Chrome:**
  1. apply → approve → sign in → the dashboard shows the real 15% rate;
  2. staff 2FA setup and TOTP sign-in;
  3. email-code sign-in;
  4. an anonymous visitor is sent to sign-in.
  - They passed in two runs in a row, and again on a freshly started server.

**Open**

- CI does not yet run the API and end-to-end tests. They need Postgres and Mailpit services in the workflow.
- Refferq's older `checkRateLimit` still trusts `x-forwarded-for`. It is to be replaced in P1 (SEC-6).
- The old `fb_affiliates` development database can be dropped.
- Next in P0: 0.11 Biome, 0.12 the rest of the Tailwind review, 0.13 the production Dockerfile.

## 2026-12-04: Phase 0, part 1 (foundation)

**Changed**

- Refferq is now a pnpm and Turborepo monorepo:
  - the app lives in `apps/web`;
  - the Prisma schema lives in `packages/db`;
  - the tokens live in `packages/ui`.
- Upgraded: Next 16.5.0, React 19.3.1, Prisma 7.10.1 with the pg adapter, Tailwind 4.3, TypeScript 6.0.3, Recharts 3.11.
- `middleware.ts` became `proxy.ts`, which is the convention in Next 16.
- License files:
  - Refferq's LICENSE moved to `licenses/Refferq-MIT.txt`;
  - added `THIRD_PARTY_NOTICES.md`;
  - added a placeholder root `LICENSE`.
- Upstream marketing files and the upstream Docker publishing workflow were removed. Upstream docs moved to `docs/upstream/`.
- Development stack in Docker: Postgres 17, Valkey 8 and Mailpit.
- Added `.env.example`, a README, and a CI workflow.

**Fixed**

- Spoofable identity headers.
- `/api/test/email` reachable without login.
- Webhook 500 error caused by the audit log's foreign key.
- Lower-case event types were rejected.
- The attribution-key lookup didn't work.
- Each click created a fake lead, and the click counter showed 0.
- INR defaults and ₹NaN.
- The partner-group rate was divided by 100 twice.
- The banner rate didn't match the rate paid.
- The cookie `secure` flag was always on.
- The seed stored plain-text passwords. Passwords now use Argon2id.

**Checked**

- `tsc` passes, and `next build` passes (76 pages).
- Against the running app on localhost:3100:
  - affiliate and admin login, and `/api/auth/me`;
  - an affiliate calling an admin API gets 403;
  - a spoofed header on `/api/test/email` gets 401;
  - the click redirect records the click, with no fake lead;
  - a lower-case `purchase` of $199 attributed by key gives a $29.85 commission (15%, pending), with a system audit row;
  - top partners show the real revenue;
  - the login page renders on Tailwind 4.

**Open**

- The login UI only offers email codes, and they are sent through Resend. This is fixed in part 2.
