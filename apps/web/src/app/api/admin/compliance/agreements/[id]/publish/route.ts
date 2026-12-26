/**
 * Publishes the agreement's draft (compliance.manage). With re-acceptance, every partner whose
 * profile asks for the agreement must accept the new version at their next sign-in (ONB-7);
 * without it, partners who accepted an earlier version are not asked again (for corrections).
 */
import { refreshBrandCompliance } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const Body = z.object({ requireReacceptance: z.boolean() });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const me = staffContext(request);
  const { id } = await context.params;
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: 'Say whether partners accept it again' }, { status: 400 });
  const a = await prisma.agreement.findFirst({
    where: { id, brandId: brandNow() },
    select: { title: true },
  });
  if (!a) return NextResponse.json({ error: 'Agreement not found' }, { status: 404 });
  const draft = await prisma.agreementVersion.findFirst({
    where: { agreementId: id, publishedAt: null },
    select: { id: true, version: true },
  });
  if (!draft) return NextResponse.json({ error: 'There is no draft to publish' }, { status: 400 });
  await prisma.agreementVersion.update({
    where: { id: draft.id },
    data: {
      publishedAt: new Date(),
      publishedById: me?.userId ?? null,
      requireReacceptance: parsed.data.requireReacceptance,
    },
  });
  const partners = await refreshBrandCompliance(prisma, brandNow());
  await logAuditAction({
    request,
    actorId: me?.userId,
    action: 'agreement.published',
    objectType: 'SETTINGS',
    objectId: id,
    payload: { title: a.title, version: draft.version, requireReacceptance: parsed.data.requireReacceptance },
  });
  return NextResponse.json({ version: draft.version, partners });
}
