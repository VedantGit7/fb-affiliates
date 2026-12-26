/**
 * This browser's web push subscription (BEY-16): POST saves it, DELETE removes it (by endpoint,
 * or a device ID from the settings list). Never while staff are signed in as a partner.
 */
import { NextResponse } from 'next/server';
import { workInBrand } from '@/lib/current-brand';
import { me, subscribe, subscribeSchema, unsubscribe } from '@/lib/notifications';

export async function POST(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  const parsed = subscribeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Not a push subscription' }, { status: 400 });
  const r = await subscribe(m, parsed.data, request.headers.get('user-agent'));
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, id: r.id }, { status: 201 });
}

export async function DELETE(request: Request) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const m = me(request);
  if (m instanceof NextResponse) return m;
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown; id?: unknown } | null;
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : undefined;
  const id = typeof body?.id === 'string' ? body.id : undefined;
  if (!endpoint && !id) return NextResponse.json({ error: 'Give endpoint or id' }, { status: 400 });
  return NextResponse.json({ removed: await unsubscribe(m, { endpoint, id }) });
}
