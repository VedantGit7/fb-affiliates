/**
 * The partner's own API keys (API-1): the account owner only (portal.api.manage), and never staff
 * signed in as the partner (lib/impersonation). POST makes one; the key is in that answer only.
 */
import { API_KEY_LIMITS } from '@fb/shared/api-scopes';
import { type NextRequest, NextResponse } from 'next/server';
import { apiKeyInput, createKey, listKeys, scopesFor, usage } from '@/lib/api-keys';
import { logAuditAction } from '@/lib/audit';
import { requireAffiliate } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.api.manage' });
  if ('response' in me) return me.response;
  const userId = request.headers.get('x-user-id') as string;
  const [keys, scopes, calls] = await Promise.all([
    listKeys({ userId }),
    scopesFor(userId, 'PARTNER'),
    usage({ userId }, 30),
  ]);
  return NextResponse.json({
    keys: keys.map((k) => ({ ...k, mine: true })),
    scopes,
    usage: calls,
    maxPerMinute: API_KEY_LIMITS.partnerPerMinute,
    can: { manage: true },
  });
}

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.api.manage' });
  if ('response' in me) return me.response;
  const parsed = apiKeyInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const made = await createKey(request.headers.get('x-user-id') as string, 'PARTNER', parsed.data);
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
      affiliateId: me.affiliate.id,
    },
  });
  return NextResponse.json(made, { status: 201 });
}
