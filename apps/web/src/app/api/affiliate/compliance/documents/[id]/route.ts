/** The partner downloads one of their own uploads. */
import { type NextRequest, NextResponse } from 'next/server';
import { documentFileResponse } from '@/lib/compliance';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, {
    allowAgreementsDue: true,
    permission: 'portal.compliance.manage',
  });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const doc = await prisma.complianceDocument.findFirst({
    where: { id, affiliateId: me.affiliate.id },
    select: { affiliateId: true, storageKey: true, fileName: true, mimeType: true },
  });
  if (!doc) return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  return documentFileResponse(doc);
}
