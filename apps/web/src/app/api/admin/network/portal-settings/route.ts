/**
 * What advertisers see in their own portal (NET-1) and the brand's advertiser invoices (NET-6):
 * number prefix, first number of a year, payment terms, notes and footer. Editable, audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { advertiserPortalInput, advertiserPortalSettings, audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = advertiserPortalInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const before = await advertiserPortalSettings();
  const data = { advertiserSees: parsed.data.advertiserSees, invoiceSettings: parsed.data.invoiceSettings };
  await prisma.networkSettings.upsert({
    where: { brandId: brandNow() },
    create: { brandId: brandNow(), ...data },
    update: data,
  });
  const after = await advertiserPortalSettings();
  await audit(
    request,
    'network.advertiser_portal_settings.update',
    'network_settings',
    brandNow(),
    before,
    after,
  );
  return NextResponse.json(after);
}
