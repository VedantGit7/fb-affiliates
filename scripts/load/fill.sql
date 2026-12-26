-- Fills a TEST database to launch-plus-a-year size for the load test (step 5.3, RUNBOOK part 3).
-- Never run it on the live database: it adds made-up partners, traders, clicks and sales.
--
--   psql "$DATABASE_URL" -v big=<an affiliate id> -v scale=1 -f scripts/load/fill.sql
--
-- `big` is an existing partner who becomes the largest one (about 6% of all traffic), so the
-- portal can be tried with the heaviest account. `scale` 1 gives our example targets: 5,000
-- partners, 20 million clicks over the 365 days up to now (more each month, as a growing
-- program has), about 500,000 traders and 1.2 million platform events with their commissions;
-- 0.1 gives a tenth. Every row made here has an id that starts with "ld", so
-- `scripts/load/empty.sql` takes them out again. Daily totals are not written here: the first
-- stats refresh builds them (that is one of the measurements). Commissions are left unpaid
-- (ready or still on hold), so the first payment run pays a year. The connector and the API key
-- the driver sends events with come from `apps/web/scripts/load/setup.ts`, run after this.
\set ON_ERROR_STOP on
\if :{?scale}
\else
  \set scale 1
\endif
\if :{?big}
\else
  \echo 'Give -v big=<affiliate id> (the partner who becomes the largest)'
  \quit
