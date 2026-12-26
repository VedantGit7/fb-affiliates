-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "TrustLevel" AS ENUM ('NEW', 'STANDARD', 'TRUSTED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "affiliate_payout_accounts" ADD COLUMN     "details_fingerprint" TEXT;

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "risk_level" "RiskLevel" NOT NULL DEFAULT 'LOW',
ADD COLUMN     "risk_level_locked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "risk_reasons" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "risk_score" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "risk_updated_at" TIMESTAMP(3),
ADD COLUMN     "trust_level" "TrustLevel" NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "fraud_settings" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "events" ADD COLUMN     "client_device_hash" TEXT,
ADD COLUMN     "client_ip_hash" TEXT,
ADD COLUMN     "review_status" "ReviewStatus",
ADD COLUMN     "risk_reasons" JSONB;

-- AlterTable
ALTER TABLE "traders" ADD COLUMN     "email_domain" VARCHAR(253);

-- CreateTable
CREATE TABLE "fraud_rules" (
    "brand_id" TEXT NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "weight" INTEGER NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fraud_rules_pkey" PRIMARY KEY ("brand_id","key")
);

-- CreateTable
CREATE TABLE "fraud_reviews" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "event_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "held_for" VARCHAR(24) NOT NULL,
    "threshold" INTEGER NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(1000),
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fraud_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fraud_reviews_event_id_key" ON "fraud_reviews"("event_id");

-- CreateIndex
CREATE INDEX "fraud_reviews_status_created_at_idx" ON "fraud_reviews"("status", "created_at");

-- CreateIndex
CREATE INDEX "fraud_reviews_affiliate_id_status_idx" ON "fraud_reviews"("affiliate_id", "status");

-- CreateIndex
CREATE INDEX "affiliate_payout_accounts_details_fingerprint_idx" ON "affiliate_payout_accounts"("details_fingerprint");

-- CreateIndex
CREATE INDEX "affiliates_risk_level_idx" ON "affiliates"("risk_level");

-- CreateIndex
CREATE INDEX "clicks_ip_hash_created_at_idx" ON "clicks"("ip_hash", "created_at");

-- CreateIndex
CREATE INDEX "events_client_ip_hash_idx" ON "events"("client_ip_hash");

-- CreateIndex
CREATE INDEX "events_client_device_hash_idx" ON "events"("client_device_hash");

-- AddForeignKey
ALTER TABLE "fraud_rules" ADD CONSTRAINT "fraud_rules_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_reviews" ADD CONSTRAINT "fraud_reviews_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_reviews" ADD CONSTRAINT "fraud_reviews_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_reviews" ADD CONSTRAINT "fraud_reviews_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_reviews" ADD CONSTRAINT "fraud_reviews_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

