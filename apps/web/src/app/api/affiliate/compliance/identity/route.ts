/**
 * Starts (or carries on with) the partner's identity check (ONB-5): returns a link to the
 * provider's own page, where they show their ID. Only the account owner verifies their identity.
 */

import { IdentityCheckError, startIdentityCheck } from '@fb/engine';
import { IdentityError } from '@fb/identity';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { appUrl } from '@/lib/brand';
import { limitByKey } from '@/lib/limits';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const log = logger('identity');

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.compliance.manage' });
  if ('response' in me) return me.response;
  if (me.memberId)
    return NextResponse.json({ error: 'Only the account owner can verify their identity.' }, { status: 403 });
  const limited = await limitByKey(me.affiliate.id, 'identityStart');
  if (limited) return limited;
  try {
    const { url, check } = await startIdentityCheck(prisma, me.affiliate.id, {
      returnUrl: `${appUrl()}/affiliate/compliance?identity=back`,
    });
    await logAuditAction({
      request,
      actorId: me.affiliate.userId,
      action: 'identity.check_started',
      objectType: 'AFFILIATE',
      objectId: me.affiliate.id,
      payload: { provider: check.provider, level: check.levelName },
    });
    return NextResponse.json({ url });
  } catch (e) {
    if (e instanceof IdentityCheckError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof IdentityError) {
      log.error('start failed', e.message);
      return NextResponse.json(
        { error: 'We could not reach the identity check service. Please try again in a few minutes.' },
        { status: 424 },
      );
    }
    throw e;
  }
}
