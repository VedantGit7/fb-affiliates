/** Let a partner into an offer, or turn the request down with a reason the partner reads (NET-3). */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { decideApplication } from '@/lib/offer-marketplace';
import { requirePermission, staffContext } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

const input = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reason: z.string().trim().max(500, 'At most 500 characters').optional(),
  })
  .strict();

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.applications');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const reason = parsed.data.reason || null;
  const r = await decideApplication(id, parsed.data.decision, reason, staffContext(request)!.userId);
  if (!r) return bad('Request not found', 404);
  await audit(
    request,
    parsed.data.decision === 'APPROVED' ? 'network.offer_request_approved' : 'network.offer_request_rejected',
    'OFFER_APPLICATION',
    id,
    { status: r.before },
    { status: r.after.status, reason: r.after.reason },
  );
  return NextResponse.json({ ok: true, status: r.after.status });
}
