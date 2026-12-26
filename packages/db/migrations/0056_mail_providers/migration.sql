-- Step 5.8 (deployment): the services that send email, tried in order, with their daily use
-- CreateTable
CREATE TABLE "mail_providers" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(100) NOT NULL,
    "preset" VARCHAR(32) NOT NULL,
    "host" VARCHAR(200) NOT NULL,
    "port" INTEGER NOT NULL,
    "secure" BOOLEAN NOT NULL DEFAULT false,
    "credentials_encrypted" TEXT,
    "from_email" VARCHAR(200),
    "position" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "daily_limit" INTEGER,
    "monthly_limit" INTEGER,
    "paused_until" TIMESTAMP(3),
    "pause_reason" VARCHAR(300),
    "last_error" VARCHAR(500),
    "last_error_at" TIMESTAMP(3),
    "last_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_provider_usage" (
    "provider_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "mail_provider_usage_pkey" PRIMARY KEY ("provider_id","day")
);

-- CreateIndex
CREATE INDEX "mail_providers_brand_id_position_idx" ON "mail_providers"("brand_id", "position");

-- AddForeignKey
ALTER TABLE "mail_providers" ADD CONSTRAINT "mail_providers_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mail_provider_usage" ADD CONSTRAINT "mail_provider_usage_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "mail_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

