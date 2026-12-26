/** Staff download a partner's document (compliance.review). Every download is audit-logged. */
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { documentFileResponse } from '@/lib/compliance';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const { id } = await context.params;
  const doc = await prisma.complianceDocument.findUnique({
    where: { id },
    select: { affiliateId: true, storageKey: true, fileName: true, mimeType: true },
  });
  if (!doc || !inScope(await visibleAffiliateIds(request), doc.affiliateId))
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? null,
    action: 'compliance.document_viewed',
    objectType: 'AFFILIATE',
    objectId: doc.affiliateId,
    payload: { documentId: id },
  });
  return documentFileResponse(doc);
}
