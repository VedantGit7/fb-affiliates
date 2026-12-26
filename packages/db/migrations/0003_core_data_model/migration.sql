-- P1 step 1.2: core data model (SPEC §5; ROL-4, EVT, MTR, COM-1..6, FIN-1, FIN-4).
-- Generated with `prisma migrate diff`, plus the parts Prisma cannot express:
-- the default brand, the launch payout methods, CHECK constraints and the
-- append-only ledger trigger (at the end).

-- CreateEnum
CREATE TYPE "AttributionMethod" AS ENUM ('COOKIE', 'REFERRAL_CODE', 'PROMO_CODE', 'MANUAL');

-- CreateEnum
CREATE TYPE "ProductType" AS ENUM ('CHALLENGE', 'RESET', 'ADDON', 'OTHER');

-- CreateEnum
CREATE TYPE "EventSource" AS ENUM ('MATCH_TRADER', 'EVENTS_API', 'MANUAL', 'IMPORT');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('SIGNUP', 'PURCHASE', 'REFUND', 'CHARGEBACK', 'RESET', 'CHALLENGE_PASSED', 'CHALLENGE_FAILED', 'FUNDED', 'TRADER_PAYOUT', 'ACCOUNT_CLOSED');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'UNATTRIBUTED', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "TradingStage" AS ENUM ('PHASE_1', 'PHASE_2', 'FUNDED');

-- CreateEnum
CREATE TYPE "TradingAccountStatus" AS ENUM ('ACTIVE', 'PASSED', 'FAILED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PlanType" AS ENUM ('CPA', 'REVSHARE', 'HYBRID');

-- CreateEnum
CREATE TYPE "RevShareScope" AS ENUM ('FIRST_PURCHASE', 'ALL_PURCHASES');

-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('COMMISSION', 'SUB_AFFILIATE_COMMISSION', 'ADJUSTMENT', 'CLAWBACK', 'PAYMENT', 'PAYMENT_CANCELLED');

-- CreateEnum
CREATE TYPE "ConnectorType" AS ENUM ('MATCH_TRADER', 'EVENTS_API');

-- CreateEnum
CREATE TYPE "ConnectorEnvironment" AS ENUM ('SIMULATOR', 'SANDBOX', 'LIVE');

-- CreateEnum
CREATE TYPE "ConnectorStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ERROR', 'DISABLED');

-- CreateEnum
CREATE TYPE "SyncKind" AS ENUM ('INCREMENTAL', 'FULL', 'RECALC');

-- CreateEnum
CREATE TYPE "SyncStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "partner_groups" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "payouts" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "programs" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "referral_clicks" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "resources" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "brand_id" TEXT NOT NULL DEFAULT 'fb';

-- CreateTable
CREATE TABLE "brands" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "domain" TEXT,
    "tracking_domain" TEXT,
    "base_currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "theme" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "traders" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "external_id" TEXT NOT NULL,
    "email_hash" TEXT,
    "country" CHAR(2),
    "affiliate_id" TEXT,
    "click_id" TEXT,
    "attribution_method" "AttributionMethod",
    "promo_code" TEXT,
    "signed_up_at" TIMESTAMP(3),
    "first_purchase_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "traders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trader_attributions" (
    "id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "from_affiliate_id" TEXT,
    "to_affiliate_id" TEXT,
    "method" "AttributionMethod" NOT NULL,
    "reason" TEXT,
    "changed_by_id" TEXT,
    "effective_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trader_attributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ProductType" NOT NULL DEFAULT 'CHALLENGE',
    "steps" INTEGER,
    "account_size" INTEGER,
    "price_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "source" "EventSource" NOT NULL,
    "connector_id" TEXT,
    "type" "EventType" NOT NULL,
    "external_id" TEXT NOT NULL,
    "order_id" TEXT,
    "trader_id" TEXT,
    "trader_external_id" TEXT,
    "product_id" TEXT,
    "product_external_id" TEXT,
    "trading_account_id" TEXT,
    "affiliate_id" TEXT,
    "amount_cents" INTEGER,
    "discount_cents" INTEGER NOT NULL DEFAULT 0,
    "tax_cents" INTEGER NOT NULL DEFAULT 0,
    "currency" CHAR(3),
    "fx_rate" DECIMAL(20,10),
    "net_base_cents" INTEGER,
    "coupon" TEXT,
    "payment_method" TEXT,
    "is_first_purchase" BOOLEAN,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),
    "status" "EventStatus" NOT NULL DEFAULT 'RECEIVED',
    "error" TEXT,
    "risk_score" INTEGER,
    "payload" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trading_accounts" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "external_id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "product_id" TEXT,
    "stage" "TradingStage" NOT NULL DEFAULT 'PHASE_1',
    "status" "TradingAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "opened_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trading_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_plans" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" "PlanType" NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "cpa_cents" INTEGER,
    "revshare_percent" DECIMAL(7,4),
    "revshare_scope" "RevShareScope",
    "duration_months" INTEGER,
    "qualification" JSONB NOT NULL DEFAULT '{}',
    "hold_days" INTEGER,
    "carry_negative" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commission_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_plan_product_rules" (
    "id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "product_id" TEXT,
    "product_type" "ProductType",
    "account_size" INTEGER,
    "cpa_cents" INTEGER,
    "revshare_percent" DECIMAL(7,4),
    "excluded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "commission_plan_product_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_assignments" (
    "id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "affiliate_id" TEXT,
    "partner_group_id" TEXT,
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "applies_to_existing" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "affiliate_id" TEXT NOT NULL,
    "type" "LedgerEntryType" NOT NULL,
    "amount_base_cents" INTEGER NOT NULL,
    "amount_payout_cents" INTEGER,
    "payout_currency" CHAR(3),
    "commission_id" TEXT,
    "payout_id" TEXT,
    "event_id" TEXT,
    "note" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_methods" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "method_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "currencies" TEXT[] DEFAULT ARRAY['USD']::TEXT[],
    "min_amount_cents" INTEGER NOT NULL DEFAULT 5000,
    "fee_rule" JSONB NOT NULL DEFAULT '{"paidBy":"company"}',
    "processing_days" INTEGER NOT NULL DEFAULT 3,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payout_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "affiliate_payout_accounts" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "method_id" TEXT NOT NULL,
    "label" TEXT,
    "details_encrypted" TEXT NOT NULL,
    "preview" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "verified_at" TIMESTAMP(3),
    "hold_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "affiliate_payout_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connectors" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "type" "ConnectorType" NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "ConnectorEnvironment" NOT NULL,
    "base_url" TEXT,
    "credentials_encrypted" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "status" "ConnectorStatus" NOT NULL DEFAULT 'PAUSED',
    "last_sync_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "kind" "SyncKind" NOT NULL,
    "status" "SyncStatus" NOT NULL DEFAULT 'RUNNING',
    "range_from" TIMESTAMP(3),
    "range_to" TIMESTAMP(3),
    "counts" JSONB NOT NULL DEFAULT '{}',
    "errors" JSONB NOT NULL DEFAULT '[]',
    "triggered_by" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "traders_affiliate_id_signed_up_at_idx" ON "traders"("affiliate_id", "signed_up_at");

