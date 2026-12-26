/**
 * CSV imports (SPEC EVT-7, BEY-14, TRK-13): GET lists past imports and scheduled trader moves;
 * POST checks a file (dryRun) or imports it. See @/lib/imports.
 */

import type { ImportKind } from '@fb/db';
import { isTraderPlatform, listTraderPlatforms } from '@fb/platforms';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { auth, PARTNER_INVITE_REDIRECT } from '@/lib/auth';
import { IMPORT_KINDS, MAX_FILE_CHARS, MAX_ROWS, runImport } from '@/lib/imports';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const log = logger('data');

const KINDS = Object.keys(IMPORT_KINDS) as [ImportKind, ...ImportKind[]];
const schema = z.object({
  kind: z.enum(KINDS),
  fileName: z.string().trim().min(1).max(200),
  csv: z.string().min(1).max(MAX_FILE_CHARS, `The file is too big (at most ${MAX_ROWS} rows)`),
  dryRun: z.boolean(),
  options: z
    .object({
      commissions: z.boolean().optional(),
      traderPlatform: z.string().refine(isTraderPlatform, 'Unknown trading platform').optional(),
      invite: z.boolean().optional(),
      reason: z.string().trim().max(500).optional(),
    })
    .default({}),
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const [jobs, scheduled] = await Promise.all([
    prisma.importJob.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        kind: true,
        status: true,
        fileName: true,
        rows: true,
        counts: true,
        errors: true,
        createdAt: true,
        undoneAt: true,
        undoResult: true,
        createdBy: { select: { name: true, email: true } },
      },
    }),
    prisma.scheduledReassignment.findMany({
      where: { appliedAt: null, cancelledAt: null },
      orderBy: { effectiveAt: 'asc' },
      take: 200,
      select: {
        id: true,
        effectiveAt: true,
        reason: true,
        error: true,
        createdAt: true,
        trader: {
          select: {
            id: true,
            platform: true,
            externalId: true,
            affiliate: { select: { referralCode: true } },
          },
        },
        toAffiliate: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
      },
    }),
  ]);
  return NextResponse.json({
    kinds: IMPORT_KINDS,
    maxRows: MAX_ROWS,
    // Whose IDs the trader IDs in a file can be; the first is the default
    traderPlatforms: listTraderPlatforms().map((p) => ({
      key: p.key,
      name: p.kind === 'own_system' ? 'Your own system' : p.name,
    })),
    jobs: jobs.map(({ createdBy, ...j }) => ({ ...j, by: createdBy?.name || createdBy?.email || null })),
    scheduled,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const body = parsed.data;
  const report = await runImport({ ...body, staffId: staff?.userId ?? null });
  if (body.dryRun) return NextResponse.json({ report });

  // Invitations go out after the import (a failed email does not undo a partner)
  let invited = 0;
  for (const email of report.invite ?? []) {
    try {
      await auth.api.requestPasswordReset({ body: { email, redirectTo: PARTNER_INVITE_REDIRECT } });
      invited++;
    } catch (e) {
      log.error('Imported partner invite failed', e);
    }
  }
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'data.import',
    objectType: 'import',
    objectId: report.jobId ?? 'none',
    payload: {
      kind: body.kind,
      fileName: body.fileName,
      options: body.options,
      counts: report.counts,
      invited,
    },
  });
  return NextResponse.json({ report: { ...report, invite: undefined, invited } }, { status: 201 });
}
