-- A partner may approve or decline the sub-affiliates who apply under them (staff still can too)
-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "sub_approval_by_master" BOOLEAN NOT NULL DEFAULT true;
