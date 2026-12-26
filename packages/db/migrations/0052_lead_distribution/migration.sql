-- AlterEnum
ALTER TYPE "LeadState" ADD VALUE 'UNPLACED';

-- AlterTable
ALTER TABLE "lead_attempts" ADD COLUMN     "target_offer_id" TEXT;

-- AlterTable
ALTER TABLE "lead_products" ADD COLUMN     "distribution_id" TEXT;

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "distribution_id" TEXT,
ADD COLUMN     "route_id" TEXT,
ADD COLUMN     "route_tries" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "routed_at" TIMESTAMP(3),
ADD COLUMN     "target_offer_id" TEXT,
ADD COLUMN     "waiting_since" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "lead_distributions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(80) NOT NULL,
    "when_nobody" VARCHAR(10) NOT NULL DEFAULT 'wait',
    "wait_hours" INTEGER NOT NULL DEFAULT 24,
    "refuse_no_route" BOOLEAN NOT NULL DEFAULT true,
    "texts" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_distributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_routes" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "distribution_id" TEXT NOT NULL,
    "target_offer_id" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "weight" INTEGER NOT NULL DEFAULT 1,
    "position" INTEGER NOT NULL DEFAULT 0,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "schedule" JSONB,
    "daily_cap" INTEGER,
    "monthly_cap" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_routings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "lead_id" TEXT NOT NULL,
    "outcome" VARCHAR(12) NOT NULL,
    "route_id" TEXT,
    "target_offer_id" TEXT,
    "reason" TEXT,
    "plan" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_routings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_distributions_brand_id_idx" ON "lead_distributions"("brand_id");

-- CreateIndex
CREATE INDEX "lead_routes_distribution_id_priority_position_idx" ON "lead_routes"("distribution_id", "priority", "position");

-- CreateIndex
CREATE INDEX "lead_routes_target_offer_id_idx" ON "lead_routes"("target_offer_id");

-- CreateIndex
CREATE INDEX "lead_routings_lead_id_created_at_idx" ON "lead_routings"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "lead_routings_route_id_outcome_created_at_idx" ON "lead_routings"("route_id", "outcome", "created_at");

-- CreateIndex
CREATE INDEX "lead_products_distribution_id_idx" ON "lead_products"("distribution_id");

-- CreateIndex
CREATE INDEX "leads_route_id_routed_at_idx" ON "leads"("route_id", "routed_at");

-- CreateIndex
CREATE INDEX "leads_target_offer_id_created_at_idx" ON "leads"("target_offer_id", "created_at");

-- AddForeignKey
ALTER TABLE "lead_products" ADD CONSTRAINT "lead_products_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "lead_distributions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_distributions" ADD CONSTRAINT "lead_distributions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routes" ADD CONSTRAINT "lead_routes_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routes" ADD CONSTRAINT "lead_routes_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "lead_distributions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routes" ADD CONSTRAINT "lead_routes_target_offer_id_fkey" FOREIGN KEY ("target_offer_id") REFERENCES "offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routings" ADD CONSTRAINT "lead_routings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routings" ADD CONSTRAINT "lead_routings_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

