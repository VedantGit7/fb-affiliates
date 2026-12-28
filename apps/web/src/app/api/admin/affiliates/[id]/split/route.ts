/**
 * Split commission for a sub (SPEC MT-4): the share of every commission the partner earns that
 * goes to their master, from a date. GET lists the splits; POST sets one (percent null ends the
 * split from then; either way the sub's split is then staff's, not their master's to choose, see
 * lib/master-splits); DELETE ?splitId= removes one that has not started. Changing them needs
 * affiliates.manage; every change is audited.
 */
import { SplitError, setSplit } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { splitFrom, splitInput, splitsOf } from '@/lib/network';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function view(id: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: { master: { select: { id: true, referralCode: true, user: { select: { name: true } } } } },
  });
  if (!a) return null;
  return {
    master: a.master
      ? { id: a.master.id, referralCode: a.master.referralCode, name: a.master.user.name }
      : null,
    splits: await splitsOf(id),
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

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = splitInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json(
      { error: i ? `${i.path.join('.') || 'body'}: ${i.message}` : 'Invalid input' },
      { status: 400 },
    );
  }
  const now = new Date();
  let from = splitFrom(parsed.data.from, now);
  // A split from an earlier day would move commissions already made: from today on only
  if (from.getTime() < new Date(now.toISOString().slice(0, 10)).getTime())
    return NextResponse.json({ error: 'from: today or later' }, { status: 400 });
  if (!(await prisma.affiliate.findUnique({ where: { id }, select: { id: true } })))
    return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  // The master changed this sub's split earlier today (their own choices): staff's starts now,
  // and what was made before keeps the master's share
  const masterToday = await prisma.affiliateSplit.findFirst({
    where: { affiliateId: id, source: 'MASTER', effectiveFrom: { gt: from, lte: now } },
    select: { id: true },
  });
  if (masterToday) from = now;
  try {
    const r = await prisma.$transaction(async (tx) => {
      const set = await setSplit(tx, {
        affiliateId: id,
        percent: parsed.data.percent,
        from,
        note: parsed.data.note ?? null,
        by: staff?.userId ?? null,
      });
      // Set by hand: the master's own choices no longer apply to this sub until staff hand it back
      await tx.affiliate.update({ where: { id }, data: { splitByStaff: true } });
      return set;
    });
    await logAuditAction({
      request,
      action: parsed.data.percent == null ? 'partner.split_ended' : 'partner.split_set',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: {
        percent: parsed.data.percent,
        from: from.toISOString(),
        note: parsed.data.note ?? null,
        ended: r.ended,
      },
    });
    return NextResponse.json(await view(id), { status: parsed.data.percent == null ? 200 : 201 });
  } catch (e) {
    if (e instanceof SplitError) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const splitId = request.nextUrl.searchParams.get('splitId') ?? '';
  const r = await prisma.affiliateSplit.deleteMany({
    where: { id: splitId, affiliateId: id, effectiveFrom: { gt: new Date() } },
  });
  if (!r.count)
    return NextResponse.json({ error: 'Only a split that has not started can be removed' }, { status: 409 });
  await logAuditAction({
    request,
    action: 'partner.split_removed',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { splitId },
  });
  return NextResponse.json(await view(id));
}
