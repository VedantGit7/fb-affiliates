/**
 * One click from a public marketplace page (MKP-1), for a signed-in partner of this brand: ask to
 * promote the listed offer, or join the listed brand. No second sign-up: the partner's account,
 * country and details are used. Offers with questions are answered in the portal.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { withBrand } from '@/lib/brand-context';
import { notifyApplication } from '@/lib/notify';
import { applyToOffer } from '@/lib/offer-marketplace';
import { JoinError, joinBrand } from '@/lib/partner-brands';
import { requireAffiliate } from '@/lib/payments';
import { publicListing } from '@/lib/public-marketplace';

const log = logger('marketplace');

export async function POST(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const page = await publicListing(me.affiliate.brandId, (await params).slug, 'en');
  if (!page) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (page.offer) {
    if (page.offer.hasQuestions)
      return NextResponse.json(
        {
          error: 'This offer asks a few questions first.',
          portal: '/affiliate/offers',
        },
        { status: 409 },
      );
    const r = await applyToOffer(me.affiliate, page.offer.id, {});
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
    return NextResponse.json({ applied: r.status, joined: r.joined }, { status: 201 });
  }
  if (!page.targetBrand) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // Joining is by the person, not a team member
  if (me.memberId)
    return NextResponse.json({ error: 'Only the account owner can join a brand' }, { status: 403 });
  const target = page.targetBrand.id;
  try {
    // The new account is in the other brand: the work is done there, as on its own portal
    const a = await withBrand(target, () => joinBrand(me.affiliate.userId, target));
    await withBrand(target, () =>
      logAuditAction({
        request,
        actorId: me.affiliate.userId,
        action: 'partner.joined_brand',
        objectType: 'affiliate',
        objectId: a.id,
        payload: { brandId: target, status: a.status, from: 'marketplace' },
      }),
    );
    await withBrand(target, () => notifyApplication(a.id, a.name, a.auto)).catch((e) =>
      log.error('application notice failed', e),
    );
    return NextResponse.json({ joined: a.status }, { status: 201 });
  } catch (e) {
    if (e instanceof JoinError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
