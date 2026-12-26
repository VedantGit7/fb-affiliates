/**
 * The way out of partner news from the email itself (COMM-2, RFC 8058), without signing in. Mail
 * programs POST here from their Unsubscribe button; our page posts { on }. Opening the address in
 * a browser only shows the page: link scanners open links too.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { setProgramNews } from '@/lib/broadcasts';
import { limitByIp } from '@/lib/limits';
import { appOrigin } from '@/lib/security-headers';

const tokenOf = (request: NextRequest) => request.nextUrl.searchParams.get('t') ?? '';

export function GET(request: NextRequest) {
  return NextResponse.redirect(`${appOrigin()}/unsubscribe?t=${encodeURIComponent(tokenOf(request))}`);
}

export async function POST(request: NextRequest) {
  const limited = await limitByIp(request, 'unsubscribe');
  if (limited) return limited;
  const json = (request.headers.get('content-type') ?? '').startsWith('application/json');
  const body = json ? ((await request.json().catch(() => null)) as { on?: unknown } | null) : null;
  const on = body?.on === true;
  if (!(await setProgramNews(tokenOf(request), on)))
    return NextResponse.json({ error: 'This link is not valid any more' }, { status: 404 });
  return NextResponse.json({ ok: true, on });
}
