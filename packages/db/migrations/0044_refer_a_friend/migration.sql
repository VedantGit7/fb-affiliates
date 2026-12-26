-- CreateEnum
CREATE TYPE "FriendRulesStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "FriendMemberStatus" AS ENUM ('ACTIVE', 'BLOCKED');

-- CreateEnum
CREATE TYPE "FriendReferralStatus" AS ENUM ('JOINED', 'REFUSED');

-- CreateEnum
CREATE TYPE "FriendReferralVia" AS ENUM ('LINK', 'CODE');

-- CreateEnum
CREATE TYPE "FriendSide" AS ENUM ('REFERRER', 'FRIEND');

-- CreateEnum
CREATE TYPE "FriendRewardKind" AS ENUM ('DISCOUNT', 'CREDIT', 'CASH');

-- CreateEnum
CREATE TYPE "FriendRewardStatus" AS ENUM ('WAITING', 'REVIEW', 'TO_APPROVE', 'APPROVED', 'GIVEN', 'REJECTED', 'TAKEN_BACK');

-- CreateEnum
CREATE TYPE "FriendCodeKind" AS ENUM ('WELCOME', 'REWARD');

-- CreateTable
CREATE TABLE "friend_programs" (
    "brand_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "fraud" JSONB NOT NULL DEFAULT '{}',
    "look" JSONB NOT NULL DEFAULT '{}',
    "link_key_enc" TEXT,
    "widget_key_enc" TEXT,
    "old_widget_key_enc" TEXT,
    "old_widget_key_until" TIMESTAMP(3),
    "widget_key_changed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "friend_programs_pkey" PRIMARY KEY ("brand_id")
);

-- CreateTable
CREATE TABLE "friend_rules_versions" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "rules" JSONB NOT NULL,
    "note" VARCHAR(500),
    "status" "FriendRulesStatus" NOT NULL DEFAULT 'APPROVED',
    "created_by_id" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friend_rules_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_members" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "trader_id" TEXT NOT NULL,
    "code" VARCHAR(24) NOT NULL,
    "status" "FriendMemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "blocked_reason" VARCHAR(500),
    "blocked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "friend_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_open_days" (
    "member_id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "day" CHAR(10) NOT NULL,
    "opens" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "friend_open_days_pkey" PRIMARY KEY ("member_id","day")
);

