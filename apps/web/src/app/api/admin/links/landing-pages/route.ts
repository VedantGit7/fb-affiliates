/** Adds a page to the landing-page catalogue partners pick from (MKT-4, TRK-10). */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { landingError, linkSettings } from '@/lib/links';
import { landingPageInput } from '@/lib/marketing-input';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const MAX_LANDING_PAGES = 300;

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const parsed = landingPageInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const input = parsed.data;
  const bad = landingError(input.url, (await linkSettings(prisma, brandNow())).allowedHosts);
  if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  if (
    input.productId &&
    !(await prisma.product.findFirst({ where: { id: input.productId, brandId: brandNow() } }))
  )
    return NextResponse.json({ error: 'That product was not found' }, { status: 400 });
  if ((await prisma.landingPage.count({ where: { brandId: brandNow() } })) >= MAX_LANDING_PAGES)
    return NextResponse.json({ error: `At most ${MAX_LANDING_PAGES} landing pages` }, { status: 400 });
  const page = await prisma.landingPage.create({
    data: {
      brandId: brandNow(),
      name: input.name,
      url: input.url,
      description: input.description ?? null,
      language: input.language ?? null,
      countries: input.countries ?? [],
      productId: input.productId ?? null,
      isActive: input.isActive ?? true,
      sortOrder: input.sortOrder ?? 0,
    },
    select: { id: true },
  });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'landing_page.create',
    objectType: 'LANDING_PAGE',
    objectId: page.id,
    payload: { name: input.name, url: input.url },
  });
  return NextResponse.json(page, { status: 201 });
}
