/**
 * The partner's own tracking domain (BEY-9), when the programme allows it. GET: the domain, its
 * state and the DNS records to add. POST {domain}: add it. PUT: check the DNS record now.
 * DELETE: remove it (links on it then go to the brand's website).
 */
import { checkPartnerDomain } from '@fb/ops';
import { domainVerifyName, domainVerifyValue } from '@fb/shared/marketing';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { limitByKey } from '@/lib/limits';
import { linkSettings } from '@/lib/links';
import { addPartnerDomain } from '@/lib/marketing';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

async function view(affiliateId: string, brandId: string) {
  const [brand, settings, d] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { partnerDomainsEnabled: true } }),
    linkSettings(prisma, brandId),
    prisma.partnerDomain.findFirst({ where: { affiliateId } }),
  ]);
  return {
    enabled: brand.partnerDomainsEnabled,
    // Where the partner points their domain (CNAME)
    target: new URL(settings.trackerUrl).hostname,
    domain: d && {
      id: d.id,
      domain: d.domain,
      status: d.status,
      lastCheckAt: d.lastCheckAt,
      lastError: d.lastError,
      verifiedAt: d.verifiedAt,
      record: { type: 'TXT', name: domainVerifyName(d.domain), value: domainVerifyValue(d.verifyToken) },
    },
  };
}

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  return NextResponse.json(await view(me.affiliate.id, me.affiliate.brandId));
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const parsed = z.object({ domain: z.string().max(300) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Enter a domain' }, { status: 400 });
  const r = await addPartnerDomain(prisma, me.affiliate, parsed.data.domain);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(await view(me.affiliate.id, me.affiliate.brandId), { status: 201 });
}

export async function PUT(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const d = await prisma.partnerDomain.findFirst({
    where: { affiliateId: me.affiliate.id },
    select: { id: true },
  });
  if (!d) return NextResponse.json({ error: 'Add a domain first' }, { status: 404 });
  const limited = await limitByKey(
    `aff:${me.affiliate.id}`,
    'domainCheck',
    'Too many checks. Try again later.',
  );
  if (limited) return limited;
  await checkPartnerDomain(prisma, d.id);
  return NextResponse.json(await view(me.affiliate.id, me.affiliate.brandId));
}

export async function DELETE(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const d = await prisma.partnerDomain.findFirst({
    where: { affiliateId: me.affiliate.id },
    select: { id: true, status: true },
  });
  if (!d) return NextResponse.json({ error: 'No domain to remove' }, { status: 404 });
  // A domain the programme turned off stays until staff remove it (else it could simply be re-added)
  if (d.status === 'DISABLED')
    return NextResponse.json(
      { error: 'The programme turned this domain off; ask your manager' },
      { status: 409 },
    );
  await prisma.partnerDomain.delete({ where: { id: d.id } });
  return NextResponse.json(await view(me.affiliate.id, me.affiliate.brandId));
}
