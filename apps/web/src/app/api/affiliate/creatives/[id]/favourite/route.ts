/** Marks a creative as a favourite of the signed-in portal user (MKT-5), or takes the mark off. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, context: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.creatives.view' });
  if ('response' in me) return me.response;
  const { id: creativeId } = await context.params;
  const creative = await prisma.creative.findFirst({
    where: { id: creativeId, brandId: me.affiliate.brandId, isActive: true },
    select: { id: true },
  });
  if (!creative) return NextResponse.json({ error: 'Creative not found' }, { status: 404 });
  // Each person has their own favourites, also within a partner's team
  const key = { userId: request.headers.get('x-user-id') as string, creativeId };
  await prisma.creativeFavourite.upsert({ where: { userId_creativeId: key }, create: key, update: {} });
  return NextResponse.json({ favourite: true });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.creatives.view' });
  if ('response' in me) return me.response;
  const { id: creativeId } = await context.params;
  await prisma.creativeFavourite.deleteMany({
    where: { userId: request.headers.get('x-user-id') as string, creativeId },
  });
  return NextResponse.json({ favourite: false });
}
