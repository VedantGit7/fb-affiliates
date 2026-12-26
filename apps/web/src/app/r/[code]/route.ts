import { type NextRequest, NextResponse } from 'next/server';

/**
 * Old-style tracking links on the portal domain (/r/<code>). Clicks are recorded by the tracker
 * service (apps/tracker), so this forwards the visitor there with the same query string.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const tracker = process.env.TRACKER_URL || process.env.NEXT_PUBLIC_TRACKER_URL || 'http://localhost:3200';
  const target = new URL(`/r/${encodeURIComponent(code)}`, tracker);
  target.search = request.nextUrl.search;
  return NextResponse.redirect(target, 302);
}
