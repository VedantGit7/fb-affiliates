-- 0021_payment_part_fee_payer: who paid a payment part's fee (P2 step 2.7), so invoices and
-- statements show the fee only when it came off what the partner received.
ALTER TABLE "payment_parts" ADD COLUMN "fee_paid_by" VARCHAR(10) NOT NULL DEFAULT 'company';

-- Parts made from payments approved before step 2.7: the partner paid the fee when they received
-- less than the amount
UPDATE "payment_parts" SET "fee_paid_by" = 'affiliate'
 WHERE "fee_cents" > 0 AND "payout_currency" = 'USD' AND "amount_payout_cents" < "amount_base_cents";

ALTER TABLE "payment_parts" ADD CONSTRAINT "payment_parts_fee_paid_by_check"
  CHECK ("fee_paid_by" IN ('company', 'affiliate'));
