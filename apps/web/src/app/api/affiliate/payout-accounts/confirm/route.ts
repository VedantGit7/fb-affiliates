/**
 * Confirms a payout account from the link emailed when it was added (P2 step 2.7). The partner is
 * signed in; the token proves they also read the account's email. Payments held only because the
 * account was not confirmed go back to approval.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAudit } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';
import { confirmPayoutAccount } from '@/lib/payout-accounts';

const schema = z.object({ token: z.string().min(20).max(200) }).strict();

async function handlePOST(request: NextRequest) {
  const me = await requireAffiliate(request, {
    allowAgreementsDue: true,
    permission: 'portal.payout_methods.manage',
  });
  if ('response' in me) return me.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'This confirmation link is not valid' }, { status: 400 });
  const r = await confirmPayoutAccount(me.affiliate.id, parsed.data.token);
  if (!r)
    return NextResponse.json(
      {
        error: 'This confirmation link is not valid or has expired. Send a new one from your payout methods.',
      },
      { status: 400 },
    );
  return NextResponse.json({
    account: { id: r.account.id, preview: r.account.preview },
    released: r.released,
  });
}

export const POST = withAudit('payout_account.confirm', 'payout_account', handlePOST);
