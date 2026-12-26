-- A refund takes back a negative correction (MTR-7) in proportion too: that reversal is negative.
ALTER TABLE "commission_reversals" DROP CONSTRAINT "commission_reversals_amount_check";
ALTER TABLE "commission_reversals" ADD CONSTRAINT "commission_reversals_amount_check"
  CHECK ("amount_cents" <> 0);
