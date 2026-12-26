-- One identity check per partner and partner type (P3 step 3.6). A partner checked as a person
-- who becomes a company needs a company check: the person's approval must not count for it.
ALTER TABLE "identity_checks" ADD COLUMN "partner_type" "PartnerType" NOT NULL DEFAULT 'INDIVIDUAL';

UPDATE "identity_checks" c SET "partner_type" = a."partner_type"
FROM "affiliates" a WHERE a."id" = c."affiliate_id";

DROP INDEX "identity_checks_affiliate_id_provider_id_level_name_key";
CREATE UNIQUE INDEX "identity_checks_affiliate_id_provider_id_partner_type_key"
  ON "identity_checks"("affiliate_id", "provider_id", "partner_type");
