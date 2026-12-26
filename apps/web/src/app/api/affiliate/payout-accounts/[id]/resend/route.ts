/** Sends a new confirmation link for a payout account not confirmed yet (P2 step 2.7). */
import { sendEmailNow } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { withAudit } from '@/lib/audit';
import { appUrl } from '@/lib/brand';
import { requireAffiliate } from '@/lib/payments';
import { confirmUrl, renewConfirmToken } from '@/lib/payout-accounts';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

/** One email per account every few minutes. */
const RESEND_AFTER_MS = 2 * 60_000;

async function handlePOST(request: NextRequest, { params }: Ctx) {
  const me = await requireAffiliate(request, { permission: 'portal.payout_methods.manage' });
  if ('response' in me) return me.response;
  const { id } = await params;
  const account = await prisma.affiliatePayoutAccount.findFirst({
    where: { id, affiliateId: me.affiliate.id },
  });
  if (!account) return NextResponse.json({ error: 'Payout account not found' }, { status: 404 });
  if (account.verifiedAt)
    return NextResponse.json({ error: 'This payout method is already confirmed' }, { status: 409 });
  if (account.verifySentAt && Date.now() - account.verifySentAt.getTime() < RESEND_AFTER_MS)
    return NextResponse.json(
      { error: 'We just sent one. Check your inbox, or try again in a few minutes.' },
      { status: 429 },
    );
  const token = await renewConfirmToken(id);
  await sendEmailNow(prisma, {
    kind: 'payout_account_added',
    to: me.email,
    userId: me.affiliate.userId,
    affiliateId: me.affiliate.id,
    data: {
      preview: account.preview,
      heldUntil: account.holdUntil && account.holdUntil > new Date() ? account.holdUntil.toISOString() : null,
      confirmUrl: confirmUrl(appUrl(), token),
    },
  });
  return NextResponse.json({ ok: true });
}

export const POST = withAudit('payout_account.resend_confirmation', 'payout_account', handlePOST);
