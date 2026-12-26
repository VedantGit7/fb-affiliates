/** The brand's network lists (editable): advertiser statuses and the advertiser's own fields. */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { audit, bad, firstIssue, networkLists, settingsInput } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = settingsInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const before = await networkLists();
  const statuses = parsed.data.advertiserStatuses as { key: string; label: string; active: boolean }[];
  // A status in use stays (rename it instead)
  const gone = before.statuses.filter((s) => !statuses.some((n) => n.key === s.key)).map((s) => s.key);
  if (gone.length) {
    const used = await prisma.advertiser.findFirst({
      where: { status: { in: gone } },
      select: { name: true, status: true },
    });
    if (used) return bad(`${used.name} has the status “${used.status}”: give it another status first`, 409);
  }
  const data = {
    advertiserStatuses: statuses.map((s) => ({ key: s.key, label: s.label.trim(), active: s.active })),
    advertiserFields: parsed.data.advertiserFields as object[],
  };
  await prisma.networkSettings.upsert({
    where: { brandId: brandNow() },
    create: { brandId: brandNow(), ...data },
    update: data,
  });
  const after = await networkLists();
  await audit(request, 'network.settings.update', 'network_settings', brandNow(), before, after);
  return NextResponse.json(after);
}
