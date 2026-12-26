-- P2 step 2.1: retire Refferq's leftovers. Nothing reads these tables or columns any more:
-- hand-submitted leads (referrals), its conversion webhook rows (conversions, transactions),
-- its payouts and commission rules (replaced by the engine, ledger and payment cycles), its
-- email templates and log (replaced by email_messages), saved and scheduled reports (replaced
-- by saved views), programs, and the integration key it stored in plain text.

-- Refferq's own commissions came from its conversions and never reached the ledger; the engine's
-- commissions always have an event. Remove the old ones before their conversions go.
DELETE FROM "commissions" c
WHERE c."conversion_id" IS NOT NULL
  AND c."event_id" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "ledger_entries" l WHERE l."commission_id" = c."id");

-- DropForeignKey
ALTER TABLE "clicks" DROP CONSTRAINT "clicks_referral_id_fkey";

-- DropForeignKey
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_conversion_id_fkey";

-- DropForeignKey
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_payout_id_fkey";

-- DropForeignKey
ALTER TABLE "conversions" DROP CONSTRAINT "conversions_affiliate_id_fkey";

-- DropForeignKey
ALTER TABLE "conversions" DROP CONSTRAINT "conversions_referral_id_fkey";

-- DropForeignKey
ALTER TABLE "email_logs" DROP CONSTRAINT "email_logs_template_id_fkey";

-- DropForeignKey
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_payout_id_fkey";

-- DropForeignKey
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_affiliate_id_fkey";

-- DropForeignKey
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_brand_id_fkey";

-- DropForeignKey
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_user_id_fkey";

-- DropForeignKey
ALTER TABLE "programs" DROP CONSTRAINT "programs_brand_id_fkey";

-- DropForeignKey
ALTER TABLE "referrals" DROP CONSTRAINT "referrals_affiliate_id_fkey";

-- DropForeignKey
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_affiliate_id_fkey";

-- DropForeignKey
ALTER TABLE "transactions" DROP CONSTRAINT "transactions_referral_id_fkey";

-- AlterTable
ALTER TABLE "affiliates" DROP COLUMN "balance_cents";

-- AlterTable
ALTER TABLE "clicks" DROP COLUMN "referral_id";

-- AlterTable
ALTER TABLE "commissions" DROP COLUMN "conversion_id",
DROP COLUMN "payout_id";

-- AlterTable
ALTER TABLE "ledger_entries" DROP COLUMN "payout_id";

-- AlterTable
ALTER TABLE "partner_groups" DROP COLUMN "commission_rate";

-- AlterTable
ALTER TABLE "program_settings" DROP COLUMN "allow_manual_lead_submission",
DROP COLUMN "auto_approve_payouts",
DROP COLUMN "block_keywords",
DROP COLUMN "block_social_media_ads",
DROP COLUMN "blocked_countries",
DROP COLUMN "commission_hold_days",
DROP COLUMN "cookie_duration",
DROP COLUMN "currency",
DROP COLUMN "disable_personalized_links",
DROP COLUMN "enable_postbacks",
DROP COLUMN "favicon",
DROP COLUMN "hide_customer_emails",
DROP COLUMN "hide_partner_links",
DROP COLUMN "min_payout_cents",
DROP COLUMN "minimum_payout_threshold",
DROP COLUMN "payout_frequency",
DROP COLUMN "payout_methods",
DROP COLUMN "payout_term",
DROP COLUMN "program_wide_coupon_code",
DROP COLUMN "require_business_email",
DROP COLUMN "url_parameters";

-- DropTable
DROP TABLE "commission_rules";

-- DropTable
DROP TABLE "conversions";

-- DropTable
DROP TABLE "email_logs";

-- DropTable
DROP TABLE "email_templates";

-- DropTable
DROP TABLE "integration_settings";

-- DropTable
DROP TABLE "payouts";

-- DropTable
DROP TABLE "programs";

-- DropTable
DROP TABLE "referrals";

-- DropTable
DROP TABLE "saved_reports";

-- DropTable
DROP TABLE "scheduled_reports";

-- DropTable
DROP TABLE "transactions";

-- DropEnum
DROP TYPE "CommissionRuleType";

-- DropEnum
DROP TYPE "ConversionStatus";

-- DropEnum
DROP TYPE "ConversionType";

-- DropEnum
DROP TYPE "EmailStatus";

-- DropEnum
DROP TYPE "EmailTemplateType";

-- DropEnum
DROP TYPE "PayoutMethod";

-- DropEnum
DROP TYPE "PayoutStatus";

-- DropEnum
DROP TYPE "ReferralStatus";

-- DropEnum
DROP TYPE "ReportFrequency";

-- DropEnum
DROP TYPE "TransactionStatus";

