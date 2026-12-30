-- How long a partner invitation link works (hours), and the country code phone fields start with
-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "default_phone_country" CHAR(2) NOT NULL DEFAULT 'AE',
ADD COLUMN     "invite_link_hours" INTEGER NOT NULL DEFAULT 72;
