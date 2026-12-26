/** Where staff may work from (ROL-6). GET: the list and the caller's own address. PUT: save. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { saveStaffAccess, staffAccessInput, staffAccessView } from '@/lib/staff-access';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'staff.view');
  if (denied) return denied;
  return NextResponse.json(await staffAccessView(request.headers));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const parsed = staffAccessInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = await saveStaffAccess(parsed.data, request.headers);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'staff_access.update',
    objectType: 'brand',
    objectId: 'staff_access',
    payload: { before: r.before, after: parsed.data },
  });
  return NextResponse.json(await staffAccessView(request.headers));
}
