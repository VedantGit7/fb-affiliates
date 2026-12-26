/** "Resend" a postback delivery that failed or was skipped (API-3): fresh tries, sent now. */
import { resendDelivery } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const me = await requireAffiliate(request, { permission: 'portal.postbacks.manage' });
  if ('response' in me) return me.response;
  const { id } = await context.params;
  const delivery = await prisma.postbackDelivery.findFirst({
    where: { id, affiliateId: me.affiliate.id },
    select: { id: true },
  });
  if (!delivery) return NextResponse.json({ error: 'Delivery not found' }, { status: 404 });
  const limited = await limitByKey(
    `affiliate:${me.affiliate.id}`,
    'postbackResend',
    'Too many resends: wait a minute and try again',
  );
  if (limited) return limited;
  const result = await resendDelivery(prisma, delivery.id);
  if (!result)
    return NextResponse.json(
      { error: 'Only a failed or skipped delivery of an existing postback can be resent' },
      { status: 409 },
    );
  return NextResponse.json({ result });
}
