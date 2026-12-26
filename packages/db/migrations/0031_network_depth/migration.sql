-- Network depth (P3 step 3.3): split commission (MT-4), binary tree and binary bonus (BEY-12)
-- CreateEnum
CREATE TYPE "BinarySide" AS ENUM ('LEFT', 'RIGHT');

-- CreateEnum
CREATE TYPE "BinaryPlacement" AS ENUM ('OFF', 'LEFT', 'RIGHT', 'WEAKER');

-- AlterEnum


ALTER TYPE "CommissionKind" ADD VALUE 'SPLIT';
ALTER TYPE "CommissionKind" ADD VALUE 'BINARY';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "binary_parent_id" TEXT,
ADD COLUMN     "binary_placed_at" TIMESTAMP(3),
ADD COLUMN     "binary_side" "BinarySide";

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "binary_placement" "BinaryPlacement" NOT NULL DEFAULT 'OFF';

-- AlterTable
ALTER TABLE "commission_plans" ADD COLUMN     "binary" JSONB;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "binary_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "split_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "affiliate_splits" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "master_id" TEXT NOT NULL,
    "percent" DECIMAL(7,4) NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "effective_to" TIMESTAMP(3),
    "note" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliate_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "binary_tree" (
    "ancestor_id" TEXT NOT NULL,
    "descendant_id" TEXT NOT NULL,
    "depth" INTEGER NOT NULL,
    "leg" "BinarySide" NOT NULL,

    CONSTRAINT "binary_tree_pkey" PRIMARY KEY ("ancestor_id","descendant_id")
);

-- CreateTable
CREATE TABLE "binary_periods" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "period" VARCHAR(10) NOT NULL,
    "left_cents" BIGINT NOT NULL,
    "right_cents" BIGINT NOT NULL,
    "carry_in_left" BIGINT NOT NULL,
    "carry_in_right" BIGINT NOT NULL,
    "paired_cents" BIGINT NOT NULL,
    "bonus_cents" BIGINT NOT NULL,
    "carry_out_left" BIGINT NOT NULL,
    "carry_out_right" BIGINT NOT NULL,
    "capped" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "binary_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "affiliate_splits_affiliate_id_effective_from_idx" ON "affiliate_splits"("affiliate_id", "effective_from");

-- CreateIndex
CREATE INDEX "affiliate_splits_master_id_idx" ON "affiliate_splits"("master_id");

-- CreateIndex
CREATE INDEX "binary_tree_descendant_id_depth_idx" ON "binary_tree"("descendant_id", "depth");

-- CreateIndex
CREATE INDEX "binary_tree_ancestor_id_leg_idx" ON "binary_tree"("ancestor_id", "leg");

-- CreateIndex
CREATE UNIQUE INDEX "binary_periods_affiliate_id_plan_id_period_key" ON "binary_periods"("affiliate_id", "plan_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "affiliates_binary_parent_id_binary_side_key" ON "affiliates"("binary_parent_id", "binary_side");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_binary_parent_id_fkey" FOREIGN KEY ("binary_parent_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_splits" ADD CONSTRAINT "affiliate_splits_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_splits" ADD CONSTRAINT "affiliate_splits_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_splits" ADD CONSTRAINT "affiliate_splits_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_splits" ADD CONSTRAINT "affiliate_splits_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "binary_tree" ADD CONSTRAINT "binary_tree_ancestor_id_fkey" FOREIGN KEY ("ancestor_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "binary_tree" ADD CONSTRAINT "binary_tree_descendant_id_fkey" FOREIGN KEY ("descendant_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "binary_periods" ADD CONSTRAINT "binary_periods_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "binary_periods" ADD CONSTRAINT "binary_periods_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "commission_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "binary_periods" ADD CONSTRAINT "binary_periods_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A split commission is two rows naming the commission they split, without an event: the sub's
-- share given up (level 0) and the master's (level 1). Every other kind is unchanged.
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" BETWEEN LEAST("amount_cents", 0) AND GREATEST("amount_cents", 0)
     AND "tier_level" >= 0 AND "revision" >= 0
     AND (("tier_level" = 0) = ("source_commission_id" IS NULL)
          OR ("kind"::text = 'IB' AND "source_commission_id" IS NULL AND "source_affiliate_id" IS NOT NULL)
          OR ("kind"::text = 'SPLIT' AND "tier_level" = 0 AND "source_commission_id" IS NOT NULL))
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL AND "plan_id" IS NOT NULL AND "plan_version" IS NOT NULL
              AND ("amount_cents" > 0
                   OR ("amount_cents" < 0 AND ("kind" = 'PAYOUT_DEDUCTION' OR "revision" > 0)))))
     AND ("event_id" IS NOT NULL OR "kind" IS NULL OR "earned_at" IS NOT NULL)
     AND ("kind" IS DISTINCT FROM 'PAYOUT_DEDUCTION' OR "amount_cents" < 0 OR "revision" > 0)
     AND ("kind" IS DISTINCT FROM 'TIER_ADJUSTMENT'
          OR ("period" IS NOT NULL AND "plan_id" IS NOT NULL AND "amount_cents" <> 0))
     AND ("kind" IS DISTINCT FROM 'BOUNTY'
          OR ("amount_cents" > 0 AND ("promotion_id" IS NOT NULL OR "tier_level" > 0))));

ALTER TABLE "commissions" ADD CONSTRAINT "commissions_split_check"
  CHECK ("kind" IS NULL OR "kind"::text <> 'SPLIT'
         OR ("source_commission_id" IS NOT NULL AND "source_affiliate_id" IS NOT NULL
             AND "event_id" IS NULL AND "earned_at" IS NOT NULL AND "amount_cents" <> 0
             AND "tier_level" IN (0, 1)));

-- A binary bonus is a period's pay under a plan (its masters' overrides carry the same kind)
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_binary_check"
  CHECK ("kind" IS NULL OR "kind"::text <> 'BINARY'
         OR ("event_id" IS NULL AND "period" IS NOT NULL AND "plan_id" IS NOT NULL AND "amount_cents" <> 0));

ALTER TABLE "affiliate_splits" ADD CONSTRAINT "affiliate_splits_check"
  CHECK ("percent" > 0 AND "percent" < 100 AND "affiliate_id" <> "master_id"
         AND ("effective_to" IS NULL OR "effective_to" > "effective_from"));

-- Placed in the binary tree: a parent, a side and when, all or none; never under oneself
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_binary_check"
  CHECK (("binary_parent_id" IS NULL) = ("binary_side" IS NULL)
         AND ("binary_parent_id" IS NULL) = ("binary_placed_at" IS NULL)
         AND "binary_parent_id" IS DISTINCT FROM "id");

ALTER TABLE "binary_tree" ADD CONSTRAINT "binary_tree_check"
  CHECK ("depth" >= 1 AND "ancestor_id" <> "descendant_id");

ALTER TABLE "binary_periods" ADD CONSTRAINT "binary_periods_check"
  CHECK ("paired_cents" >= 0 AND "bonus_cents" >= 0);
