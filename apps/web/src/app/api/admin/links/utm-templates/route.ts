/** Adds a brand UTM template partners can use in the link builder (BEY-8). */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { utmTemplateInput } from '@/lib/marketing-input';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const parsed = utmTemplateInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  if ((await prisma.utmTemplate.count({ where: { brandId: brandNow(), affiliateId: null } })) >= 50)
    return NextResponse.json({ error: 'At most 50 brand templates' }, { status: 400 });
  const t = await prisma.utmTemplate.create({
    data: { brandId: brandNow(), ...parsed.data },
    select: { id: true },
  });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'utm_template.create',
    objectType: 'UTM_TEMPLATE',
    objectId: t.id,
    payload: parsed.data,
  });
  return NextResponse.json(t, { status: 201 });
}
