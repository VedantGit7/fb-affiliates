-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "UserStatus" ADD VALUE 'REJECTED';
ALTER TYPE "UserStatus" ADD VALUE 'TERMINATED';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "address" VARCHAR(512),
ADD COLUMN     "approved_at" TIMESTAMP(3),
ADD COLUMN     "company_name" TEXT,
ADD COLUMN     "manager_id" TEXT,
ADD COLUMN     "notification_prefs" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "phone" VARCHAR(32),
ADD COLUMN     "status_reason" TEXT,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "tax_id" VARCHAR(64),
ADD COLUMN     "telegram" VARCHAR(64),
ADD COLUMN     "website" VARCHAR(512);

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "auto_approve_affiliates" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "clicks" ADD COLUMN     "short_link_id" TEXT;

-- AlterTable
ALTER TABLE "partner_groups" ADD COLUMN     "payment_frequency" "PaymentFrequency";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "telegram" VARCHAR(64),
ADD COLUMN     "whatsapp" VARCHAR(32);

-- CreateTable
CREATE TABLE "affiliate_status_changes" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "from_status" "UserStatus" NOT NULL,
    "to_status" "UserStatus" NOT NULL,
    "reason" TEXT,
    "changed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliate_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "affiliate_manager_changes" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "from_manager_id" TEXT,
    "to_manager_id" TEXT,
    "changed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliate_manager_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_views" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "scope" VARCHAR(32) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "short_links" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "code" VARCHAR(16) NOT NULL,
    "name" VARCHAR(80),
    "campaign_id" TEXT,
    "params" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "short_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "affiliate_status_changes_affiliate_id_created_at_idx" ON "affiliate_status_changes"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "affiliate_manager_changes_affiliate_id_created_at_idx" ON "affiliate_manager_changes"("affiliate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "saved_views_user_id_scope_name_key" ON "saved_views"("user_id", "scope", "name");

-- CreateIndex
CREATE UNIQUE INDEX "short_links_code_key" ON "short_links"("code");

-- CreateIndex
CREATE INDEX "short_links_affiliate_id_created_at_idx" ON "short_links"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "affiliates_manager_id_idx" ON "affiliates"("manager_id");

-- CreateIndex
CREATE INDEX "affiliates_tags_idx" ON "affiliates" USING GIN ("tags");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_short_link_id_fkey" FOREIGN KEY ("short_link_id") REFERENCES "short_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_status_changes" ADD CONSTRAINT "affiliate_status_changes_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_status_changes" ADD CONSTRAINT "affiliate_status_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_manager_changes" ADD CONSTRAINT "affiliate_manager_changes_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_manager_changes" ADD CONSTRAINT "affiliate_manager_changes_from_manager_id_fkey" FOREIGN KEY ("from_manager_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_manager_changes" ADD CONSTRAINT "affiliate_manager_changes_to_manager_id_fkey" FOREIGN KEY ("to_manager_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_manager_changes" ADD CONSTRAINT "affiliate_manager_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: partners who are already active count as approved when they joined
UPDATE "affiliates" a SET "approved_at" = a."created_at"
FROM "users" u WHERE u."id" = a."user_id" AND u."status" = 'ACTIVE' AND a."approved_at" IS NULL;
