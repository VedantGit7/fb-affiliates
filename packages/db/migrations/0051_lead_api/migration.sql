-- CreateEnum
CREATE TYPE "LeadState" AS ENUM ('REFUSED', 'WAITING', 'QUEUED', 'SENDING', 'SENT', 'REJECTED', 'FAILED', 'UNCLEAR');

-- CreateTable
CREATE TABLE "lead_settings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "statuses" JSONB NOT NULL DEFAULT '[]',
    "retention_days" INTEGER NOT NULL DEFAULT 90,
    "consent_max_age_hours" INTEGER NOT NULL DEFAULT 24,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_consent_texts" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "version" INTEGER NOT NULL,
    "texts" JSONB NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_consent_texts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_products" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "offer_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phone_rules" JSONB NOT NULL DEFAULT '[]',
    "also_required" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "duplicate" JSONB NOT NULL DEFAULT '{}',
    "daily_cap" INTEGER,
    "monthly_cap" INTEGER,
    "partner_daily_cap" INTEGER,
    "partner_monthly_cap" INTEGER,
    "forward" BOOLEAN NOT NULL DEFAULT false,
    "method" VARCHAR(8) NOT NULL DEFAULT 'POST',
    "url" TEXT,
    "format" VARCHAR(8) NOT NULL DEFAULT 'json',
    "mapping" JSONB NOT NULL DEFAULT '[]',
    "headers" JSONB NOT NULL DEFAULT '[]',
    "auth" JSONB NOT NULL DEFAULT '{}',
    "auth_secret" TEXT,
    "answer" JSONB NOT NULL DEFAULT '{}',
    "schedule" JSONB NOT NULL DEFAULT '{}',
    "retries" JSONB NOT NULL DEFAULT '{}',
    "idempotent" BOOLEAN NOT NULL DEFAULT false,
    "timeout_seconds" INTEGER NOT NULL DEFAULT 15,
    "status_secret" TEXT,
    "status_map" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "offer_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "api_key_id" TEXT,
    "partner_ref" VARCHAR(100),
    "state" "LeadState" NOT NULL,
    "refusal" VARCHAR(30),
    "refusal_note" TEXT,
    "country" VARCHAR(2),
    "language" VARCHAR(8),
    "sub_ids" JSONB NOT NULL DEFAULT '{}',
    "data" TEXT,
    "email_hash" VARCHAR(64),
    "phone_hash" VARCHAR(64),
    "consent_at" TIMESTAMP(3),
    "consent_version" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "lease_until" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "external_id" VARCHAR(120),
    "last_error" TEXT,
    "status" VARCHAR(40),
    "status_at" TIMESTAMP(3),
    "erase_after" TIMESTAMP(3),
    "erased_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_attempts" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "lead_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "outcome" VARCHAR(20) NOT NULL,
    "code" INTEGER,
    "ms" INTEGER,
    "error" TEXT,
    "answer" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "lead_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_status_changes" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "lead_id" TEXT NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "theirs" VARCHAR(60),
    "note" TEXT,
    "source" VARCHAR(20) NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lead_settings_brand_id_key" ON "lead_settings"("brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_consent_texts_brand_id_version_key" ON "lead_consent_texts"("brand_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "lead_products_offer_id_key" ON "lead_products"("offer_id");

-- CreateIndex
CREATE INDEX "leads_brand_id_created_at_idx" ON "leads"("brand_id", "created_at");

-- CreateIndex
CREATE INDEX "leads_offer_id_created_at_idx" ON "leads"("offer_id", "created_at");

-- CreateIndex
CREATE INDEX "leads_affiliate_id_created_at_idx" ON "leads"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "leads_state_next_attempt_at_idx" ON "leads"("state", "next_attempt_at");

-- CreateIndex
CREATE INDEX "leads_offer_id_email_hash_idx" ON "leads"("offer_id", "email_hash");

-- CreateIndex
CREATE INDEX "leads_offer_id_phone_hash_idx" ON "leads"("offer_id", "phone_hash");

-- CreateIndex
CREATE INDEX "leads_brand_id_email_hash_idx" ON "leads"("brand_id", "email_hash");

-- CreateIndex
CREATE INDEX "leads_brand_id_phone_hash_idx" ON "leads"("brand_id", "phone_hash");

-- CreateIndex
CREATE INDEX "leads_erase_after_idx" ON "leads"("erase_after");

-- CreateIndex
CREATE UNIQUE INDEX "leads_affiliate_id_partner_ref_key" ON "leads"("affiliate_id", "partner_ref");

-- CreateIndex
CREATE UNIQUE INDEX "lead_attempts_lead_id_number_key" ON "lead_attempts"("lead_id", "number");

-- CreateIndex
CREATE INDEX "lead_status_changes_lead_id_created_at_idx" ON "lead_status_changes"("lead_id", "created_at");

-- AddForeignKey
ALTER TABLE "lead_settings" ADD CONSTRAINT "lead_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_consent_texts" ADD CONSTRAINT "lead_consent_texts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_products" ADD CONSTRAINT "lead_products_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_products" ADD CONSTRAINT "lead_products_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_attempts" ADD CONSTRAINT "lead_attempts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_attempts" ADD CONSTRAINT "lead_attempts_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_status_changes" ADD CONSTRAINT "lead_status_changes_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_status_changes" ADD CONSTRAINT "lead_status_changes_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A refused lead keeps its reason, never the visitor's details
ALTER TABLE "leads" ADD CONSTRAINT "leads_refused_without_details" CHECK ("state" <> 'REFUSED' OR ("data" IS NULL AND "email_hash" IS NULL AND "phone_hash" IS NULL));
-- A lead that was sent says when
ALTER TABLE "leads" ADD CONSTRAINT "leads_sent_has_time" CHECK ("state" <> 'SENT' OR "sent_at" IS NOT NULL);
