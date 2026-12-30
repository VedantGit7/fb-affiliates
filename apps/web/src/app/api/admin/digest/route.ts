/**
 * A staff member's own daily summary email (6.69): off, or the hour it goes (in their brand's
 * time zone). GET also says which lines they would get (their role decides); the worker sends it
 * (apps/connector staff-digest), only on days when something waits.
 */
import { DIGEST_DEFAULT_HOUR, DIGEST_LINES } from '@fb/shared/notifications';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { callerPermissions, requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function view(request: NextRequest) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: request.headers.get(USER_ID_HEADER) ?? '' },
    select: { digestHour: true, digestSentAt: true, brand: { select: { timeZone: true } } },
  });
  const perms = callerPermissions(request);
  return {
    on: user.digestHour !== null,
    hour: user.digestHour ?? DIGEST_DEFAULT_HOUR,
    timeZone: user.brand.timeZone || 'UTC',
    lastAt: user.digestSentAt,
    lines: DIGEST_LINES.filter((l) => perms.has(l.permission)).map((l) => l.label),
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  return NextResponse.json(await view(request));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const parsed = z
    .object({ on: z.boolean(), hour: z.number().int().min(0).max(23).optional() })
    .strict()
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Send { on: true or false, hour: 0 to 23 }' }, { status: 400 });
  const userId = request.headers.get(USER_ID_HEADER) ?? '';
  const digestHour = parsed.data.on ? (parsed.data.hour ?? DIGEST_DEFAULT_HOUR) : null;
  await prisma.user.update({ where: { id: userId }, data: { digestHour } });
  await logAuditAction({
    request,
    action: 'STAFF_DIGEST_CHANGED',
    objectType: 'USER',
    objectId: userId,
    payload: { digestHour },
  });
  return NextResponse.json(await view(request));
}
