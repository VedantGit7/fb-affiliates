/** One advertiser contact: change or remove it. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { audit, bad, contactInput, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };
const shown = (c: {
  name: string;
  email: string | null;
  phone: string | null;
  role: string | null;
  isPrimary: boolean;
}) => ({
  name: c.name,
  email: c.email,
  phone: c.phone,
  role: c.role,
  isPrimary: c.isPrimary,
});

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.advertiserContact.findUnique({ where: { id } });
  if (!before) return bad('Contact not found', 404);
  const parsed = contactInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const row = await prisma.$transaction(async (tx) => {
    if (parsed.data.isPrimary)
      await tx.advertiserContact.updateMany({
        where: { advertiserId: before.advertiserId, id: { not: id } },
        data: { isPrimary: false },
      });
    return tx.advertiserContact.update({ where: { id }, data: parsed.data });
  });
  await audit(request, 'network.contact.update', 'advertiser_contact', id, shown(before), shown(row));
  return NextResponse.json({ contact: row });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const before = await prisma.advertiserContact.findUnique({ where: { id } });
  if (!before) return bad('Contact not found', 404);
  await prisma.advertiserContact.delete({ where: { id } });
  await audit(request, 'network.contact.delete', 'advertiser_contact', id, shown(before), null);
  return NextResponse.json({ ok: true });
}
