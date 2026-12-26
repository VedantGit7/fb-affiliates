/** One competition (SPEC GAM-2): the whole form saved at once, and deleting a draft. */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import {
  competitionErrorResponse,
  deleteCompetition,
  parseDoc,
  presentCompetition,
  saveCompetition,
} from '@/lib/competitions';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  try {
    return NextResponse.json({
      competition: await presentCompetition((await params).id, currentBrandId(request)),
    });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const brandId = currentBrandId(request);
  const { id } = await params;
  try {
    const doc = parseDoc(await request.json().catch(() => null));
    const saved = await saveCompetition({ id, brandId, doc, by: staffContext(request)?.userId ?? null });
    if (Object.keys(saved.changed).length)
      await logAuditAction({
        request,
        action: 'competition.update',
        objectType: 'competition',
        objectId: id,
        payload: {
          name: doc.name,
          ...(saved.parts.length && { parts: saved.parts, reason: doc.reason }),
          changes: saved.changed,
        },
      });
    return NextResponse.json({ competition: await presentCompetition(id, brandId), parts: saved.parts });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const { id } = await params;
  try {
    const c = await deleteCompetition(id, currentBrandId(request));
    await logAuditAction({
      request,
      action: 'competition.delete',
      objectType: 'competition',
      objectId: id,
      payload: { name: c.name },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return competitionErrorResponse(e);
  }
}
