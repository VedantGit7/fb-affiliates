-- Sign-in records and their settings (OPEN-ITEMS 6.71)
-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "sign_in_alert_failures" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "sign_in_keep_days" INTEGER NOT NULL DEFAULT 90;

-- CreateTable
CREATE TABLE "sign_in_events" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "linked_by" VARCHAR(20),
    "step" VARCHAR(30) NOT NULL,
    "outcome" VARCHAR(40) NOT NULL,
    "email_hash" VARCHAR(64),
    "email_shown" VARCHAR(160),
    "site" VARCHAR(160),
    "ip_prefix" VARCHAR(64),
    "device" VARCHAR(160),
    "ref" VARCHAR(12) NOT NULL,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sign_in_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sign_in_events_user_id_created_at_idx" ON "sign_in_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "sign_in_events_email_hash_created_at_idx" ON "sign_in_events"("email_hash", "created_at");

-- CreateIndex
CREATE INDEX "sign_in_events_ref_idx" ON "sign_in_events"("ref");

-- CreateIndex
CREATE INDEX "sign_in_events_ip_prefix_created_at_idx" ON "sign_in_events"("ip_prefix", "created_at");

-- CreateIndex
CREATE INDEX "sign_in_events_created_at_idx" ON "sign_in_events"("created_at");

-- AddForeignKey
ALTER TABLE "sign_in_events" ADD CONSTRAINT "sign_in_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
