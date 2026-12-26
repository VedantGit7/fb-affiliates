-- CreateTable
CREATE TABLE "marketplace_settings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "texts" JSONB NOT NULL DEFAULT '{}',
    "categories" JSONB NOT NULL DEFAULT '[]',
    "filters" TEXT[] DEFAULT ARRAY['search', 'kind', 'category']::TEXT[],
    "image_key" TEXT,
    "image_type" VARCHAR(40),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketplace_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_listings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "kind" VARCHAR(10) NOT NULL,
    "offer_id" TEXT,
    "target_brand_id" TEXT,
    "slug" VARCHAR(80) NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "texts" JSONB NOT NULL DEFAULT '{}',
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "show_countries" BOOLEAN NOT NULL DEFAULT true,
    "image_key" TEXT,
    "image_type" VARCHAR(40),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketplace_listings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_settings_brand_id_key" ON "marketplace_settings"("brand_id");

-- CreateIndex
CREATE INDEX "marketplace_listings_brand_id_published_position_idx" ON "marketplace_listings"("brand_id", "published", "position");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_listings_brand_id_slug_key" ON "marketplace_listings"("brand_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_listings_brand_id_offer_id_key" ON "marketplace_listings"("brand_id", "offer_id");

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_listings_brand_id_target_brand_id_key" ON "marketplace_listings"("brand_id", "target_brand_id");

-- AddForeignKey
ALTER TABLE "marketplace_settings" ADD CONSTRAINT "marketplace_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_target_brand_id_fkey" FOREIGN KEY ("target_brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

