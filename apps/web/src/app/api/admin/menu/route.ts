/**
 * The staff menu choices (6.68): the pages the owner hid from the back-office menu. Every staff
 * member reads them (the menu uses them); changing them needs settings.manage. Hidden pages still
 * open by their address and through the menu search, and their permissions are unchanged.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { HIDEABLE_PAGES } from '@/lib/admin-nav';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const known = (hidden: string[]) => hidden.filter((u) => HIDEABLE_PAGES.includes(u));

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { hiddenMenuPages: true },
  });
  return NextResponse.json({ hidden: known(brand.hiddenMenuPages) });
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = z
    .object({ hidden: z.array(z.string()).max(HIDEABLE_PAGES.length) })
    .strict()
    .safeParse(await request.json().catch(() => ({})));
  const wrong = parsed.success ? parsed.data.hidden.filter((u) => !HIDEABLE_PAGES.includes(u)) : [];
  if (!parsed.success || wrong.length)
    return NextResponse.json(
      {
        error: wrong.length
          ? `These pages cannot be hidden: ${wrong.join(', ')}`
          : 'Send { hidden: [page addresses, e.g. "/admin/loyalty"] }',
      },
      { status: 400 },
    );
  const hidden = HIDEABLE_PAGES.filter((u) => parsed.data.hidden.includes(u));
  await prisma.brand.update({ where: { id: brandNow() }, data: { hiddenMenuPages: hidden } });
  await logAuditAction({
    request,
    action: 'STAFF_MENU_CHANGED',
    objectType: 'BRAND',
    objectId: brandNow(),
    payload: { hidden },
  });
  return NextResponse.json({ hidden });
}
