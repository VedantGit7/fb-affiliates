/**
 * Deleting a partner (6.71), so the same person can be invited again. Two ways, chosen by what the
 * partner has, and shown to staff before they confirm:
 *
 * - Removed for good: a partner with no traders, sales, commissions, payments, invoices or leads
 *   (for example someone invited who never got in). Their sign-in, links, clicks, codes and
 *   everything else of theirs go; the email address is free at once.
 * - Closed and erased: a partner with history. Sales and payment records must stay (and they
 *   point to an anonymous account), so the account is closed and their personal data erased in
 *   one step (lib/privacy erasePartner); the email address is freed the same way.
 *
 * Refused while money is owed to them or a payment is in progress, when the same person is a
 * partner of another brand too, or (removing for good) when partners are placed under them in a
 * binary tree. Their sub-affiliates move to a master staff choose, or to the top. Their promo
 * codes end. The audit log keeps the partner code, the way and the reason, and never the address.
 */
import { setMaster } from '@fb/engine';
import { logger } from '@fb/telemetry/log';
import { NextResponse } from 'next/server';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { deletePartnerDocuments } from '@/lib/compliance';
import { ledgerBalanceCents } from '@/lib/ledger';
import { changePartnerStatus } from '@/lib/partners';
import { staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { erasePartner } from '@/lib/privacy';

const log = logger('partner-delete');

export interface DeletePreview {
  mode: 'delete' | 'erase' | 'blocked';
  /** Why it cannot be done now, with what to do */
  blocked: string[];
  partner: { id: string; name: string; email: string; code: string; status: string; invited: boolean };
  counts: {
    subs: number;
    team: number;
    coupons: number;
    traders: number;
    sales: number;
    commissions: number;
    payments: number;
    clicks: number;
  };
  subs: { id: string; name: string; code: string }[];
  /** Where the subs can go: the partner's own master, if any */
  ownMaster: { id: string; name: string; code: string } | null;
}

export async function deletePreview(affiliateId: string): Promise<DeletePreview | null> {
  const a = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      userId: true,
      referralCode: true,
      status: true,
      masterId: true,
      master: { select: { id: true, referralCode: true, user: { select: { name: true } } } },
      user: {
        select: {
          name: true,
          email: true,
          role: true,
          accounts: { where: { providerId: 'credential', password: { not: null } }, select: { id: true } },
        },
      },
      _count: {
        select: {
          subs: true,
          members: true,
          promoCodes: true,
          traders: true,
          commissions: true,
          payments: true,
          clicks: true,
          invoices: true,
          leads: true,
          ledgerEntries: true,
          binaryChildren: true,
        },
      },
    },
  });
  if (!a) return null;
  const [sales, others, openPayments, subs] = await Promise.all([
    prisma.platformEvent.count({ where: { affiliateId } }),
    prisma.affiliate.count({
      where: { userId: a.userId, id: { not: affiliateId }, status: { not: 'TERMINATED' } },
    }),
    prisma.payment.count({ where: { affiliateId, status: { in: ['IN_APPROVAL', 'ON_HOLD', 'APPROVED'] } } }),
    prisma.affiliate.findMany({
      where: { masterId: affiliateId },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    }),
  ]);
  const c = a._count;
  const history = c.traders + c.commissions + c.payments + c.invoices + c.leads + c.ledgerEntries + sales > 0;
  const blocked: string[] = [];
  if (a.user.role !== 'AFFILIATE') blocked.push('Only partner accounts can be deleted here.');
  if (others)
    blocked.push('This person is also a partner of another brand. Close that account first, in that brand.');
  if (openPayments)
    blocked.push('A payment to this partner is still in progress. Finish or cancel it first (Payouts).');
  if (history && (await ledgerBalanceCents(affiliateId)) > 0)
    blocked.push('The partner is still owed money. Pay or settle the balance first.');
  if (!history && c.binaryChildren)
    blocked.push(
      'Partners are placed under them in the binary tree. Move those partners first (Network tab).',
    );
  return {
    mode: blocked.length ? 'blocked' : history ? 'erase' : 'delete',
    blocked,
    partner: {
      id: a.id,
      name: a.user.name,
      email: a.user.email,
      code: a.referralCode,
      status: a.status,
      invited: a.user.accounts.length === 0,
    },
    counts: {
      subs: c.subs,
      team: c.members,
      coupons: c.promoCodes,
      traders: c.traders,
      sales,
      commissions: c.commissions,
      payments: c.payments,
      clicks: c.clicks,
    },
    subs: subs.map((s) => ({ id: s.id, name: s.user.name, code: s.referralCode })),
    ownMaster: a.master ? { id: a.master.id, name: a.master.user.name, code: a.master.referralCode } : null,
  };
}

export type DeleteResult =
  | { ok: true; mode: 'delete' | 'erase'; email: string; movedSubs: number }
  | { ok: false; status: number; error: string };

