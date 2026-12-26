-- CreateEnum
CREATE TYPE "IbKpi" AS ENUM ('LOTS', 'VOLUME', 'TRADES', 'SPREAD', 'FEE');

-- AlterEnum
ALTER TYPE "CommissionKind" ADD VALUE 'IB';

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "ib_plan_id" TEXT;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "ib_cents" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "trades" ADD COLUMN     "fee_base_cents" BIGINT,
ADD COLUMN     "fee_cents" BIGINT,
ADD COLUMN     "spread_base_cents" BIGINT,
ADD COLUMN     "spread_cents" BIGINT;

-- CreateTable
CREATE TABLE "instrument_groups" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(60) NOT NULL,
    "symbols" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instrument_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ib_plans" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "hold_days" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ib_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ib_plan_versions" (
    "id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "note" VARCHAR(500),
    "records" JSONB NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ib_plan_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ib_assignments" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "plan_id" TEXT NOT NULL,
    "affiliate_id" TEXT,
    "partner_group_id" TEXT,
    "campaign_id" TEXT,
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ib_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "instrument_groups_brand_id_name_key" ON "instrument_groups"("brand_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ib_plans_brand_id_name_key" ON "ib_plans"("brand_id", "name");

-- CreateIndex
CREATE INDEX "ib_plan_versions_plan_id_effective_from_idx" ON "ib_plan_versions"("plan_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "ib_plan_versions_plan_id_version_key" ON "ib_plan_versions"("plan_id", "version");

-- CreateIndex
CREATE INDEX "ib_assignments_affiliate_id_effective_from_idx" ON "ib_assignments"("affiliate_id", "effective_from");

-- CreateIndex
CREATE INDEX "ib_assignments_partner_group_id_effective_from_idx" ON "ib_assignments"("partner_group_id", "effective_from");

-- CreateIndex
CREATE INDEX "ib_assignments_campaign_id_effective_from_idx" ON "ib_assignments"("campaign_id", "effective_from");

-- CreateIndex
CREATE INDEX "ib_assignments_plan_id_idx" ON "ib_assignments"("plan_id");

-- CreateIndex
CREATE INDEX "commissions_ib_plan_id_period_idx" ON "commissions"("ib_plan_id", "period");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_ib_plan_id_fkey" FOREIGN KEY ("ib_plan_id") REFERENCES "ib_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instrument_groups" ADD CONSTRAINT "instrument_groups_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_plans" ADD CONSTRAINT "ib_plans_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_plan_versions" ADD CONSTRAINT "ib_plan_versions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "ib_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_plan_versions" ADD CONSTRAINT "ib_plan_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "ib_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_partner_group_id_fkey" FOREIGN KEY ("partner_group_id") REFERENCES "partner_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- An assignment targets one thing at most (none = everyone), and ends after it starts
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_target_check"
  CHECK (num_nonnulls("affiliate_id", "partner_group_id", "campaign_id") <= 1);
ALTER TABLE "ib_assignments" ADD CONSTRAINT "ib_assignments_dates_check"
  CHECK ("effective_to" IS NULL OR "effective_to" > "effective_from");

-- Versions count from 1 and hold a list of records
ALTER TABLE "ib_plan_versions" ADD CONSTRAINT "ib_plan_versions_check"
  CHECK ("version" >= 1 AND jsonb_typeof("records") = 'array');

ALTER TABLE "ib_plans" ADD CONSTRAINT "ib_plans_hold_days_check"
  CHECK ("hold_days" IS NULL OR "hold_days" BETWEEN 0 AND 365);

-- An IB commission names its IB plan, and only IB commissions do (the new enum value is compared
-- as text: it cannot be used as a value in the transaction that adds it)
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_ib_plan_check"
  CHECK (("kind"::text = 'IB') = ("ib_plan_id" IS NOT NULL));
