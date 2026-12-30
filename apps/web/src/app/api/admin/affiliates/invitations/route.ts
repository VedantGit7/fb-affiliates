/**
 * Sends the invitation again to several partners at once (the Invited tab's "Send invitations
 * again" for the selected rows): one request, up to MAX partners, a few emails at a time. Each
 * partner is checked as on its own page (in the caller's data scope, no password yet, sign-in
 * active); those that cannot get one are listed with the reason, and the rest are sent.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { RESEND_REFUSAL_TEXT, resendCheck, sendPartnerInvitation } from '@/lib/partner-invitation';
import { requirePermission, staffContext } from '@/lib/permissions';

const log = logger('affiliates');

/** Partners per request (the list's largest page); emails sent side by side */
const MAX = 200;
const AT_ONCE = 4;

const bodySchema = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(MAX) });

type Outcome = { id: string; sent: true } | { id: string; sent: false; error: string };

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: `Choose between 1 and ${MAX} partners` }, { status: 400 });
  const ids = [...new Set(parsed.data.ids)];
  const visible = await visibleAffiliateIds(request);
  const actorId = staffContext(request)?.userId ?? null;

  const one = async (id: string): Promise<Outcome> => {
    if (!inScope(visible, id)) return { id, sent: false, error: RESEND_REFUSAL_TEXT.not_found };
    const check = await resendCheck(id);
    if ('refused' in check) return { id, sent: false, error: RESEND_REFUSAL_TEXT[check.refused] };
    try {
      await sendPartnerInvitation(check.user);
    } catch (e) {
      log.error('Partner invite resend failed', e);
      return { id, sent: false, error: 'The invitation email could not be sent. Try again later.' };
    }
    await logAuditAction({
      request,
      actorId,
      action: 'partner.invitation_sent',
      objectType: 'affiliate',
      objectId: id,
      payload: { email: check.user.email, bulk: true },
    });
    return { id, sent: true };
  };

  const results: Outcome[] = [];
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    results.push(...(await Promise.all(ids.slice(i, i + AT_ONCE).map(one))));
  }
  return NextResponse.json({
    sent: results.filter((r) => r.sent).length,
    failed: results.filter((r): r is Extract<Outcome, { sent: false }> => !r.sent),
  });
}
