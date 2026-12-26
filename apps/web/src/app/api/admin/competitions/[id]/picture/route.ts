/** The competition's picture (SPEC GAM-2): PNG, JPEG, GIF or WebP, shown from /cr/<id>. */
import { CompetitionError } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import {
  competitionErrorResponse,
  dropPicture,
  findCompetition,
  presentCompetition,
} from '@/lib/competitions';
import { CreativeError, storeUpload } from '@/lib/creatives';
import { currentBrandId } from '@/lib/current-brand';
import { limitByKey } from '@/lib/limits';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const MAX = 5 * 1024 * 1024;

async function change(request: NextRequest, { params }: Ctx, upload: boolean) {
  const brandId = currentBrandId(request);
  const { id } = await params;
  try {
    const c = await findCompetition(id, brandId);
    let saved: Awaited<ReturnType<typeof storeUpload>> | null = null;
    if (upload) {
      const limited = await limitByKey(
        `staff:${staffContext(request)?.userId}`,
        'documentUpload',
        'Too many uploads. Try again in an hour.',
      );
      if (limited) return limited;
      const file = (await request.formData().catch(() => null))?.get('file');
      if (!(file instanceof File)) throw new CompetitionError(400, 'Pick a picture');
      if (file.size > MAX) throw new CompetitionError(400, 'A picture can be at most 5 MB');
      saved = await storeUpload(file, 'BANNER');
    }
    await prisma.competition.update({
      where: { id },
      data: {
        imageKey: saved?.fileKey ?? null,
        imageType: saved?.mimeType ?? null,
        imageWidth: saved?.width ?? null,
        imageHeight: saved?.height ?? null,
      },
    });
    await dropPicture(c.imageKey);
    await logAuditAction({
      request,
      action: 'competition.picture',
      objectType: 'competition',
      objectId: id,
      payload: { name: c.name, file: saved?.fileName ?? null, removed: !saved },
    });
    return NextResponse.json({ picture: (await presentCompetition(id, brandId)).picture });
  } catch (e) {
    if (e instanceof CreativeError) return NextResponse.json({ error: e.message }, { status: e.status });
    return competitionErrorResponse(e);
  }
}

export async function PUT(request: NextRequest, ctx: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  return change(request, ctx, true);
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  return change(request, ctx, false);
}
