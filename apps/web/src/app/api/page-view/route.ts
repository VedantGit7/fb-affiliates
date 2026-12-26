/**
 * Pages report themselves here when website analytics is on (API-5). Always answers 204: the page
 * has no use for the outcome, and a visitor learns nothing from it.
 */

import { hitRateLimit } from '@fb/db';
import { ipRateKey } from '@fb/shared/ip';
import { logger } from '@fb/telemetry/log';
import { after, type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { requestIp } from '@/lib/client-ip';
import { workInBrand } from '@/lib/current-brand';
import { analyticsOn, notCounted, pageView, sendPageView } from '@/lib/page-analytics';
import { prisma } from '@/lib/prisma';

const log = logger('analytics');

const input = z.object({
  path: z.string().max(300),
  query: z.string().max(2000).optional(),
  referrer: z.string().max(2000).optional(),
  title: z.string().max(300).optional(),
});
const done = () => new NextResponse(null, { status: 204 });
const PER_MINUTE = { max: 60, windowSeconds: 60 };

export async function POST(request: NextRequest) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  if (notCounted(request.headers) || !(await analyticsOn())) return done();
  const parsed = input.safeParse(await request.json().catch(() => null));
  const view = parsed.success ? pageView(request.headers, parsed.data) : null;
  if (!view) return done();
  const limit = await hitRateLimit(prisma, 'page_view', ipRateKey(requestIp(request.headers)), PER_MINUTE);
  if (!limit.allowed) return done();
  // Staff looking at a partner's portal are not visitors
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  if ((session?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy) return done();
  after(async () => {
    const r = await sendPageView(view).catch((e) => ({ ok: false, error: String(e) }));
    if (r && !r.ok) log.warn(`page view not sent: ${r.error}`);
  });
  return done();
}
