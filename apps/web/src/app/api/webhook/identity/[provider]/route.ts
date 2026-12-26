/**
 * An identity provider's webhooks (ONB-5), e.g. Sumsub's applicantPending and applicantReviewed.
 * The body must be signed with the webhook secret of one of that provider's accounts; the result
 * is then read back from the provider rather than taken from the body. Answers 200 to anything
 * signed (so the provider stops resending), 401 to anything else.
 */

import { identityWebhook } from '@fb/engine';
import { identityProvider } from '@fb/identity';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { limitByIp } from '@/lib/limits';
import { notifyIdentity } from '@/lib/notify';
import { prisma } from '@/lib/prisma';

const log = logger('identity');

const MAX_BODY = 256 * 1024;

export async function POST(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!identityProvider(provider)) return NextResponse.json({ error: 'Unknown provider' }, { status: 404 });
  const limited = await limitByIp(request, 'identityWebhook');
  if (limited) return limited;
  const raw = await request.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  try {
    const r = await identityWebhook(prisma, provider, raw, request.headers);
    if (!r) return NextResponse.json({ error: 'Signature not accepted' }, { status: 401 });
    await notifyIdentity(r.refreshed);
    return NextResponse.json({ ok: true, event: r.event, changed: !!r.refreshed?.changed });
  } catch (e) {
    // The provider resends; the worker also asks about checks it has not heard of
    log.error(`${provider} webhook failed`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Could not process it now' }, { status: 503 });
  }
}
