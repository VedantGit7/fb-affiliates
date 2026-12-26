/**
 * Change or delete a custom staff role (ROL-1). The key stays; a role still held by staff
 * cannot be deleted. A change applies to its holders within 30 seconds (at once on this server).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { forgetCustomRoles, staffPermissions } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { callerPermissions, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { assertCanTouch, checkRole, holders, RoleError, roleInput, rolesIncluding } from '@/lib/staff-roles';

type Ctx = { params: Promise<{ key: string }> };

function fail(e: unknown) {
  if (e instanceof RoleError) return NextResponse.json({ error: e.message }, { status: e.status });
  throw e;
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const { key } = await params;
  const existing = await prisma.staffRole.findFirst({ where: { key } });
  if (!existing) return NextResponse.json({ error: 'Role not found' }, { status: 404 });
  const parsed = roleInput.omit({ key: true }).safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid role' }, { status: 400 });
  const mine = callerPermissions(request);
  try {
    await assertCanTouch(key, mine);
    // Roles that include this one change too, so the caller must be able to give them as well
    await checkRole({ key, ...parsed.data }, mine, key);
  } catch (e) {
    return fail(e);
  }
  const before = await staffPermissions(key);
  await prisma.staffRole.update({ where: { id: existing.id }, data: parsed.data });
  forgetCustomRoles();
  for (const other of await rolesIncluding(key)) {
    const extra = [...(await staffPermissions(other))].filter((p) => !mine.has(p));
    if (extra.length) {
      // Put it back: through `other`, someone would get a permission the caller does not have
      await prisma.staffRole.update({
        where: { id: existing.id },
        data: {
          label: existing.label,
          description: existing.description,
          permissions: existing.permissions,
          includes: existing.includes,
          excludes: existing.excludes,
        },
      });
      forgetCustomRoles();
      return NextResponse.json(
        { error: `The role “${other}” includes this one and would get permissions you do not have` },
        { status: 403 },
      );
    }
  }
  const after = await staffPermissions(key);
  await logAuditAction({
    request,
    action: 'staff.role_changed',
    objectType: 'staff_role',
    objectId: key,
    payload: {
      added: [...after].filter((p) => !before.has(p)),
      removed: [...before].filter((p) => !after.has(p)),
      role: parsed.data,
    },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const { key } = await params;
  const existing = await prisma.staffRole.findFirst({ where: { key } });
  if (!existing) return NextResponse.json({ error: 'Role not found' }, { status: 404 });
  try {
    await assertCanTouch(key, callerPermissions(request));
  } catch (e) {
    return fail(e);
  }
  const held = await holders(key);
  if (held.length)
    return NextResponse.json(
      {
        error: `${held.length} staff member${held.length === 1 ? ' has' : 's have'} this role. Give them another role first.`,
      },
      { status: 409 },
    );
  const including = await rolesIncluding(key);
  if (including.length)
    return NextResponse.json(
      { error: `Other roles include this one: ${including.join(', ')}` },
      { status: 409 },
    );
  await prisma.staffRole.delete({ where: { id: existing.id } });
  forgetCustomRoles();
  await logAuditAction({
    request,
    action: 'staff.role_deleted',
    objectType: 'staff_role',
    objectId: key,
    payload: { permissions: existing.permissions, includes: existing.includes, excludes: existing.excludes },
  });
  return NextResponse.json({ ok: true });
}
