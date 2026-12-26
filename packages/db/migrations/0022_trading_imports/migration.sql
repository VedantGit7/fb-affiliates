-- CreateEnum
CREATE TYPE "ImportKind" AS ENUM ('EVENTS', 'PARTNERS', 'TRADERS', 'LINKS', 'BALANCES', 'REASSIGN');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('APPLIED', 'PARTIAL', 'UNDONE');

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "platform_code_id" TEXT,
ADD COLUMN     "push_connector_id" TEXT,
ADD COLUMN     "push_error" TEXT,
ADD COLUMN     "pushed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "lots_hundredths" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "trades" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "volume_cents" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "trades" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "platform" VARCHAR(32) NOT NULL,
    "external_id" TEXT NOT NULL,
    "trading_account_id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "symbol" VARCHAR(32) NOT NULL,
    "side" VARCHAR(4) NOT NULL,
    "lots_hundredths" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "notional_cents" BIGINT NOT NULL,
    "profit_cents" BIGINT NOT NULL,
    "notional_base_cents" BIGINT,
    "profit_base_cents" BIGINT,
    "opened_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trading_days" (
    "day" DATE NOT NULL,
    "trading_account_id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "trades" INTEGER NOT NULL,
    "lots_hundredths" BIGINT NOT NULL,
    "volume_cents" BIGINT NOT NULL,
    "profit_cents" BIGINT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trading_days_pkey" PRIMARY KEY ("day","trading_account_id")
);

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "kind" "ImportKind" NOT NULL,
    "status" "ImportStatus" NOT NULL,
    "file_name" VARCHAR(200) NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',
    "rows" INTEGER NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "errors" JSONB NOT NULL DEFAULT '[]',
    "created" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undone_at" TIMESTAMP(3),
    "undone_by_id" TEXT,
    "undo_result" JSONB,

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduled_reassignments" (
    "id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "to_affiliate_id" TEXT NOT NULL,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "import_id" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applied_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "scheduled_reassignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trades_trading_account_id_closed_at_idx" ON "trades"("trading_account_id", "closed_at");

-- CreateIndex
CREATE INDEX "trades_trader_id_closed_at_idx" ON "trades"("trader_id", "closed_at");

-- CreateIndex
CREATE INDEX "trades_closed_at_idx" ON "trades"("closed_at");

-- CreateIndex
CREATE UNIQUE INDEX "trades_brand_id_platform_external_id_key" ON "trades"("brand_id", "platform", "external_id");

-- CreateIndex
CREATE INDEX "trading_days_trader_id_day_idx" ON "trading_days"("trader_id", "day");

-- CreateIndex
CREATE INDEX "trading_days_updated_at_idx" ON "trading_days"("updated_at");

-- CreateIndex
CREATE INDEX "import_jobs_brand_id_created_at_idx" ON "import_jobs"("brand_id", "created_at");

-- CreateIndex
CREATE INDEX "scheduled_reassignments_effective_at_idx" ON "scheduled_reassignments"("effective_at");

-- CreateIndex
CREATE INDEX "scheduled_reassignments_trader_id_idx" ON "scheduled_reassignments"("trader_id");

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_trading_account_id_fkey" FOREIGN KEY ("trading_account_id") REFERENCES "trading_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_days" ADD CONSTRAINT "trading_days_trading_account_id_fkey" FOREIGN KEY ("trading_account_id") REFERENCES "trading_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_days" ADD CONSTRAINT "trading_days_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_reassignments" ADD CONSTRAINT "scheduled_reassignments_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_reassignments" ADD CONSTRAINT "scheduled_reassignments_to_affiliate_id_fkey" FOREIGN KEY ("to_affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_reassignments" ADD CONSTRAINT "scheduled_reassignments_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "import_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduled_reassignments" ADD CONSTRAINT "scheduled_reassignments_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