export async function deletePartner(input: {
  affiliateId: string;
  actorId: string | null;
  reason: string;
  /** Where their sub-affiliates go: "top", or another partner's ID */
  subsTo: string;
}): Promise<DeleteResult> {
  const p = await deletePreview(input.affiliateId);
  if (!p) return { ok: false, status: 404, error: 'Partner not found' };
  if (p.mode === 'blocked') return { ok: false, status: 409, error: p.blocked.join(' ') };
  const newMaster = input.subsTo === 'top' ? null : input.subsTo;
  if (newMaster) {
    if (newMaster === input.affiliateId)
      return { ok: false, status: 400, error: 'Choose another partner for the sub-affiliates' };
    const m = await prisma.affiliate.findUnique({ where: { id: newMaster }, select: { masterId: true } });
    if (!m)
      return { ok: false, status: 400, error: 'The partner chosen for the sub-affiliates was not found' };
  }
  const reason = `Master deleted: ${input.reason}`.slice(0, 500);
  const subIds = (
    await prisma.affiliate.findMany({ where: { masterId: input.affiliateId }, select: { id: true } })
  ).map((s) => s.id);

  // Sub-affiliates first, each with their own subtree; then the partner leaves the tree
  await prisma.$transaction(
    async (tx) => {
      for (const id of subIds)
        await setMaster(tx, { affiliateId: id, masterId: newMaster, reason, by: input.actorId });
      // Their codes would otherwise turn into codes for everyone (the code's partner is cleared)
      await tx.coupon.updateMany({
        where: { affiliateId: input.affiliateId },
        data: { isActive: false, expiresAt: new Date() },
      });
      if (p.mode === 'delete') {
        await setMaster(tx, { affiliateId: input.affiliateId, masterId: null, reason, by: input.actorId });
        await tx.coupon.deleteMany({ where: { affiliateId: input.affiliateId, usedCount: 0 } });
      }
    },
    { timeout: 60_000 },
  );

  if (p.mode === 'erase') {
    // Closed first (signed out everywhere, in its history), then erased
    if (p.partner.status !== 'TERMINATED') {
      const closed = await changePartnerStatus(prisma, {
        affiliateId: input.affiliateId,
        to: 'TERMINATED',
        reason: `Deleted: ${input.reason}`.slice(0, 500),
        actorId: input.actorId,
      });
      if (!closed.ok)
        return { ok: false, status: 409, error: closed.error ?? 'The partner could not be closed' };
    }
    const r = await erasePartner(input.affiliateId);
    if (!r.ok) return { ok: false, status: 409, error: r.error };
    return { ok: true, mode: 'erase', email: p.partner.email, movedSubs: subIds.length };
  }

  // Removed for good: their documents and files, then the sign-in (the partner and all of theirs
  // go with it), and their team members' sign-ins
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: input.affiliateId },
    select: { userId: true, members: { select: { userId: true } } },
  });
  try {
    await deletePartnerDocuments(input.affiliateId);
    await prisma.$transaction([
      prisma.user.deleteMany({ where: { id: { in: a.members.map((m) => m.userId) }, role: 'AFFILIATE' } }),
      prisma.user.delete({ where: { id: a.userId } }),
    ]);
  } catch (e) {
    log.error('partner could not be removed', e);
    return {
      ok: false,
      status: 409,
      error: 'Something still points to this partner, so they could not be removed. Nothing was deleted.',
    };
  }
  return { ok: true, mode: 'delete', email: p.partner.email, movedSubs: subIds.length };
}

/** The delete endpoints' work: checks the confirmation, deletes, writes the audit line */
export async function removePartnerFor(
  request: Request,
  id: string,
  d: { confirm: string; reason: string; subsTo: string },
) {
  const p = await deletePreview(id);
  if (!p) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  if (d.confirm.toUpperCase() !== p.partner.code.toUpperCase())
    return NextResponse.json({ error: 'Type the partner’s code to confirm' }, { status: 400 });
  if (d.subsTo !== 'top') {
    const outsideMaster = await denyOutOfScope(request, d.subsTo);
    if (outsideMaster) return outsideMaster;
  }
  const actorId = staffContext(request)?.userId ?? null;
  const r = await deletePartner({ affiliateId: id, actorId, reason: d.reason, subsTo: d.subsTo });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  await logAuditAction({
    request,
    actorId,
    action: r.mode === 'delete' ? 'partner.deleted' : 'partner.closed_and_erased',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: {
      referralCode: p.partner.code,
      way: r.mode,
      reason: d.reason,
      subsMovedTo: d.subsTo,
      subsMoved: r.movedSubs,
      invited: p.partner.invited,
    },
  });
  return NextResponse.json({ ok: true, mode: r.mode, email: r.email, movedSubs: r.movedSubs });
}
