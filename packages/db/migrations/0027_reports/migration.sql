-- CreateEnum
CREATE TYPE "ReportFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('CSV', 'XLSX', 'PDF');

-- CreateTable
CREATE TABLE "report_column_rules" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "audience" VARCHAR(64) NOT NULL,
    "hidden" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_column_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "query" VARCHAR(2000) NOT NULL,
    "frequency" "ReportFrequency" NOT NULL,
    "day_of_period" INTEGER,
    "hour_utc" INTEGER NOT NULL DEFAULT 6,
    "format" "ReportFormat" NOT NULL DEFAULT 'XLSX',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "locked_until" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_status" VARCHAR(20),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_files" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "schedule_id" TEXT,
    "name" VARCHAR(200) NOT NULL,
    "format" "ReportFormat" NOT NULL,
    "rows" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_column_rules_brand_id_audience_key" ON "report_column_rules"("brand_id", "audience");

-- CreateIndex
CREATE INDEX "report_schedules_is_active_next_run_at_idx" ON "report_schedules"("is_active", "next_run_at");

-- CreateIndex
CREATE INDEX "report_schedules_user_id_idx" ON "report_schedules"("user_id");

-- CreateIndex
CREATE INDEX "report_files_user_id_created_at_idx" ON "report_files"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "report_files_schedule_id_created_at_idx" ON "report_files"("schedule_id", "created_at");

-- CreateIndex
CREATE INDEX "report_files_expires_at_idx" ON "report_files"("expires_at");

-- AddForeignKey
ALTER TABLE "report_column_rules" ADD CONSTRAINT "report_column_rules_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_column_rules" ADD CONSTRAINT "report_column_rules_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Checks the app also makes
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_hour_utc_check" CHECK ("hour_utc" BETWEEN 0 AND 23);
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_day_check" CHECK (
  "day_of_period" IS NULL OR ("frequency" = 'WEEKLY' AND "day_of_period" BETWEEN 1 AND 7)
  OR ("frequency" = 'MONTHLY' AND "day_of_period" BETWEEN 1 AND 28));
