-- P4 step 4.10: network mode. Advertisers with contacts, caps and their own fields (NET-1), offers with
-- landing pages per language, link patterns, countries, caps and visibility (NET-2), goals with what
-- the advertiser pays and what the partner gets (NET-4, NET-5), offer categories (SET-7), and one
-- row per result with its money. Advertisers report results through their own Events API connector.

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "OfferVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateEnum
CREATE TYPE "PayoutType" AS ENUM ('FIXED', 'PERCENT');

-- CreateEnum
CREATE TYPE "NetworkConversionStatus" AS ENUM ('APPROVED', 'OVER_CAP', 'REFUSED', 'REVERSED');

-- AlterEnum
ALTER TYPE "CommissionKind" ADD VALUE 'NETWORK';

-- AlterTable
ALTER TABLE "clicks" ADD COLUMN     "offer_id" TEXT;

-- AlterTable
ALTER TABLE "connectors" ADD COLUMN     "advertiser_id" TEXT;

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "offer_goal_id" TEXT,
ADD COLUMN     "offer_id" TEXT;

-- CreateTable
CREATE TABLE "network_settings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "advertiser_statuses" JSONB NOT NULL DEFAULT '[]',
    "advertiser_fields" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "network_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advertisers" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" TEXT NOT NULL,
    "company_name" TEXT,
    "website" TEXT,
    "status" VARCHAR(40) NOT NULL,
    "notes" TEXT,
    "custom_fields" JSONB NOT NULL DEFAULT '{}',
    "daily_cap" INTEGER,
    "monthly_cap" INTEGER,
    "monthly_budget_cents" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "advertisers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advertiser_contacts" (
    "id" TEXT NOT NULL,
    "advertiser_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" VARCHAR(40),
    "role" VARCHAR(80),
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advertiser_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer_categories" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "offer_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offers" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "advertiser_id" TEXT NOT NULL,
    "category_id" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "OfferStatus" NOT NULL DEFAULT 'PAUSED',
    "visibility" "OfferVisibility" NOT NULL DEFAULT 'PUBLIC',
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "link_pattern" TEXT NOT NULL DEFAULT '{landing}',
    "fallback_url" TEXT,
    "daily_cap" INTEGER,
    "monthly_cap" INTEGER,
    "monthly_budget_cents" INTEGER,
    "hold_days" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer_landing_pages" (
    "id" TEXT NOT NULL,
    "offer_id" TEXT NOT NULL,
    "language" VARCHAR(8) NOT NULL,
    "url" TEXT NOT NULL,

    CONSTRAINT "offer_landing_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer_goals" (
    "id" TEXT NOT NULL,
    "offer_id" TEXT NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "name" TEXT NOT NULL,
    "event_type" "EventType" NOT NULL,
    "first_only" BOOLEAN NOT NULL DEFAULT true,
    "advertiser_type" "PayoutType" NOT NULL DEFAULT 'FIXED',
    "advertiser_value" DECIMAL(12,4) NOT NULL,
    "partner_type" "PayoutType" NOT NULL DEFAULT 'FIXED',
    "partner_value" DECIMAL(12,4) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offer_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offer_access" (
    "id" TEXT NOT NULL,
    "offer_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "granted_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "offer_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "network_conversions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "event_id" TEXT NOT NULL,
    "offer_id" TEXT NOT NULL,
    "goal_id" TEXT NOT NULL,
    "advertiser_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "status" "NetworkConversionStatus" NOT NULL DEFAULT 'APPROVED',
    "note" TEXT,
    "advertiser_cents" INTEGER NOT NULL,
    "advertiser_reversed_cents" INTEGER NOT NULL DEFAULT 0,
    "partner_cents" INTEGER NOT NULL,
    "partner_reversed_cents" INTEGER NOT NULL DEFAULT 0,
    "override_cents" INTEGER NOT NULL DEFAULT 0,
    "override_reversed_cents" INTEGER NOT NULL DEFAULT 0,
    "margin_cents" INTEGER NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "network_conversions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "network_settings_brand_id_key" ON "network_settings"("brand_id");

-- CreateIndex
CREATE INDEX "advertisers_brand_id_status_idx" ON "advertisers"("brand_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "advertisers_brand_id_name_key" ON "advertisers"("brand_id", "name");

-- CreateIndex
CREATE INDEX "advertiser_contacts_advertiser_id_idx" ON "advertiser_contacts"("advertiser_id");

-- CreateIndex
CREATE UNIQUE INDEX "offer_categories_brand_id_name_key" ON "offer_categories"("brand_id", "name");

-- CreateIndex
CREATE INDEX "offers_brand_id_status_idx" ON "offers"("brand_id", "status");

-- CreateIndex
CREATE INDEX "offers_advertiser_id_idx" ON "offers"("advertiser_id");

-- CreateIndex
CREATE UNIQUE INDEX "offer_landing_pages_offer_id_language_key" ON "offer_landing_pages"("offer_id", "language");

-- CreateIndex
CREATE UNIQUE INDEX "offer_goals_offer_id_key_key" ON "offer_goals"("offer_id", "key");

-- CreateIndex
CREATE INDEX "offer_access_affiliate_id_idx" ON "offer_access"("affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "offer_access_offer_id_affiliate_id_key" ON "offer_access"("offer_id", "affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "network_conversions_event_id_key" ON "network_conversions"("event_id");

-- CreateIndex
CREATE INDEX "network_conversions_brand_id_occurred_at_idx" ON "network_conversions"("brand_id", "occurred_at");

-- CreateIndex
CREATE INDEX "network_conversions_offer_id_occurred_at_idx" ON "network_conversions"("offer_id", "occurred_at");

-- CreateIndex
CREATE INDEX "network_conversions_advertiser_id_occurred_at_idx" ON "network_conversions"("advertiser_id", "occurred_at");

-- CreateIndex
CREATE INDEX "network_conversions_affiliate_id_occurred_at_idx" ON "network_conversions"("affiliate_id", "occurred_at");

-- CreateIndex
CREATE INDEX "clicks_offer_id_created_at_idx" ON "clicks"("offer_id", "created_at");

-- CreateIndex
CREATE INDEX "connectors_advertiser_id_idx" ON "connectors"("advertiser_id");

-- AddForeignKey
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_offer_goal_id_fkey" FOREIGN KEY ("offer_goal_id") REFERENCES "offer_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_settings" ADD CONSTRAINT "network_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertisers" ADD CONSTRAINT "advertisers_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_contacts" ADD CONSTRAINT "advertiser_contacts_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_categories" ADD CONSTRAINT "offer_categories_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "offer_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_landing_pages" ADD CONSTRAINT "offer_landing_pages_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_goals" ADD CONSTRAINT "offer_goals_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_access" ADD CONSTRAINT "offer_access_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_access" ADD CONSTRAINT "offer_access_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "offer_goals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── The money of a result always adds up (NET-4) ───
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_margin_adds_up" CHECK (
  "margin_cents" = ("advertiser_cents" - "advertiser_reversed_cents")
                 - ("partner_cents" - "partner_reversed_cents")
                 - ("override_cents" - "override_reversed_cents")
);
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_amounts_check" CHECK (
  "advertiser_cents" >= 0 AND "partner_cents" >= 0 AND "override_cents" >= 0
  AND "advertiser_reversed_cents" BETWEEN 0 AND "advertiser_cents"
  AND "partner_reversed_cents" BETWEEN 0 AND "partner_cents"
  AND "override_reversed_cents" BETWEEN 0 AND "override_cents"
);
ALTER TABLE "offer_goals" ADD CONSTRAINT "offer_goals_values_check" CHECK (
  "advertiser_value" >= 0 AND "partner_value" >= 0
  AND ("advertiser_type" <> 'PERCENT' OR "advertiser_value" <= 100)
  AND ("partner_type" <> 'PERCENT' OR "partner_value" <= 100)
);
ALTER TABLE "offers" ADD CONSTRAINT "offers_caps_check" CHECK (
  coalesce("daily_cap", 0) >= 0 AND coalesce("monthly_cap", 0) >= 0
  AND coalesce("monthly_budget_cents", 0) >= 0 AND coalesce("hold_days", 0) BETWEEN 0 AND 365
);
ALTER TABLE "advertisers" ADD CONSTRAINT "advertisers_caps_check" CHECK (
  coalesce("daily_cap", 0) >= 0 AND coalesce("monthly_cap", 0) >= 0 AND coalesce("monthly_budget_cents", 0) >= 0
);

-- An offer goal's payout (kind NETWORK) is paid by the goal, not a plan: it has no plan, always
-- an event, and a positive amount. Every other kind is unchanged.
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" BETWEEN LEAST("amount_cents", 0) AND GREATEST("amount_cents", 0)
     AND "tier_level" >= 0 AND "revision" >= 0
     AND (("tier_level" = 0) = ("source_commission_id" IS NULL)
          OR ("kind"::text = 'IB' AND "source_commission_id" IS NULL AND "source_affiliate_id" IS NOT NULL)
          OR ("kind"::text = 'SPLIT' AND "tier_level" = 0 AND "source_commission_id" IS NOT NULL))
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL
              AND (("plan_id" IS NOT NULL AND "plan_version" IS NOT NULL)
                   OR ("kind"::text = 'NETWORK' AND "tier_level" = 0))
              AND ("amount_cents" > 0
                   OR ("amount_cents" < 0 AND ("kind" = 'PAYOUT_DEDUCTION' OR "revision" > 0)))))
     AND ("event_id" IS NOT NULL OR "kind" IS NULL OR "earned_at" IS NOT NULL)
     AND ("kind" IS DISTINCT FROM 'PAYOUT_DEDUCTION' OR "amount_cents" < 0 OR "revision" > 0)
     AND ("kind" IS DISTINCT FROM 'TIER_ADJUSTMENT'
          OR ("period" IS NOT NULL AND "plan_id" IS NOT NULL AND "amount_cents" <> 0))
     AND ("kind" IS DISTINCT FROM 'BOUNTY'
          OR ("amount_cents" > 0 AND ("promotion_id" IS NOT NULL OR "tier_level" > 0)))
     AND ("kind" IS DISTINCT FROM 'NETWORK' OR "event_id" IS NOT NULL));
