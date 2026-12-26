-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('OPEN', 'DONE');

-- AlterEnum
ALTER TYPE "ImportKind" ADD VALUE 'PARTNER_CHANGES';

-- AlterTable
ALTER TABLE "plan_assignments" ADD COLUMN     "region_id" TEXT;

-- CreateTable
CREATE TABLE "partner_notes" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "author_id" TEXT,
    "body" VARCHAR(5000) NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMP(3),

    CONSTRAINT "partner_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_tasks" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "details" VARCHAR(2000),
    "status" "TaskStatus" NOT NULL DEFAULT 'OPEN',
    "due_at" TIMESTAMP(3),
    "remind_at" TIMESTAMP(3),
    "reminded_at" TIMESTAMP(3),
    "assignee_id" TEXT,
    "created_by_id" TEXT,
    "completed_by_id" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(60) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "country_settings" (
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "country" CHAR(2) NOT NULL,
    "traders_blocked" BOOLEAN NOT NULL DEFAULT false,
    "region_id" TEXT,
    "note" VARCHAR(300),
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "country_settings_pkey" PRIMARY KEY ("brand_id","country")
);

-- CreateIndex
CREATE INDEX "partner_notes_affiliate_id_created_at_idx" ON "partner_notes"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "partner_tasks_affiliate_id_status_idx" ON "partner_tasks"("affiliate_id", "status");

-- CreateIndex
CREATE INDEX "partner_tasks_assignee_id_status_due_at_idx" ON "partner_tasks"("assignee_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "partner_tasks_status_remind_at_idx" ON "partner_tasks"("status", "remind_at");

-- CreateIndex
CREATE UNIQUE INDEX "regions_brand_id_name_key" ON "regions"("brand_id", "name");

-- CreateIndex
CREATE INDEX "country_settings_region_id_idx" ON "country_settings"("region_id");

-- CreateIndex
CREATE INDEX "plan_assignments_region_id_effective_from_idx" ON "plan_assignments"("region_id", "effective_from");

-- AddForeignKey
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_notes" ADD CONSTRAINT "partner_notes_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_notes" ADD CONSTRAINT "partner_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_tasks" ADD CONSTRAINT "partner_tasks_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_tasks" ADD CONSTRAINT "partner_tasks_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_tasks" ADD CONSTRAINT "partner_tasks_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_tasks" ADD CONSTRAINT "partner_tasks_completed_by_id_fkey" FOREIGN KEY ("completed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regions" ADD CONSTRAINT "regions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "country_settings" ADD CONSTRAINT "country_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "country_settings" ADD CONSTRAINT "country_settings_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "country_settings" ADD CONSTRAINT "country_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One target at most: campaign, affiliate, partner group, country or region (none = brand default)
ALTER TABLE "plan_assignments" DROP CONSTRAINT "plan_assignments_target_check";
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_target_check"
  CHECK (num_nonnulls("affiliate_id", "partner_group_id", "campaign_id", "country", "region_id") <= 1
     AND ("country" IS NULL OR "country" ~ '^[A-Z]{2}$')
     AND ("effective_to" IS NULL OR "effective_to" > "effective_from"));

-- Country codes are stored upper case
ALTER TABLE "country_settings" ADD CONSTRAINT "country_settings_country_check" CHECK ("country" ~ '^[A-Z]{2}$');
