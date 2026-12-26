/**
 * API keys for staff (API-1). Everyone with integrations.view sees their own keys; those who see
 * every partner see everyone's, partners' included, so a leaked key can be found and revoked.
 * POST makes a key for the caller (never for someone else); the key is in that answer only.
 */
import { API_KEY_LIMITS } from '@fb/shared/api-scopes';
import { type NextRequest, NextResponse } from 'next/server';
import { visibleAffiliateIds } from '@/lib/access';
import { apiKeyInput, createKey, listKeys, scopesFor } from '@/lib/api-keys';
import { logAuditAction } from '@/lib/audit';
import { can, requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const userId = request.headers.get('x-user-id') as string;
  const everyone = (await visibleAffiliateIds(request)) === null;
  const [keys, scopes] = await Promise.all([
    listKeys(everyone ? {} : { userId }),
    scopesFor(userId, 'STAFF'),
  ]);
  return NextResponse.json({
    keys: keys.map((k) => ({ ...k, mine: k.owner.id === userId })),
    scopes,
    maxPerMinute: API_KEY_LIMITS.staffPerMinute,
    can: { manage: can(request, 'integrations.manage') },
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const parsed = apiKeyInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const made = await createKey(request.headers.get('x-user-id') as string, 'STAFF', parsed.data);
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 400 });
  await logAuditAction({
    request,
    action: 'api_key.create',
    objectType: 'api_key',
    objectId: made.id,
    payload: {
      name: made.name,
      prefix: made.prefix,
      scopes: parsed.data.scopes,
      allowedIps: parsed.data.allowedIps.length,
      expiresInDays: parsed.data.expiresInDays,
    },
  });
  return NextResponse.json(made, { status: 201 });
}
