/**
 * Approve or reject a document (ONB-4). Rejecting needs a reason, which the partner is sent.
 * Approving takes an expiry date, or none; left out, the default for the item applies (W-8
 * forms: end of the third year after signing; others: the item's validity, if any).
 */

import { setVerifiedName } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { ComplianceError, reviewDocument } from '@/lib/compliance';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const Body = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(500).optional(),
  // YYYY-MM-DD (end of that day, UTC), null for no expiry, or left out for the default
  expiresAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-12-31')
    .nullable()
    .optional(),
  // Payee lock (FIN-8): the name on an ID or company document, set as the partner's verified name
  verifiedName: z.string().trim().min(2, 'Write the full name').max(200).optional(),
});

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const owner = await prisma.complianceDocument.findUnique({ where: { id }, select: { affiliateId: true } });
  if (owner && !inScope(await visibleAffiliateIds(request), owner.affiliateId))
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { decision, note, expiresAt, verifiedName } = parsed.data;
  if (decision === 'REJECTED' && (note ?? '').length < 3)
    return NextResponse.json({ error: 'Say why the document is rejected' }, { status: 400 });
  try {
    const r = await reviewDocument(id, decision, {
      by: me.userId,
      note,
      expiresAt:
        expiresAt === undefined ? undefined : expiresAt === null ? null : new Date(`${expiresAt}T23:59:59Z`),
    });
    await logAuditAction({
      request,
      actorId: me.userId,
      action: decision === 'APPROVED' ? 'compliance.document_approved' : 'compliance.document_rejected',
      objectType: 'AFFILIATE',
      objectId: r.affiliateId,
      payload: { documentId: id, ...(note && { note }), expiresAt: r.expiresAt?.toISOString() ?? null },
    });
    let payee: Awaited<ReturnType<typeof setVerifiedName>> | null = null;
    if (decision === 'APPROVED' && verifiedName) {
      payee = await setVerifiedName(prisma, r.affiliateId, verifiedName, { by: me.userId, source: 'staff' });
      await logAuditAction({
        request,
        actorId: me.userId,
        action: 'compliance.verified_name_set',
        objectType: 'AFFILIATE',
        objectId: r.affiliateId,
        payload: {
          verifiedName: payee.verifiedName,
          documentId: id,
          mismatched: payee.accounts.filter((x) => x.payeeMatch === false).length,
        },
      });
    }
    return NextResponse.json({
      status: r.status,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      ...(payee && { verifiedName: payee.verifiedName, accounts: payee.accounts }),
    });
  } catch (e) {
    if (e instanceof ComplianceError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
