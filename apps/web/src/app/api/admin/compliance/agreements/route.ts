/**
 * Partner agreements (ONB-2, ONB-7): each with its versions (published ones are kept for ever,
 * with how many partners accepted each) and the profiles that ask for it. GET needs
 * compliance.review; creating one (a first draft) needs compliance.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const rows = await prisma.agreement.findMany({
    where: { brandId: brandNow() },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      title: true,
      versions: {
        orderBy: { version: 'desc' },
        select: {
          id: true,
          version: true,
          changes: true,
          requireReacceptance: true,
          publishedAt: true,
          updatedAt: true,
          publishedBy: { select: { name: true } },
          _count: { select: { acceptances: true } },
        },
      },
      requirements: { select: { required: true, profile: { select: { id: true, name: true } } } },
    },
  });
  return NextResponse.json({
    agreements: rows.map((a) => ({
      id: a.id,
      title: a.title,
      profiles: a.requirements.map((r) => ({ ...r.profile, required: r.required })),
      versions: a.versions.map((v) => ({
        id: v.id,
        version: v.version,
        changes: v.changes,
        requireReacceptance: v.requireReacceptance,
        publishedAt: v.publishedAt?.toISOString() ?? null,
        publishedBy: v.publishedBy?.name ?? null,
        updatedAt: v.updatedAt.toISOString(),
        acceptances: v._count.acceptances,
      })),
    })),
  });
}

const Body = z.object({
  title: z.string().trim().min(2, 'Give the agreement a title').max(120),
  body: z.string().trim().min(20, 'Write the agreement text').max(100_000),
});

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const a = await prisma.agreement.create({
    data: {
      brandId: brandNow(),
      title: parsed.data.title,
      versions: {
        create: { version: 1, body: parsed.data.body, changes: 'First version', requireReacceptance: false },
      },
    },
    select: { id: true },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'agreement.created',
    objectType: 'SETTINGS',
    objectId: a.id,
    payload: { title: parsed.data.title },
  });
  return NextResponse.json({ id: a.id }, { status: 201 });
}
