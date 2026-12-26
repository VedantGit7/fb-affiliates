/** The refer-a-friend report (RAF-3), as JSON or CSV. Never part of the partner reports. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { friendReport, friendReportCsv, friendReportQuery } from '@/lib/friend-lists';
import { friendInputError } from '@/lib/friends';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'friends.view');
  if (denied) return denied;
  const outside = await requireFullScope(request);
  if (outside) return outside;
  const parsed = friendReportQuery.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return friendInputError(parsed.error);
  const brandId = currentBrandId(request);
  const report = await friendReport(brandId, parsed.data);
  if (parsed.data.format !== 'csv') return NextResponse.json(report);
  await logAuditAction({
    request,
    action: 'friends.export',
    objectType: 'friend_program',
    objectId: brandId,
    payload: { from: report.from, to: report.to },
  });
  return new NextResponse(friendReportCsv(report), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="refer-a-friend-${report.from}-${report.to}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
