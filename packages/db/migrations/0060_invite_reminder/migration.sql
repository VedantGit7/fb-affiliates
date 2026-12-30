-- A reminder to an invited partner before the invitation link stops working (hours before; 0: off)
-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "invite_reminder_hours" INTEGER NOT NULL DEFAULT 24;
