-- 0005_platforms: trading platforms become pluggable.
-- The platform of a connector, event, trader or trading account is a key from @fb/platforms
-- ("match_trader", "events_api", ...) instead of a fixed enum, so adding a platform needs code
-- only. Trader and trading-account IDs are unique per platform, not per brand.
-- Written by hand: Prisma's draft dropped and re-created the columns (losing data).

-- Platform keys: lower-case, letters/digits/underscore, 2-32 characters
-- connectors.type (enum) -> connectors.platform
ALTER TABLE "connectors" RENAME COLUMN "type" TO "platform";
ALTER TABLE "connectors" ALTER COLUMN "platform" TYPE VARCHAR(32) USING lower("platform"::text);
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_platform_check" CHECK ("platform" ~ '^[a-z][a-z0-9_]{1,31}$');

-- events.source (enum) -> text key; the unique index (brand, source, type, external ID) is kept
ALTER TABLE "events" ALTER COLUMN "source" TYPE VARCHAR(32) USING lower("source"::text);
ALTER TABLE "events" ADD CONSTRAINT "events_source_check" CHECK ("source" ~ '^[a-z][a-z0-9_]{1,31}$');

DROP TYPE "ConnectorType";
DROP TYPE "EventSource";

-- traders: IDs unique per platform. Existing rows came from Match-Trader or the Events API;
-- before this step nothing wrote traders, so they are marked "events_api".
ALTER TABLE "traders" ADD COLUMN "platform" VARCHAR(32);
UPDATE "traders" SET "platform" = 'events_api' WHERE "platform" IS NULL;
ALTER TABLE "traders" ALTER COLUMN "platform" SET NOT NULL;
ALTER TABLE "traders" ADD CONSTRAINT "traders_platform_check" CHECK ("platform" ~ '^[a-z][a-z0-9_]{1,31}$');
DROP INDEX "traders_brand_id_external_id_key";
CREATE UNIQUE INDEX "traders_brand_id_platform_external_id_key" ON "traders"("brand_id", "platform", "external_id");

ALTER TABLE "trading_accounts" ADD COLUMN "platform" VARCHAR(32);
UPDATE "trading_accounts" t SET "platform" = tr."platform" FROM "traders" tr WHERE tr."id" = t."trader_id";
ALTER TABLE "trading_accounts" ALTER COLUMN "platform" SET NOT NULL;
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_platform_check" CHECK ("platform" ~ '^[a-z][a-z0-9_]{1,31}$');
DROP INDEX "trading_accounts_brand_id_external_id_key";
CREATE UNIQUE INDEX "trading_accounts_brand_id_platform_external_id_key" ON "trading_accounts"("brand_id", "platform", "external_id");
