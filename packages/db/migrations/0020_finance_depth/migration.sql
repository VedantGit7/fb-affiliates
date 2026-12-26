-- 0020_finance_depth: P2 step 2.7 (FIN-3 multi-stage, FIN-4b split and change confirmation, FIN-6,
-- FIN-7, payout currency).
--   * approval stages before finance (brands.approval_settings, payment_approvals)
--   * partner payment requests (brands.payment_requests, payments.requested_at)
--   * payout accounts: a currency, a split share, confirmation by email
--   * payment parts: an approved payment is sent as one part per payout account, each with its own
--     fee, currency, rate on the approval date and transfer
--   * currencies up to 5 letters (USDT, USDC) in rates, payments and the ledger
--   * self-billing invoices replace Refferq's invoices (its table had no use left; dropped)

-- ─── Refferq's invoices go ───
DROP TABLE "invoices";
DROP TYPE "InvoiceStatus";
CREATE TYPE "InvoiceStatus" AS ENUM ('ISSUED', 'CANCELLED');

CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "number" VARCHAR(32) NOT NULL,
    "payment_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "currency" CHAR(3) NOT NULL,
    "amount_base_cents" INTEGER NOT NULL,
    "fee_cents" INTEGER NOT NULL DEFAULT 0,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "paid_parts" JSONB NOT NULL DEFAULT '[]',
    "supplier" JSONB NOT NULL DEFAULT '{}',
    "customer" JSONB NOT NULL DEFAULT '{}',
    "period" VARCHAR(40) NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateEnum
CREATE TYPE "PaymentPartStatus" AS ENUM ('TO_SEND', 'PAID', 'FAILED');

-- AlterTable
ALTER TABLE "affiliate_payout_accounts" ADD COLUMN     "currency" VARCHAR(5) NOT NULL DEFAULT 'USD',
ADD COLUMN     "split_percent" INTEGER,
ADD COLUMN     "verify_sent_at" TIMESTAMP(3),
ADD COLUMN     "verify_token_hash" TEXT;

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "approval_settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "invoice_settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "payment_requests" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "split_payments" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "fx_rates" DROP CONSTRAINT "fx_rates_check";
ALTER TABLE "payments" DROP CONSTRAINT "payments_amounts_check";
ALTER TABLE "payments" DROP CONSTRAINT "payments_status_check";

-- AlterTable
ALTER TABLE "fx_rates" DROP CONSTRAINT "fx_rates_pkey",
ADD COLUMN     "created_by_id" TEXT,
ALTER COLUMN "currency" SET DATA TYPE VARCHAR(5),
ADD CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("currency", "rate_date");

-- AlterTable
ALTER TABLE "ledger_entries" ADD COLUMN     "payment_part_id" TEXT,
ALTER COLUMN "payout_currency" SET DATA TYPE VARCHAR(5);

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "requested_at" TIMESTAMP(3),
ALTER COLUMN "payout_currency" SET DATA TYPE VARCHAR(5);

-- CreateTable
CREATE TABLE "invoice_sequences" (
    "brand_id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "last" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "invoice_sequences_pkey" PRIMARY KEY ("brand_id","year")
);

-- CreateTable
CREATE TABLE "payment_parts" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "payout_account_id" TEXT,
    "method_key" TEXT NOT NULL,
    "account_preview" TEXT NOT NULL,
    "percent" INTEGER NOT NULL,
    "amount_base_cents" INTEGER NOT NULL,
    "fee_cents" INTEGER NOT NULL DEFAULT 0,
    "payout_currency" VARCHAR(5) NOT NULL,
    "fx_rate" DECIMAL(20,10) NOT NULL,
    "amount_payout_cents" INTEGER NOT NULL,
    "status" "PaymentPartStatus" NOT NULL DEFAULT 'TO_SEND',
    "reference" TEXT,
    "note" TEXT,
    "exported_at" TIMESTAMP(3),
    "paid_by_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_approvals" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "stage" VARCHAR(20) NOT NULL,
    "decided_by_id" TEXT,
    "note" TEXT,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_parts_status_idx" ON "payment_parts"("status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_parts_payment_id_position_key" ON "payment_parts"("payment_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "payment_approvals_payment_id_stage_key" ON "payment_approvals"("payment_id", "stage");

-- CreateIndex
CREATE INDEX "invoices_affiliate_id_issued_at_idx" ON "invoices"("affiliate_id", "issued_at");

-- CreateIndex
CREATE INDEX "invoices_payment_id_idx" ON "invoices"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_brand_id_number_key" ON "invoices"("brand_id", "number");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_sequences" ADD CONSTRAINT "invoice_sequences_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_part_id_fkey" FOREIGN KEY ("payment_part_id") REFERENCES "payment_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_payout_account_id_fkey" FOREIGN KEY ("payout_account_id") REFERENCES "affiliate_payout_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_approvals" ADD CONSTRAINT "payment_approvals_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_approvals" ADD CONSTRAINT "payment_approvals_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- One issued (not cancelled) invoice per payment
CREATE UNIQUE INDEX "invoices_payment_issued_key" ON "invoices"("payment_id") WHERE "status" = 'ISSUED';

