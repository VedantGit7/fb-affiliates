/**
 * The partner accepts agreement versions (ONB-2 at their first sign-in when staff added them,
 * ONB-7 when a new version is published): the time, the IP (hashed, with its shortened prefix)
 * and the browser are kept.
 */
import { refreshCompliance } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { acceptAgreements, acceptanceSource, ComplianceError } from '@/lib/compliance';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const Body = z.object({ versionIds: z.array(z.string().max(40)).min(1).max(20) });

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, {
    allowAgreementsDue: true,
    permission: 'portal.compliance.manage',
  });
  if ('response' in me) return me.response;
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Choose the agreement to accept' }, { status: 400 });
  try {
    const done = await acceptAgreements(
      prisma,
      me.affiliate.id,
      parsed.data.versionIds,
      acceptanceSource(request),
    );
    await refreshCompliance(prisma, me.affiliate.id);
    await logAuditAction({
      request,
      actorId: me.affiliate.userId,
      action: 'agreement.accepted',
      objectType: 'AFFILIATE',
      objectId: me.affiliate.id,
      payload: { versions: done.map((v) => ({ id: v.id, version: v.version })) },
    });
    return NextResponse.json({ accepted: done.length });
  } catch (e) {
    if (e instanceof ComplianceError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
