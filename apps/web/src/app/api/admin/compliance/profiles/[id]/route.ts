/** Change or delete a compliance profile (compliance.manage). The default cannot be deleted. */
import { refreshBrandCompliance } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { checkProfile, profileInput, saveProfile } from '@/lib/compliance-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const current = await prisma.complianceProfile.findFirst({
    where: { id, brandId: brandNow() },
    select: { isDefault: true },
  });
  if (!current) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  const parsed = profileInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if (current.isDefault && !parsed.data.isDefault)
    return NextResponse.json(
      { error: 'Make another profile the default first; there is always one' },
      { status: 400 },
    );
  const problem = await checkProfile(parsed.data, id);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  await saveProfile(parsed.data, id);
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'compliance.profile_changed',
    objectType: 'SETTINGS',
    objectId: id,
    payload: {
      name: parsed.data.name,
      countries: parsed.data.countries,
      isDefault: parsed.data.isDefault,
      blockSignups: parsed.data.blockSignups,
      items: parsed.data.requirements.map((r) => `${r.type}: ${r.label}${r.required ? '' : ' (optional)'}`),
    },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const { id } = await context.params;
  const p = await prisma.complianceProfile.findFirst({
    where: { id, brandId: brandNow() },
    select: { isDefault: true, name: true },
  });
  if (!p) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  if (p.isDefault)
    return NextResponse.json({ error: 'The default profile cannot be deleted' }, { status: 400 });
  await prisma.complianceProfile.delete({ where: { id } });
  await refreshBrandCompliance(prisma, brandNow());
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'compliance.profile_deleted',
    objectType: 'SETTINGS',
    objectId: id,
    payload: { name: p.name },
  });
  return NextResponse.json({ ok: true });
}
