/** A partner's links for the admin partner page (SPEC ADM-3 Links): default and direct link, short links, results per campaign and sub-ID. */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { directLink, linkResults, linkSettings, SUB_ID_KEYS, trackingLink } from '@/lib/links';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { referralCode: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const sub = request.nextUrl.searchParams.get('sub');
  const settings = await linkSettings(prisma);
  const results = await linkResults(prisma, id, {
    subId: (SUB_ID_KEYS as readonly string[]).includes(sub ?? '')
      ? (sub as (typeof SUB_ID_KEYS)[number])
      : 's1',
  });
  return NextResponse.json({
    defaultLink: trackingLink(settings.trackerUrl, a.referralCode),
    directLink: directLink(settings, a.referralCode),
    trackerUrl: settings.trackerUrl,
    landingUrl: settings.landingUrl,
    ...results,
  });
}
