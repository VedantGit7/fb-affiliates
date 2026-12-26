/** A scheduled report's file, for the staff member it was made for only (SPEC REP-2). Kept 30 days. */
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { CONTENT_TYPES } from '@/lib/report-export';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'reports.export');
  if (denied) return denied;
  const { id } = await params;
  const userId = request.headers.get(USER_ID_HEADER) as string;
  const f = await prisma.reportFile.findFirst({ where: { id, userId, expiresAt: { gt: new Date() } } });
  if (!f) return NextResponse.json({ error: 'File not found' }, { status: 404 });
  // The file was built with the owner's scope when it ran; the download is logged like an export
  await visibleAffiliateIds(request);
  await logAuditAction({
    request,
    action: 'report.export',
    objectType: 'report_file',
    objectId: f.id,
    payload: { name: f.name, rows: f.rows, format: f.format.toLowerCase() },
  });
  const format = f.format.toLowerCase() as keyof typeof CONTENT_TYPES;
  return new Response(Buffer.from(f.bytes), {
    headers: {
      'Content-Type': CONTENT_TYPES[format],
      'Content-Disposition': `attachment; filename="${f.name.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': 'no-store',
    },
  });
}

export const dynamic = 'force-dynamic';
