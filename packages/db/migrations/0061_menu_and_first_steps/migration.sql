-- Staff menu choices and the first-steps lists (6.68)
ALTER TABLE "brands" ADD COLUMN "hidden_menu_pages" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "brands" ADD COLUMN "setup_guide" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "affiliates" ADD COLUMN "first_steps" JSONB NOT NULL DEFAULT '{}';
