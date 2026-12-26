/**
 * One creative: PATCH changes it (JSON, or multipart to replace the file), DELETE removes it.
 * A creative that has clicks or views is hidden rather than deleted, so its results stay.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { deleteCreativeFile } from '@/lib/creative-files';
import {
  CreativeError,
  checkLandingPage,
  creativeInput,
  formFields,
  kindProblem,
  type SavedFile,
  storeUpload,
} from '@/lib/creatives';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const current = await prisma.creative.findFirst({ where: { id, brandId: brandNow() } });
  if (!current) return NextResponse.json({ error: 'Creative not found' }, { status: 404 });
  const multipart = (request.headers.get('content-type') ?? '').startsWith('multipart/form-data');
  const form = multipart ? await request.formData().catch(() => null) : null;
  const raw = form ? formFields(form) : await request.json().catch(() => null);
  if (!raw || typeof raw !== 'object') return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const parsed = creativeInput.partial().safeParse(raw);
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const input = parsed.data;
  const kind = input.kind ?? current.kind;
  const file = form?.get('file');
  let saved: SavedFile | null = null;
  try {
    await checkLandingPage(prisma, brandNow(), input.landingPageId);
    if (file instanceof File && file.size > 0) saved = await storeUpload(file, kind);
    const next = { ...current, ...input, kind, ...(saved ?? {}) };
    const problem = kindProblem(next);
    if (problem) throw new CreativeError(problem);
    await prisma.creative.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.kind !== undefined && { kind: input.kind }),
        ...(input.language !== undefined && { language: input.language }),
        ...(input.countries !== undefined && { countries: input.countries }),
        ...(input.landingPageId !== undefined && { landingPageId: input.landingPageId }),
        ...(input.subject !== undefined && { subject: input.subject }),
        ...(input.body !== undefined && { body: input.body }),
        ...(input.externalUrl !== undefined && { externalUrl: input.externalUrl }),
        ...(input.tags !== undefined && { tags: input.tags }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        // "New" counts from the first time partners could see it, not from a later switch off and on
        ...(input.isActive && !current.publishedAt && { publishedAt: new Date() }),
        ...saved,
      },
    });
    if (saved && current.fileKey) await deleteCreativeFile(current.fileKey);
    await logAuditAction({
      request,
      actorId: me.userId,
      action: 'creative.update',
      objectType: 'CREATIVE',
      objectId: id,
      payload: { changed: Object.keys(input), file: saved?.fileName ?? undefined },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (saved) await deleteCreativeFile(saved.fileKey);
    if (e instanceof CreativeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const { id } = await context.params;
  const c = await prisma.creative.findFirst({
    where: { id, brandId: brandNow() },
    select: { id: true, name: true, fileKey: true, _count: { select: { clicks: true, impressions: true } } },
  });
  if (!c) return NextResponse.json({ error: 'Creative not found' }, { status: 404 });
  if (c._count.clicks + c._count.impressions > 0) {
    await prisma.creative.update({ where: { id }, data: { isActive: false } });
    await logAuditAction({
      request,
      actorId: me.userId,
      action: 'creative.hide',
      objectType: 'CREATIVE',
      objectId: id,
      payload: { name: c.name, clicks: c._count.clicks },
    });
    return NextResponse.json({ hidden: true, reason: 'It has results, so it was hidden to keep them' });
  }
  await prisma.creative.delete({ where: { id } });
  if (c.fileKey) await deleteCreativeFile(c.fileKey);
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'creative.delete',
    objectType: 'CREATIVE',
    objectId: id,
    payload: { name: c.name },
  });
  return NextResponse.json({ deleted: true });
}
