-- Staff address list (ROL-6) and the portal's languages (SET-6). Both off until staff switch them on.
ALTER TABLE "brands" ADD COLUMN "staff_access" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "portal_languages" TEXT[] DEFAULT ARRAY[]::TEXT[];
