/**
 * A partner's Compliance tab (ADM-3, PRT-14): the profile and how it was chosen, each item's
 * status, their documents, the agreements they accepted (when, and the IP prefix) and their
 * application answers. Seeing the documents and acceptance records needs compliance.review;
 * the status alone needs affiliates.view.
 *
 * PUT (compliance.review): the partner type and a profile chosen by staff (null: by country).
 */

import { refreshCompliance, setVerifiedName } from '@fb/engine';
import { isPayoutMethodKey, PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { complianceView, documentList, identitySummary, partnerCompliance } from '@/lib/compliance';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const me = staffContext(request);
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: {
      id: true,
      brandId: true,
      applicationAnswers: true,
      complianceProfileId: true,
      country: true,
      signupIpCountry: true,
      phone: true,
      website: true,
      address: true,
      socialLinks: true,
      trafficSources: true,
      expectedVolume: true,
      companyName: true,
      verifiedName: true,
      verifiedNameAt: true,
      verifiedNameSource: true,
      verifiedNameBy: { select: { name: true } },
    },
  });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const canReview = !!me && can(request, 'compliance.review');
  const c = await partnerCompliance(id);
  const [profiles, documents, accepted, payoutAccounts, identity] = await Promise.all([
    prisma.complianceProfile.findMany({
      where: { brandId: a.brandId },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, isDefault: true, countries: true },
    }),
    canReview ? documentList(id) : Promise.resolve(null),
    canReview
      ? prisma.agreementAcceptance.findMany({
          where: { affiliateId: id },
          orderBy: { acceptedAt: 'desc' },
          take: 50,
          select: {
            id: true,
            acceptedAt: true,
            ipPrefix: true,
            userAgent: true,
            version: { select: { id: true, version: true, agreement: { select: { title: true } } } },
          },
        })
      : Promise.resolve(null),
    // Payee lock (FIN-8): each payout account against the verified name
    canReview
      ? prisma.affiliatePayoutAccount.findMany({
          where: { affiliateId: id },
          orderBy: { createdAt: 'asc' },
          select: { id: true, preview: true, payeeMatch: true, method: { select: { methodKey: true } } },
        })
      : Promise.resolve(null),
    canReview ? identitySummary(id, true) : Promise.resolve(null),
  ]);
  return NextResponse.json({
    ...complianceView(c),
    companyName: a.companyName,
    profileSetByStaff: a.complianceProfileId,
    profiles,
    answers: Array.isArray(a.applicationAnswers) ? a.applicationAnswers : [],
    // The sign-up form's built-in fields (ONB-1) and where they applied from (ONB-6)
    signup: {
      phone: a.phone,
      website: a.website,
      address: a.address,
      socialLinks: a.socialLinks,
      trafficSources: a.trafficSources,
      expectedVolume: a.expectedVolume,
      ipCountry: a.signupIpCountry,
      ipCountryDiffers: !!a.signupIpCountry && !!a.country && a.signupIpCountry !== a.country,
    },
    identity,
    documents,
    accepted: accepted?.map((x) => ({
      id: x.id,
      title: x.version.agreement.title,
      version: x.version.version,
      versionId: x.version.id,
      acceptedAt: x.acceptedAt.toISOString(),
      ipPrefix: x.ipPrefix,
      userAgent: x.userAgent,
    })),
    canReview,
    payee: canReview
      ? {
          verifiedName: a.verifiedName,
          at: a.verifiedNameAt?.toISOString() ?? null,
          by: a.verifiedNameBy?.name ?? null,
          source: a.verifiedNameSource,
          accounts: (payoutAccounts ?? []).map((x) => ({
            id: x.id,
            preview: x.preview,
            method: isPayoutMethodKey(x.method.methodKey)
              ? PAYOUT_METHODS[x.method.methodKey].label
              : x.method.methodKey,
            payeeMatch: x.payeeMatch,
          })),
        }
      : null,
  });
}

const Body = z
  .object({
    partnerType: z.enum(['INDIVIDUAL', 'COMPANY']).optional(),
    profileId: z.string().max(40).nullable().optional(),
    // Payee lock (FIN-8): the name on the verified ID or registration; null clears it
    verifiedName: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const me = staffContext(request);
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { brandId: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const { partnerType, profileId, verifiedName } = parsed.data;
  if (verifiedName !== undefined) {
    if (verifiedName !== null && verifiedName.length < 2)
      return NextResponse.json({ error: 'Write the full name' }, { status: 400 });
    const r = await setVerifiedName(prisma, id, verifiedName, { by: me?.userId ?? null, source: 'staff' });
    await logAuditAction({
      request,
      actorId: me?.userId,
      action: r.verifiedName ? 'compliance.verified_name_set' : 'compliance.verified_name_cleared',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: {
        verifiedName: r.verifiedName,
        mismatched: r.accounts.filter((x) => x.payeeMatch === false).length,
      },
    });
    if (partnerType === undefined && profileId === undefined)
      return NextResponse.json({ verifiedName: r.verifiedName, accounts: r.accounts });
  }
  if (profileId) {
    const p = await prisma.complianceProfile.findFirst({ where: { id: profileId, brandId: a.brandId } });
    if (!p) return NextResponse.json({ error: 'Profile not found' }, { status: 400 });
  }
  await prisma.affiliate.update({
    where: { id },
    data: {
      ...(partnerType && { partnerType }),
      ...(profileId !== undefined && { complianceProfileId: profileId }),
    },
  });
  const c = await refreshCompliance(prisma, id);
  await logAuditAction({
    request,
    actorId: me?.userId,
    action: 'compliance.partner_changed',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: parsed.data,
  });
  return NextResponse.json({ state: c.state, profile: c.profile?.name ?? null });
}
