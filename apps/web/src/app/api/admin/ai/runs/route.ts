/**
 * Every AI request (SPEC AI-1, AI-2): summaries and questions, newest first, with what was sent
 * (totals and placeholders), what came back, the number check and the cost. Needs ai.view and
 * access to every partner (partners' questions are among them).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { presentRun } from '@/lib/ai-reports';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 25;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'ai.view');
  if (denied) return denied;
  const partial = await requireFullScope(request);
  if (partial) return partial;
  const sp = request.nextUrl.searchParams;
  const page = Math.max(1, Math.min(1000, Number(sp.get('page')) || 1));
  const kind = sp.get('kind');
  const status = sp.get('status');
  const summaryId = sp.get('summary');
  const id = sp.get('run');
  const where = {
    brandId: currentBrandId(request),
    ...(kind === 'summary' || kind === 'question' || kind === 'content' || kind === 'help' ? { kind } : {}),
    ...(status ? { status: status.slice(0, 20) } : {}),
    ...(summaryId ? { summaryId: summaryId.slice(0, 40) } : {}),
    ...(id ? { id: id.slice(0, 40) } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.aiRun.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: { summary: { select: { name: true } } },
    }),
    prisma.aiRun.count({ where }),
  ]);
  const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is string => !!x))];
  const affiliateIds = [...new Set(rows.map((r) => r.affiliateId).filter((x): x is string => !!x))];
  const [users, partners] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    prisma.affiliate.findMany({
      where: { id: { in: affiliateIds } },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
    }),
  ]);
  const names = new Map<string, string>([
    ...users.map((u) => [u.id, u.name] as [string, string]),
    ...partners.map((p) => [p.id, `${p.user.name} (partner ${p.referralCode})`] as [string, string]),
  ]);
  return NextResponse.json({
    runs: rows.map((r) =>
      presentRun(r, (r.affiliateId && names.get(r.affiliateId)) || (r.userId && names.get(r.userId)) || null),
    ),
    total,
    page,
    pageSize: PAGE,
  });
}
