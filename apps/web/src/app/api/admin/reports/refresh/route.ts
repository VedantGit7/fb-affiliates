/**
 * "Refresh now" for the report totals (SPEC REP-7). The connector worker refreshes them every few
 * minutes; this lets staff bring them up to date at once. A refresh in the last 15 seconds is
 * not repeated.
 */

import { refreshDailyStats, statsFreshness } from '@fb/stats';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('reports');

const COOLDOWN_MS = 15_000;

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const before = await statsFreshness(prisma);
  if (before.lastRunAt && Date.now() - before.lastRunAt.getTime() < COOLDOWN_MS && !before.lastError)
    return NextResponse.json({ refreshed: false, freshness: before });
  try {
    const r = await refreshDailyStats(prisma);
    return NextResponse.json({ refreshed: true, days: r.days, freshness: await statsFreshness(prisma) });
  } catch (e) {
    log.error('refresh failed', e);
    return NextResponse.json(
      { error: 'Could not refresh the totals. Try again shortly.', freshness: await statsFreshness(prisma) },
      { status: 500 },
    );
  }
}
