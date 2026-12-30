/**
 * System health (BEY-22, BEY-4). GET: the state of every part, what went wrong lately, the last
 * checks of the money and what the accounts of the books add up to. POST: run the check now; it
 * goes on after the answer, and the page follows it.
 */
import {
  claimIntegrityRun,
  endStoppedIntegrityChecks,
  INTEGRITY_CHECKS,
  type IntegrityKey,
  type IntegrityResult,
  ledgerAccounts,
  runIntegrityCheck,
  systemHealth,
} from '@fb/ops';
import { after, type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'system.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const brandId = currentBrandId(request);
  const mine = { OR: [{ brandId }, { brandId: null }] };
  await endStoppedIntegrityChecks(prisma, brandId);
  const [health, open, closed, checks, accounts, entries, brand] = await Promise.all([
    systemHealth(prisma),
    prisma.systemIncident.findMany({ where: { ...mine, resolvedAt: null }, orderBy: { openedAt: 'desc' } }),
    prisma.systemIncident.findMany({
      where: { ...mine, resolvedAt: { not: null } },
      orderBy: { openedAt: 'desc' },
      take: 20,
    }),
    prisma.integrityCheck.findMany({
      where: { brandId },
      orderBy: { startedAt: 'desc' },
      take: 10,
    }),
    ledgerAccounts(prisma, brandId),
    prisma.ledgerEntry.count({ where: { brandId } }),
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { baseCurrency: true } }),
  ]);
  const starters = checks.map((c) => c.triggeredBy).filter((id) => id !== 'schedule');
  const names = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: [...new Set(starters)] } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  return NextResponse.json({
    status: health.status,
    at: health.at,
    // The commit the running image was built from (CI sets it); null for a local build
    version: process.env.APP_VERSION || null,
    items: health.items.filter((i) => !i.brandId || i.brandId === brandId),
    incidents: [...open, ...closed].map((i) => ({
      id: i.id,
      label: i.label,
      level: i.level,
      summary: i.summary,
      openedAt: i.openedAt,
      resolvedAt: i.resolvedAt,
    })),
    checks: checks.map((c) => ({
      id: c.id,
      status: c.status,
      by: c.triggeredBy === 'schedule' ? null : (names.get(c.triggeredBy) ?? 'Staff'),
      differences: c.differences,
      error: c.error,
      startedAt: c.startedAt,
      finishedAt: c.finishedAt,
      results: (c.results as unknown as IntegrityResult[]).map((r) => ({
        ...r,
        label: INTEGRITY_CHECKS[r.key as IntegrityKey] ?? r.key,
      })),
    })),
    books: { accounts, entries, baseCurrency: brand.baseCurrency },
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'system.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const brandId = currentBrandId(request);
  const staff = staffContext(request);
  const by = staff?.userId ?? 'staff';
  const id = await claimIntegrityRun(prisma, brandId, { by, now: new Date() });
  if (!id) return NextResponse.json({ error: 'A check is already running' }, { status: 409 });
  await logAuditAction({
    request,
    actorId: by,
    action: 'system.check',
    objectType: 'integrity_check',
    objectId: id,
  });
  after(() => runIntegrityCheck(prisma, brandId, { id }));
  return NextResponse.json({ id }, { status: 202 });
}
