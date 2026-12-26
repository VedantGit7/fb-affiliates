-- Step 4.3 (GAM-1, PRT-15): loyalty plans with levels. Staff set everything; the rules are dated
-- versions, who had which level when is kept, and the extra rate and bonuses are commissions.
-- CreateEnum
CREATE TYPE "LoyaltyStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ENDED');

-- CreateEnum
CREATE TYPE "LoyaltyVersionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "LoyaltyCause" AS ENUM ('START', 'JOIN', 'PERIOD', 'CORRECTION', 'STAFF');

-- CreateEnum
CREATE TYPE "LoyaltyOutcome" AS ENUM ('UP', 'KEPT', 'GRACE', 'DOWN', 'NONE', 'FIXED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CommissionKind" ADD VALUE 'LOYALTY';
ALTER TYPE "CommissionKind" ADD VALUE 'LOYALTY_BONUS';

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "loyalty_level_id" TEXT,
ALTER COLUMN "period" SET DATA TYPE VARCHAR(20),
ADD COLUMN     "loyalty_plan_id" TEXT;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "loyalty_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "loyalty_plans" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(80) NOT NULL,
    "names" JSONB NOT NULL DEFAULT '{}',
    "description" VARCHAR(1000),
    "descriptions" JSONB NOT NULL DEFAULT '{}',
    "status" "LoyaltyStatus" NOT NULL DEFAULT 'DRAFT',
    "priority" INTEGER NOT NULL DEFAULT 100,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "affiliate_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "partner_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excluded_affiliate_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notify" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loyalty_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_levels" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "plan_id" TEXT NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "names" JSONB NOT NULL DEFAULT '{}',
    "description" VARCHAR(500),
    "descriptions" JSONB NOT NULL DEFAULT '{}',
    "colour" CHAR(7) NOT NULL DEFAULT '#76818F',
    "icon" VARCHAR(20) NOT NULL DEFAULT 'medal',
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loyalty_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_plan_versions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "plan_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "rules" JSONB NOT NULL,
    "note" VARCHAR(500),
    "status" "LoyaltyVersionStatus" NOT NULL DEFAULT 'APPROVED',
    "created_by_id" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_plan_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_standings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "plan_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "level_id" TEXT,
    "from_at" TIMESTAMP(3) NOT NULL,
    "to_at" TIMESTAMP(3),
    "cause" "LoyaltyCause" NOT NULL,
    "period" VARCHAR(20),
    "fixed" BOOLEAN NOT NULL DEFAULT false,
    "fixed_until" TIMESTAMP(3),
    "note" VARCHAR(500),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_decisions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "plan_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "period" VARCHAR(20) NOT NULL,
    "version_id" TEXT NOT NULL,
    "from_level_id" TEXT,
    "to_level_id" TEXT,
    "outcome" "LoyaltyOutcome" NOT NULL,
    "missed_before" INTEGER NOT NULL DEFAULT 0,
    "missed" INTEGER NOT NULL DEFAULT 0,
    "kpi_values" JSONB NOT NULL DEFAULT '{}',
    "decided_at" TIMESTAMP(3) NOT NULL,
    "corrected_at" TIMESTAMP(3),

    CONSTRAINT "loyalty_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loyalty_period_runs" (
    "plan_id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "period" VARCHAR(20) NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loyalty_period_runs_pkey" PRIMARY KEY ("plan_id","period")
);

-- CreateIndex
CREATE INDEX "loyalty_plans_brand_id_status_priority_idx" ON "loyalty_plans"("brand_id", "status", "priority");

-- CreateIndex
CREATE INDEX "loyalty_levels_plan_id_idx" ON "loyalty_levels"("plan_id");

-- CreateIndex
CREATE INDEX "loyalty_plan_versions_plan_id_effective_from_idx" ON "loyalty_plan_versions"("plan_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_plan_versions_plan_id_version_key" ON "loyalty_plan_versions"("plan_id", "version");

-- CreateIndex
CREATE INDEX "loyalty_standings_affiliate_id_from_at_idx" ON "loyalty_standings"("affiliate_id", "from_at");

-- CreateIndex
CREATE INDEX "loyalty_standings_plan_id_to_at_level_id_idx" ON "loyalty_standings"("plan_id", "to_at", "level_id");

-- CreateIndex
CREATE INDEX "loyalty_decisions_affiliate_id_decided_at_idx" ON "loyalty_decisions"("affiliate_id", "decided_at");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_decisions_plan_id_affiliate_id_period_key" ON "loyalty_decisions"("plan_id", "affiliate_id", "period");

-- CreateIndex
CREATE INDEX "commissions_loyalty_plan_id_affiliate_id_period_idx" ON "commissions"("loyalty_plan_id", "affiliate_id", "period");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_loyalty_plan_id_fkey" FOREIGN KEY ("loyalty_plan_id") REFERENCES "loyalty_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_loyalty_level_id_fkey" FOREIGN KEY ("loyalty_level_id") REFERENCES "loyalty_levels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_plans" ADD CONSTRAINT "loyalty_plans_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_plans" ADD CONSTRAINT "loyalty_plans_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_levels" ADD CONSTRAINT "loyalty_levels_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "loyalty_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_plan_versions" ADD CONSTRAINT "loyalty_plan_versions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "loyalty_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_plan_versions" ADD CONSTRAINT "loyalty_plan_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_plan_versions" ADD CONSTRAINT "loyalty_plan_versions_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_standings" ADD CONSTRAINT "loyalty_standings_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "loyalty_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_standings" ADD CONSTRAINT "loyalty_standings_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_standings" ADD CONSTRAINT "loyalty_standings_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "loyalty_levels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_standings" ADD CONSTRAINT "loyalty_standings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "loyalty_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "loyalty_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_from_level_id_fkey" FOREIGN KEY ("from_level_id") REFERENCES "loyalty_levels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_to_level_id_fkey" FOREIGN KEY ("to_level_id") REFERENCES "loyalty_levels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_period_runs" ADD CONSTRAINT "loyalty_period_runs_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "loyalty_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Rules ────────────────────────────────────────────────────────

-- At most one level open per partner and plan, and a period that makes sense
CREATE UNIQUE INDEX "loyalty_standings_open_key" ON "loyalty_standings"("plan_id", "affiliate_id") WHERE "to_at" IS NULL;
ALTER TABLE "loyalty_standings" ADD CONSTRAINT "loyalty_standings_check"
  CHECK (("to_at" IS NULL OR "to_at" >= "from_at")
         AND ("fixed" OR "fixed_until" IS NULL)
         AND (NOT "fixed" OR length(btrim(coalesce("note", ''))) > 0));

ALTER TABLE "loyalty_plans" ADD CONSTRAINT "loyalty_plans_check"
  CHECK (("status" = 'DRAFT' OR "starts_at" IS NOT NULL)
         AND ("ends_at" IS NULL OR "starts_at" IS NULL OR "ends_at" >= "starts_at")
         AND ("status" <> 'ENDED' OR "ends_at" IS NOT NULL));

ALTER TABLE "loyalty_levels" ADD CONSTRAINT "loyalty_levels_check"
  CHECK ("colour" ~ '^#[0-9A-Fa-f]{6}$' AND length(btrim("name")) > 0);

ALTER TABLE "loyalty_decisions" ADD CONSTRAINT "loyalty_decisions_check"
  CHECK ("missed_before" >= 0 AND "missed" >= 0);

-- The extra rate is paid on a sale; a bonus belongs to the period (or start) that decided it and
-- names its plan (the masters' overrides carry the same kinds without it)
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_loyalty_check"
  CHECK ("kind" IS NULL OR "kind"::text NOT IN ('LOYALTY', 'LOYALTY_BONUS')
         OR ("amount_cents" <> 0
             AND ("tier_level" > 0 OR "loyalty_plan_id" IS NOT NULL)
             AND ("kind"::text = 'LOYALTY' OR "event_id" IS NULL)
             AND ("kind"::text <> 'LOYALTY_BONUS' OR "period" IS NOT NULL)));
