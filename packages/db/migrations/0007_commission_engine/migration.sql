-- 0007_commission_engine: the commission engine v1 (P1 step 1.5, SPEC COM-1..9, COM-12).
-- Refferq's `commissions` table becomes the engine's commission record: engine rows carry the
-- event, plan, plan version and kind; the hold period ends at matures_at. Partial and full
-- refunds are kept in commission_reversals (one row per commission per refund event).

-- CreateEnum
CREATE TYPE "CommissionKind" AS ENUM ('CPA', 'REVSHARE');

-- AlterEnum: the lifecycle of COM-7 (the new values are not used in this migration)
ALTER TYPE "CommissionStatus" ADD VALUE 'READY';
ALTER TYPE "CommissionStatus" ADD VALUE 'IN_APPROVAL';
ALTER TYPE "CommissionStatus" ADD VALUE 'REJECTED';
ALTER TYPE "CommissionStatus" ADD VALUE 'REVERSED';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "country" CHAR(2);

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "commission_hold_days" INTEGER NOT NULL DEFAULT 14;

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "base_cents" INTEGER,
ADD COLUMN     "calc" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "event_id" TEXT,
ADD COLUMN     "kind" "CommissionKind",
ADD COLUMN     "plan_id" TEXT,
ADD COLUMN     "plan_version" INTEGER,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "reversed_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tier_level" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "trader_id" TEXT,
ALTER COLUMN "conversion_id" DROP NOT NULL,
ALTER COLUMN "user_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "plan_assignments" ADD COLUMN     "country" CHAR(2);

-- CreateTable
CREATE TABLE "commission_reversals" (
    "id" TEXT NOT NULL,
    "commission_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "ledger_entry_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_reversals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commission_reversals_commission_id_event_id_key" ON "commission_reversals"("commission_id", "event_id");

-- CreateIndex
CREATE INDEX "commissions_status_matures_at_idx" ON "commissions"("status", "matures_at");

-- CreateIndex
CREATE INDEX "commissions_affiliate_id_created_at_idx" ON "commissions"("affiliate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "commissions_event_id_tier_level_kind_key" ON "commissions"("event_id", "tier_level", "kind");

-- CreateIndex
CREATE INDEX "plan_assignments_country_effective_from_idx" ON "plan_assignments"("country", "effective_from");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "commission_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_reversals" ADD CONSTRAINT "commission_reversals_commission_id_fkey" FOREIGN KEY ("commission_id") REFERENCES "commissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_reversals" ADD CONSTRAINT "commission_reversals_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── CHECK constraints ───
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" >= 0 AND "reversed_cents" <= GREATEST("amount_cents", 0) AND "tier_level" >= 0
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL AND "plan_id" IS NOT NULL AND "plan_version" IS NOT NULL AND "amount_cents" > 0)));

ALTER TABLE "commission_reversals" ADD CONSTRAINT "commission_reversals_amount_check"
  CHECK ("amount_cents" > 0);

ALTER TABLE "brands" ADD CONSTRAINT "brands_commission_hold_days_check"
  CHECK ("commission_hold_days" BETWEEN 0 AND 365);

ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_country_check"
  CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$');

-- One target at most: campaign, affiliate, partner group or country (none = brand default)
ALTER TABLE "plan_assignments" DROP CONSTRAINT "plan_assignments_target_check";
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_target_check"
  CHECK (num_nonnulls("affiliate_id", "partner_group_id", "campaign_id", "country") <= 1
     AND ("country" IS NULL OR "country" ~ '^[A-Z]{2}$')
     AND ("effective_to" IS NULL OR "effective_to" > "effective_from"));

-- ─── The default plan (SPEC §9 defaults: RevShare 15% on the first purchase, 14-day hold) ───
-- Brand-wide, so every affiliate earns something until staff assign their own plans.
INSERT INTO "commission_plans" ("id", "brand_id", "name", "description", "type", "currency",
                                "revshare_percent", "revshare_scope", "updated_at")
VALUES ('plan_default', 'fb', 'Default: 15% of the first purchase',
        'Brand-wide default until a plan is assigned. Change or replace it in Commission plans.',
        'REVSHARE', 'USD', 15, 'FIRST_PURCHASE', CURRENT_TIMESTAMP);
INSERT INTO "plan_assignments" ("id", "plan_id", "effective_from")
VALUES ('assign_default', 'plan_default', '2026-01-01T00:00:00Z');
