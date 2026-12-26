/**
 * Staff upload a document for a partner (compliance.review), for example one sent by email.
 * With approve=1 it is approved at once, with an optional expiry date (YYYY-MM-DD).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { ComplianceError, uploadDocument } from '@/lib/compliance';
import { limitByKey } from '@/lib/limits';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  if (!(await prisma.affiliate.findUnique({ where: { id }, select: { id: true } })))
    return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const limited = await limitByKey(
    `staff:${me.userId}`,
    'documentUpload',
    'Too many uploads. Try again in an hour.',
  );
  if (limited) return limited;
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  const requirementId = form?.get('requirementId');
  const note = form?.get('note');
  const approve = form?.get('approve') === '1';
  const expires = form?.get('expiresAt');
  if (!(file instanceof File) || typeof requirementId !== 'string')
    return NextResponse.json({ error: 'Choose a file to upload' }, { status: 400 });
  let expiresAt: Date | null | undefined;
  if (typeof expires === 'string' && expires) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires))
      return NextResponse.json({ error: 'Use a date like 2027-12-31' }, { status: 400 });
    expiresAt = new Date(`${expires}T23:59:59Z`);
    if (expiresAt <= new Date())
      return NextResponse.json({ error: 'The expiry date must be in the future' }, { status: 400 });
  }
  try {
    const doc = await uploadDocument({
      affiliateId: id,
      requirementId,
      file,
      note: typeof note === 'string' ? note : null,
      uploadedById: me.userId,
      ...(approve && { approve: { by: me.userId, expiresAt } }),
    });
    await logAuditAction({
      request,
      actorId: me.userId,
      action: approve ? 'compliance.document_uploaded_approved' : 'compliance.document_uploaded',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: { documentId: doc.id, item: doc.label },
    });
    return NextResponse.json({ id: doc.id, status: doc.status }, { status: 201 });
  } catch (e) {
    if (e instanceof ComplianceError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
