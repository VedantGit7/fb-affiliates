-- IB commissions (IB-7) pay a partner's masters on the partner's trades directly: a master's row
-- is their own day of IB pay (tier_level = the level, source_affiliate_id = the partner), not an
-- override of one commission, so it has no source commission. Every other kind is unchanged.
ALTER TABLE "commissions" DROP CONSTRAINT "commissions_engine_check";
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_engine_check"
  CHECK ("reversed_cents" BETWEEN LEAST("amount_cents", 0) AND GREATEST("amount_cents", 0)
     AND "tier_level" >= 0 AND "revision" >= 0
     AND (("tier_level" = 0) = ("source_commission_id" IS NULL)
          OR ("kind"::text = 'IB' AND "source_commission_id" IS NULL AND "source_affiliate_id" IS NOT NULL))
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

-- An IB commission is a day of pay: it names the day, and its masters' rows name the partner
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_ib_check"
  CHECK ("kind" IS DISTINCT FROM 'IB'
         OR ("period" IS NOT NULL AND "event_id" IS NULL AND "amount_cents" <> 0
             AND ("tier_level" = 0) = ("source_affiliate_id" IS NULL)));
