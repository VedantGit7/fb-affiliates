/**
 * The sign-in record's settings (6.71), per brand: how many days its lines are kept (7–365) and
 * how many failed tries in 30 minutes tell staff someone cannot get in (0 = never, up to 50).
 * Seeing them needs affiliates.view; changing them, settings.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const select = { signInKeepDays: true, signInAlertFailures: true } as const;
const present = (b: { signInKeepDays: number; signInAlertFailures: number }) => ({
  keepDays: b.signInKeepDays,
  alertFailures: b.signInAlertFailures,
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  return NextResponse.json(
    present(await prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select })),
  );
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = z
    .object({
      keepDays: z.number().int().min(7).max(365).optional(),
      alertFailures: z.number().int().min(0).max(50).optional(),
    })
    .strict()
    .refine((b) => b.keepDays !== undefined || b.alertFailures !== undefined)
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Send { keepDays: 7–365 } and/or { alertFailures: 0–50 }' },
      { status: 400 },
    );
  const brand = await prisma.brand.update({
    where: { id: brandNow() },
    data: {
      ...(parsed.data.keepDays !== undefined && { signInKeepDays: parsed.data.keepDays }),
      ...(parsed.data.alertFailures !== undefined && { signInAlertFailures: parsed.data.alertFailures }),
    },
    select,
  });
  await logAuditAction({
    request,
    action: 'sign_in_record.settings_changed',
    objectType: 'BRAND',
    objectId: brandNow(),
    payload: parsed.data,
  });
  return NextResponse.json(present(brand));
}
