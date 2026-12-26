-- 0006_ingestion: Events API, platform webhooks and connector sync (P1 step 1.4).

-- A sync run can be asked for ("Sync now") before the connector service starts it
ALTER TYPE "SyncStatus" ADD VALUE 'QUEUED' BEFORE 'RUNNING';

-- The platform of the trader ID an event carries (the Events API may send Match-Trader IDs)
ALTER TABLE "events" ADD COLUMN "trader_platform" VARCHAR(32);
ALTER TABLE "events" ADD CONSTRAINT "events_trader_platform_check"
  CHECK ("trader_platform" IS NULL OR "trader_platform" ~ '^[a-z][a-z0-9_]{1,31}$');

-- Exchange rates to US dollars, per currency per day (EVT-6)
CREATE TABLE "fx_rates" (
    "currency" CHAR(3) NOT NULL,
    "rate_date" DATE NOT NULL,
    "usd_per_unit" DECIMAL(20,10) NOT NULL,
    "source" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("currency","rate_date"),
    CONSTRAINT "fx_rates_check" CHECK ("currency" ~ '^[A-Z]{3}$' AND "usd_per_unit" > 0)
);
