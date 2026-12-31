/**
 * Troubleshoot (6.71): GET ?q= finds what the words match (lib/troubleshoot): people with their
 * sign-in check, sign-in tries with an address that has no account, a promo code's state, a
 * sale's crediting. Needs affiliates.view; limited to the caller's data scope.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { troubleshoot } from '@/lib/troubleshoot';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const q = request.nextUrl.searchParams.get('q') ?? '';
  const results = await troubleshoot(q, await visibleAffiliateIds(request));
  return NextResponse.json({ q, results });
}