-- CreateIndex
CREATE INDEX "traders_email_hash_idx" ON "traders"("email_hash");

-- CreateIndex
CREATE UNIQUE INDEX "traders_brand_id_external_id_key" ON "traders"("brand_id", "external_id");

-- CreateIndex
CREATE INDEX "trader_attributions_trader_id_effective_at_idx" ON "trader_attributions"("trader_id", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "products_brand_id_external_id_key" ON "products"("brand_id", "external_id");

-- CreateIndex
CREATE INDEX "events_trader_id_occurred_at_idx" ON "events"("trader_id", "occurred_at");

-- CreateIndex
CREATE INDEX "events_affiliate_id_occurred_at_idx" ON "events"("affiliate_id", "occurred_at");

-- CreateIndex
CREATE INDEX "events_status_received_at_idx" ON "events"("status", "received_at");

-- CreateIndex
CREATE INDEX "events_order_id_idx" ON "events"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "events_brand_id_source_type_external_id_key" ON "events"("brand_id", "source", "type", "external_id");

-- CreateIndex
CREATE INDEX "trading_accounts_trader_id_idx" ON "trading_accounts"("trader_id");

-- CreateIndex
CREATE UNIQUE INDEX "trading_accounts_brand_id_external_id_key" ON "trading_accounts"("brand_id", "external_id");

-- CreateIndex
CREATE INDEX "commission_plan_product_rules_plan_id_idx" ON "commission_plan_product_rules"("plan_id");

-- CreateIndex
CREATE INDEX "plan_assignments_affiliate_id_effective_from_idx" ON "plan_assignments"("affiliate_id", "effective_from");

-- CreateIndex
CREATE INDEX "plan_assignments_partner_group_id_effective_from_idx" ON "plan_assignments"("partner_group_id", "effective_from");

-- CreateIndex
CREATE INDEX "ledger_entries_affiliate_id_created_at_idx" ON "ledger_entries"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "ledger_entries_commission_id_idx" ON "ledger_entries"("commission_id");

-- CreateIndex
CREATE UNIQUE INDEX "payout_methods_brand_id_method_key_key" ON "payout_methods"("brand_id", "method_key");

-- CreateIndex
CREATE INDEX "affiliate_payout_accounts_affiliate_id_idx" ON "affiliate_payout_accounts"("affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "connectors_brand_id_name_key" ON "connectors"("brand_id", "name");

-- CreateIndex
CREATE INDEX "sync_runs_connector_id_started_at_idx" ON "sync_runs"("connector_id", "started_at");

-- The one brand today. Every brand_id column defaults to it, so existing rows belong to it.
INSERT INTO "brands" ("id", "name", "domain", "base_currency", "updated_at")
VALUES ('fb', 'Funded Beyond', 'fundedbeyond.com', 'USD', CURRENT_TIMESTAMP);

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_clicks" ADD CONSTRAINT "referral_clicks_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_groups" ADD CONSTRAINT "partner_groups_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resources" ADD CONSTRAINT "resources_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "programs" ADD CONSTRAINT "programs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traders" ADD CONSTRAINT "traders_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traders" ADD CONSTRAINT "traders_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traders" ADD CONSTRAINT "traders_click_id_fkey" FOREIGN KEY ("click_id") REFERENCES "referral_clicks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trader_attributions" ADD CONSTRAINT "trader_attributions_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trader_attributions" ADD CONSTRAINT "trader_attributions_from_affiliate_id_fkey" FOREIGN KEY ("from_affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trader_attributions" ADD CONSTRAINT "trader_attributions_to_affiliate_id_fkey" FOREIGN KEY ("to_affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trader_attributions" ADD CONSTRAINT "trader_attributions_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_trading_account_id_fkey" FOREIGN KEY ("trading_account_id") REFERENCES "trading_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_plan_product_rules" ADD CONSTRAINT "commission_plan_product_rules_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "commission_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_plan_product_rules" ADD CONSTRAINT "commission_plan_product_rules_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "commission_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_partner_group_id_fkey" FOREIGN KEY ("partner_group_id") REFERENCES "partner_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_commission_id_fkey" FOREIGN KEY ("commission_id") REFERENCES "commissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_methods" ADD CONSTRAINT "payout_methods_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_payout_accounts" ADD CONSTRAINT "affiliate_payout_accounts_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_payout_accounts" ADD CONSTRAINT "affiliate_payout_accounts_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "payout_methods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Launch payout methods (FIN-4). Forms and checks are in @fb/shared/payout-methods ───
INSERT INTO "payout_methods" ("id", "brand_id", "method_key", "currencies", "min_amount_cents", "processing_days", "sort_order", "updated_at") VALUES
  ('pm_usdt_trc20',      'fb', 'usdt_trc20',       ARRAY['USDT'], 5000,  1, 10, CURRENT_TIMESTAMP),
  ('pm_usdt_erc20',      'fb', 'usdt_erc20',       ARRAY['USDT'], 10000, 1, 20, CURRENT_TIMESTAMP),
  ('pm_usdc_erc20',      'fb', 'usdc_erc20',       ARRAY['USDC'], 10000, 1, 30, CURRENT_TIMESTAMP),
  ('pm_btc',             'fb', 'btc',              ARRAY['BTC'],  10000, 1, 40, CURRENT_TIMESTAMP),
  ('pm_eth',             'fb', 'eth',              ARRAY['ETH'],  10000, 1, 50, CURRENT_TIMESTAMP),
  ('pm_bank_swift',      'fb', 'bank_swift',       ARRAY['USD'],  50000, 5, 60, CURRENT_TIMESTAMP),
  ('pm_bank_sepa',       'fb', 'bank_sepa',        ARRAY['EUR'],  10000, 2, 70, CURRENT_TIMESTAMP),
  ('pm_paypal',          'fb', 'paypal',           ARRAY['USD'],  5000,  2, 80, CURRENT_TIMESTAMP),
  ('pm_wise',            'fb', 'wise',             ARRAY['USD'],  5000,  2, 90, CURRENT_TIMESTAMP),
  ('pm_skrill',          'fb', 'skrill',           ARRAY['USD'],  5000,  2, 100, CURRENT_TIMESTAMP),
  ('pm_neteller',        'fb', 'neteller',         ARRAY['USD'],  5000,  2, 110, CURRENT_TIMESTAMP),
  ('pm_payoneer',        'fb', 'payoneer',         ARRAY['USD'],  5000,  3, 120, CURRENT_TIMESTAMP),
  ('pm_rise',            'fb', 'rise',             ARRAY['USD'],  5000,  3, 130, CURRENT_TIMESTAMP),
  ('pm_challenge_credit','fb', 'challenge_credit', ARRAY['USD'],  0,     1, 140, CURRENT_TIMESTAMP);

-- ─── CHECK constraints (Prisma cannot declare these) ───
ALTER TABLE "products" ADD CONSTRAINT "products_money_check"
  CHECK ("price_cents" >= 0 AND ("steps" IS NULL OR "steps" BETWEEN 1 AND 3) AND ("account_size" IS NULL OR "account_size" > 0));

ALTER TABLE "events" ADD CONSTRAINT "events_money_check"
  CHECK (("amount_cents" IS NULL OR "amount_cents" >= 0) AND "discount_cents" >= 0 AND "tax_cents" >= 0
         AND ("fx_rate" IS NULL OR "fx_rate" > 0));

ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_rates_check"
  CHECK (("cpa_cents" IS NULL OR "cpa_cents" >= 0)
     AND ("revshare_percent" IS NULL OR "revshare_percent" BETWEEN 0 AND 100)
     AND ("duration_months" IS NULL OR "duration_months" > 0)
     AND ("hold_days" IS NULL OR "hold_days" >= 0)
     AND "version" >= 1);

-- A plan has the rates its type needs (COM-1)
ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_type_check"
  CHECK (CASE "type"
           WHEN 'CPA'      THEN "cpa_cents" IS NOT NULL
           WHEN 'REVSHARE' THEN "revshare_percent" IS NOT NULL AND "revshare_scope" IS NOT NULL
           WHEN 'HYBRID'   THEN "cpa_cents" IS NOT NULL AND "revshare_percent" IS NOT NULL AND "revshare_scope" IS NOT NULL
         END);

ALTER TABLE "commission_plan_product_rules" ADD CONSTRAINT "commission_plan_product_rules_check"
  CHECK (("product_id" IS NOT NULL OR "product_type" IS NOT NULL)
     AND ("cpa_cents" IS NULL OR "cpa_cents" >= 0)
     AND ("revshare_percent" IS NULL OR "revshare_percent" BETWEEN 0 AND 100));

-- One target at most (affiliate or partner group; neither = brand default), and a valid window
ALTER TABLE "plan_assignments" ADD CONSTRAINT "plan_assignments_target_check"
  CHECK (NOT ("affiliate_id" IS NOT NULL AND "partner_group_id" IS NOT NULL)
     AND ("effective_to" IS NULL OR "effective_to" > "effective_from"));

ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_amount_check"
  CHECK ("amount_base_cents" <> 0
     AND ("payout_currency" IS NULL) = ("amount_payout_cents" IS NULL));

-- Credits are positive, payments and clawbacks negative
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_sign_check"
  CHECK (CASE "type"
           WHEN 'COMMISSION'               THEN "amount_base_cents" > 0
           WHEN 'SUB_AFFILIATE_COMMISSION' THEN "amount_base_cents" > 0
           WHEN 'PAYMENT_CANCELLED'        THEN "amount_base_cents" > 0
           WHEN 'PAYMENT'                  THEN "amount_base_cents" < 0
           WHEN 'CLAWBACK'                 THEN "amount_base_cents" < 0
           ELSE TRUE -- ADJUSTMENT: either sign
         END);

ALTER TABLE "payout_methods" ADD CONSTRAINT "payout_methods_check"
  CHECK ("min_amount_cents" >= 0 AND "processing_days" >= 0);

-- ─── The ledger is append-only (FIN-1) ───
-- Corrections are new entries. Rows can be deleted only by an explicit maintenance
-- transaction (SET LOCAL fb.ledger_maintenance = 'on'), used by test clean-up.
CREATE FUNCTION "ledger_entries_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('fb.ledger_maintenance', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'ledger_entries is append-only: % is not allowed (add a correcting entry instead)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "ledger_entries_append_only"
  BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION "ledger_entries_append_only"();

CREATE TRIGGER "ledger_entries_no_truncate"
  BEFORE TRUNCATE ON "ledger_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_entries_append_only"();
