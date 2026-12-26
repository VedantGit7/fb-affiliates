/** A staff member finished or skipped a guided tour (APP-1). */
import { type NextRequest, NextResponse } from 'next/server';
import { recordTour } from '@/lib/apps';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest, ctx: { params: Promise<{ key: string }> }) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const userId = staffContext(request)?.userId ?? '';
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { version?: number; status?: string };
  const ok = await recordTour(
    prisma,
    currentBrandId(request),
    userId,
    (await ctx.params).key,
    Number(b.version) || 1,
    b.status === 'skipped' ? 'skipped' : 'done',
  );
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
}
