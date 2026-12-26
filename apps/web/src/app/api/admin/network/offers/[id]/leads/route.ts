/**
 * An offer's leads (LEAD-1, LEAD-2, LEAD-4): whether it takes leads, its countries and phone rules,
 * fields it needs as well, what counts as a duplicate, caps; and forwarding to the advertiser:
 * address (checked as postback addresses are), method, format, field mapping, headers, the API key
 * or JWT (write-only), the answer, calling hours, retries and the status list. Audited.
 */
import { parseCountryList } from '@fb/shared/countries';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import {
  encryptedSecret,
  leadProductInput,
  leadProductProblem,
  leadProductView,
  leadSettings,
} from '@/lib/leads';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const offer = await prisma.offer.findUnique({ where: { id }, include: { leadProduct: true } });
  if (!offer) return bad('Offer not found', 404);
  const settings = await leadSettings(prisma, brandNow());
  const waiting = await prisma.lead.groupBy({ by: ['state'], where: { offerId: id }, _count: true });
  return NextResponse.json({
    product: leadProductView(id, offer.leadProduct),
    fields: settings.fields,
    statuses: settings.statuses,
    consent: settings.consent[0] ? { version: settings.consent[0].version } : null,
    offerCountries: offer.countries,
    counts: Object.fromEntries(waiting.map((w) => [w.state, w._count])),
    distributions: await prisma.leadDistribution.findMany({
      where: { brandId: offer.brandId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    canManage: can(request, 'leads.manage'),
  });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const offer = await prisma.offer.findUnique({ where: { id }, include: { leadProduct: true } });
  if (!offer) return bad('Offer not found', 404);
  const parsed = leadProductInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const v = parsed.data;
  const settings = await leadSettings(prisma, offer.brandId);
  const problem = leadProductProblem(v, settings.fields, settings.statuses, !!offer.leadProduct?.authSecret);
  if (problem) return NextResponse.json({ error: problem.message, field: problem.path }, { status: 400 });
  if (v.distributionId) {
    const d = await prisma.leadDistribution.findFirst({
      where: { id: v.distributionId, brandId: offer.brandId },
      select: { id: true },
    });
    if (!d)
      return NextResponse.json(
        { error: 'There is no such distribution', field: 'distributionId' },
        { status: 400 },
      );
  }
  if (v.enabled && !settings.consent.length)
    return bad('Write the consent wording in the lead settings first: leads need the visitor’s consent', 409);
  const before = leadProductView(id, offer.leadProduct);
  const { authSecret, ...rest } = v;
  const data = {
    ...rest,
    countries: parseCountryList(v.countries).codes,
    phoneRules: (v.phoneRules as { country: string }[]).map((r) => ({
      ...r,
      country: r.country.toUpperCase(),
    })),
    duplicate: v.duplicate as object,
    mapping: v.mapping as object,
    headers: v.headers as object,
    auth: v.auth as object,
    answer: v.answer as object,
    schedule: v.schedule as object,
    retries: v.retries as object,
    statusMap: v.statusMap as object,
  };
  const saved = await prisma.$transaction(async (tx) => {
    const p = await tx.leadProduct.upsert({
      where: { offerId: id },
      create: { brandId: offer.brandId, offerId: id, ...data },
      update: data,
    });
    if (authSecret !== undefined)
      return tx.leadProduct.update({
        where: { id: p.id },
        data: { authSecret: authSecret === null ? null : encryptedSecret(p.id, 'auth', authSecret) },
      });
    return p;
  });
  const after = leadProductView(id, saved);
  await audit(request, 'network.offer_leads_changed', 'OFFER', id, before, {
    ...after,
    ...(authSecret !== undefined && { keyChanged: authSecret === null ? 'removed' : 'replaced' }),
  });
  return NextResponse.json(after);
}
