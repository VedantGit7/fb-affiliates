/**
 * Compliance profiles (ONB-6): which countries each covers and what it asks for. GET needs
 * compliance.review; creating one needs compliance.manage.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { checkProfile, listProfiles, profileInput, saveProfile } from '@/lib/compliance-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const agreements = await prisma.agreement.findMany({
    orderBy: { createdAt: 'asc' },
    select: { id: true, title: true },
  });
  return NextResponse.json({ profiles: await listProfiles(), agreements });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.manage');
  if (denied) return denied;
  const parsed = profileInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const problem = await checkProfile(parsed.data, null);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const id = await saveProfile(parsed.data, null);
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId,
    action: 'compliance.profile_created',
    objectType: 'SETTINGS',
    objectId: id,
    payload: {
      name: parsed.data.name,
      countries: parsed.data.countries,
      items: parsed.data.requirements.length,
    },
  });
  return NextResponse.json({ id }, { status: 201 });
}
