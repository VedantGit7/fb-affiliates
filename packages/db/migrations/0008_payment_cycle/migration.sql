-- 0008_payment_cycle: the ledger and payment cycle (P1 step 1.6, SPEC FIN-1..5, FIN-10).
-- A payment cycle (monthly, weekly or ad hoc) collects READY commissions up to its cutoff into one
-- payment per affiliate. Staff approve, hold, adjust, move or reject each payment (single stage);
-- approval writes the commissions to the append-only ledger, marking paid writes the PAYMENT entry.
-- Affiliates choose how often they are paid; a new payout account is held for a while (BEY-5).

-- CreateEnum
CREATE TYPE "PaymentFrequency" AS ENUM ('MONTHLY', 'WEEKLY', 'ADHOC');

-- CreateEnum
CREATE TYPE "PaymentCycleStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('IN_APPROVAL', 'ON_HOLD', 'APPROVED', 'PAID', 'FAILED', 'CARRIED', 'CANCELLED');

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "payment_frequency" "PaymentFrequency" NOT NULL DEFAULT 'MONTHLY';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "payment_cycle_day" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "payment_cycle_weekday" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "payout_account_hold_hours" INTEGER NOT NULL DEFAULT 72;

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "payment_id" TEXT;

-- AlterTable
ALTER TABLE "ledger_entries" ADD COLUMN     "payment_id" TEXT;

-- CreateTable
CREATE TABLE "payment_cycles" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "frequency" "PaymentFrequency" NOT NULL,
    "label" VARCHAR(40) NOT NULL,
    "cutoff" TIMESTAMP(3) NOT NULL,
    "status" "PaymentCycleStatus" NOT NULL DEFAULT 'OPEN',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "payment_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "cycle_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'IN_APPROVAL',
    "commission_cents" INTEGER NOT NULL DEFAULT 0,
    "adjustment_cents" INTEGER NOT NULL DEFAULT 0,
    "amount_base_cents" INTEGER,
    "fee_cents" INTEGER NOT NULL DEFAULT 0,
    "payout_currency" CHAR(3),
    "amount_payout_cents" INTEGER,
    "payout_account_id" TEXT,
    "method_key" TEXT,
    "account_preview" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "hold_reason" TEXT,
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "exported_at" TIMESTAMP(3),
    "paid_by_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_cycles_brand_id_frequency_label_key" ON "payment_cycles"("brand_id", "frequency", "label");

-- CreateIndex
CREATE INDEX "payments_affiliate_id_created_at_idx" ON "payments"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_status_idx" ON "payments"("status");

-- CreateIndex
CREATE UNIQUE INDEX "payments_cycle_id_affiliate_id_key" ON "payments"("cycle_id", "affiliate_id");

-- CreateIndex
CREATE INDEX "commissions_payment_id_idx" ON "commissions"("payment_id");

-- CreateIndex
CREATE INDEX "ledger_entries_payment_id_idx" ON "ledger_entries"("payment_id");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_cycles" ADD CONSTRAINT "payment_cycles_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_cycles" ADD CONSTRAINT "payment_cycles_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "payment_cycles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_payout_account_id_fkey" FOREIGN KEY ("payout_account_id") REFERENCES "affiliate_payout_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ─── CHECK constraints ───
ALTER TABLE "brands" ADD CONSTRAINT "brands_payment_cycle_check"
  CHECK ("payment_cycle_day" BETWEEN 1 AND 28
     AND "payment_cycle_weekday" BETWEEN 1 AND 7
     AND "payout_account_hold_hours" BETWEEN 0 AND 720);

ALTER TABLE "payment_cycles" ADD CONSTRAINT "payment_cycles_closed_check"
  CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL));

ALTER TABLE "payments" ADD CONSTRAINT "payments_amounts_check"
  CHECK ("commission_cents" >= 0 AND "fee_cents" >= 0
     AND ("amount_base_cents" IS NULL OR "amount_base_cents" >= 0)
     AND ("amount_payout_cents" IS NULL OR "amount_payout_cents" >= 0)
     AND ("payout_currency" IS NULL) = ("amount_payout_cents" IS NULL)
     AND ("payout_currency" IS NULL OR "payout_currency" ~ '^[A-Z]{3}$'));

-- A payment that is (or was) to be sent knows how much, and how; FAILED = bounced, before or after it
-- was marked paid
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check"
  CHECK (("status" NOT IN ('APPROVED', 'PAID', 'FAILED')
          OR ("amount_base_cents" > 0 AND "amount_payout_cents" IS NOT NULL AND "method_key" IS NOT NULL
              AND "approved_at" IS NOT NULL))
     AND ("status" <> 'PAID' OR "paid_at" IS NOT NULL));
