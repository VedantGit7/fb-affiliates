-- Step 4.1 (BEY-4, BEY-22): the second side of every ledger movement, results of the nightly
-- check, heartbeats of the programs and their jobs, and incidents.

-- ─── The ledger's second side (FIN-1, BEY-4) ───
-- Postings are debits (positive) and credits (negative). Those of one ledger entry add up to 0.
CREATE TYPE "LedgerAccount" AS ENUM (
  'COMMISSION_COST', 'ADJUSTMENT_COST', 'FEE_COST', 'OWED_TO_PARTNERS', 'PAID_TO_PARTNERS', 'FEES_PAID');

CREATE TABLE "ledger_postings" (
    "id" TEXT NOT NULL DEFAULT (gen_random_uuid())::text,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "entry_id" TEXT NOT NULL,
    "affiliate_id" TEXT NOT NULL,
    "account" "LedgerAccount" NOT NULL,
    "amount_base_cents" INTEGER NOT NULL,
    "entry_fingerprint" CHAR(32),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_postings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ledger_postings_entry_id_account_key" ON "ledger_postings"("entry_id", "account");
CREATE INDEX "ledger_postings_brand_id_account_idx" ON "ledger_postings"("brand_id", "account");
CREATE INDEX "ledger_postings_affiliate_id_account_idx" ON "ledger_postings"("affiliate_id", "account");

-- No foreign key to ledger_entries on purpose: if an entry is removed by hand, its postings stay
-- behind and the nightly check finds them.
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_brand_id_fkey"
  FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_affiliate_id_fkey"
  FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_amount_check"
  CHECK ("amount_base_cents" <> 0);
-- Every OWED_TO_PARTNERS side carries the entry's fingerprint, and only that one
ALTER TABLE "ledger_postings" ADD CONSTRAINT "ledger_postings_fingerprint_check"
  CHECK (("account" = 'OWED_TO_PARTNERS') = ("entry_fingerprint" IS NOT NULL));

-- What an entry said when it was written: the nightly check compares it with the entry as it is
-- now. created_by_id is left out (it is the only column that may become empty later).
CREATE FUNCTION "ledger_entry_fingerprint"(e "ledger_entries") RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(jsonb_build_array(
    e."id", e."brand_id", e."affiliate_id", e."type"::text, e."amount_base_cents",
    e."amount_payout_cents", e."payout_currency", e."commission_id", e."payment_id",
    e."payment_part_id", e."event_id", e."note",
    to_char(e."created_at", 'YYYY-MM-DD HH24:MI:SS.MS'))::text)
$$;

-- The sides of one entry:
--   commission, override, clawback     commission cost      <-> owed to partners
--   adjustment                         adjustment cost (commission cost when it is about a
--                                      commission)          <-> owed to partners
--   payment (and the reverse when one is cancelled): what was owed goes down by the amount; the
--     partner's share of the fee comes off what they receive, the company's comes on top
CREATE FUNCTION "ledger_post_entry"(e "ledger_entries") RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  amount integer := e."amount_base_cents";
  fee integer := 0;
  by_company boolean := false;
  direction integer;
BEGIN
  INSERT INTO "ledger_postings" ("brand_id", "entry_id", "affiliate_id", "account", "amount_base_cents", "entry_fingerprint")
  VALUES (e."brand_id", e."id", e."affiliate_id", 'OWED_TO_PARTNERS', -amount, "ledger_entry_fingerprint"(e));

  IF e."type" NOT IN ('PAYMENT', 'PAYMENT_CANCELLED') THEN
    INSERT INTO "ledger_postings" ("brand_id", "entry_id", "affiliate_id", "account", "amount_base_cents")
    VALUES (e."brand_id", e."id", e."affiliate_id",
      CASE WHEN e."type" = 'ADJUSTMENT' AND e."commission_id" IS NULL
        THEN 'ADJUSTMENT_COST'::"LedgerAccount" ELSE 'COMMISSION_COST'::"LedgerAccount" END,
      amount);
    RETURN;
  END IF;

  IF e."payment_part_id" IS NOT NULL THEN
    SELECT p."fee_cents", p."fee_paid_by" = 'company' INTO fee, by_company
      FROM "payment_parts" p WHERE p."id" = e."payment_part_id";
    fee := COALESCE(fee, 0);
  END IF;
  direction := sign(amount); -- payment -1, cancelled payment +1
  INSERT INTO "ledger_postings" ("brand_id", "entry_id", "affiliate_id", "account", "amount_base_cents")
  SELECT e."brand_id", e."id", e."affiliate_id", s.account, s.cents
    FROM (VALUES
      ('PAID_TO_PARTNERS'::"LedgerAccount", amount - CASE WHEN by_company THEN 0 ELSE direction * fee END),
      ('FEES_PAID'::"LedgerAccount", direction * fee),
      ('FEE_COST'::"LedgerAccount", CASE WHEN by_company THEN -direction * fee ELSE 0 END)
    ) AS s(account, cents)
   WHERE s.cents <> 0;
END;
$$;

-- Entries made so far get their second side
DO $$
DECLARE e "ledger_entries";
BEGIN
  FOR e IN SELECT * FROM "ledger_entries" LOOP
    PERFORM "ledger_post_entry"(e);
  END LOOP;
END;
$$;

-- Every later entry gets it when it is written, whoever writes it
CREATE FUNCTION "ledger_entries_post"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM "ledger_post_entry"(NEW);
  ELSE
    -- Only a maintenance transaction gets here (ledger_entries_append_only refuses the others)
    DELETE FROM "ledger_postings" WHERE "entry_id" = OLD."id";
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "ledger_entries_post"
  AFTER INSERT OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION "ledger_entries_post"();

-- Postings are append-only too
CREATE FUNCTION "ledger_postings_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('fb.ledger_maintenance', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'ledger_postings is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER "ledger_postings_append_only"
  BEFORE UPDATE OR DELETE ON "ledger_postings"
  FOR EACH ROW EXECUTE FUNCTION "ledger_postings_append_only"();
CREATE TRIGGER "ledger_postings_no_truncate"
  BEFORE TRUNCATE ON "ledger_postings"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_postings_append_only"();

-- A transaction that leaves an entry's sides unequal cannot be saved
CREATE FUNCTION "ledger_postings_balanced"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total bigint;
BEGIN
  SELECT COALESCE(SUM("amount_base_cents"), 0) INTO total FROM "ledger_postings" WHERE "entry_id" = NEW."entry_id";
  IF total <> 0 THEN
    RAISE EXCEPTION 'the sides of ledger entry % do not add up to zero (%)', NEW."entry_id", total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "ledger_postings_balanced"
  AFTER INSERT ON "ledger_postings"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "ledger_postings_balanced"();

-- ─── Results of the nightly check (BEY-4) ───
CREATE TYPE "IntegrityStatus" AS ENUM ('RUNNING', 'OK', 'DIFFERENT', 'FAILED');

CREATE TABLE "integrity_checks" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "status" "IntegrityStatus" NOT NULL DEFAULT 'RUNNING',
    "triggered_by" TEXT NOT NULL DEFAULT 'schedule',
    "results" JSONB NOT NULL DEFAULT '[]',
    "differences" INTEGER NOT NULL DEFAULT 0,
    "error" VARCHAR(500),
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "integrity_checks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "integrity_checks_brand_id_started_at_idx" ON "integrity_checks"("brand_id", "started_at");
ALTER TABLE "integrity_checks" ADD CONSTRAINT "integrity_checks_brand_id_fkey"
  FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Heartbeats and incidents (BEY-22) ───
-- About the installation, not about one brand
CREATE TYPE "HeartbeatKind" AS ENUM ('SERVICE', 'JOB');

CREATE TABLE "system_heartbeats" (
    "key" VARCHAR(160) NOT NULL,
    "kind" "HeartbeatKind" NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "instance" VARCHAR(90),
    "started_at" TIMESTAMP(3),
    "last_at" TIMESTAMP(3) NOT NULL,
    "last_ok_at" TIMESTAMP(3),
    "last_work_at" TIMESTAMP(3),
    "last_error_at" TIMESTAMP(3),
    "last_error" VARCHAR(500),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "duration_ms" INTEGER,
    "every_seconds" INTEGER,
    "info" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "system_heartbeats_pkey" PRIMARY KEY ("key")
);

-- Something that stopped or fell behind: one open row per thing
CREATE TABLE "system_incidents" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT,
    "key" VARCHAR(160) NOT NULL,
    "label" VARCHAR(160) NOT NULL,
    "level" VARCHAR(10) NOT NULL,
    "summary" VARCHAR(500) NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "system_incidents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "system_incidents_open_key" ON "system_incidents"("key") WHERE "resolved_at" IS NULL;
CREATE INDEX "system_incidents_opened_at_idx" ON "system_incidents"("opened_at");
ALTER TABLE "system_incidents" ADD CONSTRAINT "system_incidents_brand_id_fkey"
  FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Partners' own domains are checked again by themselves (BEY-9) ───
ALTER TABLE "partner_domains" ADD COLUMN "failing_since" TIMESTAMP(3),
ADD COLUMN "failure_notified_at" TIMESTAMP(3);
