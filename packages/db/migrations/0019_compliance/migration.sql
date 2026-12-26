-- CreateEnum
CREATE TYPE "PartnerType" AS ENUM ('INDIVIDUAL', 'COMPANY');

-- CreateEnum
CREATE TYPE "ComplianceState" AS ENUM ('COMPLETE', 'ACTION_NEEDED', 'IN_REVIEW');

-- CreateEnum
CREATE TYPE "ComplianceItemType" AS ENUM ('AGREEMENT', 'ID_DOCUMENT', 'PROOF_OF_ADDRESS', 'COMPANY_DOCUMENT', 'TAX_FORM', 'OTHER_DOCUMENT');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REPLACED');

-- CreateEnum
CREATE TYPE "QuestionKind" AS ENUM ('TEXT', 'LONG_TEXT', 'URL', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'YES_NO');

-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "application_answers" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "compliance_payments_held" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "compliance_profile_id" TEXT,
ADD COLUMN     "compliance_state" "ComplianceState" NOT NULL DEFAULT 'ACTION_NEEDED',
ADD COLUMN     "compliance_updated_at" TIMESTAMP(3),
ADD COLUMN     "partner_type" "PartnerType" NOT NULL DEFAULT 'INDIVIDUAL';

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "auto_approve_rules" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "compliance_profiles" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "block_signups" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "compliance_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_requirements" (
    "id" TEXT NOT NULL,
    "profile_id" TEXT NOT NULL,
    "type" "ComplianceItemType" NOT NULL,
    "agreement_id" TEXT,
    "label" VARCHAR(120) NOT NULL,
    "instructions" VARCHAR(1000),
    "applies_to" "PartnerType",
    "required" BOOLEAN NOT NULL DEFAULT true,
    "holds_payments" BOOLEAN NOT NULL DEFAULT true,
    "tax_form" VARCHAR(12),
    "valid_days" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_requirements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreements" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "title" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_versions" (
    "id" TEXT NOT NULL,
    "agreement_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "changes" VARCHAR(1000),
    "require_reacceptance" BOOLEAN NOT NULL DEFAULT true,
    "published_at" TIMESTAMP(3),
    "published_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agreement_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_acceptances" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_hash" VARCHAR(64),
    "ip_prefix" VARCHAR(48),
    "user_agent" VARCHAR(300),

    CONSTRAINT "agreement_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_documents" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "requirement_id" TEXT,
    "type" "ComplianceItemType" NOT NULL,
    "tax_form" VARCHAR(12),
    "file_name" VARCHAR(200) NOT NULL,
    "mime_type" VARCHAR(80) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "storage_key" VARCHAR(200) NOT NULL,
    "note" VARCHAR(500),
    "status" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMP(3),
    "review_note" VARCHAR(500),
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "uploaded_by_id" TEXT,
    "expiry_warned_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_questions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "label" VARCHAR(200) NOT NULL,
    "help" VARCHAR(300),
    "kind" "QuestionKind" NOT NULL,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "required" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_questions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "compliance_profiles_brand_id_idx" ON "compliance_profiles"("brand_id");

-- CreateIndex
CREATE INDEX "compliance_profiles_countries_idx" ON "compliance_profiles" USING GIN ("countries");

-- CreateIndex
CREATE INDEX "compliance_requirements_profile_id_idx" ON "compliance_requirements"("profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_versions_agreement_id_version_key" ON "agreement_versions"("agreement_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_acceptances_affiliate_id_version_id_key" ON "agreement_acceptances"("affiliate_id", "version_id");

-- CreateIndex
CREATE INDEX "compliance_documents_affiliate_id_created_at_idx" ON "compliance_documents"("affiliate_id", "created_at");

-- CreateIndex
CREATE INDEX "compliance_documents_status_created_at_idx" ON "compliance_documents"("status", "created_at");

-- CreateIndex
CREATE INDEX "compliance_documents_expires_at_idx" ON "compliance_documents"("expires_at");

-- CreateIndex
CREATE INDEX "application_questions_brand_id_sort_order_idx" ON "application_questions"("brand_id", "sort_order");

-- CreateIndex
CREATE INDEX "affiliates_compliance_state_idx" ON "affiliates"("compliance_state");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_compliance_profile_id_fkey" FOREIGN KEY ("compliance_profile_id") REFERENCES "compliance_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_profiles" ADD CONSTRAINT "compliance_profiles_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_requirements" ADD CONSTRAINT "compliance_requirements_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "compliance_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_requirements" ADD CONSTRAINT "compliance_requirements_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "agreements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_versions" ADD CONSTRAINT "agreement_versions_published_by_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_acceptances" ADD CONSTRAINT "agreement_acceptances_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "agreement_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_documents" ADD CONSTRAINT "compliance_documents_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_documents" ADD CONSTRAINT "compliance_documents_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "compliance_requirements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_documents" ADD CONSTRAINT "compliance_documents_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_documents" ADD CONSTRAINT "compliance_documents_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_questions" ADD CONSTRAINT "application_questions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One default profile per brand
CREATE UNIQUE INDEX "compliance_profiles_one_default" ON "compliance_profiles"("brand_id") WHERE "is_default";

-- Starting set-up (staff change it in Admin → Compliance): one default profile for every country
-- that asks for the partner agreement and a tax form before the first payment. The agreement text
-- is our own draft; Funded Beyond's lawyer reviews it before launch.
INSERT INTO "agreements" ("id", "brand_id", "title")
SELECT 'agr_partner', id, 'Partner Agreement' FROM "brands" WHERE id = 'fb'
ON CONFLICT DO NOTHING;

INSERT INTO "agreement_versions" ("id", "agreement_id", "version", "body", "changes", "require_reacceptance", "published_at", "updated_at")
SELECT 'agrv_partner_1', 'agr_partner', 1, $body$DRAFT FOR LEGAL REVIEW

1. Who this agreement is between
This agreement is between Funded Beyond ("we", "us") and you, the partner who applied to the Funded Beyond partner programme ("you"). By ticking "I accept" you agree to it for yourself or for the company you named in your application.

2. What you do
You introduce people to Funded Beyond's trading challenges using the links, promo codes and materials we give you. You act in your own name and at your own cost. You are not our employee, agent or representative, and you may not make promises or sign anything on our behalf.

3. How you are paid
You earn commission on purchases made by traders credited to you under the commission plan shown in your portal. A commission stays pending for the hold period shown there. Commissions on purchases that are refunded, charged back, cancelled or found to be fraudulent are not earned; if they were already paid we may take them back from later payments. We pay through the payout methods offered in your portal, on the payment schedule shown there, once your balance reaches the minimum.

4. Information we need from you
Before we pay you, you must give us the agreements, identity, company and tax documents your country's requirements list in your portal, and keep them up to date. We hold payments while anything required is missing, rejected or expired. You are responsible for your own taxes.

5. How you may promote us
You must follow the laws and advertising rules that apply where you and your audience are. You must not: make misleading claims (for example promising profits, describing challenges as investments, or hiding the risk of losing the fee); bid on our brand names in search ads unless we agree in writing; send spam; use our logos or names in a domain or account name; target people under 18 or in countries where we do not offer challenges; or offer cashback or incentives we have not approved.

6. Fair play
You must not refer yourself, people acting for you, or accounts you control; generate clicks, sign-ups or purchases artificially; use bots, cookie stuffing or misleading redirects; or share promo codes where we have not allowed it. We review activity that looks unusual and may hold, reject or reverse commissions from it.

7. Personal data
Traders' personal data belongs to them and to us. You get only what the portal shows. You must keep your account secure and tell us at once if you think someone else has used it.

8. Changes
We may change this agreement or the commission plans. We will show you a new version of the agreement in your portal, and you will be asked to accept it before you continue. Changes to commission plans apply to purchases made after the change.

9. Ending the agreement
Either of us may end this agreement at any time by notice through the portal or by email. We may suspend or close your account at once if you break this agreement. Commissions earned fairly before the end are paid on the normal schedule, unless they are reversed under sections 3 or 6.

10. Liability
We provide the programme as it is. Neither of us is liable to the other for indirect or consequential loss. Our total liability to you is limited to the commissions owed to you.

11. Law
The governing law and courts are set out by Funded Beyond's legal team before launch.$body$,
  'First version', false, now(), now()
WHERE EXISTS (SELECT 1 FROM "agreements" WHERE id = 'agr_partner')
ON CONFLICT DO NOTHING;

INSERT INTO "compliance_profiles" ("id", "brand_id", "name", "description", "is_default", "updated_at")
SELECT 'cprof_default', id, 'Default', 'Every country no other profile lists.', true, now() FROM "brands" WHERE id = 'fb'
ON CONFLICT DO NOTHING;

INSERT INTO "compliance_requirements" ("id", "profile_id", "type", "agreement_id", "label", "instructions", "required", "holds_payments", "tax_form", "sort_order")
SELECT 'creq_default_agreement', 'cprof_default', 'AGREEMENT', 'agr_partner', 'Partner Agreement', NULL, true, true, NULL, 0
WHERE EXISTS (SELECT 1 FROM "compliance_profiles" WHERE id = 'cprof_default')
ON CONFLICT DO NOTHING;

INSERT INTO "compliance_requirements" ("id", "profile_id", "type", "agreement_id", "label", "instructions", "required", "holds_payments", "tax_form", "sort_order")
SELECT 'creq_default_tax', 'cprof_default', 'TAX_FORM', NULL, 'Tax form',
  'US persons: a signed W-9. Everyone else: a signed W-8BEN (individuals) or W-8BEN-E (companies). Download the form from irs.gov, fill it in, sign it and upload it as a PDF.',
  true, true, 'AUTO', 1
WHERE EXISTS (SELECT 1 FROM "compliance_profiles" WHERE id = 'cprof_default')
ON CONFLICT DO NOTHING;
