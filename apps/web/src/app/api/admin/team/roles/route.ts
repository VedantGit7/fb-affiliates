/**
 * The roles editor (ROL-1): every staff role with what it grants, and new custom roles.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { forgetCustomRoles, staffRolesList } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { callerPermissions, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { checkRole, RoleError, roleInput } from '@/lib/staff-roles';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'staff.view');
  if (denied) return denied;
  const [roles, counts] = await Promise.all([
    staffRolesList(),
    prisma.user.groupBy({ by: ['staffRole'], where: { role: 'ADMIN' }, _count: { _all: true } }),
  ]);
  const custom = await prisma.staffRole.findMany({
    select: { key: true, permissions: true, includes: true, excludes: true },
  });
  const byKey = new Map(custom.map((c) => [c.key, c]));
  return NextResponse.json({
    roles: roles.map((r) => ({
      ...r,
      members: counts.find((c) => c.staffRole === r.key)?._count._all ?? 0,
      own: byKey.get(r.key) ?? null,
    })),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const parsed = roleInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid role' }, { status: 400 });
  const role = parsed.data;
  try {
    await checkRole(role, callerPermissions(request));
  } catch (e) {
    if (e instanceof RoleError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
  const created = await prisma.staffRole.create({
    data: { ...role, brandId: brandNow(), createdById: staffContext(request)?.userId ?? null },
    select: { id: true, key: true },
  });
  forgetCustomRoles();
  await logAuditAction({
    request,
    action: 'staff.role_created',
    objectType: 'staff_role',
    objectId: created.key,
    payload: role,
  });
  return NextResponse.json({ ok: true, key: created.key }, { status: 201 });
}
