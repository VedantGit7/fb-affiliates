/** Marks notifications read: some ({ ids }) or every one ({ all: true }). */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { markRead, markReadSchema, me } from '@/lib/notifications';

export async function POST(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  const parsed = markReadSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Give ids or all' }, { status: 400 });
  return NextResponse.json({ marked: await markRead(m.userId, parsed.data) });
}
