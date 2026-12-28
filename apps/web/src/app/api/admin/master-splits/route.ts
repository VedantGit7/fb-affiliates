/**
 * Whether partners set the splits of their own subs, and the highest share they may take (MT-4,
 * see lib/master-splits). Seeing it needs affiliates.view; changing it, settings.manage. A change
 * applies to every master's subs from now (turning it off ends the splits partners set).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { maxShareSchema, reapplyMasters } from '@/lib/master-splits';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const view = async () => {
  const b = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { masterSplits: true, masterSplitMax: true },
  });
  return { enabled: b.masterSplits, max: b.masterSplitMax.toString() };
};

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  return NextResponse.json(await view());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = z
    .object({
      enabled: z.boolean().optional(),
      max: maxShareSchema.optional(),
    })
    .strict()
    .refine((b) => b.enabled !== undefined || b.max !== undefined, 'Send enabled and/or max')
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const brandId = brandNow();
  await prisma.brand.update({
    where: { id: brandId },
    data: {
      ...(parsed.data.enabled !== undefined && { masterSplits: parsed.data.enabled }),
      ...(parsed.data.max !== undefined && { masterSplitMax: parsed.data.max }),
    },
  });
  const by = request.headers.get('x-user-id');
  const changed = await reapplyMasters({ brandId, by });
  await logAuditAction({
    request,
    actorId: by!,
    action: 'PARTNER_MASTER_SPLITS_CHANGED',
    objectType: 'BRAND',
    objectId: brandId,
    payload: { ...parsed.data, changed },
  });
  return NextResponse.json({ ...(await view()), changed });
}
