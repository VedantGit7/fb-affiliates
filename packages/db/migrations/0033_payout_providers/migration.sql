
-- CreateEnum
CREATE TYPE "PayoutTransferStatus" AS ENUM ('QUEUED', 'SENT', 'PAID', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "affiliate_payout_accounts" ADD COLUMN     "payee_match" BOOLEAN;

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "verified_name" VARCHAR(200),
ADD COLUMN     "verified_name_at" TIMESTAMP(3),
ADD COLUMN     "verified_name_by_id" TEXT,
ADD COLUMN     "verified_name_source" VARCHAR(32);

-- AlterTable
ALTER TABLE "payout_methods" ADD COLUMN     "provider_id" TEXT;

-- CreateTable
CREATE TABLE "payout_provider_accounts" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "provider" VARCHAR(32) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "environment" "ConnectorEnvironment" NOT NULL,
    "base_url" TEXT,
    "credentials_encrypted" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "status" "ConnectorStatus" NOT NULL DEFAULT 'PAUSED',
    "last_checked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payout_provider_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_transfers" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "payment_id" TEXT NOT NULL,
    "part_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "status" "PayoutTransferStatus" NOT NULL DEFAULT 'QUEUED',
    "amount_cents" INTEGER NOT NULL,
    "currency" VARCHAR(5) NOT NULL,
    "provider_ref" VARCHAR(200),
    "provider_status" VARCHAR(60),
    "reference" VARCHAR(200),
    "error" VARCHAR(1000),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_check_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payout_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payout_provider_accounts_brand_id_idx" ON "payout_provider_accounts"("brand_id");

-- CreateIndex
CREATE INDEX "payout_transfers_status_next_check_at_idx" ON "payout_transfers"("status", "next_check_at");

-- CreateIndex
CREATE INDEX "payout_transfers_payment_id_idx" ON "payout_transfers"("payment_id");

-- CreateIndex
CREATE INDEX "payout_transfers_part_id_idx" ON "payout_transfers"("part_id");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_verified_name_by_id_fkey" FOREIGN KEY ("verified_name_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_methods" ADD CONSTRAINT "payout_methods_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "payout_provider_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_provider_accounts" ADD CONSTRAINT "payout_provider_accounts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "payment_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "payout_provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A transfer's amount is positive; a sent or paid one has the provider's id
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_check" CHECK (
  "amount_cents" > 0
  AND ("status" NOT IN ('SENT', 'PAID') OR "provider_ref" IS NOT NULL)
);

-- At most one transfer under way or paid per payment part, so a part is never paid twice
CREATE UNIQUE INDEX "payout_transfers_one_active" ON "payout_transfers"("part_id")
  WHERE "status" IN ('QUEUED', 'SENT', 'PAID');

-- Known providers only
ALTER TABLE "payout_provider_accounts" ADD CONSTRAINT "payout_provider_accounts_provider_check" CHECK (
  "provider" IN ('paypal', 'wise', 'nowpayments')
);