\endif
set synchronous_commit = off;
-- The rows are made consistent here, so the per-row foreign-key checks are skipped (needs a
-- superuser, as a test database's owner usually is); they are back on at the end.
set session_replication_role = replica;
set work_mem = '256MB';
\timing on

select (5000 * :scale)::int as partners, (20000000 * :scale)::bigint as clicks,
       ceil(20 * :scale)::int as chunks \gset

-- Partners: users and affiliates, one campaign each
insert into users (id, email, name, role, status, email_verified, brand_id, created_at, updated_at)
select 'ldu_' || n, 'partner' || n || '@load.test', 'Load partner ' || n, 'AFFILIATE', 'ACTIVE', true, 'fb',
       now() - interval '365 days' + random() * interval '300 days', now()
from generate_series(1, :partners) n;
insert into affiliates (id, user_id, brand_id, status, referral_code, approved_at, created_at, updated_at)
select 'lda_' || n, 'ldu_' || n, 'fb', 'ACTIVE', 'LD' || lpad(n::text, 6, '0'), now() - interval '365 days',
       now() - interval '365 days', now()
from generate_series(1, :partners) n;
insert into campaigns (id, affiliate_id, key, name, updated_at)
select 'ldcp_' || n, 'lda_' || n, 'ld-main', 'Main', now() from generate_series(1, :partners) n;

-- Which partner a row belongs to: a few partners bring most of the traffic (n = 0 is `big`)
create function pg_temp.ld_aff(r float8, partners int, big text) returns text language sql immutable as
  $$ select case when n = 0 then big else 'lda_' || n end from (select floor((partners + 1) * r * r * r)::int n) x $$;

-- Clicks, one million per statement; more each month (the program grows). The other indexes are
-- built once at the end, which is much faster than keeping them up to date row by row.
drop index if exists clicks_affiliate_id_created_at_idx, clicks_affiliate_id_ip_hash_created_at_idx,
  clicks_ip_hash_created_at_idx, clicks_campaign_id_created_at_idx, clicks_created_at_idx,
  clicks_smart_link_id_created_at_idx, clicks_offer_id_created_at_idx;
select format($f$
  insert into clicks (id, brand_id, affiliate_id, campaign_id, s1, ip_hash, ip_prefix, country, device, os,
                      browser, user_agent, referrer, landing_url, is_unique, is_bot, bot_reason, language, created_at)
  select 'ldc_' || g, 'fb', case when x.n = 0 then %L else 'lda_' || x.n end,
         case when g %% 2 = 0 and x.n > 0 then 'ldcp_' || x.n end,
         case when g %% 3 = 0 then 'yt' || (g %% 40) end, md5('ip' || (g %% 3000000)),
         '203.0.' || (g %% 250) || '.0/24',
         (array['US','GB','DE','IN','NG','ZA','AE','BR','MX','ES','FR','IT','PK','PH','CA'])[1 + (g %% 15)],
         (array['desktop','mobile','mobile','tablet'])[1 + (g %% 4)],
         (array['Windows','iOS','Android','macOS'])[1 + (g %% 4)],
         (array['Chrome','Safari','Chrome','Firefox','Edge'])[1 + (g %% 5)],
         'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
         case when g %% 5 < 3 then 'https://www.youtube.com/' end, 'https://www.example.com/challenges',
         g %% 5 <> 0, g %% 33 = 0, case when g %% 33 = 0 then 'user_agent' end, 'en',
         now() - interval '365 days' * (1 - sqrt(random()))
  from generate_series(%s, %s) g, lateral (select floor(%s * power(random() + g * 0, 3))::int n) x
$f$, :'big', c * 1000000 + 1, least((c + 1) * 1000000, :clicks), :partners + 1)
from generate_series(0, :chunks - 1) c \gexec
create index clicks_affiliate_id_created_at_idx on clicks (affiliate_id, created_at);
create index clicks_affiliate_id_ip_hash_created_at_idx on clicks (affiliate_id, ip_hash, created_at);
create index clicks_ip_hash_created_at_idx on clicks (ip_hash, created_at);
create index clicks_campaign_id_created_at_idx on clicks (campaign_id, created_at);
create index clicks_created_at_idx on clicks (created_at);
create index clicks_smart_link_id_created_at_idx on clicks (smart_link_id, created_at);
create index clicks_offer_id_created_at_idx on clicks (offer_id, created_at);

-- Traders: about 1 in 55 human clicks signs up (cookie), the rest came with a partner code or alone
insert into traders (id, brand_id, platform, external_id, email_hash, email_domain, country, affiliate_id,
                     click_id, attribution_method, signed_up_at, created_at, updated_at)
select 'ldt_' || substr(c.id, 5), 'fb', 'match_trader', 'ldmt_' || substr(c.id, 5), md5('mail' || c.id),
       'gmail.com', c.country, c.affiliate_id, c.id, 'COOKIE', s.at, s.at, s.at
from clicks c, lateral (select least(c.created_at + random() * interval '2 days', now()) as at) s
where c.id like 'ldc\_%' and not c.is_bot and abs(hashtext(c.id)) % 55 = 0;
insert into traders (id, brand_id, platform, external_id, email_hash, email_domain, country, affiliate_id,
                     attribution_method, signed_up_at, created_at, updated_at)
select 'ldt_r' || n, 'fb', 'match_trader', 'ldmt_r' || n, md5('mail-r' || n), 'gmail.com',
       (array['US','GB','DE','IN','NG','ZA','AE','BR'])[1 + n % 8],
       case when n % 3 = 0 then null else pg_temp.ld_aff(random(), :partners, :'big') end,
       case when n % 3 = 0 then null else 'REFERRAL_CODE' end::"AttributionMethod", s.at, s.at, s.at
from generate_series(1, (150000 * :scale)::int) n,
     lateral (select now() - interval '365 days' * (1 - sqrt(random() + 0 * n)) as at) s;

-- Events: every sign-up, then purchases (the first, then new challenges and resets), outcomes,
-- refunds and chargebacks, as the pipeline would have recorded them
insert into events (id, brand_id, source, type, external_id, trader_id, trader_external_id, trader_platform,
                    affiliate_id, occurred_at, received_at, processed_at, status, payload, risk_score, risk_reasons)
select 'ldes_' || substr(t.id, 5), 'fb', 'match_trader', 'SIGNUP', 'su-' || t.external_id, t.id, t.external_id,
       'match_trader', t.affiliate_id, t.signed_up_at, t.signed_up_at + interval '2 s', t.signed_up_at + interval '3 s',
       case when t.affiliate_id is null then 'UNATTRIBUTED' else 'PROCESSED' end::"EventStatus", '{}', 0, '[]'
from traders t where t.id like 'ldt\_%';

create temp table ld_buy as
select t.id tid, t.external_id ext, t.affiliate_id aff, j, p.at,
       (array[5900, 9900, 14900, 19900, 29900, 49900])[1 + floor(random() * 6)::int] cents
from traders t,
     -- (each random() mentions the row, or Postgres would draw it once for all rows)
     lateral generate_series(1, case when random() + 0 * length(t.id) < 0.6 then 1
                                     when random() + 0 * length(t.id) < 0.6 then 2 else 3 end) j,
     lateral (select t.signed_up_at + random() * interval '3 days' + (j - 1) * random() * interval '60 days' as at) p
where t.id like 'ldt\_%' and abs(hashtext(t.id)) % 10 < 6 and p.at < now();
insert into events (id, brand_id, source, type, external_id, order_id, trader_id, trader_external_id,
                    trader_platform, affiliate_id, amount_cents, currency, fx_rate, net_base_cents,
                    is_first_purchase, occurred_at, received_at, processed_at, status, payload, risk_score, risk_reasons)
select 'ldep_' || substr(b.tid, 5) || '_' || b.j, 'fb', 'match_trader',
       case when b.j > 1 and abs(hashtext(b.tid || b.j)) % 10 < 3 then 'RESET' else 'PURCHASE' end::"EventType",
       'o-' || b.ext || '-' || b.j, 'o-' || b.ext || '-' || b.j, b.tid, b.ext, 'match_trader', b.aff, b.cents, 'USD',
       1, b.cents, b.j = 1, b.at, b.at + interval '2 s', b.at + interval '3 s',
       case when b.aff is null then 'UNATTRIBUTED' else 'PROCESSED' end::"EventStatus", '{}', 0, '[]'
from ld_buy b;
update traders t set first_purchase_at = b.at from ld_buy b where b.tid = t.id and b.j = 1;

insert into events (id, brand_id, source, type, external_id, order_id, trader_id, trader_external_id,
                    trader_platform, affiliate_id, amount_cents, currency, fx_rate, net_base_cents,
                    occurred_at, received_at, processed_at, status, payload, risk_score, risk_reasons)
select 'ldeo_' || o.kind || '_' || substr(b.tid, 5) || '_' || b.j, 'fb', 'match_trader', o.kind::"EventType",
       o.kind || '-' || b.ext || '-' || b.j, case when o.money then 'o-' || b.ext || '-' || b.j end, b.tid, b.ext,
       'match_trader', b.aff, case when o.money then b.cents * o.share end,
       case when o.money then 'USD' end, case when o.money then 1 end,
       case when o.money then b.cents * o.share end, b.at + o.after, b.at + o.after + interval '2 s',
       b.at + o.after + interval '3 s',
       case when b.aff is null then 'UNATTRIBUTED' else 'PROCESSED' end::"EventStatus", '{}', 0, '[]'
from ld_buy b,
     lateral (values ('CHALLENGE_FAILED', false, 0, interval '12 days', 50),
                     ('CHALLENGE_PASSED', false, 0, interval '20 days', 25),
                     ('FUNDED', false, 0, interval '35 days', 12),
                     ('TRADER_PAYOUT', true, 3, interval '70 days', 6),
                     ('REFUND', true, 1, interval '3 days', 3),
                     ('CHARGEBACK', true, 1, interval '25 days', 1)) o(kind, money, share, after, pct)
where abs(hashtext(o.kind || b.tid || b.j)) % 100 < o.pct
  and (o.kind not in ('REFUND', 'CHARGEBACK') or b.j > 1)
  and (o.kind in ('REFUND', 'CHARGEBACK') or b.j = 1)
  and b.at + o.after < now();

-- Commissions: the default plan's 15% of each partner's first purchase, 14 days on hold
insert into commissions (id, brand_id, affiliate_id, user_id, amount_cents, rate, status, matures_at,
                         created_at, updated_at, event_id, trader_id, plan_id, plan_version, tier_level,
                         kind, base_cents, reversed_cents, calc, revision)
select 'ldk_' || substr(b.tid, 5), 'fb', b.aff, a.user_id, round(b.cents * 0.15)::int, 15,
       case when b.at + interval '14 days' < now() then 'READY' else 'PENDING' end::"CommissionStatus",
       b.at + interval '14 days', b.at + interval '3 s', b.at + interval '3 s', 'ldep_' || substr(b.tid, 5) || '_1',
       b.tid, 'plan_default', 1, 0, 'REVSHARE', b.cents, 0,
       jsonb_build_object('plan', 'Default: 15% of the first purchase', 'rule', null, 'scope', 'FIRST_PURCHASE',
                          'until', null, 'percent', '15', 'holdDays', 14, 'planVersion', 1,
                          'netBaseCents', b.cents, 'firstPurchase', true), 0
from ld_buy b join affiliates a on a.id = b.aff
where b.j = 1;

set session_replication_role = origin;
analyze;
select (select count(*) from affiliates) partners, (select count(*) from clicks) clicks,
       (select count(*) from traders) traders, (select count(*) from events) events,
       (select count(*) from commissions) commissions,
       pg_size_pretty(pg_database_size(current_database())) size;
