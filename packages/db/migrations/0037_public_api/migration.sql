-- P3 step 3.9: public API keys (API-1) and the analytics tag (API-5)

-- CreateEnum
CREATE TYPE "ApiAudience" AS ENUM ('STAFF', 'PARTNER');

-- DropIndex
DROP INDEX "api_keys_key_hash_idx";

-- DropIndex
DROP INDEX "api_usage_logs_api_key_id_idx";

-- DropIndex
DROP INDEX "api_usage_logs_endpoint_idx";

-- AlterTable
ALTER TABLE "api_keys" DROP COLUMN "key",
ADD COLUMN     "allowed_ips" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "audience" "ApiAudience" NOT NULL DEFAULT 'STAFF',
ADD COLUMN     "revoked_at" TIMESTAMP(3),
ALTER COLUMN "scopes" SET DEFAULT '[]',
ALTER COLUMN "rate_limit" SET DEFAULT 120;

-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "analytics_tag" JSONB NOT NULL DEFAULT '{}';

-- CreateIndex
CREATE INDEX "api_usage_logs_api_key_id_created_at_idx" ON "api_usage_logs"("api_key_id", "created_at");

-- Keys made before the public API existed could call nothing: their scopes meant nothing. Turned off,
-- so none starts working by surprise; keys of people who no longer exist are removed.
DELETE FROM "api_keys" k WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = k."user_id");
UPDATE "api_keys" k SET "is_active" = false, "revoked_at" = now(), "scopes" = '[]',
  "audience" = CASE WHEN u."role" = 'ADMIN' THEN 'STAFF' ELSE 'PARTNER' END::"ApiAudience"
  FROM "users" u WHERE u."id" = k."user_id";

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
