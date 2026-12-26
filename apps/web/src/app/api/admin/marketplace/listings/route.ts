/** A new listing in the public partner marketplace (MKP-1): an offer or a brand. Audited. */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { createListing, listingInput, MarketplaceError } from '@/lib/public-marketplace';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  const parsed = listingInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  try {
    const l = await createListing(brandNow(), parsed.data);
    await audit(request, 'marketplace.listing_created', 'marketplace_listing', l.id, null, parsed.data);
    return NextResponse.json({ id: l.id }, { status: 201 });
  } catch (e) {
    if (e instanceof MarketplaceError) return bad(e.message, e.status);
    throw e;
  }
}
