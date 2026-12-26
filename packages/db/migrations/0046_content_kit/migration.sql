-- CreateTable
CREATE TABLE "content_kit_settings" (
    "brand_id" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_kit_settings_pkey" PRIMARY KEY ("brand_id")
);

-- CreateTable
CREATE TABLE "content_items" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT NOT NULL,
    "user_id" TEXT,
    "kind" VARCHAR(40) NOT NULL,
    "type" VARCHAR(10) NOT NULL,
    "language" VARCHAR(8) NOT NULL,
    "country" CHAR(2),
    "offer_key" VARCHAR(40),
    "tone" VARCHAR(40),
    "template_key" VARCHAR(40),
    "size" VARCHAR(9),
    "body" TEXT NOT NULL DEFAULT '',
    "headline" VARCHAR(200),
    "cta" VARCHAR(60),
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "ai_run_id" TEXT,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "review_note" VARCHAR(500),
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "uses" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMP(3),
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "content_items_brand_id_status_created_at_idx" ON "content_items"("brand_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "content_items_affiliate_id_created_at_idx" ON "content_items"("affiliate_id", "created_at");

-- AddForeignKey
ALTER TABLE "content_kit_settings" ADD CONSTRAINT "content_kit_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

