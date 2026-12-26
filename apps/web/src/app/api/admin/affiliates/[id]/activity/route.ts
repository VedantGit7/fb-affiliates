/**
 * A partner's activity for the admin partner page (SPEC ADM-3 Activity and Emails): staff actions
 * on the partner from the audit log, status and manager changes, the partner's own sign-ins and
 * the emails sent to them.
 */
import { ipPrefix } from '@fb/shared/ip';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const LIMIT = 100;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: { userId: true },
  });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });

  const [audit, sessions, emails] = await Promise.all([
    prisma.auditLog.findMany({
      where: {
        OR: [
          { objectType: 'AFFILIATE', objectId: id },
          // Actions the partner took themselves (payout accounts, postbacks)
          { actorId: a.userId },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
      select: {
        id: true,
        action: true,
        objectType: true,
        payload: true,
        createdAt: true,
        actor: { select: { name: true, role: true } },
      },
    }),
    prisma.session.findMany({
      where: { userId: a.userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, createdAt: true, ipAddress: true, userAgent: true },
    }),
    prisma.emailMessage.findMany({
      where: { OR: [{ affiliateId: id }, { userId: a.userId }] },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
      select: {
        id: true,
        kind: true,
        subject: true,
        status: true,
        sentAt: true,
        createdAt: true,
        error: true,
      },
    }),
  ]);

  return NextResponse.json({
    activity: audit.map((e) => ({
      id: e.id,
      at: e.createdAt,
      action: e.action,
      objectType: e.objectType,
      by: e.actor ? `${e.actor.name}${e.actor.role === 'AFFILIATE' ? ' (partner)' : ''}` : 'System',
      payload: e.payload,
    })),
    // Sessions still on record (a sign-out removes the row), newest first
    signIns: sessions.map((s) => ({
      id: s.id,
      at: s.createdAt,
      // Sessions keep only a shortened address (SEC-7); older rows are shortened here
      ip: s.ipAddress ? (s.ipAddress.includes('/') ? s.ipAddress : ipPrefix(s.ipAddress)) : null,
      userAgent: s.userAgent?.slice(0, 160) ?? null,
    })),
    emails,
  });
}
