
-- CreateEnum
CREATE TYPE "QualityEvent" AS ENUM ('FIRST_PURCHASE', 'PURCHASE', 'RESET');

-- CreateEnum
CREATE TYPE "QualityCheck" AS ENUM ('REFUND', 'NO_TRADING');

-- CreateEnum
CREATE TYPE "QualityAction" AS ENUM ('REVIEW', 'REJECT');

-- AlterTable
ALTER TABLE "fraud_reviews" ADD COLUMN     "hold_until" TIMESTAMP(3),
ADD COLUMN     "partner_note" VARCHAR(500),
ADD COLUMN     "rules" JSONB;

-- CreateTable
CREATE TABLE "quality_rules" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "event" "QualityEvent" NOT NULL,
    "check" "QualityCheck" NOT NULL,
    "percent" DECIMAL(7,4),
    "min_trades" INTEGER,
    "duration_hours" INTEGER NOT NULL,
    "action" "QualityAction" NOT NULL DEFAULT 'REVIEW',
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "product_types" "ProductType"[] DEFAULT ARRAY[]::"ProductType"[],
    "min_amount_cents" INTEGER,
    "trust_levels" "TrustLevel"[] DEFAULT ARRAY[]::"TrustLevel"[],
    "partner_message" VARCHAR(300),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quality_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quality_rules_brand_id_enabled_idx" ON "quality_rules"("brand_id", "enabled");

-- CreateIndex
CREATE INDEX "fraud_reviews_held_for_hold_until_idx" ON "fraud_reviews"("held_for", "hold_until");

-- AddForeignKey
ALTER TABLE "quality_rules" ADD CONSTRAINT "quality_rules_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_rules" ADD CONSTRAINT "quality_rules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A rule checks one thing over a window of 1 hour to 30 days
ALTER TABLE "quality_rules" ADD CONSTRAINT "quality_rules_check" CHECK (
  "duration_hours" BETWEEN 1 AND 720
  AND ("min_amount_cents" IS NULL OR "min_amount_cents" >= 0)
  AND (
    ("check" = 'REFUND' AND "percent" > 0 AND "percent" <= 100 AND "min_trades" IS NULL)
    OR ("check" = 'NO_TRADING' AND "min_trades" BETWEEN 1 AND 1000 AND "percent" IS NULL)
  )
);

-- A sale waiting for a quality rule's window knows when the window ends
ALTER TABLE "fraud_reviews" ADD CONSTRAINT "fraud_reviews_quality_check" CHECK (
  "held_for" <> 'quality_window' OR ("hold_until" IS NOT NULL AND "rules" IS NOT NULL)
);
