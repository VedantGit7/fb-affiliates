/**
 * Joins the brand being looked at (ROL-4) with a new partner account: its own code, plan,
 * approval and balance. Staff choose per brand whether partners of other brands may join, and
 * whether they wait for approval.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { workInBrand } from '@/lib/current-brand';
import { notifyApplication } from '@/lib/notify';
import { JoinError, joinBrand, partnerBrands } from '@/lib/partner-brands';
import { USER_ID_HEADER } from '@/lib/permissions';

const log = logger('brands');

export async function POST(request: NextRequest) {
  const brandId = workInBrand(request);
  const userId = request.headers.get(USER_ID_HEADER);
  if (!userId) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  try {
    const a = await joinBrand(userId, brandId);
    await logAuditAction({
      request,
      actorId: userId,
      action: 'partner.joined_brand',
      objectType: 'affiliate',
      objectId: a.id,
      payload: { brandId, status: a.status },
    });
    await notifyApplication(a.id, a.name, a.auto).catch((e) => log.error('application notice failed', e));
    return NextResponse.json({
      joined: { referralCode: a.referralCode, status: a.status },
      ...(await partnerBrands(userId, brandId)),
    });
  } catch (e) {
    if (e instanceof JoinError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
