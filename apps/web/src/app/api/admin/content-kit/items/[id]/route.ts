/**
 * One piece a partner made (SPEC BEY-18): what it says, the AI request that wrote it, and staff's
 * actions. Approve lets it leave when approval is on; reject sends it back with a note; withdraw
 * stops it for good: no copy, download or embed, and a banner on a partner's site disappears.
 * Every action is audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { itemProblems, kitSettings, partnerLink, presentItem } from '@/lib/content-kit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function find(request: NextRequest, id: string) {
  return prisma.contentItem.findFirst({
    where: { id, brandId: currentBrandId(request), ...affiliateFilter(await visibleAffiliateIds(request)) },
    include: { affiliate: { select: { id: true, user: { select: { name: true } } } } },
  });
}

export async function GET(request: NextRequest, ctx: Ctx) {
  const denied = requirePermission(request, 'content.view');
  if (denied) return denied;
  const row = await find(request, (await ctx.params).id);
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { affiliate, ...item } = row;
  const kit = await kitSettings(prisma, item.brandId);
  const [run, maker, reviewer] = await Promise.all([
    item.aiRunId
      ? prisma.aiRun.findUnique({
          where: { id: item.aiRunId },
          select: { aiText: true, status: true, model: true, costMillicents: true, createdAt: true },
        })
      : null,
    item.userId ? prisma.user.findUnique({ where: { id: item.userId }, select: { name: true } }) : null,
    item.reviewedById
      ? prisma.user.findUnique({ where: { id: item.reviewedById }, select: { name: true } })
      : null,
  ]);
  return NextResponse.json({
    item: presentItem(item, kit, await partnerLink(prisma, item.brandId, item.affiliateId), {
      partnerName: affiliate.user.name,
      maker: maker?.name ?? null,
      reviewer: reviewer?.name ?? null,
    }),
    partnerId: affiliate.id,
    run: run && { ...run, costCents: run.costMillicents / 1000 },
  });
}

const action = z.object({
  action: z.enum(['approve', 'reject', 'withdraw']),
  note: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((s) => s || null),
});

export async function POST(request: NextRequest, ctx: Ctx) {
  const denied = requirePermission(request, 'content.approve');
  if (denied) return denied;
  const parsed = action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Choose an action' }, { status: 400 });
  const { action: what, note } = parsed.data;
  const row = await find(request, (await ctx.params).id);
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (row.status === 'WITHDRAWN')
    return NextResponse.json({ error: 'It is withdrawn already' }, { status: 409 });
  if ((what === 'reject' || what === 'withdraw') && !note)
    return NextResponse.json({ error: 'Say why, for the partner', field: 'note' }, { status: 400 });
  if (what === 'approve') {
    const kit = await kitSettings(prisma, row.brandId);
    const problems = itemProblems(row, kit, await partnerLink(prisma, row.brandId, row.affiliateId));
    if (problems.length)
      return NextResponse.json({ error: `It cannot be approved: ${problems[0]}` }, { status: 409 });
  }
  const status = what === 'approve' ? 'APPROVED' : what === 'reject' ? 'REJECTED' : 'WITHDRAWN';
  const userId = staffContext(request)?.userId ?? null;
  await prisma.contentItem.update({
    where: { id: row.id },
    data: { status, reviewNote: note, reviewedById: userId, reviewedAt: new Date() },
  });
  await logAuditAction({
    request,
    action: `content.${what}`,
    objectType: 'content_item',
    objectId: row.id,
    payload: { affiliateId: row.affiliateId, before: row.status, after: status, note },
  });
  return NextResponse.json({ ok: true, status });
}
