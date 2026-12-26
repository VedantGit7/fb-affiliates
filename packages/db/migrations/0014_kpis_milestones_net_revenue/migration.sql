-- Step 2.2: the KPI dictionary and plan engine v2 (SPEC COM-16, COM-17, COM-18, EVT-11).
--
-- - kpi_definitions: staff's formula KPIs (the built-in ones are the report measures).
-- - commission_plans: net-revenue options (take off trader payouts, payment fees) and milestone
--   bonuses.
-- - commissions: two new kinds, MILESTONE and PAYOUT_DEDUCTION. A payout deduction is the only
--   commission with a negative amount; a payment's commission total can now be negative too.
-- - events: the payment fee a platform reports, as sent and in the base currency.
-- - daily_stats: five new measures. Existing days have 0 in them until the stats are rebuilt
--   (the worker's nightly 35-day rebuild, or a full rebuild).
--
-- The new enum values are compared as text in the CHECK constraints: PostgreSQL does not allow a
-- value added to an enum to be used in the same transaction.
-- CreateEnum
CREATE TYPE "KpiKind" AS ENUM ('COUNT', 'MONEY', 'RATE', 'NUMBER');

-- AlterEnum


ALTER TYPE "CommissionKind" ADD VALUE 'MILESTONE';
ALTER TYPE "CommissionKind" ADD VALUE 'PAYOUT_DEDUCTION';

-- AlterTable
ALTER TABLE "commission_plans" ADD COLUMN     "deduct_payment_fees" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "deduct_trader_payouts" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "milestones" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "payment_fee_percent" DECIMAL(7,4);

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "closed_accounts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deduction_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "fails" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "milestone_cents" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "payment_fee_cents" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "fee_base_cents" INTEGER,
ADD COLUMN     "fee_cents" INTEGER;

-- CreateTable
CREATE TABLE "kpi_definitions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "key" VARCHAR(40) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "kind" "KpiKind" NOT NULL DEFAULT 'NUMBER',
    "formula" VARCHAR(500) NOT NULL,
    "partner" BOOLEAN NOT NULL DEFAULT false,
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kpi_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kpi_definitions_brand_id_key_key" ON "kpi_definitions"("brand_id", "key");

-- AddForeignKey
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── CHECK constraints ───
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" >= 0 AND "reversed_cents" <= GREATEST("amount_cents", 0) AND "tier_level" >= 0
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL AND "plan_id" IS NOT NULL AND "plan_version" IS NOT NULL
              AND ("amount_cents" > 0 OR ("kind"::text = 'PAYOUT_DEDUCTION' AND "amount_cents" < 0)))));

-- A payment's commissions can add up to less than zero (payout deductions); what is paid
-- (amount_base_cents) still never is
ALTER TABLE "payments" DROP CONSTRAINT "payments_amounts_check";
ALTER TABLE "payments" ADD CONSTRAINT "payments_amounts_check"
  CHECK ("fee_cents" >= 0
     AND ("amount_base_cents" IS NULL OR "amount_base_cents" >= 0)
     AND ("amount_payout_cents" IS NULL OR "amount_payout_cents" >= 0)
     AND ("payout_currency" IS NULL) = ("amount_payout_cents" IS NULL)
     AND ("payout_currency" IS NULL OR "payout_currency" ~ '^[A-Z]{3}$'));

ALTER TABLE "events" ADD CONSTRAINT "events_fee_check"
  CHECK (("fee_cents" IS NULL OR ("fee_cents" >= 0 AND ("amount_cents" IS NULL OR "fee_cents" <= "amount_cents")))
     AND ("fee_base_cents" IS NULL OR "fee_base_cents" >= 0));

ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_net_revenue_check"
  CHECK (("payment_fee_percent" IS NULL OR "payment_fee_percent" BETWEEN 0 AND 100)
     AND jsonb_typeof("milestones") = 'array');

ALTER TABLE "kpi_definitions" ADD CONSTRAINT "kpi_definitions_check"
  CHECK ("key" ~ '^[a-z][A-Za-z0-9]{1,39}$' AND length(trim("label")) > 0 AND length(trim("formula")) > 0);
