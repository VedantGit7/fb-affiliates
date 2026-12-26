-- P2 step 2.3: tiers, conditions, boosts and bounties, the simulator, recalculation from a date
-- (SPEC COM-10, COM-11, COM-15, BEY-13, MTR-7).
--
-- - commissions: kinds TIER_ADJUSTMENT (a tiered plan's period settlement, either sign, no event),
--   BOOST (on top of the plan, on the purchase) and BOUNTY (a one-off goal, no event);
--   "revision": a recalculation's correction of an event's commission (may be negative; the
--   amount for an event and kind is the sum over revisions); "earned_at": the day a commission
--   without an event counts on; "period" for tier settlements; links to the promotion and the
--   recalculation run.
-- - commission_plans.tiers (JSON), promotions, promotion_awards (a bounty at most once per
--   partner), recalculation_runs (a preview, then applied), two daily-total columns.
-- Condition rules (AND/OR) live in commission_plans.qualification, so they need no column.

-- CreateEnum
CREATE TYPE "PromotionKind" AS ENUM ('BOOST', 'BOUNTY');

-- CreateEnum
CREATE TYPE "RecalculationStatus" AS ENUM ('PREVIEW', 'APPLIED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CommissionKind" ADD VALUE 'TIER_ADJUSTMENT';
ALTER TYPE "CommissionKind" ADD VALUE 'BOOST';
ALTER TYPE "CommissionKind" ADD VALUE 'BOUNTY';

-- DropIndex
DROP INDEX "commissions_event_id_tier_level_kind_key";

-- AlterTable
ALTER TABLE "commission_plans" ADD COLUMN     "tiers" JSONB;

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "earned_at" TIMESTAMP(3),
ADD COLUMN     "period" VARCHAR(10),
ADD COLUMN     "promotion_id" TEXT,
ADD COLUMN     "recalculation_id" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "promo_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "tier_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "promotions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "kind" "PromotionKind" NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "affiliate_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "partner_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "revshare_percent" DECIMAL(7,4),
    "cpa_cents" INTEGER,
    "kpi" VARCHAR(40),
    "target" DOUBLE PRECISION,
    "amount_cents" INTEGER,
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promotion_awards" (
    "id" TEXT NOT NULL,
    "promotion_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "commission_id" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promotion_awards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recalculation_runs" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "from_date" TIMESTAMP(3) NOT NULL,
    "to_date" TIMESTAMP(3),
    "affiliate_id" TEXT,
    "plan_id" TEXT,
    "status" "RecalculationStatus" NOT NULL DEFAULT 'PREVIEW',
    "events" INTEGER NOT NULL DEFAULT 0,
    "changes" INTEGER NOT NULL DEFAULT 0,
    "delta_cents" INTEGER NOT NULL DEFAULT 0,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "fingerprint" VARCHAR(64) NOT NULL,
    "created_by_id" TEXT,
    "applied_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applied_at" TIMESTAMP(3),

    CONSTRAINT "recalculation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "promotions_brand_id_status_ends_at_idx" ON "promotions"("brand_id", "status", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_awards_commission_id_key" ON "promotion_awards"("commission_id");

-- CreateIndex
CREATE UNIQUE INDEX "promotion_awards_promotion_id_affiliate_id_key" ON "promotion_awards"("promotion_id", "affiliate_id");

-- CreateIndex
CREATE INDEX "recalculation_runs_brand_id_created_at_idx" ON "recalculation_runs"("brand_id", "created_at");

-- CreateIndex
CREATE INDEX "commissions_affiliate_id_plan_id_period_idx" ON "commissions"("affiliate_id", "plan_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "commissions_event_id_tier_level_kind_revision_key" ON "commissions"("event_id", "tier_level", "kind", "revision");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_recalculation_id_fkey" FOREIGN KEY ("recalculation_id") REFERENCES "recalculation_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_awards" ADD CONSTRAINT "promotion_awards_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "promotions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_awards" ADD CONSTRAINT "promotion_awards_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotion_awards" ADD CONSTRAINT "promotion_awards_commission_id_fkey" FOREIGN KEY ("commission_id") REFERENCES "commissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recalculation_runs" ADD CONSTRAINT "recalculation_runs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recalculation_runs" ADD CONSTRAINT "recalculation_runs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recalculation_runs" ADD CONSTRAINT "recalculation_runs_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── CHECK constraints ───
-- Kinds added above cannot be compared as enum values in this migration, hence ::text
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" BETWEEN LEAST("amount_cents", 0) AND GREATEST("amount_cents", 0)
     AND "tier_level" >= 0 AND "revision" >= 0
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL AND "plan_id" IS NOT NULL AND "plan_version" IS NOT NULL
              AND ("amount_cents" > 0
                   OR ("amount_cents" < 0 AND ("kind"::text = 'PAYOUT_DEDUCTION' OR "revision" > 0)))))
     -- A commission with no event says which day it counts on
     AND ("event_id" IS NOT NULL OR "kind" IS NULL OR "earned_at" IS NOT NULL)
     AND ("kind"::text IS DISTINCT FROM 'PAYOUT_DEDUCTION' OR "amount_cents" < 0 OR "revision" > 0)
     AND ("kind"::text IS DISTINCT FROM 'TIER_ADJUSTMENT'
          OR ("period" IS NOT NULL AND "plan_id" IS NOT NULL AND "amount_cents" <> 0))
     AND ("kind"::text IS DISTINCT FROM 'BOUNTY' OR ("promotion_id" IS NOT NULL AND "amount_cents" > 0)));

ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_tiers_check"
  CHECK ("tiers" IS NULL OR jsonb_typeof("tiers") = 'object');

ALTER TABLE "promotions" ADD CONSTRAINT "promotions_check"
  CHECK ("ends_at" > "starts_at" AND length(trim("name")) > 0
     AND ("revshare_percent" IS NULL OR "revshare_percent" > 0 AND "revshare_percent" <= 100)
     AND ("cpa_cents" IS NULL OR "cpa_cents" > 0)
     AND (("kind"::text = 'BOOST' AND ("revshare_percent" IS NOT NULL OR "cpa_cents" IS NOT NULL)
           AND "kpi" IS NULL AND "target" IS NULL AND "amount_cents" IS NULL)
       OR ("kind"::text = 'BOUNTY' AND "kpi" IS NOT NULL AND "target" IS NOT NULL
           AND "amount_cents" > 0 AND "revshare_percent" IS NULL AND "cpa_cents" IS NULL)));

ALTER TABLE "recalculation_runs" ADD CONSTRAINT "recalculation_runs_check"
  CHECK (("to_date" IS NULL OR "to_date" > "from_date") AND "events" >= 0 AND "changes" >= 0);
