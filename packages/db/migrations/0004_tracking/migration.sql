-- P1 step 1.3: tracking (SPEC TRK-1..8, COM-5 campaign overrides).
-- Hand-written so Refferq's click rows are kept: referral_clicks is renamed to clicks.
-- Raw IP addresses are dropped (TRK-3: the IP is stored only hashed or shortened).

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ARCHIVED');
CREATE TYPE "AttributionModel" AS ENUM ('LAST_CLICK', 'FIRST_CLICK');

-- Brand tracking settings
ALTER TABLE "brands"
  ADD COLUMN "allowed_redirect_hosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "attribution_model" "AttributionModel" NOT NULL DEFAULT 'LAST_CLICK',
  ADD COLUMN "attribution_window_days" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "duplicate_click_minutes" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "landing_url" TEXT,
  ADD COLUMN "promo_code_beats_click" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "brands" ADD CONSTRAINT "brands_tracking_check"
  CHECK ("attribution_window_days" BETWEEN 1 AND 365 AND "duplicate_click_minutes" BETWEEN 0 AND 1440);

-- Campaigns
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "key" VARCHAR(64) NOT NULL,
    "name" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "campaigns_affiliate_id_key_key" ON "campaigns"("affiliate_id", "key");
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_key_check" CHECK ("key" ~ '^[a-z0-9][a-z0-9_-]*$');

-- referral_clicks → clicks
ALTER TABLE "referral_clicks" RENAME TO "clicks";
ALTER TABLE "clicks" RENAME CONSTRAINT "referral_clicks_pkey" TO "clicks_pkey";
ALTER TABLE "clicks" RENAME CONSTRAINT "referral_clicks_affiliate_id_fkey" TO "clicks_affiliate_id_fkey";
ALTER TABLE "clicks" RENAME CONSTRAINT "referral_clicks_referral_id_fkey" TO "clicks_referral_id_fkey";
ALTER TABLE "clicks" RENAME CONSTRAINT "referral_clicks_brand_id_fkey" TO "clicks_brand_id_fkey";
ALTER INDEX "referral_clicks_affiliate_id_created_at_idx" RENAME TO "clicks_affiliate_id_created_at_idx";

ALTER TABLE "clicks" RENAME COLUMN "referer" TO "referrer";
ALTER TABLE "clicks"
  ALTER COLUMN "referrer" TYPE VARCHAR(2048) USING left("referrer", 2048),
  ALTER COLUMN "user_agent" TYPE VARCHAR(512) USING left("user_agent", 512),
  DROP COLUMN "ip_address",
  ADD COLUMN "campaign_id" TEXT,
  ADD COLUMN "creative_id" TEXT,
  ADD COLUMN "s1" VARCHAR(255),
  ADD COLUMN "s2" VARCHAR(255),
  ADD COLUMN "s3" VARCHAR(255),
  ADD COLUMN "s4" VARCHAR(255),
  ADD COLUMN "s5" VARCHAR(255),
  ADD COLUMN "ip_hash" TEXT,
  ADD COLUMN "ip_prefix" TEXT,
  ADD COLUMN "country" CHAR(2),
  ADD COLUMN "device" VARCHAR(16),
  ADD COLUMN "os" VARCHAR(32),
  ADD COLUMN "browser" VARCHAR(32),
  ADD COLUMN "landing_url" VARCHAR(2048),
  ADD COLUMN "is_unique" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "is_bot" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "bot_reason" TEXT;

CREATE INDEX "clicks_affiliate_id_ip_hash_created_at_idx" ON "clicks"("affiliate_id", "ip_hash", "created_at");
CREATE INDEX "clicks_campaign_id_created_at_idx" ON "clicks"("campaign_id", "created_at");
CREATE INDEX "clicks_created_at_idx" ON "clicks"("created_at");
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_creative_id_fkey" FOREIGN KEY ("creative_id") REFERENCES "resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Promo codes belong to an affiliate (TRK-7)
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Campaign-level plan overrides (COM-5)
ALTER TABLE "plan_assignments" ADD COLUMN "campaign_id" TEXT;
CREATE INDEX "plan_assignments_campaign_id_effective_from_idx" ON "plan_assignments"("campaign_id", "effective_from");
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plan_assignments" DROP CONSTRAINT "plan_assignments_target_check";
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_target_check"
  CHECK (num_nonnulls("affiliate_id", "partner_group_id", "campaign_id") <= 1
     AND ("effective_to" IS NULL OR "effective_to" > "effective_from"));
