/**
 * A partner's place in the binary tree and their binary bonus (SPEC BEY-12). GET: their parent and
 * side, who is placed below them, each leg's partners and the running period's pairing. PUT places
 * them (with everyone below them) under a parent's free side, or at the bottom of a partner's leg;
 * DELETE takes out a partner with nobody below them. Changing it needs affiliates.manage; audited.
 */
import { BinaryTreeError, binarySpot, placeBinary, removeFromBinary } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope, inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { binaryInfo, binaryTreeBelow, placeInput } from '@/lib/network';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function view(id: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: { brand: { select: { baseCurrency: true, binaryPlacement: true } } },
  });
  if (!a) return null;
  const [info, tree] = await Promise.all([binaryInfo(id, a.brand.baseCurrency), binaryTreeBelow(id)]);
  return { ...info, tree, placement: a.brand.binaryPlacement, currency: a.brand.baseCurrency };
}

const fail = (e: unknown) => {
  if (e instanceof BinaryTreeError)
    return NextResponse.json({ error: e.message }, { status: e.code === 'not_found' ? 404 : 409 });
  throw e;
};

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
  const parsed = placeInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Send { parentCode, side: LEFT | RIGHT } or { auto: LEFT | RIGHT | WEAKER, underCode? }' },
      { status: 400 },
    );
  const me = await prisma.affiliate.findUnique({ where: { id }, select: { brandId: true, masterId: true } });
  if (!me) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  // Only partners the caller may see (their data scope) can be placed under
  const scope = await visibleAffiliateIds(request);
  const byCode = async (code: string) => {
    const found = await prisma.affiliate.findFirst({
      where: { brandId: me.brandId, referralCode: { equals: code, mode: 'insensitive' } },
      select: { id: true, referralCode: true },
    });
    return found && inScope(scope, found.id) ? found : null;
  };
  const body = parsed.data;
  try {
    const placed = await prisma.$transaction(async (tx) => {
      let parentId: string;
      let side: 'LEFT' | 'RIGHT';
      if ('parentCode' in body) {
        const parent = await byCode(body.parentCode);
        if (!parent) throw new BinaryTreeError('not_found', `No partner with the code ${body.parentCode}`);
        parentId = parent.id;
        side = body.side;
      } else {
        const under = body.underCode ? await byCode(body.underCode) : null;
        if (body.underCode && !under)
          throw new BinaryTreeError('not_found', `No partner with the code ${body.underCode}`);
        const root = under?.id ?? me.masterId;
        if (!root)
          throw new BinaryTreeError('not_found', 'this partner has no master: give a partner to place under');
        const spot = await binarySpot(tx, root, body.auto);
        if (spot.parentId === id)
          throw new BinaryTreeError('cycle', 'a partner cannot be placed under themselves');
        parentId = spot.parentId;
        side = spot.side;
      }
      const changed = await placeBinary(tx, { affiliateId: id, parentId, side });
      return { changed, parentId, side };
    });
    if (placed.changed)
      await logAuditAction({
        request,
        action: 'partner.binary_placed',
        objectType: 'AFFILIATE',
        objectId: id,
        payload: { parentId: placed.parentId, side: placed.side, how: 'auto' in body ? body.auto : 'chosen' },
      });
    return NextResponse.json({ changed: placed.changed, ...(await view(id)) });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  try {
    const removed = await prisma.$transaction((tx) => removeFromBinary(tx, id));
    if (removed)
      await logAuditAction({
        request,
        action: 'partner.binary_removed',
        objectType: 'AFFILIATE',
        objectId: id,
      });
    return NextResponse.json({ removed, ...(await view(id)) });
  } catch (e) {
    return fail(e);
  }
}
