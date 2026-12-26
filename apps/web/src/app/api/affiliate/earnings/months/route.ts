/**
 * The partner's earnings by month (SPEC BEY-3): earned, taken back, adjusted, paid and owed, and
 * what became of each month's commission. `?format=csv|xlsx|pdf` downloads it.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { earningsByMonth, earningsTable } from '@/lib/earnings-months';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';
import { exportResponse, isExportFormat } from '@/lib/report-export';

const log = logger('earnings');

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const e = await earningsByMonth(prisma, { affiliateId: me.affiliate.id, brandId: me.affiliate.brandId });
  // Never expected: the months and the statement are two sums of the same rows
  if (!e.check.equal)
    log.error('earnings by month differ from the statement', undefined, {
      affiliateId: me.affiliate.id,
      ...e.check,
    });
  const format = request.nextUrl.searchParams.get('format');
  if (isExportFormat(format)) {
    const partner = await prisma.affiliate.findUniqueOrThrow({
      where: { id: me.affiliate.id },
      select: { referralCode: true, user: { select: { name: true } } },
    });
    return exportResponse(
      earningsTable(e, { name: partner.user.name, code: partner.referralCode }),
      format,
      `earnings-${partner.referralCode}`,
    );
  }
  return NextResponse.json(e);
}
