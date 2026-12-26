/** One connector: change settings, status and (write-only) credentials (SPEC MTR-7). */
import { decryptCredentials, encryptCredentials } from '@fb/ingest';
import { findPlatform } from '@fb/platforms';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { mergeSettings, newSigningSecret, presentConnector, updateSchema } from '@/lib/integrations';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Params) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const { id } = await params;
  const connector = await prisma.connector.findUnique({ where: { id } });
  if (!connector) return NextResponse.json({ error: 'Connector not found' }, { status: 404 });

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const body = parsed.data;
  const allowed = findPlatform(connector.platform)?.credentialFields ?? [];

  let credentials: Record<string, string> | undefined;
  let signingSecret: string | null = null;
  if (body.credentials || body.rotateSigningSecret) {
    try {
      credentials = decryptCredentials(connector);
    } catch {
      credentials = {}; // undecryptable (old key): replaced by what is sent now
    }
    for (const [k, v] of Object.entries(body.credentials ?? {})) {
      if (!allowed.includes(k))
        return NextResponse.json({ error: `"${k}" is not a credential of this platform` }, { status: 400 });
      if (k === 'signingSecret')
        return NextResponse.json(
          { error: 'Rotate the signing secret instead of setting it' },
          { status: 400 },
        );
      if (v) credentials[k] = v;
      else delete credentials[k];
    }
    if (body.rotateSigningSecret) {
      if (connector.platform !== 'events_api')
        return NextResponse.json(
          { error: 'Only Events API connectors have a signing secret' },
          { status: 400 },
        );
      signingSecret = newSigningSecret();
      credentials.signingSecret = signingSecret;
    }
  }
  if (body.status === 'ACTIVE') {
    const have =
      credentials ??
      (() => {
        try {
          return decryptCredentials(connector);
        } catch {
          return {};
        }
      })();
    const missing = allowed.filter((k) => !have[k]);
    if (missing.length)
      return NextResponse.json({ error: `Set ${missing.join(', ')} before activating` }, { status: 400 });
    if (findPlatform(connector.platform)?.createSync && !(body.baseUrl ?? connector.baseUrl)) {
      return NextResponse.json({ error: 'Set the base URL before activating' }, { status: 400 });
    }
    // A payment names the trader by another platform's ID: guessing it would split the traders
    const settings = { ...(connector.settings as { traderPlatform?: string } | null), ...body.settings };
    if (findPlatform(connector.platform)?.kind === 'payment_provider' && !settings.traderPlatform) {
      return NextResponse.json(
        { error: 'Choose whose trader IDs the payments carry before activating' },
        { status: 400 },
      );
    }
  }

  const updated = await prisma.connector.update({
    where: { id },
    data: {
      ...(body.name !== undefined && { name: body.name }),
      ...(body.environment !== undefined && { environment: body.environment }),
      ...(body.baseUrl !== undefined && { baseUrl: body.baseUrl }),
      ...(body.status !== undefined && {
        status: body.status,
        ...(body.status === 'ACTIVE' && { lastError: null }),
      }),
      ...(body.settings !== undefined && { settings: mergeSettings(connector.settings, body.settings) }),
      ...(credentials !== undefined && { credentialsEncrypted: encryptCredentials(id, credentials) }),
    },
    include: { syncRuns: { orderBy: { startedAt: 'desc' }, take: 1 } },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'connector.update',
    objectType: 'connector',
    objectId: id,
    // Names only: credential values are never logged
    payload: {
      ...body,
      credentials: body.credentials ? Object.keys(body.credentials) : undefined,
    },
  });
  return NextResponse.json({ connector: presentConnector(updated), signingSecret });
}
