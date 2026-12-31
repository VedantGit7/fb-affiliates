-- Promo codes partners ask for, coupon rules and per-partner limits (OPEN-ITEMS 6.70)
-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "coupon_limits" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "coupon_settings" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "created_via" VARCHAR(12) NOT NULL DEFAULT 'STAFF';

-- CreateTable
CREATE TABLE "coupon_requests" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "requested_by_id" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "discount_type" VARCHAR(12) NOT NULL DEFAULT 'PERCENTAGE',
    "discount_value" DOUBLE PRECISION NOT NULL,
    "max_uses" INTEGER,
    "starts_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "note" VARCHAR(500),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(500),
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "coupon_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coupon_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "coupon_requests_coupon_id_key" ON "coupon_requests"("coupon_id");

-- CreateIndex
CREATE INDEX "coupon_requests_brand_id_status_idx" ON "coupon_requests"("brand_id", "status");

-- CreateIndex
CREATE INDEX "coupon_requests_affiliate_id_idx" ON "coupon_requests"("affiliate_id");

-- CreateIndex
CREATE INDEX "coupon_requests_requested_by_id_idx" ON "coupon_requests"("requested_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_requests_waiting_code" ON "coupon_requests"("code") WHERE (status = 'PENDING'::text);

-- AddForeignKey
ALTER TABLE "coupon_requests" ADD CONSTRAINT "coupon_requests_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_requests" ADD CONSTRAINT "coupon_requests_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_requests" ADD CONSTRAINT "coupon_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_requests" ADD CONSTRAINT "coupon_requests_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

