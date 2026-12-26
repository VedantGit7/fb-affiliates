-- P4 step 4.6: AI reports (SPEC AI-1, AI-2): settings per brand, scheduled summaries, every AI run
-- CreateTable
CREATE TABLE "ai_settings" (
    "brand_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "provider" VARCHAR(20) NOT NULL DEFAULT 'simulator',
    "model" VARCHAR(80) NOT NULL DEFAULT 'claude-opus-5-5',
    "input_price_cents" INTEGER NOT NULL DEFAULT 400,
    "output_price_cents" INTEGER NOT NULL DEFAULT 2000,
    "monthly_limit_cents" INTEGER NOT NULL DEFAULT 5000,
    "staff_questions" BOOLEAN NOT NULL DEFAULT true,
    "partner_questions" BOOLEAN NOT NULL DEFAULT false,
    "instructions" VARCHAR(2000),
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("brand_id")
);

-- CreateTable
CREATE TABLE "ai_summaries" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(80) NOT NULL,
    "owner_id" TEXT NOT NULL,
    "report" VARCHAR(40) NOT NULL,
    "period" VARCHAR(20) NOT NULL,
    "country" CHAR(2),
    "measures" TEXT[],
    "tone" VARCHAR(10) NOT NULL DEFAULT 'plain',
    "length" VARCHAR(10) NOT NULL DEFAULT 'short',
    "instructions" VARCHAR(1000),
    "recipient_ids" TEXT[],
    "frequency" "ReportFrequency" NOT NULL,
    "day_of_period" INTEGER,
    "hour_utc" INTEGER NOT NULL DEFAULT 6,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "archived_at" TIMESTAMP(3),
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "locked_until" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_status" VARCHAR(20),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_runs" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "kind" VARCHAR(10) NOT NULL,
    "summary_id" TEXT,
    "user_id" TEXT,
    "affiliate_id" TEXT,
    "question" VARCHAR(500),
    "report" VARCHAR(40),
    "query" JSONB,
    "facts" JSONB,
    "ai_text" TEXT,
    "answer" TEXT,
    "status" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(500),
    "checks" JSONB,
    "rows_used" INTEGER[],
    "recipients" TEXT[],
    "provider" VARCHAR(20),
    "model" VARCHAR(80),
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_millicents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_summaries_is_active_next_run_at_idx" ON "ai_summaries"("is_active", "next_run_at");

-- CreateIndex
CREATE INDEX "ai_summaries_brand_id_idx" ON "ai_summaries"("brand_id");

-- CreateIndex
CREATE INDEX "ai_runs_brand_id_created_at_idx" ON "ai_runs"("brand_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_runs_summary_id_created_at_idx" ON "ai_runs"("summary_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_runs_affiliate_id_idx" ON "ai_runs"("affiliate_id");

-- AddForeignKey
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_summaries" ADD CONSTRAINT "ai_summaries_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_summary_id_fkey" FOREIGN KEY ("summary_id") REFERENCES "ai_summaries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

