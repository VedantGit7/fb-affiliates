/**
 * The audit log for staff (SPEC SEC-5): who did what to which record, when and from where (a
 * shortened address). Filters: who, action, record type and ID, period. Pages of 100, newest
 * first; CSV export of up to 10,000 rows, which is itself recorded.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { toCsv } from '@/lib/csv';
import { limitByKey } from '@/lib/limits';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 100;
const EXPORT_MAX = 10_000;

function day(v: string | null, end = false): Date | undefined {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return undefined;
  return end ? new Date(d.getTime() + 86_400_000) : d;
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'audit.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const q = request.nextUrl.searchParams;
  const actor = q.get('actor') || undefined;
  const from = day(q.get('from'));
  const to = day(q.get('to'), true);
  const where = {
    ...(actor === 'system' ? { actorId: null } : actor ? { actorId: actor } : {}),
    ...(q.get('action') && { action: { startsWith: q.get('action') as string } }),
    ...(q.get('objectType') && { objectType: q.get('objectType') as string }),
    ...(q.get('objectId') && { objectId: (q.get('objectId') as string).trim() }),
    ...((from || to) && { createdAt: { gte: from, lt: to } }),
  };
  const select = {
    id: true,
    createdAt: true,
    actorType: true,
    action: true,
    objectType: true,
    objectId: true,
    payload: true,
    ipPrefix: true,
    userAgent: true,
    actor: { select: { id: true, name: true, email: true, role: true } },
  } as const;

  if (q.get('format') === 'csv') {
    const userId = request.headers.get(USER_ID_HEADER) ?? '';
    const limited = await limitByKey(userId, 'dataExport', 'Too many exports. Try again later.');
    if (limited) return limited;
    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: EXPORT_MAX,
      select,
    });
    await logAuditAction({
      request,
      action: 'export.audit_log',
      objectType: 'audit_log',
      objectId: '',
      payload: { filters: Object.fromEntries(q), rows: rows.length },
    });
    const csv = toCsv(
      ['time', 'actor', 'actor_email', 'actor_type', 'action', 'object_type', 'object_id', 'ip', 'details'],
      rows.map((r) => [
        r.createdAt,
        r.actor?.name ?? '',
        r.actor?.email ?? '',
        r.actorType,
        r.action,
        r.objectType,
        r.objectId,
        r.ipPrefix ?? '',
        JSON.stringify(r.payload ?? {}),
      ]),
    );
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const cursor = q.get('cursor');
  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    select,
  });
  const more = rows.length > PAGE;
  const page = rows.slice(0, PAGE);

  // Filter choices: staff (and anyone who appears in the log) and the action groups in use
  const [staff, actions] = await Promise.all([
    prisma.user.findMany({
      where: { role: 'ADMIN' },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    }),
    prisma.auditLog.groupBy({ by: ['action'], _count: { _all: true }, orderBy: { action: 'asc' } }),
  ]);

  return NextResponse.json({
    entries: page.map(({ actor, userAgent, ...e }) => ({
      ...e,
      // A browser string is long; keep enough to recognise it
      userAgent: userAgent?.slice(0, 160) ?? null,
      actor: actor
        ? { id: actor.id, name: actor.name, email: actor.email, partner: actor.role === 'AFFILIATE' }
        : null,
    })),
    nextCursor: more ? page[page.length - 1]?.id : null,
    staff,
    actions: actions.map((a) => a.action),
  });
}
