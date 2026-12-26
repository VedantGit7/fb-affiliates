/**
 * How sales are attributed to partners, and the time zone reports count days in (SET-1, BEY-2).
 *
 * The tracker re-reads the attribution settings every minute; websites get a new site script within
 * an hour. Traders already attributed keep their partner. A new time zone is used once the report
 * totals have been built again in it: that starts here at once, and the worker finishes it if this
 * program stops before it is done.
 */

import { isTimeZone } from '@fb/shared/time-zone';
import { REFERRAL_CODE_PARAM, referralParamError } from '@fb/shared/tracking';
import { refreshDailyStats } from '@fb/stats';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { linkSettings } from '@/lib/links';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('program-rules');

const input = z
  .object({
    attributionModel: z.enum(['LAST_CLICK', 'FIRST_CLICK']),
    attributionWindowDays: z
      .number()
      .int()
      .min(1, 'The window is at least 1 day')
      .max(365, 'The window is at most 365 days'),
    promoCodeBeatsClick: z.boolean(),
    duplicateClickMinutes: z
      .number()
      .int()
      .min(0, 'Repeat clicks: 0 minutes or more')
      .max(1440, 'Repeat clicks: at most 1440 minutes (a day)'),
    referralParam: z
      .string()
      .trim()
      .toLowerCase()
      .superRefine((v, ctx) => {
        const error = referralParamError(v);
        if (error) ctx.addIssue({ code: 'custom', message: `Link parameter: ${error}` });
      }),
    timeZone: z.string().refine(isTimeZone, 'Choose a time zone from the list'),
  })
  .partial()
  .strict();

const select = {
  attributionModel: true,
  attributionWindowDays: true,
  promoCodeBeatsClick: true,
  duplicateClickMinutes: true,
  referralParam: true,
  oldReferralParams: true,
  timeZone: true,
  statsTimeZone: true,
} as const;

async function view(brandId: string) {
  const [{ statsTimeZone, ...rules }, site] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select }),
    linkSettings(prisma, brandId),
  ]);
  return {
    rules,
    /** The totals are still being built in the new zone */
    rebuilding: statsTimeZone !== rules.timeZone,
    landingUrl: site.landingUrl,
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  return NextResponse.json(await view(currentBrandId(request)));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const next = parsed.data;
  const before = await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select });

  if (next.timeZone && next.timeZone !== before.timeZone) {
    // The database works the days out, so it has to know the zone too
    const known = await prisma.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_timezone_names WHERE name = ${next.timeZone}`;
    if (!known.length)
      return NextResponse.json({ error: 'The database does not know this time zone' }, { status: 400 });
  }
  if (next.referralParam && next.referralParam !== before.referralParam) {
    // A parameter the landing page needs itself cannot carry the partner code
    const { landingUrl } = await linkSettings(prisma, brandId);
    if (new URL(landingUrl).searchParams.has(next.referralParam))
      return NextResponse.json(
        { error: `The landing page uses “${next.referralParam}” itself. Choose another name.` },
        { status: 400 },
      );
  }
  // Links already shared keep working: names used before are still read
  const oldReferralParams =
    next.referralParam && next.referralParam !== before.referralParam
      ? [...new Set([before.referralParam, ...before.oldReferralParams])].filter(
          (p) => p !== next.referralParam && p !== REFERRAL_CODE_PARAM,
        )
      : before.oldReferralParams;
  const changed = Object.entries(next).filter(([k, v]) => before[k as keyof typeof next] !== v);
  if (changed.length) {
    await prisma.brand.update({ where: { id: brandId }, data: { ...next, oldReferralParams } });
    await logAuditAction({
      request,
      actorId: staffContext(request)?.userId ?? 'unknown',
      action: 'program_rules.update',
      objectType: 'brand',
      objectId: brandId,
      payload: {
        before: Object.fromEntries(changed.map(([k]) => [k, before[k as keyof typeof next]])),
        after: Object.fromEntries(changed),
      },
    });
    if (next.timeZone && next.timeZone !== before.timeZone)
      void refreshDailyStats(prisma).catch((e) =>
        log.error('building the totals in the new time zone failed', e),
      );
  }
  return NextResponse.json(await view(brandId));
}
