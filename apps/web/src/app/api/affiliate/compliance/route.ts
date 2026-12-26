/**
 * The partner's Compliance page (PRT-14, ONB-4, BEY-19): what their profile asks for, how far
 * they are, their uploads, and the agreements with their text (to accept, or to read again).
 * Open while an agreement is waiting to be accepted, so the portal can show it.
 */
import { currentAgreementVersions } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { complianceView, documentList, identitySummary, partnerCompliance } from '@/lib/compliance';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { allowAgreementsDue: true });
  if ('response' in me) return me.response;
  const id = me.affiliate.id;
  const c = await partnerCompliance(id);
  const agreementIds = c.items.flatMap((i) => (i.agreement ? [i.agreement.agreementId] : []));
  const [versions, accepted, documents, identity] = await Promise.all([
    currentAgreementVersions(prisma, agreementIds, true),
    prisma.agreementAcceptance.findMany({
      where: { affiliateId: id },
      orderBy: { acceptedAt: 'desc' },
      take: 50,
      select: {
        acceptedAt: true,
        version: { select: { version: true, agreement: { select: { title: true } } } },
      },
    }),
    documentList(id),
    identitySummary(id, false),
  ]);
  return NextResponse.json({
    ...complianceView(c),
    agreements: versions.map((v) => ({
      versionId: v.id,
      agreementId: v.agreementId,
      title: v.title,
      version: v.version,
      body: v.body ?? '',
      changes: v.changes,
      publishedAt: v.publishedAt.toISOString(),
    })),
    accepted: accepted.map((a) => ({
      title: a.version.agreement.title,
      version: a.version.version,
      acceptedAt: a.acceptedAt.toISOString(),
    })),
    documents,
    identity,
  });
}
