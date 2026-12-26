-- P2 step 2.4: sub-affiliates (SPEC MT-1, MT-2, MT-3, MT-5, PRT-12, ADM-3, BEY-6 invites).
--
-- - affiliates.master_id: the partner's master; affiliate_tree: every ancestor of every partner
--   with its depth (1 = the master), so a chain of any depth is one indexed read;
--   affiliate_master_changes: history; joined_via: sub link or invite.
-- - commissions: a master's override is a commission at tier_level ≥ 1 (the master's depth above
--   the sub), of the same kind as the sub's commission it is worked out from (source_commission_id),
--   with the sub in source_affiliate_id. One override per source commission and level.
-- - commission_plans.overrides (JSON): the rates a plan pays its partner on their subs.
-- - partner_invites: invite links made by partners or staff; brands.invite_only.
-- - daily_stats.override_cents.
-- AlterTable
ALTER TABLE "affiliates" ADD COLUMN     "joined_via" VARCHAR(16),
ADD COLUMN     "master_id" TEXT,
ADD COLUMN     "master_since" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "invite_only" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "commission_plans" ADD COLUMN     "overrides" JSONB;

-- AlterTable
ALTER TABLE "commissions" ADD COLUMN     "source_affiliate_id" TEXT,
ADD COLUMN     "source_commission_id" TEXT;

-- AlterTable
ALTER TABLE "daily_stats" ADD COLUMN     "override_cents" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "affiliate_tree" (
    "ancestor_id" TEXT NOT NULL,
    "descendant_id" TEXT NOT NULL,
    "depth" INTEGER NOT NULL,

    CONSTRAINT "affiliate_tree_pkey" PRIMARY KEY ("ancestor_id","descendant_id")
);

-- CreateTable
CREATE TABLE "affiliate_master_changes" (
    "id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "from_master_id" TEXT,
    "to_master_id" TEXT,
    "reason" VARCHAR(500),
    "changed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliate_master_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_invites" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "code" VARCHAR(32) NOT NULL,
    "master_id" TEXT,
    "label" VARCHAR(80),
    "auto_approve" BOOLEAN NOT NULL DEFAULT false,
    "partner_group_id" TEXT,
    "max_uses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "affiliate_tree_descendant_id_depth_idx" ON "affiliate_tree"("descendant_id", "depth");

-- CreateIndex
CREATE INDEX "affiliate_master_changes_affiliate_id_created_at_idx" ON "affiliate_master_changes"("affiliate_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "partner_invites_code_key" ON "partner_invites"("code");

-- CreateIndex
CREATE INDEX "partner_invites_master_id_idx" ON "partner_invites"("master_id");

-- CreateIndex
CREATE INDEX "affiliates_master_id_idx" ON "affiliates"("master_id");

-- CreateIndex
CREATE INDEX "commissions_affiliate_id_source_affiliate_id_idx" ON "commissions"("affiliate_id", "source_affiliate_id");

-- CreateIndex
CREATE UNIQUE INDEX "commissions_source_commission_id_tier_level_key" ON "commissions"("source_commission_id", "tier_level");

-- AddForeignKey
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_source_commission_id_fkey" FOREIGN KEY ("source_commission_id") REFERENCES "commissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_source_affiliate_id_fkey" FOREIGN KEY ("source_affiliate_id") REFERENCES "affiliates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_tree" ADD CONSTRAINT "affiliate_tree_ancestor_id_fkey" FOREIGN KEY ("ancestor_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_tree" ADD CONSTRAINT "affiliate_tree_descendant_id_fkey" FOREIGN KEY ("descendant_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_master_changes" ADD CONSTRAINT "affiliate_master_changes_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_master_changes" ADD CONSTRAINT "affiliate_master_changes_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_invites" ADD CONSTRAINT "partner_invites_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_invites" ADD CONSTRAINT "partner_invites_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "affiliates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_invites" ADD CONSTRAINT "partner_invites_partner_group_id_fkey" FOREIGN KEY ("partner_group_id") REFERENCES "partner_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_invites" ADD CONSTRAINT "partner_invites_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── CHECK constraints ───
ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_master_check"
  CHECK ("master_id" IS NULL OR "master_id" <> "id");

ALTER TABLE "affiliate_tree" ADD CONSTRAINT "affiliate_tree_check"
  CHECK ("depth" >= 1 AND "ancestor_id" <> "descendant_id");

ALTER TABLE "commission_plans" ADD CONSTRAINT "commission_plans_overrides_check"
  CHECK ("overrides" IS NULL OR jsonb_typeof("overrides") = 'object');

ALTER TABLE "partner_invites" ADD CONSTRAINT "partner_invites_check"
  CHECK ("uses" >= 0 AND ("max_uses" IS NULL OR "max_uses" >= 1)
     -- Only staff invites skip approval or choose a group
     AND ("master_id" IS NULL OR (NOT "auto_approve" AND "partner_group_id" IS NULL)));

-- An override has a source commission and a level; a partner's own commission has neither.
-- Overrides of a bounty do not carry the promotion (its "paid so far" is the sub's bounty only)
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" BETWEEN LEAST("amount_cents", 0) AND GREATEST("amount_cents", 0)
     AND "tier_level" >= 0 AND "revision" >= 0
     AND (("tier_level" = 0) = ("source_commission_id" IS NULL))
     AND ("event_id" IS NULL
          OR ("kind" IS NOT NULL AND "plan_id" IS NOT NULL AND "plan_version" IS NOT NULL
              AND ("amount_cents" > 0
                   OR ("amount_cents" < 0 AND ("kind" = 'PAYOUT_DEDUCTION' OR "revision" > 0)))))
     AND ("event_id" IS NOT NULL OR "kind" IS NULL OR "earned_at" IS NOT NULL)
     AND ("kind" IS DISTINCT FROM 'PAYOUT_DEDUCTION' OR "amount_cents" < 0 OR "revision" > 0)
     AND ("kind" IS DISTINCT FROM 'TIER_ADJUSTMENT'
          OR ("period" IS NOT NULL AND "plan_id" IS NOT NULL AND "amount_cents" <> 0))
     AND ("kind" IS DISTINCT FROM 'BOUNTY'
          OR ("amount_cents" > 0 AND ("promotion_id" IS NOT NULL OR "tier_level" > 0))));

-- ─── Keep the tree whole when a partner is deleted ───
-- Their subs move to the top (master_id is set to null by the foreign key); the links from the
-- deleted partner's ancestors to those subs go too, before the cascade removes the partner's own
CREATE FUNCTION "affiliate_tree_detach"() RETURNS trigger AS $$
BEGIN
  DELETE FROM "affiliate_tree" t
   USING "affiliate_tree" up, "affiliate_tree" down
   WHERE up."descendant_id" = OLD."id" AND down."ancestor_id" = OLD."id"
     AND t."ancestor_id" = up."ancestor_id" AND t."descendant_id" = down."descendant_id";
  RETURN OLD;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER "affiliates_tree_detach" BEFORE DELETE ON "affiliates"
  FOR EACH ROW EXECUTE FUNCTION "affiliate_tree_detach"();
