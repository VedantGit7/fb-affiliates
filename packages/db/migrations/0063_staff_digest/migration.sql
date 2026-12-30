-- Staff daily summary email (6.69)
ALTER TABLE "users" ADD COLUMN "digest_hour" SMALLINT;
ALTER TABLE "users" ADD COLUMN "digest_sent_at" TIMESTAMP(3);
