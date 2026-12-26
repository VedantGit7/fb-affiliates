/**
 * The CRM sync (APP-1). GET: the last runs and how many partners are in the CRM. POST { action }:
 * "test" tries the token, "sync" sends partners whose fields changed, "resync" sends everyone.
 * Sending works on the whole programme, so it needs access to every partner.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { apps, syncCrm, testCrm } from '@/lib/apps';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function view(brandId: string) {
  const [runs, contacts, failing] = await Promise.all([
    prisma.crmSyncRun.findMany({ where: { brandId }, orderBy: { startedAt: 'desc' }, take: 10 }),
    prisma.crmContact.count({ where: { brandId, syncedAt: { not: null } } }),
    prisma.crmContact.count({ where: { brandId, error: { not: null } } }),
  ]);
  return { runs, contacts, failing };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'apps.view');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  return NextResponse.json(await view(currentBrandId(request)));
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'apps.manage');
  if (denied) return denied;
  const scope = await requireFullScope(request);
  if (scope) return scope;
  const brandId = currentBrandId(request);
  const { action } = ((await request.json().catch(() => ({}))) ?? {}) as { action?: string };
  if (action === 'test') return NextResponse.json(await testCrm(prisma, brandId));
  if (action !== 'sync' && action !== 'resync')
    return NextResponse.json({ error: 'Choose test, sync or resync' }, { status: 400 });
  if (!(await apps(prisma, brandId)).crm.enabled)
    return NextResponse.json({ error: 'Switch the CRM sync on first' }, { status: 409 });
  const actorId = staffContext(request)?.userId ?? null;
  const run = await syncCrm(prisma, brandId, { trigger: 'manual', byId: actorId, all: action === 'resync' });
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'apps.crm_sync',
    objectType: 'crm_sync_run',
    objectId: run.id,
    payload: { all: action === 'resync', sent: run.sent, failed: run.failed, unchanged: run.unchanged },
  });
  return NextResponse.json({ run, ...(await view(brandId)) });
}
