/** Connectors (SPEC MTR-7): list and create. */
import { encryptCredentials } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { createSchema, newSigningSecret, platformsForAdmin, presentConnector } from '@/lib/integrations';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const connectors = await prisma.connector.findMany({
    orderBy: { createdAt: 'asc' },
    include: { syncRuns: { orderBy: { startedAt: 'desc' }, take: 1 } },
  });
  return NextResponse.json({ connectors: connectors.map(presentConnector), platforms: platformsForAdmin() });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { platform, name, environment, baseUrl, settings } = parsed.data;
  if (await prisma.connector.findFirst({ where: { brandId: brandNow(), name } })) {
    return NextResponse.json({ error: 'A connector with this name already exists' }, { status: 409 });
  }

  const created = await prisma.connector.create({
    data: {
      platform,
      name,
      environment,
      baseUrl: baseUrl ?? null,
      settings: settings ?? {},
      status: 'PAUSED',
    },
  });
  // The Events API secret is generated here and shown once
  let signingSecret: string | null = null;
  if (platform === 'events_api') {
    signingSecret = newSigningSecret();
    await prisma.connector.update({
      where: { id: created.id },
      data: { credentialsEncrypted: encryptCredentials(created.id, { signingSecret }) },
    });
  }
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'connector.create',
    objectType: 'connector',
    objectId: created.id,
    payload: { platform, name, environment, baseUrl: baseUrl ?? null },
  });
  const connector = await prisma.connector.findUniqueOrThrow({ where: { id: created.id } });
  return NextResponse.json({ connector: presentConnector(connector), signingSecret }, { status: 201 });
}