-- ─── Existing data ───
-- Accounts saved before confirmation by email existed count as confirmed; crypto accounts pay in
-- their coin, and crypto methods list it
UPDATE "affiliate_payout_accounts" SET "verified_at" = "created_at" WHERE "verified_at" IS NULL;
UPDATE "affiliate_payout_accounts" a
   SET "currency" = CASE m."method_key"
                      WHEN 'usdt_trc20' THEN 'USDT' WHEN 'usdt_erc20' THEN 'USDT'
                      WHEN 'usdc_erc20' THEN 'USDC' WHEN 'btc' THEN 'BTC' WHEN 'eth' THEN 'ETH' END
  FROM "payout_methods" m
 WHERE a."method_id" = m."id" AND m."method_key" IN ('usdt_trc20', 'usdt_erc20', 'usdc_erc20', 'btc', 'eth');
UPDATE "payout_methods" SET "currencies" = ARRAY['USDT'] WHERE "method_key" IN ('usdt_trc20', 'usdt_erc20');
UPDATE "payout_methods" SET "currencies" = ARRAY['USDC'] WHERE "method_key" = 'usdc_erc20';
UPDATE "payout_methods" SET "currencies" = ARRAY['BTC'] WHERE "method_key" = 'btc';
UPDATE "payout_methods" SET "currencies" = ARRAY['ETH'] WHERE "method_key" = 'eth';

-- Payments approved before this step become one part each (their ledger entries stay as they
-- are: the ledger is append-only, and a single part needs no link)
INSERT INTO "payment_parts" ("id", "payment_id", "position", "payout_account_id", "method_key",
    "account_preview", "percent", "amount_base_cents", "fee_cents", "payout_currency", "fx_rate",
    "amount_payout_cents", "status", "reference", "exported_at", "paid_by_id", "paid_at",
    "created_at", "updated_at")
SELECT 'pp_' || p."id", p."id", 0, p."payout_account_id", p."method_key", COALESCE(p."account_preview", ''),
       100, p."amount_base_cents", p."fee_cents", COALESCE(p."payout_currency", 'USD'), 1,
       COALESCE(p."amount_payout_cents", p."amount_base_cents"),
       CASE p."status" WHEN 'PAID' THEN 'PAID'::"PaymentPartStatus"
                       WHEN 'FAILED' THEN 'FAILED'::"PaymentPartStatus"
                       ELSE 'TO_SEND'::"PaymentPartStatus" END,
       p."reference", p."exported_at", p."paid_by_id", p."paid_at", COALESCE(p."approved_at", p."created_at"), now()
  FROM "payments" p
 WHERE p."status" IN ('APPROVED', 'PAID', 'FAILED') AND p."method_key" IS NOT NULL AND p."amount_base_cents" > 0;

-- ─── CHECK constraints ───
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_check"
  CHECK ("currency" ~ '^[A-Z]{3,5}$' AND "usd_per_unit" > 0);

ALTER TABLE "payments" ADD CONSTRAINT "payments_amounts_check"
  CHECK ("fee_cents" >= 0
     AND ("amount_base_cents" IS NULL OR "amount_base_cents" >= 0)
     AND ("amount_payout_cents" IS NULL OR "amount_payout_cents" >= 0)
     AND ("payout_currency" IS NULL) = ("amount_payout_cents" IS NULL)
     AND ("payout_currency" IS NULL OR "payout_currency" ~ '^[A-Z]{3,5}$'));

-- A payment that is (or was) to be sent knows how much and how ("split" for several parts); the
-- payout currency is on each part. FAILED = a part bounced, before or after it was marked paid
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check"
  CHECK (("status" NOT IN ('APPROVED', 'PAID', 'FAILED')
          OR ("amount_base_cents" > 0 AND "method_key" IS NOT NULL AND "approved_at" IS NOT NULL))
     AND ("status" <> 'PAID' OR "paid_at" IS NOT NULL));

ALTER TABLE "affiliate_payout_accounts" ADD CONSTRAINT "affiliate_payout_accounts_check"
  CHECK ("currency" ~ '^[A-Z]{3,5}$' AND ("split_percent" IS NULL OR "split_percent" BETWEEN 1 AND 100));

ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_check"
  CHECK ("position" >= 0 AND "percent" BETWEEN 1 AND 100
     AND "amount_base_cents" > 0 AND "fee_cents" BETWEEN 0 AND "amount_base_cents"
     AND "amount_payout_cents" >= 0 AND "fx_rate" > 0
     AND "payout_currency" ~ '^[A-Z]{3,5}$'
     AND ("status" <> 'PAID' OR "paid_at" IS NOT NULL));

ALTER TABLE "payment_approvals" ADD CONSTRAINT "payment_approvals_stage_check"
  CHECK ("stage" IN ('risk', 'marketing'));

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_check"
  CHECK ("amount_base_cents" >= 0 AND "fee_cents" >= 0
     AND ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)
     AND jsonb_typeof("lines") = 'array' AND jsonb_typeof("paid_parts") = 'array'
     AND jsonb_typeof("supplier") = 'object' AND jsonb_typeof("customer") = 'object');

ALTER TABLE "invoice_sequences" ADD CONSTRAINT "invoice_sequences_check"
  CHECK ("last" >= 0 AND "year" BETWEEN 2000 AND 9999);

ALTER TABLE "brands" ADD CONSTRAINT "brands_finance_settings_check"
  CHECK (jsonb_typeof("approval_settings") = 'object' AND jsonb_typeof("invoice_settings") = 'object');
