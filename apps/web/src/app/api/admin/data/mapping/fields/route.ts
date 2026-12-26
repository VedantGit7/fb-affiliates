/** A connector's attribution fields (SPEC MTR-7 field mapping); null goes back to the platform's. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { mergeSettings, settingsSchema } from '@/lib/integrations';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const schema = z.object({
  connectorId: z.string().min(1),
  attributionFields: settingsSchema.shape.attributionFields,
});

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'data.manage');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { connectorId, attributionFields } = parsed.data;
  const connector = await prisma.connector.findUnique({ where: { id: connectorId } });
  if (!connector) return NextResponse.json({ error: 'Connector not found' }, { status: 404 });
  await prisma.connector.update({
    where: { id: connectorId },
    data: { settings: mergeSettings(connector.settings, { attributionFields: attributionFields ?? null }) },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'connector.fields',
    objectType: 'connector',
    objectId: connectorId,
    payload: { attributionFields: attributionFields ?? null },
  });
  return NextResponse.json({ ok: true });
}
