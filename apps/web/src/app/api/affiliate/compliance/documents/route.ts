/**
 * The partner uploads a document for one of their compliance items (ONB-4, BEY-19): multipart
 * form with `file`, `requirementId` and an optional `note`. PDF, JPEG, PNG or WebP, 10 MB at most.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { ComplianceError, uploadDocument } from '@/lib/compliance';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.compliance.manage' });
  if ('response' in me) return me.response;
  const limited = await limitByKey(
    me.affiliate.id,
    'documentUpload',
    'Too many uploads. Try again in an hour.',
  );
  if (limited) return limited;
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  const requirementId = form?.get('requirementId');
  const note = form?.get('note');
  if (!(file instanceof File) || typeof requirementId !== 'string')
    return NextResponse.json({ error: 'Choose a file to upload' }, { status: 400 });
  try {
    const doc = await uploadDocument({
      affiliateId: me.affiliate.id,
      requirementId,
      file,
      note: typeof note === 'string' ? note : null,
      uploadedById: null,
    });
    await logAuditAction({
      request,
      actorId: me.affiliate.userId,
      action: 'compliance.document_uploaded',
      objectType: 'AFFILIATE',
      objectId: me.affiliate.id,
      payload: { documentId: doc.id, item: doc.label },
    });
    return NextResponse.json({ id: doc.id, status: doc.status }, { status: 201 });
  } catch (e) {
    if (e instanceof ComplianceError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
