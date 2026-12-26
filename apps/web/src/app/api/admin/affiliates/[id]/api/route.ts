/**
 * The partner page's API tab (SPEC ADM-3): how the partner's systems connect to us. Their
 * postbacks and how deliveries went over the last 7 days, the latest failure, and any API keys
 * held by the partner or their team (API-1).
 * GET: affiliates.view. DELETE ?keyId=: revokes one key (affiliates.sign_out, audited).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const WEEK = 7 * 86_400_000;

async function accountUserIds(affiliateId: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { userId: true, members: { select: { userId: true } } },
  });
  return a ? [a.userId, ...a.members.map((m) => m.userId)] : null;
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const userIds = await accountUserIds(id);
  if (!userIds) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const since = new Date(Date.now() - WEEK);
  const [postbacks, byStatus, lastFailure, keys] = await Promise.all([
    prisma.postback.findMany({
      where: { affiliateId: id },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        trigger: true,
        method: true,
        urlTemplate: true,
        isActive: true,
        campaignIds: true,
        debugUntil: true,
        createdAt: true,
      },
    }),
    prisma.postbackDelivery.groupBy({
      by: ['status'],
      where: { affiliateId: id, isTest: false, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.postbackDelivery.findFirst({
      where: { affiliateId: id, isTest: false, status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, trigger: true, createdAt: true, responseCode: true, error: true, attempts: true },
    }),
    prisma.apiKey.findMany({
      where: { userId: { in: userIds } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        isActive: true,
        revokedAt: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
        userId: true,
      },
    }),
  ]);
  const names = new Map(
    (await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map(
      (u) => [u.id, u.name],
    ),
  );
  const count = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
  return NextResponse.json({
    postbacks: postbacks.map((p) => ({
      ...p,
      // Show where it goes without the query string (it can carry the partner's own tokens)
      host: (() => {
        try {
          return new URL(p.urlTemplate.replace(/\{[a-z0-9_]+\}/gi, 'x')).host;
        } catch {
          return null;
        }
      })(),
      urlTemplate: undefined,
      campaigns: p.campaignIds.length,
      campaignIds: undefined,
      debug: !!p.debugUntil && p.debugUntil > new Date(),
      debugUntil: undefined,
    })),
    deliveries: {
      sent: count('SENT'),
      failed: count('FAILED'),
      pending: count('PENDING'),
      skipped: count('SKIPPED'),
    },
    lastFailure,
    keys: keys.map(({ userId, ...k }) => ({ ...k, owner: names.get(userId) ?? null })),
    can: { revoke: can(request, 'affiliates.sign_out') },
  });
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.sign_out');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const userIds = await accountUserIds(id);
  if (!userIds) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const keyId = request.nextUrl.searchParams.get('keyId') ?? '';
  const done = await prisma.apiKey.updateMany({
    where: { id: keyId, userId: { in: userIds }, revokedAt: null },
    data: { isActive: false, revokedAt: new Date() },
  });
  if (!done.count) return NextResponse.json({ error: 'No active key with that ID' }, { status: 404 });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'partner.api_key_revoked',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { keyId },
  });
  return NextResponse.json({ ok: true });
}
