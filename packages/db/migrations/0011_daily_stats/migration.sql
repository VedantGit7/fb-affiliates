-- Step 1.9: daily aggregate tables for reports (SPEC REP-6, REP-7) and the indexes the
-- refresh job uses to find the days whose source rows changed.

-- CreateTable
CREATE TABLE "daily_stats" (
    "day" DATE NOT NULL,
    "brand_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL DEFAULT '',
    "s1" VARCHAR(255) NOT NULL DEFAULT '',
    "country" VARCHAR(2) NOT NULL DEFAULT '',
    "product_id" TEXT NOT NULL DEFAULT '',
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "unique_clicks" INTEGER NOT NULL DEFAULT 0,
    "bot_clicks" INTEGER NOT NULL DEFAULT 0,
    "signups" INTEGER NOT NULL DEFAULT 0,
    "first_purchases" INTEGER NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "resets" INTEGER NOT NULL DEFAULT 0,
    "revenue_cents" BIGINT NOT NULL DEFAULT 0,
    "refunds" INTEGER NOT NULL DEFAULT 0,
    "chargebacks" INTEGER NOT NULL DEFAULT 0,
    "refund_cents" BIGINT NOT NULL DEFAULT 0,
    "passes" INTEGER NOT NULL DEFAULT 0,
    "funded" INTEGER NOT NULL DEFAULT 0,
    "trader_payouts" INTEGER NOT NULL DEFAULT 0,
    "trader_payout_cents" BIGINT NOT NULL DEFAULT 0,
    "commission_cents" BIGINT NOT NULL DEFAULT 0,
    "cpa_cents" BIGINT NOT NULL DEFAULT 0,
    "revshare_cents" BIGINT NOT NULL DEFAULT 0,
    "reversed_cents" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "daily_stats_pkey" PRIMARY KEY ("day","affiliate_id","campaign_id","s1","country","product_id")
);

-- CreateTable
CREATE TABLE "stats_state" (
    "id" TEXT NOT NULL,
    "as_of" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_full_at" TIMESTAMP(3),
    "last_days" INTEGER NOT NULL DEFAULT 0,
    "last_ms" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "stats_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "daily_stats_day_idx" ON "daily_stats"("day");

-- CreateIndex
CREATE INDEX "daily_stats_affiliate_id_day_idx" ON "daily_stats"("affiliate_id", "day");

-- CreateIndex
CREATE INDEX "commission_reversals_event_id_idx" ON "commission_reversals"("event_id");

-- CreateIndex
CREATE INDEX "commission_reversals_created_at_idx" ON "commission_reversals"("created_at");

-- CreateIndex
CREATE INDEX "commissions_updated_at_idx" ON "commissions"("updated_at");

-- CreateIndex
CREATE INDEX "events_occurred_at_idx" ON "events"("occurred_at");

-- CreateIndex
CREATE INDEX "events_processed_at_idx" ON "events"("processed_at");

-- CreateIndex
CREATE INDEX "traders_signed_up_at_idx" ON "traders"("signed_up_at");

-- CreateIndex
CREATE INDEX "traders_updated_at_idx" ON "traders"("updated_at");

-- AddForeignKey
ALTER TABLE "daily_stats" ADD CONSTRAINT "daily_stats_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The freshness row; the first refresh builds every day from the source tables
INSERT INTO "stats_state" ("id") VALUES ('daily_stats') ON CONFLICT DO NOTHING;
