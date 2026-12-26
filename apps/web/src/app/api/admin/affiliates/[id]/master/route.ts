/**
 * Staff put a partner (with everyone below them) under another master, or at the top (MT-1).
 * New sales follow the new tree; overrides already made stay with the masters who earned them.
 */
import { setMaster, TreeError } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const body = z
  .object({
    /** The new master's referral code, or null for none */
    masterCode: z.string().trim().min(1).max(64).nullable(),
    reason: z.string().trim().min(3, 'Give a reason').max(500),
  })
  .strict();

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { masterCode, reason } = parsed.data;
  const master = masterCode
    ? await prisma.affiliate.findFirst({
        where: { referralCode: { equals: masterCode, mode: 'insensitive' } },
        select: { id: true, referralCode: true },
      })
    : null;
  if (masterCode && !master)
    return NextResponse.json({ error: `No partner with the code ${masterCode}` }, { status: 404 });
  try {
    const before = await prisma.affiliate.findUnique({ where: { id }, select: { masterId: true } });
    const changed = await prisma.$transaction((tx) =>
      setMaster(tx, { affiliateId: id, masterId: master?.id ?? null, reason, by: staff?.userId ?? null }),
    );
    if (changed)
      await logAuditAction({
        request,
        action: 'partner.master_changed',
        objectType: 'AFFILIATE',
        objectId: id,
        payload: { from: before?.masterId ?? null, to: master?.id ?? null, reason },
      });
    return NextResponse.json({ changed, master: master?.referralCode ?? null });
  } catch (e) {
    if (e instanceof TreeError)
      return NextResponse.json({ error: e.message }, { status: e.code === 'not_found' ? 404 : 409 });
    throw e;
  }
}
