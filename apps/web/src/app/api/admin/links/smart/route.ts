/**
 * The programme's smart links (TRK-11): one link that sends visitors to landing pages by country,
 * device and language, and splits them between pages by weight. GET lists them with the results
 * per page for a period; POST adds one. Every partner can use them.
 */
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { rangeFrom } from '@/lib/creatives';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { createSmartLink, listSmartLinks, SmartLinkError, smartLinkInput } from '@/lib/smart-links';

// Smart links of the programme (no partner), in the brand being worked in
const programme = () => ({ brandId: brandNow(), affiliateId: null });

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  return NextResponse.json({
    range,
    smartLinks: await listSmartLinks(prisma, programme(), { range, resultsFor: null }),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const parsed = smartLinkInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  try {
    const made = await createSmartLink(prisma, programme(), parsed.data);
    await logAuditAction({
      request,
      actorId: me.userId,
      action: 'smart_link.create',
      objectType: 'SMART_LINK',
      objectId: made.id,
      payload: { name: made.name, rules: parsed.data.rules.length },
    });
    return NextResponse.json({ id: made.id, code: made.code }, { status: 201 });
  } catch (e) {
    if (e instanceof SmartLinkError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
