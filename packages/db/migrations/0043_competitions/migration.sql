-- CreateEnum
CREATE TYPE "CompetitionStatus" AS ENUM ('DRAFT', 'OPEN', 'REVIEW', 'FINISHED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CompetitionJoin" AS ENUM ('AUTO', 'SELF', 'INVITE');

-- CreateEnum
CREATE TYPE "CompetitionRepeat" AS ENUM ('NONE', 'WEEKLY', 'MONTHLY', 'QUARTERLY');

-- CreateEnum
CREATE TYPE "CompetitionEntryStatus" AS ENUM ('INVITED', 'JOINED', 'DECLINED', 'LEFT', 'DISQUALIFIED');

-- AlterEnum
ALTER TYPE "CommissionKind" ADD VALUE 'PRIZE';

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "nickname" VARCHAR(24);

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "competition_id" TEXT;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "prize_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "competitions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(80) NOT NULL,
    "names" JSONB NOT NULL DEFAULT '{}',
    "description" VARCHAR(1000),
    "descriptions" JSONB NOT NULL DEFAULT '{}',
    "terms" VARCHAR(5000),
    "terms_texts" JSONB NOT NULL DEFAULT '{}',
    "image_key" VARCHAR(64),
    "image_type" VARCHAR(40),
    "image_width" INTEGER,
    "image_height" INTEGER,
    "status" "CompetitionStatus" NOT NULL DEFAULT 'DRAFT',
    "start_day" VARCHAR(10) NOT NULL,
    "end_day" VARCHAR(10) NOT NULL,
    "time_zone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "join" "CompetitionJoin" NOT NULL DEFAULT 'AUTO',
    "affiliate_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "partner_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excluded_affiliate_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "show_names" BOOLEAN NOT NULL DEFAULT false,
    "show_points" BOOLEAN NOT NULL DEFAULT false,
    "places_shown" INTEGER NOT NULL DEFAULT 10,
    "notify" BOOLEAN NOT NULL DEFAULT true,
    "rules" JSONB NOT NULL,
    "repeat" "CompetitionRepeat" NOT NULL DEFAULT 'NONE',
    "repeat_publish" BOOLEAN NOT NULL DEFAULT true,
    "repeat_ahead_days" INTEGER NOT NULL DEFAULT 7,
    "repeat_until" VARCHAR(10),
    "series_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMP(3),
    "announced_at" TIMESTAMP(3),
    "scored_at" TIMESTAMP(3),
    "requested_by_id" TEXT,
    "requested_at" TIMESTAMP(3),
    "requested_key" VARCHAR(64),
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "approval_note" VARCHAR(500),
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" VARCHAR(500),
    "cancel_reasons" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "competitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competition_entries" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "competition_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" "CompetitionEntryStatus" NOT NULL DEFAULT 'JOINED',
    "joined_at" TIMESTAMP(3),
    "reason" VARCHAR(500),
    "reasons" JSONB NOT NULL DEFAULT '{}',
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "kpi_values" JSONB NOT NULL DEFAULT '{}',
    "earned_points" BIGINT NOT NULL DEFAULT 0,
    "penalty_points" BIGINT NOT NULL DEFAULT 0,
    "points" BIGINT NOT NULL DEFAULT 0,
    "last_result_at" TIMESTAMP(3),
    "place" INTEGER,
    "tied" BOOLEAN NOT NULL DEFAULT false,
    "prize_cents" INTEGER NOT NULL DEFAULT 0,
    "prize_id" VARCHAR(40),
    "scored_at" TIMESTAMP(3),
    "prize_given_at" TIMESTAMP(3),
    "prize_given_by_id" TEXT,
    "prize_note" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competition_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competition_penalties" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "competition_id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by_id" TEXT,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "competition_penalties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "competition_changes" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "competition_id" TEXT NOT NULL,
    "parts" TEXT[],
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "competition_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "competitions_brand_id_status_starts_at_idx" ON "competitions"("brand_id", "status", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "competitions_series_id_number_key" ON "competitions"("series_id", "number");

-- CreateIndex
CREATE INDEX "competition_entries_affiliate_id_created_at_idx" ON "competition_entries"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "competition_entries_competition_id_place_idx" ON "competition_entries"("competition_id", "place");

-- CreateIndex
CREATE UNIQUE INDEX "competition_entries_competition_id_affiliate_id_key" ON "competition_entries"("competition_id", "affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "competition_entries_competition_id_number_key" ON "competition_entries"("competition_id", "number");

-- CreateIndex
CREATE INDEX "competition_penalties_competition_id_idx" ON "competition_penalties"("competition_id");

-- CreateIndex
CREATE INDEX "competition_penalties_entry_id_idx" ON "competition_penalties"("entry_id");

-- CreateIndex
CREATE INDEX "competition_changes_competition_id_created_at_idx" ON "competition_changes"("competition_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "commissions_competition_id_affiliate_id_key" ON "commissions"("competition_id", "affiliate_id");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competitions" ADD CONSTRAINT "competitions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_entries" ADD CONSTRAINT "competition_entries_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_entries" ADD CONSTRAINT "competition_entries_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_entries" ADD CONSTRAINT "competition_entries_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_entries" ADD CONSTRAINT "competition_entries_prize_given_by_id_fkey" FOREIGN KEY ("prize_given_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_penalties" ADD CONSTRAINT "competition_penalties_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_penalties" ADD CONSTRAINT "competition_penalties_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "competition_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_penalties" ADD CONSTRAINT "competition_penalties_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_penalties" ADD CONSTRAINT "competition_penalties_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_changes" ADD CONSTRAINT "competition_changes_competition_id_fkey" FOREIGN KEY ("competition_id") REFERENCES "competitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competition_changes" ADD CONSTRAINT "competition_changes_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ─── Rules ────────────────────────────────────────────────────────

-- Two partners cannot have the same nickname, whatever the case
CREATE UNIQUE INDEX "affiliates_nickname_key" ON "affiliates"("brand_id", lower("nickname")) WHERE "nickname" IS NOT NULL;

ALTER TABLE "competitions" ADD CONSTRAINT "competitions_check"
  CHECK (length(btrim("name")) > 0
         AND "start_day" ~ '^\d{4}-\d{2}-\d{2}$' AND "end_day" ~ '^\d{4}-\d{2}-\d{2}$'
         AND "end_day" >= "start_day" AND "ends_at" > "starts_at"
         AND "places_shown" >= 0 AND "number" >= 1 AND "repeat_ahead_days" >= 0
         AND ("status" <> 'FINISHED' OR "approved_at" IS NOT NULL)
         AND ("status" <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND length(btrim(coalesce("cancel_reason", ''))) > 0)));

-- Nobody is disqualified, loses points or sees the rules change without a reason
ALTER TABLE "competition_entries" ADD CONSTRAINT "competition_entries_check"
  CHECK (("status" <> 'DISQUALIFIED' OR length(btrim(coalesce("reason", ''))) > 0)
         AND ("status" <> 'JOINED' OR "joined_at" IS NOT NULL)
         AND ("place" IS NULL OR "place" >= 1) AND "prize_cents" >= 0);
ALTER TABLE "competition_penalties" ADD CONSTRAINT "competition_penalties_check"
  CHECK ("points" > 0 AND length(btrim("reason")) > 0);
ALTER TABLE "competition_changes" ADD CONSTRAINT "competition_changes_check"
  CHECK (length(btrim("reason")) > 0);

-- A money prize names its competition, is above 0 and has no event (the masters' overrides carry
-- the same kind without it). Nothing else names a competition, so the unique key on competition
-- and partner means one prize for a partner in a competition, for good
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_prize_check"
  CHECK (("competition_id" IS NULL OR ("kind"::text = 'PRIZE' AND "tier_level" = 0))
         AND ("kind" IS NULL OR "kind"::text <> 'PRIZE'
              OR ("amount_cents" > 0 AND "event_id" IS NULL
                  AND ("tier_level" > 0 OR "competition_id" IS NOT NULL))));
