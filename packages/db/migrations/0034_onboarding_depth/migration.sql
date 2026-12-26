-- CreateEnum
CREATE TYPE "IdentityCheckStatus" AS ENUM ('STARTED', 'PENDING', 'APPROVED', 'RETRY', 'REJECTED');

-- AlterEnum
ALTER TYPE "ComplianceItemType" ADD VALUE 'IDENTITY_CHECK';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "expected_volume" VARCHAR(40),
ADD COLUMN     "signup_ip_country" CHAR(2),
ADD COLUMN     "social_links" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "traffic_sources" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "application_questions" ADD COLUMN     "applies_to" "PartnerType",
ADD COLUMN     "countries" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "signup_fields" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "compliance_documents" ADD COLUMN     "scanned_at" TIMESTAMP(3),
ADD COLUMN     "scanned_with" VARCHAR(60);

-- CreateTable
CREATE TABLE "identity_provider_accounts" (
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

    CONSTRAINT "identity_provider_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_checks" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "level_name" VARCHAR(100) NOT NULL,
    "applicant_id" VARCHAR(100),
    "status" "IdentityCheckStatus" NOT NULL DEFAULT 'STARTED',
    "provider_status" VARCHAR(60),
    "reject_labels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "partner_message" VARCHAR(1000),
    "staff_note" VARCHAR(1000),
    "verified_name" VARCHAR(200),
    "verified_country" CHAR(2),
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "next_check_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "identity_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "identity_provider_accounts_brand_id_idx" ON "identity_provider_accounts"("brand_id");

-- CreateIndex
CREATE INDEX "identity_checks_status_next_check_at_idx" ON "identity_checks"("status", "next_check_at");

-- CreateIndex
CREATE UNIQUE INDEX "identity_checks_affiliate_id_provider_id_level_name_key" ON "identity_checks"("affiliate_id", "provider_id", "level_name");

-- CreateIndex
CREATE UNIQUE INDEX "identity_checks_provider_id_applicant_id_key" ON "identity_checks"("provider_id", "applicant_id");

-- AddForeignKey
ALTER TABLE "identity_provider_accounts" ADD CONSTRAINT "identity_provider_accounts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_checks" ADD CONSTRAINT "identity_checks_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_checks" ADD CONSTRAINT "identity_checks_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "identity_provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Providers the adapter knows (@fb/identity)
ALTER TABLE "identity_provider_accounts" ADD CONSTRAINT "identity_provider_accounts_provider_check" CHECK (provider IN ('sumsub'));
ALTER TABLE "identity_checks" ADD CONSTRAINT "identity_checks_provider_check" CHECK (provider IN ('sumsub'));
