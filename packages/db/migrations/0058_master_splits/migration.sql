-- Partners choose the split of their own subs' commissions (MT-4), up to a share staff set
-- AlterTable
ALTER TABLE "affiliate_splits" ADD COLUMN     "source" VARCHAR(8) NOT NULL DEFAULT 'STAFF';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "master_group_id" TEXT,
ADD COLUMN     "master_split_percent" DECIMAL(7,4),
ADD COLUMN     "split_by_staff" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sub_split_default" DECIMAL(7,4),
ADD COLUMN     "sub_split_max" DECIMAL(7,4);

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "master_split_max" DECIMAL(7,4) NOT NULL DEFAULT 20,
ADD COLUMN     "master_splits" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "master_sub_groups" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "master_id" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "percent" DECIMAL(7,4) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "master_sub_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "master_sub_groups_master_id_name_key" ON "master_sub_groups"("master_id", "name");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_master_group_id_fkey" FOREIGN KEY ("master_group_id") REFERENCES "master_sub_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_sub_groups" ADD CONSTRAINT "master_sub_groups_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every split so far was set by staff by hand: those subs stay with staff
UPDATE "affiliates" a SET "split_by_staff" = true
 WHERE EXISTS (SELECT 1 FROM "affiliate_splits" s WHERE s."affiliate_id" = a."id"
                 AND (s."effective_to" IS NULL OR s."effective_to" > now()));
