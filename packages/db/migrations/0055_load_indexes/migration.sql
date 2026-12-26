-- Step 5.3 (load test): two indexes the hot paths were missing on a full database.
-- The fraud rules' share of a partner's bot clicks is worked out on every sale; only bot rows
CREATE INDEX "clicks_affiliate_id_created_at_bot_idx" ON "clicks"("affiliate_id", "created_at") WHERE ("is_bot" = true);

-- Traders who came through given clicks (many sign-ups from one IP), and removing old clicks
CREATE INDEX "traders_click_id_idx" ON "traders"("click_id");

-- A trader's earlier commissions, read for each of their events
CREATE INDEX "commissions_trader_id_idx" ON "commissions"("trader_id");

-- A partner's recent sales, refunds and chargebacks, counted by the fraud rules on every sale
CREATE INDEX "events_affiliate_id_type_status_occurred_at_idx" ON "events"("affiliate_id", "type", "status", "occurred_at");

-- Banner clicks only (the creatives' results) and people's short-link clicks only (link results)
CREATE INDEX "clicks_creative_id_created_at_idx" ON "clicks"("creative_id", "created_at") WHERE (creative_id IS NOT NULL);
CREATE INDEX "clicks_short_link_id_created_at_idx" ON "clicks"("short_link_id", "created_at") WHERE ((short_link_id IS NOT NULL) AND (NOT is_bot));
