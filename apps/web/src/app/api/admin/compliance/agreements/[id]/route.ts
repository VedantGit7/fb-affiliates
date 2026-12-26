/**
 * One agreement. GET: every version with its text (compliance.review). PUT (compliance.manage):
 * rename it, or save the draft of the next version (made from the newest text when there is
 * none). DELETE: the draft (?draft=1), or the whole agreement if it was never published and no
 * profile asks for it.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function find(id: string) {
  return prisma.agreement.findFirst({
    where: { id, brandId: brandNow() },
    select: { id: true, title: true },
  });
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const { id } = await context.params;
  const a = await find(id);
  if (!a) return NextResponse.json({ error: 'Agreement not found' }, { status: 404 });
  const versions = await prisma.agreementVersion.findMany({
    where: { agreementId: id },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      version: true,
      body: true,
      changes: true,
      requireReacceptance: true,
      publishedAt: true,
      updatedAt: true,
      _count: { select: { acceptances: true } },
    },
  });
  return NextResponse.json({
    ...a,
    versions: versions.map((v) => ({
      ...v,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      updatedAt: v.updatedAt.toISOString(),
      acceptances: v._count.acceptances,
    })),
  });
}

const Body = z.object({
  title: z.string().trim().min(2, 'Give the agreement a title').max(120).optional(),
  draft: z
    .object({
      body: z.string().trim().min(20, 'Write the agreement text').max(100_000),
      changes: z.string().trim().max(1000).nullable().optional(),
    })
    .optional(),
});

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const a = await find(id);
  if (!a) return NextResponse.json({ error: 'Agreement not found' }, { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { title, draft } = parsed.data;
  let draftVersion = null as number | null;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM agreements WHERE id = ${id} FOR NO KEY UPDATE`;
    if (title) await tx.agreement.update({ where: { id }, data: { title } });
    if (draft) {
      const existing = await tx.agreementVersion.findFirst({ where: { agreementId: id, publishedAt: null } });
      if (existing) {
        await tx.agreementVersion.update({
          where: { id: existing.id },
          data: { body: draft.body, changes: draft.changes || null },
        });
        draftVersion = existing.version;
      } else {
        const last = await tx.agreementVersion.findFirst({
          where: { agreementId: id },
          orderBy: { version: 'desc' },
        });
        draftVersion = (last?.version ?? 0) + 1;
        await tx.agreementVersion.create({
          data: { agreementId: id, version: draftVersion, body: draft.body, changes: draft.changes || null },
        });
      }
    }
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'agreement.changed',
    objectType: 'SETTINGS',
    objectId: id,
    payload: { ...(title && { title }), ...(draftVersion && { draftVersion }) },
  });
  return NextResponse.json({ ok: true, draftVersion });
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const a = await find(id);
  if (!a) return NextResponse.json({ error: 'Agreement not found' }, { status: 404 });
  const actorId = staffContext(request)?.userId;
  if (request.nextUrl.searchParams.get('draft') === '1') {
    const { count } = await prisma.agreementVersion.deleteMany({
      where: { agreementId: id, publishedAt: null },
    });
    if (!count) return NextResponse.json({ error: 'There is no draft' }, { status: 404 });
    await logAuditAction({
      request,
      actorId,
      action: 'agreement.draft_deleted',
      objectType: 'SETTINGS',
      objectId: id,
    });
    return NextResponse.json({ ok: true });
  }
  const [published, used] = await Promise.all([
    prisma.agreementVersion.count({ where: { agreementId: id, publishedAt: { not: null } } }),
    prisma.complianceRequirement.count({ where: { agreementId: id } }),
  ]);
  if (published)
    return NextResponse.json(
      { error: 'A published agreement is kept: partners accepted it' },
      { status: 400 },
    );
  if (used)
    return NextResponse.json(
      { error: 'Take it out of the compliance profiles that ask for it first' },
      { status: 400 },
    );
  await prisma.agreement.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId,
    action: 'agreement.deleted',
    objectType: 'SETTINGS',
    objectId: id,
    payload: { title: a.title },
  });
  return NextResponse.json({ ok: true });
}
