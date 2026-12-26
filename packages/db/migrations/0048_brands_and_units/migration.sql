-- DropIndex
DROP INDEX "affiliates_user_id_key";

-- DropIndex
DROP INDEX "notifications_user_id_created_at_idx";

-- DropIndex
DROP INDEX "saved_views_user_id_scope_name_key";

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "business_unit_id" TEXT,
ADD COLUMN     "status" "UserStatus" NOT NULL DEFAULT 'PENDING';

-- AlterTable
ALTER TABLE "api_keys" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "brand_id" TEXT DEFAULT 'fb';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "join_from_other_brands" VARCHAR(10) NOT NULL DEFAULT 'apply',
ADD COLUMN     "reply_to" VARCHAR(200),
ADD COLUMN     "sender_email" VARCHAR(200),
ADD COLUMN     "sender_name" VARCHAR(80),
ADD COLUMN     "unit_levels" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "report_files" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "report_schedules" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "saved_views" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "staff_brand_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "staff_unit_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "webhook_deliveries" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- CreateTable
CREATE TABLE "business_units" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "name" VARCHAR(80) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_units_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "business_units_brand_id_parent_id_idx" ON "business_units"("brand_id", "parent_id");

-- CreateIndex
CREATE INDEX "affiliates_user_id_idx" ON "affiliates"("user_id");

-- CreateIndex
CREATE INDEX "affiliates_business_unit_id_idx" ON "affiliates"("business_unit_id");

-- CreateIndex
CREATE INDEX "affiliates_brand_id_status_idx" ON "affiliates"("brand_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "affiliates_brand_id_user_id_key" ON "affiliates"("brand_id", "user_id");

-- CreateIndex
CREATE INDEX "audit_logs_brand_id_created_at_idx" ON "audit_logs"("brand_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_brand_id_created_at_idx" ON "notifications"("user_id", "brand_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "saved_views_user_id_brand_id_scope_name_key" ON "saved_views"("user_id", "brand_id", "scope", "name");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_business_unit_id_fkey" FOREIGN KEY ("business_unit_id") REFERENCES "business_units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backfill: until now a partner's approval was the sign-in's status; each partner account (one
-- per brand) now keeps its own, starting from what it was
UPDATE "affiliates" a SET "status" = u."status" FROM "users" u WHERE u."id" = a."user_id";
