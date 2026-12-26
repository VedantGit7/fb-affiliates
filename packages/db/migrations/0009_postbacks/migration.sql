-- 0009_postbacks: postbacks to affiliates (P1 step 1.7, SPEC API-2, API-3).
-- A partner sets a URL with macros per event (signup, first purchase, purchase, refund), for all or
-- selected campaigns. Processing an event queues one delivery per matching postback (unique per
-- postback and event); the connector worker sends it, signed, with retries and backoff, and logs each try.
-- Sale amounts ({amount}) are shared only with partners staff allow (affiliates.postback_amounts).
-- CreateEnum
CREATE TYPE "PostbackTrigger" AS ENUM ('SIGNUP', 'FIRST_PURCHASE', 'PURCHASE', 'REFUND');

-- CreateEnum
CREATE TYPE "PostbackMethod" AS ENUM ('GET', 'POST');

-- CreateEnum
CREATE TYPE "PostbackDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "postback_amounts" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "postbacks" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT NOT NULL,
    "trigger" "PostbackTrigger" NOT NULL,
    "campaign_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "method" "PostbackMethod" NOT NULL DEFAULT 'GET',
    "url_template" VARCHAR(2048) NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "debug_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "postbacks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "postback_deliveries" (
    "id" TEXT NOT NULL,
    "postback_id" TEXT,
    "affiliate_id" TEXT NOT NULL,
    "event_id" TEXT,
    "trigger" "PostbackTrigger" NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "status" "PostbackDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "method" "PostbackMethod" NOT NULL,
    "url" VARCHAR(4096) NOT NULL,
    "body" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "last_attempt_at" TIMESTAMP(3),
    "response_code" INTEGER,
    "duration_ms" INTEGER,
    "error" VARCHAR(500),
    "response_body" VARCHAR(1000),
    "log" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "postback_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "postbacks_affiliate_id_trigger_idx" ON "postbacks"("affiliate_id", "trigger");

-- CreateIndex
CREATE INDEX "postback_deliveries_status_next_attempt_at_idx" ON "postback_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "postback_deliveries_affiliate_id_created_at_idx" ON "postback_deliveries"("affiliate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "postback_deliveries_postback_id_event_id_key" ON "postback_deliveries"("postback_id", "event_id");

-- AddForeignKey
ALTER TABLE "postbacks" ADD CONSTRAINT "postbacks_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "postbacks" ADD CONSTRAINT "postbacks_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "postback_deliveries" ADD CONSTRAINT "postback_deliveries_postback_id_fkey" FOREIGN KEY ("postback_id") REFERENCES "postbacks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "postback_deliveries" ADD CONSTRAINT "postback_deliveries_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "postback_deliveries" ADD CONSTRAINT "postback_deliveries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

