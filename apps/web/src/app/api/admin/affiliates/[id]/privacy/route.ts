/**
 * A partner's personal data (SPEC SEC-7): GET downloads it as JSON, DELETE erases it. Both are
 * recorded in the audit log. Erasing asks for the partner's referral code as confirmation.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { limitByKey } from '@/lib/limits';
import { requirePermission, USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { erasePartner, exportPartnerData } from '@/lib/privacy';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
  const denied = requirePermission(request, 'privacy.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const limited = await limitByKey(request.headers.get(USER_ID_HEADER) ?? '', 'dataExport');
  if (limited) return limited;
  const data = await exportPartnerData(id);
  if (!data) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  await logAuditAction({
    request,
    action: 'privacy.partner_exported',
    objectType: 'AFFILIATE',
    objectId: id,
  });
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="personal-data-${data.profile.referralCode}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}

const EraseBody = z.object({ confirm: z.string().max(64) });

export async function DELETE(request: Request, context: Ctx) {
  const denied = requirePermission(request, 'privacy.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = EraseBody.safeParse(await request.json().catch(() => null));
  const a = await prisma.affiliate.findUnique({ where: { id }, select: { referralCode: true } });
  if (!a) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  if (!parsed.success || parsed.data.confirm.trim().toUpperCase() !== a.referralCode.toUpperCase())
    return NextResponse.json({ error: 'Type the partner’s referral code to confirm' }, { status: 400 });
  const r = await erasePartner(id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
  await logAuditAction({ request, action: 'privacy.partner_erased', objectType: 'AFFILIATE', objectId: id });
  return NextResponse.json({ ok: true });
}
