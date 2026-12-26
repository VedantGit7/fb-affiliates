-- CreateEnum
CREATE TYPE "PlanChangeAction" AS ENUM ('CREATE', 'UPDATE');

-- CreateEnum
CREATE TYPE "PlanChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CommissionKind" ADD VALUE 'CPL';
ALTER TYPE "CommissionKind" ADD VALUE 'CPC';
ALTER TYPE "CommissionKind" ADD VALUE 'FORMULA';
ALTER TYPE "CommissionKind" ADD VALUE 'HWM_ADJUSTMENT';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PlanType" ADD VALUE 'CPL';
ALTER TYPE "PlanType" ADD VALUE 'CPC';
ALTER TYPE "PlanType" ADD VALUE 'FORMULA';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "plan_change_approval" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "commission_plans" ADD COLUMN     "caps" JSONB,
ADD COLUMN     "cpc_cents" INTEGER,
ADD COLUMN     "cpl_cents" INTEGER,
ADD COLUMN     "formula" JSONB,
ADD COLUMN     "high_water_mark" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "cpc_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "cpl_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "formula_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "hwm_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "plan_change_requests" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "action" "PlanChangeAction" NOT NULL,
    "plan_id" TEXT,
    "plan_version" INTEGER,
    "payload" JSONB NOT NULL,
    "changes" JSONB NOT NULL DEFAULT '[]',
    "status" "PlanChangeStatus" NOT NULL DEFAULT 'PENDING',
    "requested_by_id" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "note" VARCHAR(1000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "plan_change_requests_brand_id_status_created_at_idx" ON "plan_change_requests"("brand_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "plan_change_requests_plan_id_status_idx" ON "plan_change_requests"("plan_id", "status");

-- AddForeignKey
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "commission_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A plan has the rates its type needs (COM-1, COM-14, COM-20). Compared as text: the new enum
-- values cannot be used as values in the transaction that adds them.
ALTER TABLE "commission_plans" DROP CONSTRAINT "commission_plans_type_check";
ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_type_check"
  CHECK (CASE "type"::text
           WHEN 'CPA'      THEN "cpa_cents" IS NOT NULL
           WHEN 'REVSHARE' THEN "revshare_percent" IS NOT NULL AND "revshare_scope" IS NOT NULL
           WHEN 'HYBRID'   THEN "cpa_cents" IS NOT NULL AND "revshare_percent" IS NOT NULL AND "revshare_scope" IS NOT NULL
           WHEN 'CPL'      THEN "cpl_cents" IS NOT NULL
           WHEN 'CPC'      THEN "cpc_cents" IS NOT NULL
           WHEN 'FORMULA'  THEN "formula" IS NOT NULL AND jsonb_typeof("formula") = 'object'
           ELSE false
         END);

ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_lead_rates_check"
  CHECK (("cpl_cents" IS NULL OR "cpl_cents" >= 0) AND ("cpc_cents" IS NULL OR "cpc_cents" >= 0)
     AND ("caps" IS NULL OR jsonb_typeof("caps") = 'object'));

-- A decided request says who decided it and when
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_decided_check"
  CHECK (("status"::text = 'PENDING') = ("decided_at" IS NULL));
