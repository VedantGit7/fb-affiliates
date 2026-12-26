/** The bell (COMM-3, PRT-16): the signed-in person's notifications, newest first, and the unread count. */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { listNotifications, me } from '@/lib/notifications';

export async function GET(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  const q = new URL(request.url).searchParams;
  return NextResponse.json(
    await listNotifications(m.userId, {
      before: q.get('before'),
      unreadOnly: q.get('unread') === '1',
      limit: Number(q.get('limit')) || undefined,
    }),
  );
}
