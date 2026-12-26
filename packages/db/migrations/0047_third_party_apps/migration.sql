-- CreateTable
CREATE TABLE "app_settings" (
    "brand_id" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "secrets" JSONB NOT NULL DEFAULT '{}',
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("brand_id")
);

-- CreateTable
CREATE TABLE "app_tour_views" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tour_key" VARCHAR(40) NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_tour_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_contacts" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "external_id" VARCHAR(64),
    "email" VARCHAR(320) NOT NULL,
    "hash" VARCHAR(64) NOT NULL,
    "synced_at" TIMESTAMP(3),
    "error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_sync_runs" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "trigger" VARCHAR(10) NOT NULL,
    "by_id" TEXT,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" VARCHAR(500),
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "crm_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_tour_views_user_id_tour_key_key" ON "app_tour_views"("user_id", "tour_key");

-- CreateIndex
CREATE UNIQUE INDEX "crm_contacts_affiliate_id_key" ON "crm_contacts"("affiliate_id");

-- CreateIndex
CREATE INDEX "crm_contacts_brand_id_synced_at_idx" ON "crm_contacts"("brand_id", "synced_at");

-- CreateIndex
CREATE INDEX "crm_sync_runs_brand_id_started_at_idx" ON "crm_sync_runs"("brand_id", "started_at");

-- AddForeignKey
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_tour_views" ADD CONSTRAINT "app_tour_views_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_tour_views" ADD CONSTRAINT "app_tour_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sync_runs" ADD CONSTRAINT "crm_sync_runs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

