-- P3 step 3.7: smart links (TRK-11), banner impressions (TRK-12), favourites and "new" badges (MKT-5)

-- AlterTable: what a click came through, and the visitor's preferred language
ALTER TABLE "clicks" ADD COLUMN     "from_banner" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "language" VARCHAR(8),
ADD COLUMN     "smart_link_id" TEXT,
ADD COLUMN     "smart_target_id" TEXT;

-- AlterTable: when partners could first see a creative
ALTER TABLE "creatives" ADD COLUMN     "published_at" TIMESTAMP(3);
UPDATE "creatives" SET "published_at" = "created_at" WHERE "is_active";

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "banner_clicks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "impressions" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "smart_links" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT,
    "code" VARCHAR(16) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "smart_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "smart_link_rules" (
    "id" TEXT NOT NULL,
    "smart_link_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "devices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "smart_link_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "smart_link_targets" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "landing_page_id" TEXT,
    "url" VARCHAR(2048),
    "weight" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "smart_link_targets_pkey" PRIMARY KEY ("id"),
    -- A page from the catalogue or an address, not both; neither means the website
    CONSTRAINT "smart_link_targets_one_page" CHECK ("landing_page_id" IS NULL OR "url" IS NULL),
    CONSTRAINT "smart_link_targets_weight" CHECK ("weight" BETWEEN 0 AND 1000)
);

-- CreateTable: views are kept as daily counts, with nothing about the visitor but the country
CREATE TABLE "impression_days" (
    "day" DATE NOT NULL,
    "brand_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "creative_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL DEFAULT '',
    "s1" VARCHAR(255) NOT NULL DEFAULT '',
    "country" VARCHAR(2) NOT NULL DEFAULT '',
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "impression_days_pkey" PRIMARY KEY ("day","affiliate_id","creative_id","campaign_id","s1","country")
);

-- CreateTable
CREATE TABLE "creative_favourites" (
    "user_id" TEXT NOT NULL,
    "creative_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "creative_favourites_pkey" PRIMARY KEY ("user_id","creative_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "smart_links_code_key" ON "smart_links"("code");
CREATE INDEX "smart_links_brand_id_affiliate_id_idx" ON "smart_links"("brand_id", "affiliate_id");
CREATE INDEX "smart_link_rules_smart_link_id_position_idx" ON "smart_link_rules"("smart_link_id", "position");
CREATE INDEX "smart_link_targets_rule_id_position_idx" ON "smart_link_targets"("rule_id", "position");
CREATE INDEX "smart_link_targets_landing_page_id_idx" ON "smart_link_targets"("landing_page_id");
CREATE INDEX "impression_days_creative_id_day_idx" ON "impression_days"("creative_id", "day");
CREATE INDEX "impression_days_updated_at_idx" ON "impression_days"("updated_at");
CREATE INDEX "creative_favourites_creative_id_idx" ON "creative_favourites"("creative_id");
CREATE INDEX "clicks_smart_link_id_created_at_idx" ON "clicks"("smart_link_id", "created_at");

-- AddForeignKey
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_smart_link_id_fkey" FOREIGN KEY ("smart_link_id") REFERENCES "smart_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_smart_target_id_fkey" FOREIGN KEY ("smart_target_id") REFERENCES "smart_link_targets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "smart_links" ADD CONSTRAINT "smart_links_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "smart_links" ADD CONSTRAINT "smart_links_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "smart_link_rules" ADD CONSTRAINT "smart_link_rules_smart_link_id_fkey" FOREIGN KEY ("smart_link_id") REFERENCES "smart_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "smart_link_targets" ADD CONSTRAINT "smart_link_targets_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "smart_link_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "smart_link_targets" ADD CONSTRAINT "smart_link_targets_landing_page_id_fkey" FOREIGN KEY ("landing_page_id") REFERENCES "landing_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "impression_days" ADD CONSTRAINT "impression_days_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "impression_days" ADD CONSTRAINT "impression_days_creative_id_fkey" FOREIGN KEY ("creative_id") REFERENCES "creatives"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creative_favourites" ADD CONSTRAINT "creative_favourites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "creative_favourites" ADD CONSTRAINT "creative_favourites_creative_id_fkey" FOREIGN KEY ("creative_id") REFERENCES "creatives"("id") ON DELETE CASCADE ON UPDATE CASCADE;
