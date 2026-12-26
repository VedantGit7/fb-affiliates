/**
 * The creatives library (MKT-1) with results per creative (MKT-2, TRK-12): banner
 * views and click-through rate, clicks, sign-ups, first
 * purchases, revenue, commission and EPC for a period. POST uploads a creative (multipart: the
 * fields and an optional `file`).
 */
import { reportTimeZone } from '@fb/stats';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { deleteCreativeFile } from '@/lib/creative-files';
import {
  CreativeError,
  checkLandingPage,
  creativeInput,
  creativeSelect,
  creativeView,
  formFields,
  kindProblem,
  rangeFrom,
  type SavedFile,
  storeUpload,
} from '@/lib/creatives';
import { limitByKey } from '@/lib/limits';
import { creativeStats, emptyCreativeStat } from '@/lib/marketing';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  const range = rangeFrom(request.nextUrl.searchParams, await reportTimeZone(prisma));
  if (!range) return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const [rows, stats, landingPages, favourites] = await Promise.all([
    prisma.creative.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      select: creativeSelect,
    }),
    creativeStats(prisma, { brandId: brandNow(), ...range }),
    prisma.landingPage.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, url: true, isActive: true },
    }),
    prisma.creativeFavourite.groupBy({ by: ['creativeId'], _count: { _all: true } }),
  ]);
  const liked = new Map(favourites.map((f) => [f.creativeId, f._count._all]));
  return NextResponse.json({
    range,
    landingPages,
    creatives: rows.map((c) => ({
      ...creativeView(c),
      favourites: liked.get(c.id) ?? 0,
      stats: stats.get(c.id) ?? emptyCreativeStat(c.id),
    })),
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const limited = await limitByKey(
    `staff:${me.userId}`,
    'documentUpload',
    'Too many uploads. Try again in an hour.',
  );
  if (limited) return limited;
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'Send the creative as a form' }, { status: 400 });
  const parsed = creativeInput.safeParse(formFields(form));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const input = parsed.data;
  const file = form.get('file');
  let saved: SavedFile | null = null;
  try {
    await checkLandingPage(prisma, brandNow(), input.landingPageId);
    if (file instanceof File && file.size > 0) saved = await storeUpload(file, input.kind);
    const problem = kindProblem({ ...input, fileKey: saved?.fileKey });
    if (problem) throw new CreativeError(problem);
    const row = await prisma.creative.create({
      data: {
        brandId: brandNow(),
        name: input.name,
        description: input.description ?? null,
        kind: input.kind,
        language: input.language ?? null,
        countries: input.countries ?? [],
        landingPageId: input.landingPageId ?? null,
        subject: input.subject ?? null,
        body: input.body ?? null,
        externalUrl: input.externalUrl ?? null,
        tags: input.tags ?? [],
        isActive: input.isActive ?? true,
        publishedAt: (input.isActive ?? true) ? new Date() : null,
        createdById: me.userId,
        ...saved,
      },
      select: { id: true, name: true, kind: true },
    });
    await logAuditAction({
      request,
      actorId: me.userId,
      action: 'creative.create',
      objectType: 'CREATIVE',
      objectId: row.id,
      payload: { name: row.name, kind: row.kind, file: saved?.fileName ?? null },
    });
    return NextResponse.json({ id: row.id }, { status: 201 });
  } catch (e) {
    if (saved) await deleteCreativeFile(saved.fileKey);
    if (e instanceof CreativeError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
