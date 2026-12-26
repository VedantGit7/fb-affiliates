/**
 * Brand-wide commission settings (SPEC COM-8, SET-1, COM-13): the default hold period, and whether
 * plan changes wait for a second person's approval. Turning approval on or off needs
 * settings.manage (not just plans.manage), so the people it checks cannot switch it off.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z
  .object({
    commissionHoldDays: z.coerce.number().int().min(0).max(365).optional(),
    planChangeApproval: z.boolean().optional(),
  })
  .strict()
  .refine((d) => d.commissionHoldDays !== undefined || d.planChangeApproval !== undefined, {
    message: 'Nothing to change',
  });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { commissionHoldDays: true, baseCurrency: true, planChangeApproval: true },
  });
  return NextResponse.json(brand);
}

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.path.length
          ? 'Hold days must be 0–365'
          : parsed.error.issues[0]?.message,
      },
      { status: 400 },
    );
  if (parsed.data.planChangeApproval !== undefined) {
    const notAllowed = requirePermission(request, 'settings.manage');
    if (notAllowed) return notAllowed;
  }
  const brand = await prisma.brand.update({
    where: { id: brandNow() },
    data: parsed.data,
    select: { commissionHoldDays: true, baseCurrency: true, planChangeApproval: true },
  });
  if (parsed.data.commissionHoldDays !== undefined)
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'settings.commission_hold',
      objectType: 'brand',
      objectId: brandNow(),
      payload: { commissionHoldDays: parsed.data.commissionHoldDays },
    });
  if (parsed.data.planChangeApproval !== undefined)
    await logAuditAction({
      request,
      actorId: staff?.userId ?? 'unknown',
      action: 'settings.plan_change_approval',
      objectType: 'brand',
      objectId: brandNow(),
      payload: { planChangeApproval: parsed.data.planChangeApproval },
    });
  return NextResponse.json(brand);
}
