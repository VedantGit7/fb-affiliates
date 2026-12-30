/**
 * The staff menu choices (6.68, 6.69): the pages the owner hid from everyone's back-office menu,
 * and the pages each staff member hid from their own. Every staff member reads both (the menu uses
 * them) and changes their own; changing everyone's needs settings.manage. Hidden pages still open
 * by their address and through the menu search, and their permissions are unchanged.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { HIDEABLE_PAGES } from '@/lib/admin-nav';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const known = (hidden: string[]) => hidden.filter((u) => HIDEABLE_PAGES.includes(u));
const inMenuOrder = (hidden: string[]) => HIDEABLE_PAGES.filter((u) => hidden.includes(u));

async function choices(userId: string) {
  const [brand, user] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { hiddenMenuPages: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { hiddenMenuPages: true } }),
  ]);
  const programme = known(brand.hiddenMenuPages);
  const mine = known(user?.hiddenMenuPages ?? []);
  return { programme, mine, hidden: inMenuOrder([...programme, ...mine]) };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const userId = request.headers.get(USER_ID_HEADER) ?? '';
  return NextResponse.json({ ...(await choices(userId)), canManage: can(request, 'settings.manage') });
}

const list = z.array(z.string()).max(HIDEABLE_PAGES.length);

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const parsed = z
    .union([z.object({ hidden: list }).strict(), z.object({ mine: list }).strict()])
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      {
        error:
          'Send { hidden: [...] } for everyone\'s menu or { mine: [...] } for your own, with page addresses such as "/admin/loyalty"',
      },
      { status: 400 },
    );
  const forEveryone = 'hidden' in parsed.data;
  const asked = 'hidden' in parsed.data ? parsed.data.hidden : parsed.data.mine;
  const wrong = asked.filter((u) => !HIDEABLE_PAGES.includes(u));
  if (wrong.length)
    return NextResponse.json({ error: `These pages cannot be hidden: ${wrong.join(', ')}` }, { status: 400 });
  const pages = inMenuOrder(asked);
  const userId = request.headers.get(USER_ID_HEADER) ?? '';

  if (forEveryone) {
    const notAllowed = requirePermission(request, 'settings.manage');
    if (notAllowed) return notAllowed;
    await prisma.brand.update({ where: { id: brandNow() }, data: { hiddenMenuPages: pages } });
    await logAuditAction({
      request,
      action: 'STAFF_MENU_CHANGED',
      objectType: 'BRAND',
      objectId: brandNow(),
      payload: { hidden: pages },
    });
  } else {
    await prisma.user.update({ where: { id: userId }, data: { hiddenMenuPages: pages } });
  }
  return NextResponse.json({ ...(await choices(userId)), canManage: can(request, 'settings.manage') });
}
