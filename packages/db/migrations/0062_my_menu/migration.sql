-- Each staff member's own menu choice (6.69)
ALTER TABLE "users" ADD COLUMN "hidden_menu_pages" TEXT[] DEFAULT ARRAY[]::TEXT[];
