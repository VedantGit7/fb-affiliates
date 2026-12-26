import crypto from 'node:crypto';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

const log = logger('generate-code');

function generateReferralCode(name: string): string {
  const cleanName = name.replace(/[^a-zA-Z]/g, '').toUpperCase();
  const random = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
  return `${cleanName.substr(0, 6)}-${random}`;
}

/**
 * POST /api/affiliate/generate-code - Generate or regenerate referral code
 */
export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  try {
    // The partner account of this brand (ROL-4); requireAffiliate has found it
    let affiliate = await prisma.affiliate.findUniqueOrThrow({ where: { id: me.affiliate.id } });
    const user = { name: me.name };

    // If affiliate exists but no referral code, generate one
    if (!affiliate.referralCode || affiliate.referralCode.trim() === '') {
      const referralCode = generateReferralCode(user.name);

      affiliate = await prisma.affiliate.update({
        where: { id: affiliate.id },
        data: { referralCode },
      });

      return NextResponse.json({
        success: true,
        message: 'Referral code generated',
        affiliate,
      });
    }

    // Affiliate already has a referral code
    return NextResponse.json({
      success: true,
      message: 'Referral code already exists',
      affiliate,
    });
  } catch (error) {
    log.error('Generate code API error', error);
    return NextResponse.json({ success: false, error: 'Failed to generate referral code' }, { status: 500 });
  }
}
