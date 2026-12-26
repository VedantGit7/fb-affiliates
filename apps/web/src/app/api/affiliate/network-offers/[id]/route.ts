/** A partner asks to promote an offer (NET-3), answering the offer's questions. */
import { type NextRequest, NextResponse } from 'next/server';
import { applyToOffer } from '@/lib/offer-marketplace';
import { requireAffiliate } from '@/lib/payments';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.links.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { answers?: unknown } | null;
  const r = await applyToOffer(me.affiliate, id, body?.answers ?? {});
  if (!r.ok) return NextResponse.json({ error: r.error, key: r.key }, { status: r.status });
  return NextResponse.json(r, { status: 201 });
}
