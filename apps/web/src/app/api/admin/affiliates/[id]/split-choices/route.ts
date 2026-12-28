/**
 * Staff and the splits a partner sets (MT-4, see lib/master-splits). On a master: GET what they
 * chose; PUT { max } gives them a highest share of their own (null: the programme's). On a sub:
 * PUT { handBack: true } lets their master decide their split again after staff set it by hand.
 * Needs affiliates.view to see and affiliates.manage to change; audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { choicesSummary, maxShareSchema, reapplyMasters } from '@/lib/master-splits';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function view(id: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: { subSplitMax: true, splitByStaff: true, masterId: true },
  });
  if (!a) return null;
  return {
    ownMax: a.subSplitMax?.toString() ?? null,
    splitByStaff: a.splitByStaff,
    hasMaster: !!a.masterId,
    choices: await choicesSummary(id),
  };
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const v = await view(id);
  return v ? NextResponse.json(v) : NextResponse.json({ error: 'Partner not found' }, { status: 404 });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = z
    .union([
      z
        .object({
          max: maxShareSchema.nullable(),
        })
        .strict(),
      z.object({ handBack: z.literal(true) }).strict(),
    ])
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { brandId: true, masterId: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const by = request.headers.get('x-user-id');
  let changed: number;
  if ('max' in parsed.data) {
    await prisma.affiliate.update({ where: { id }, data: { subSplitMax: parsed.data.max } });
    changed = await reapplyMasters({ brandId: a.brandId, masterId: id, by });
  } else {
    if (!a.masterId) return NextResponse.json({ error: 'This partner has no master' }, { status: 409 });
    await prisma.affiliate.update({ where: { id }, data: { splitByStaff: false } });
    changed = await reapplyMasters({ brandId: a.brandId, masterId: a.masterId, by });
  }
  await logAuditAction({
    request,
    actorId: by!,
    action: 'max' in parsed.data ? 'partner.sub_split_max_set' : 'partner.split_handed_back',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { ...parsed.data, changed },
  });
  return NextResponse.json({ ...(await view(id)), changed });
}
