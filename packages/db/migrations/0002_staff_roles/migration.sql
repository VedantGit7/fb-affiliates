-- P1 step 1.1: roles and permissions (SPEC ROL-1, ROL-2).
-- Staff accounts get a role key from the permission catalogue (@fb/shared/permissions).

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "staff_role" TEXT;

-- Existing staff keep full access: they become super admins.
UPDATE "users" SET "staff_role" = 'super_admin' WHERE "role" = 'ADMIN' AND "staff_role" IS NULL;

-- Refferq's team-invite list never created accounts or sent invites. Staff are now
-- ordinary users with role ADMIN and a staff role, managed at /admin/team.
-- DropTable
DROP TABLE "team_members";

-- DropEnum
DROP TYPE "TeamMemberStatus";

-- DropEnum
DROP TYPE "TeamRole";
