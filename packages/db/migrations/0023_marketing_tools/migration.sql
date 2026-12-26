-- CreateEnum
CREATE TYPE "CreativeKind" AS ENUM ('BANNER', 'VIDEO', 'MAILER', 'SOCIAL', 'LOGO', 'DOCUMENT');

-- CreateEnum
CREATE TYPE "PartnerDomainStatus" AS ENUM ('PENDING', 'ACTIVE', 'DISABLED');

-- DropForeignKey
ALTER TABLE "clicks" DROP CONSTRAINT "clicks_creative_id_fkey";

-- DropForeignKey
ALTER TABLE "resources" DROP CONSTRAINT "resources_brand_id_fkey";

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "partner_domains_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "creatives" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "kind" "CreativeKind" NOT NULL,
    "file_key" TEXT,
    "file_name" VARCHAR(200),
    "mime_type" VARCHAR(100),
    "file_size" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "external_url" VARCHAR(2048),
    "subject" VARCHAR(200),
    "body" TEXT,
    "language" VARCHAR(8),
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "landing_page_id" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "creatives_pkey" PRIMARY KEY ("id")
);

-- Refferq's resources become creatives, keeping their IDs so clicks stay linked (P2 step 2.9)
INSERT INTO "creatives" ("id", "brand_id", "name", "description", "kind", "external_url", "file_name",
  "mime_type", "file_size", "is_active", "downloads", "created_at", "updated_at")
SELECT "id", "brand_id", left("title", 120), left("description", 1000),
  (CASE "type"
     WHEN 'BANNER' THEN 'BANNER' WHEN 'LOGO' THEN 'LOGO' WHEN 'VIDEO' THEN 'VIDEO'
     WHEN 'EMAIL_TEMPLATE' THEN 'MAILER' WHEN 'SOCIAL_POST' THEN 'SOCIAL'
     ELSE 'DOCUMENT' END)::"CreativeKind",
  left("file_url", 2048), left("file_name", 200), left("mime_type", 100), "file_size", "is_active",
  "downloads", "created_at", "updated_at"
FROM "resources";

-- DropTable
DROP TABLE "resources";

-- CreateTable
CREATE TABLE "landing_pages" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(120) NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "description" VARCHAR(500),
    "language" VARCHAR(8),
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "product_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "landing_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "utm_templates" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT,
    "name" VARCHAR(80) NOT NULL,
    "source" VARCHAR(255),
    "medium" VARCHAR(255),
    "campaign" VARCHAR(255),
    "term" VARCHAR(255),
    "content" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "utm_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_domains" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT NOT NULL,
    "domain" VARCHAR(253) NOT NULL,
    "status" "PartnerDomainStatus" NOT NULL DEFAULT 'PENDING',
    "verify_token" VARCHAR(64) NOT NULL,
    "last_check_at" TIMESTAMP(3),
    "last_error" VARCHAR(500),
    "verified_at" TIMESTAMP(3),
    "changed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_domains_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "creatives_brand_id_kind_is_active_idx" ON "creatives"("brand_id", "kind", "is_active");

-- CreateIndex
CREATE INDEX "landing_pages_brand_id_is_active_sort_order_idx" ON "landing_pages"("brand_id", "is_active", "sort_order");

-- CreateIndex
CREATE INDEX "utm_templates_brand_id_affiliate_id_idx" ON "utm_templates"("brand_id", "affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "partner_domains_domain_key" ON "partner_domains"("domain");

-- CreateIndex
CREATE INDEX "partner_domains_affiliate_id_idx" ON "partner_domains"("affiliate_id");

-- AddForeignKey
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_creative_id_fkey" FOREIGN KEY ("creative_id") REFERENCES "creatives"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creatives" ADD CONSTRAINT "creatives_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creatives" ADD CONSTRAINT "creatives_landing_page_id_fkey" FOREIGN KEY ("landing_page_id") REFERENCES "landing_pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creatives" ADD CONSTRAINT "creatives_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "utm_templates" ADD CONSTRAINT "utm_templates_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "utm_templates" ADD CONSTRAINT "utm_templates_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_domains" ADD CONSTRAINT "partner_domains_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_domains" ADD CONSTRAINT "partner_domains_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_domains" ADD CONSTRAINT "partner_domains_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

