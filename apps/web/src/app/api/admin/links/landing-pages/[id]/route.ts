/**
 * Changes or removes a landing page. Creatives that pointed at a removed page go to the website;
 * smart links lose it, and their other pages or rules take its visitors.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { landingError, linkSettings } from '@/lib/links';
import { landingPageInput } from '@/lib/marketing-input';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  if (!(await prisma.landingPage.findFirst({ where: { id, brandId: brandNow() }, select: { id: true } })))
    return NextResponse.json({ error: 'Landing page not found' }, { status: 404 });
  const parsed = landingPageInput.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const input = parsed.data;
  if (input.url) {
    const bad = landingError(input.url, (await linkSettings(prisma, brandNow())).allowedHosts);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  }
  if (
    input.productId &&
    !(await prisma.product.findFirst({ where: { id: input.productId, brandId: brandNow() } }))
  )
    return NextResponse.json({ error: 'That product was not found' }, { status: 400 });
  await prisma.landingPage.update({ where: { id }, data: input });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'landing_page.update',
    objectType: 'LANDING_PAGE',
    objectId: id,
    payload: input,
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const page = await prisma.landingPage.findFirst({
    where: { id, brandId: brandNow() },
    select: { name: true },
  });
  if (!page) return NextResponse.json({ error: 'Landing page not found' }, { status: 404 });
  await prisma.landingPage.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'landing_page.delete',
    objectType: 'LANDING_PAGE',
    objectId: id,
    payload: { name: page.name },
  });
  return NextResponse.json({ deleted: true });
}