-- CreateTable
CREATE TABLE "friend_referrals" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "member_id" TEXT NOT NULL,
    "trader_id" TEXT NOT NULL,
    "number" INTEGER,
    "status" "FriendReferralStatus" NOT NULL,
    "refusal" VARCHAR(20),
    "via" "FriendReferralVia" NOT NULL,
    "opened_at" TIMESTAMP(3),
    "joined_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friend_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_rewards" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "referral_id" TEXT NOT NULL,
    "member_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "side" "FriendSide" NOT NULL,
    "trader_id" TEXT NOT NULL,
    "rules_id" TEXT NOT NULL,
    "kind" "FriendRewardKind" NOT NULL,
    "percent" INTEGER,
    "amount_cents" INTEGER,
    "sale_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "code_days" INTEGER,
    "status" "FriendRewardStatus" NOT NULL DEFAULT 'WAITING',
    "reason" VARCHAR(20),
    "note" VARCHAR(500),
    "error" VARCHAR(500),
    "purchased_at" TIMESTAMP(3) NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "given_by_id" TEXT,
    "given_at" TIMESTAMP(3),
    "reference" VARCHAR(200),
    "taken_back_at" TIMESTAMP(3),
    "refund_event_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "friend_rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_reviews" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "event_id" TEXT NOT NULL,
    "referral_id" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "threshold" INTEGER NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(1000),
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friend_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_codes" (
    "id" TEXT NOT NULL,
    "brand_id" TEXT NOT NULL DEFAULT 'fb',
    "code" VARCHAR(24) NOT NULL,
    "kind" "FriendCodeKind" NOT NULL,
    "member_id" TEXT,
    "reward_id" TEXT,
    "discount_type" VARCHAR(10) NOT NULL,
    "value" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "max_uses" INTEGER,
    "expires_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMP(3),
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "platform_code_id" TEXT,
    "push_connector_id" TEXT,
    "pushed_at" TIMESTAMP(3),
    "push_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friend_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "friend_rules_versions_brand_id_effective_from_idx" ON "friend_rules_versions"("brand_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "friend_rules_versions_brand_id_version_key" ON "friend_rules_versions"("brand_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "friend_members_trader_id_key" ON "friend_members"("trader_id");

-- CreateIndex
CREATE UNIQUE INDEX "friend_members_brand_id_code_key" ON "friend_members"("brand_id", "code");

-- CreateIndex
CREATE INDEX "friend_open_days_brand_id_day_idx" ON "friend_open_days"("brand_id", "day");

-- CreateIndex
CREATE UNIQUE INDEX "friend_referrals_trader_id_key" ON "friend_referrals"("trader_id");

-- CreateIndex
CREATE INDEX "friend_referrals_member_id_joined_at_idx" ON "friend_referrals"("member_id", "joined_at");

-- CreateIndex
CREATE INDEX "friend_referrals_brand_id_joined_at_idx" ON "friend_referrals"("brand_id", "joined_at");

-- CreateIndex
CREATE UNIQUE INDEX "friend_referrals_member_id_number_key" ON "friend_referrals"("member_id", "number");

-- CreateIndex
CREATE INDEX "friend_rewards_brand_id_status_due_at_idx" ON "friend_rewards"("brand_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "friend_rewards_member_id_purchased_at_idx" ON "friend_rewards"("member_id", "purchased_at");

-- CreateIndex
CREATE INDEX "friend_rewards_trader_id_idx" ON "friend_rewards"("trader_id");

-- CreateIndex
CREATE UNIQUE INDEX "friend_rewards_event_id_side_key" ON "friend_rewards"("event_id", "side");

-- CreateIndex
CREATE UNIQUE INDEX "friend_reviews_event_id_key" ON "friend_reviews"("event_id");

-- CreateIndex
CREATE INDEX "friend_reviews_brand_id_status_created_at_idx" ON "friend_reviews"("brand_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "friend_codes_member_id_key" ON "friend_codes"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "friend_codes_reward_id_key" ON "friend_codes"("reward_id");

-- CreateIndex
CREATE INDEX "friend_codes_brand_id_pushed_at_idx" ON "friend_codes"("brand_id", "pushed_at");

-- CreateIndex
CREATE UNIQUE INDEX "friend_codes_brand_id_code_key" ON "friend_codes"("brand_id", "code");

-- AddForeignKey
ALTER TABLE "friend_programs" ADD CONSTRAINT "friend_programs_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rules_versions" ADD CONSTRAINT "friend_rules_versions_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rules_versions" ADD CONSTRAINT "friend_rules_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rules_versions" ADD CONSTRAINT "friend_rules_versions_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_members" ADD CONSTRAINT "friend_members_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_members" ADD CONSTRAINT "friend_members_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_open_days" ADD CONSTRAINT "friend_open_days_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "friend_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_referrals" ADD CONSTRAINT "friend_referrals_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "friend_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_referrals" ADD CONSTRAINT "friend_referrals_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_referral_id_fkey" FOREIGN KEY ("referral_id") REFERENCES "friend_referrals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "friend_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_refund_event_id_fkey" FOREIGN KEY ("refund_event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_trader_id_fkey" FOREIGN KEY ("trader_id") REFERENCES "traders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_rules_id_fkey" FOREIGN KEY ("rules_id") REFERENCES "friend_rules_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_given_by_id_fkey" FOREIGN KEY ("given_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_reviews" ADD CONSTRAINT "friend_reviews_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_reviews" ADD CONSTRAINT "friend_reviews_referral_id_fkey" FOREIGN KEY ("referral_id") REFERENCES "friend_referrals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_reviews" ADD CONSTRAINT "friend_reviews_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_codes" ADD CONSTRAINT "friend_codes_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "friend_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_codes" ADD CONSTRAINT "friend_codes_reward_id_fkey" FOREIGN KEY ("reward_id") REFERENCES "friend_rewards"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ─── Rules ────────────────────────────────────────────────────────

-- Codes are kept in capitals, so no two traders have "Friend-1" and "FRIEND-1"
ALTER TABLE "friend_members" ADD CONSTRAINT "friend_members_check"
  CHECK ("code" = upper("code") AND ("status" <> 'BLOCKED' OR length(btrim(coalesce("blocked_reason", ''))) > 0));

-- Only a friend who counts has a number, and one who does not has a reason
ALTER TABLE "friend_referrals" ADD CONSTRAINT "friend_referrals_check"
  CHECK (("status" = 'JOINED') = ("number" IS NOT NULL) AND ("status" = 'REFUSED') = ("refusal" IS NOT NULL));

-- A discount has a percentage, credit and cash an amount; what was decided says when and why
ALTER TABLE "friend_rewards" ADD CONSTRAINT "friend_rewards_check"
  CHECK ((CASE WHEN "kind" = 'DISCOUNT'
               THEN "percent" IS NOT NULL AND "percent" BETWEEN 1 AND 100 AND "amount_cents" IS NULL
               ELSE "amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "percent" IS NULL END)
         AND ("status" <> 'GIVEN' OR "given_at" IS NOT NULL)
         AND ("status" <> 'REJECTED' OR "reason" IS NOT NULL)
         AND ("status" = 'TAKEN_BACK') = ("taken_back_at" IS NOT NULL)
         AND "due_at" >= "purchased_at");

ALTER TABLE "friend_reviews" ADD CONSTRAINT "friend_reviews_check"
  CHECK ("status" <> 'REJECTED' OR length(btrim(coalesce("note", ''))) > 0);

ALTER TABLE "friend_codes" ADD CONSTRAINT "friend_codes_check"
  CHECK ("code" = upper("code") AND "value" > 0
         AND ("discount_type" = 'FIXED' OR ("discount_type" = 'PERCENTAGE' AND "value" <= 100))
         AND ("kind" = 'WELCOME') = ("member_id" IS NOT NULL)
         AND ("kind" = 'REWARD') = ("reward_id" IS NOT NULL));
