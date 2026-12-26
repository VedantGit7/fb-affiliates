-- CreateEnum
CREATE TYPE "OfferJoin" AS ENUM ('OPEN', 'AUTO', 'REVIEW');

-- CreateEnum
CREATE TYPE "OfferApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AdvertiserInvoiceStatus" AS ENUM ('ISSUED', 'PAID', 'VOID');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'ADVERTISER';

-- AlterTable
ALTER TABLE "advertisers" ADD COLUMN     "billing_address" TEXT,
ADD COLUMN     "billing_email" TEXT,
ADD COLUMN     "tax_id" TEXT;

-- AlterTable
ALTER TABLE "network_conversions" ADD COLUMN     "invoice_id" TEXT,
ADD COLUMN     "invoiced_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "network_settings" ADD COLUMN     "advertiser_sees" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "invoice_settings" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "offers" ADD COLUMN     "joining" "OfferJoin" NOT NULL DEFAULT 'REVIEW',
ADD COLUMN     "portal_texts" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "questions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "shows" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "offer_applications" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "offer_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "status" "OfferApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "asked" JSONB NOT NULL DEFAULT '[]',
    "reason" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offer_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advertiser_users" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "advertiser_id" TEXT NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advertiser_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advertiser_invoices" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "advertiser_id" TEXT NOT NULL,
    "number" VARCHAR(40) NOT NULL,
    "status" "AdvertiserInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "currency" CHAR(3) NOT NULL,
    "period_from" TIMESTAMP(3) NOT NULL,
    "period_to" TIMESTAMP(3) NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "total_cents" INTEGER NOT NULL,
    "paid_cents" INTEGER NOT NULL DEFAULT 0,
    "issuer" JSONB NOT NULL DEFAULT '{}',
    "customer" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT NOT NULL DEFAULT '',
    "footer" TEXT NOT NULL DEFAULT '',
    "adjustments" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" TEXT,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advertiser_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "advertiser_payments" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "advertiser_id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "advertiser_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "offer_applications_brand_id_status_created_at_idx" ON "offer_applications"("brand_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "offer_applications_affiliate_id_idx" ON "offer_applications"("affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "offer_applications_offer_id_affiliate_id_key" ON "offer_applications"("offer_id", "affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "advertiser_users_user_id_key" ON "advertiser_users"("user_id");

-- CreateIndex
CREATE INDEX "advertiser_users_advertiser_id_idx" ON "advertiser_users"("advertiser_id");

-- CreateIndex
CREATE INDEX "advertiser_invoices_advertiser_id_issued_at_idx" ON "advertiser_invoices"("advertiser_id", "issued_at");

-- CreateIndex
CREATE UNIQUE INDEX "advertiser_invoices_brand_id_number_key" ON "advertiser_invoices"("brand_id", "number");

-- CreateIndex
CREATE INDEX "advertiser_payments_advertiser_id_received_at_idx" ON "advertiser_payments"("advertiser_id", "received_at");

-- CreateIndex
CREATE INDEX "advertiser_payments_invoice_id_idx" ON "advertiser_payments"("invoice_id");

-- CreateIndex
CREATE INDEX "network_conversions_invoice_id_idx" ON "network_conversions"("invoice_id");

-- AddForeignKey
ALTER TABLE "network_conversions" ADD CONSTRAINT "network_conversions_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "advertiser_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_applications" ADD CONSTRAINT "offer_applications_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_applications" ADD CONSTRAINT "offer_applications_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_applications" ADD CONSTRAINT "offer_applications_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_users" ADD CONSTRAINT "advertiser_users_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_users" ADD CONSTRAINT "advertiser_users_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_invoices" ADD CONSTRAINT "advertiser_invoices_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_invoices" ADD CONSTRAINT "advertiser_invoices_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_payments" ADD CONSTRAINT "advertiser_payments_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_payments" ADD CONSTRAINT "advertiser_payments_advertiser_id_fkey" FOREIGN KEY ("advertiser_id") REFERENCES "advertisers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advertiser_payments" ADD CONSTRAINT "advertiser_payments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "advertiser_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Money received is always a positive amount, and an invoice's period runs forwards
ALTER TABLE "advertiser_payments" ADD CONSTRAINT "advertiser_payments_amount_check" CHECK ("amount_cents" > 0);
ALTER TABLE "advertiser_invoices" ADD CONSTRAINT "advertiser_invoices_period_check" CHECK ("period_to" >= "period_from" AND "due_at" >= "issued_at");
