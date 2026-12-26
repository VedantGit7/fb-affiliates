/**
 * The newest unread notification. The service worker (public/sw.js) asks for it when a push
 * arrives, since pushes carry no data (BEY-16).
 */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { latestUnread, me } from '@/lib/notifications';

export async function GET(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  return NextResponse.json(
    { notification: await latestUnread(m.userId) },
    { headers: { 'cache-control': 'no-store' } },
  );
}
