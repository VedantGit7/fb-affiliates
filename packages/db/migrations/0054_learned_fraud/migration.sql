-- AlterTable
ALTER TABLE "events" ADD COLUMN     "learned_model_id" TEXT,
ADD COLUMN     "learned_reasons" JSONB,
ADD COLUMN     "learned_score" INTEGER;

-- CreateTable
CREATE TABLE "learned_fraud_settings" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL,
    "mode" VARCHAR(8) NOT NULL DEFAULT 'off',
    "max_points" INTEGER NOT NULL DEFAULT 20,
    "review_score" INTEGER NOT NULL DEFAULT 85,
    "min_confirmed" INTEGER NOT NULL DEFAULT 200,
    "min_cleared" INTEGER NOT NULL DEFAULT 200,
    "train_every_days" INTEGER NOT NULL DEFAULT 7,
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active_model_id" TEXT,
    "last_tried_at" TIMESTAMP(3),
    "last_result" VARCHAR(300),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learned_fraud_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fraud_models" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "version" INTEGER NOT NULL,
    "trigger" VARCHAR(10) NOT NULL,
    "trained_by_id" TEXT,
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model" JSONB NOT NULL,
    "confirmed" INTEGER NOT NULL,
    "cleared" INTEGER NOT NULL,
    "held_back" INTEGER NOT NULL,
    "model_rank" DOUBLE PRECISION,
    "rules_rank" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fraud_models_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "learned_fraud_settings_brand_id_key" ON "learned_fraud_settings"("brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "fraud_models_brand_id_version_key" ON "fraud_models"("brand_id", "version");

-- AddForeignKey
ALTER TABLE "learned_fraud_settings" ADD CONSTRAINT "learned_fraud_settings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_models" ADD CONSTRAINT "fraud_models_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fraud_models" ADD CONSTRAINT "fraud_models_trained_by_id_fkey" FOREIGN KEY ("trained_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

