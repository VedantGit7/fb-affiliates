/**
 * Friends' purchases the refer-a-friend fraud rules held (RAF-2), in the review queue next to the
 * partner sales. Approving lets the waiting time run on; rejecting means no reward. Either way the
 * sale itself and any partner's commission stay as they are.
 */
import { decideFriendReview } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { friendReviewsQuery, listFriendReviews } from '@/lib/friend-lists';
import { friendErrorResponse, friendInputError } from '@/lib/friends';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = friendReviewsQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return friendInputError(parsed.error);
  return NextResponse.json(await listFriendReviews(currentBrandId(request), parsed.data));
}

const schema = z
  .object({
    id: z.string().min(1).max(60),
    decision: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().max(500).nullish(),
  })
  .strict();

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'fraud.review');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return friendInputError(parsed.error);
  const d = parsed.data;
  try {
    const r = await decideFriendReview(prisma, {
      brandId: currentBrandId(request),
      reviewId: d.id,
      approve: d.decision === 'APPROVED',
      note: d.note,
      by: staffContext(request)?.userId ?? null,
    });
    await logAuditAction({
      request,
      action: `friend_review.${d.decision.toLowerCase()}`,
      objectType: 'friend_review',
      objectId: d.id,
      payload: { score: r.review.score, rewards: r.rewards, note: d.note ?? null },
    });
    return NextResponse.json({ ok: true, rewards: r.rewards });
  } catch (e) {
    return friendErrorResponse(e);
  }
}
