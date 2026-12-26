-- Step 4.2 (BEY-2, SET-1, SET-7): the name of the link parameter, the time zone reports count days
-- in, and the lists staff edit.
ALTER TABLE "brands" ADD COLUMN     "lists" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "old_referral_params" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "referral_param" VARCHAR(20) NOT NULL DEFAULT 'fbp_ref',
ADD COLUMN     "stats_time_zone" TEXT NOT NULL DEFAULT 'UTC',
ADD COLUMN     "time_zone" TEXT NOT NULL DEFAULT 'UTC';

ALTER TABLE "brands" ADD CONSTRAINT "brands_attribution_check"
  CHECK ("attribution_window_days" BETWEEN 1 AND 365 AND "duplicate_click_minutes" BETWEEN 0 AND 1440);
ALTER TABLE "brands" ADD CONSTRAINT "brands_referral_param_check"
  CHECK ("referral_param" ~ '^[a-z][a-z0-9_-]{1,19}$');

-- The live dashboards ask every few seconds whose numbers changed
CREATE INDEX "ledger_entries_created_at_idx" ON "ledger_entries"("created_at");
CREATE INDEX "payments_updated_at_idx" ON "payments"("updated_at");
