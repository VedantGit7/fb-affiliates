/**
 * The brand's lead settings (LEAD-1): the fields of a lead and which are required, the statuses
 * advertisers report, how long names, emails and phones are kept, how recent consent must be, and
 * the consent wording. A new wording is a new version; the old ones stay as they were. Audited.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { leadSettingsInput, leadSettingsView } from '@/lib/leads';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  return NextResponse.json(await leadSettingsView());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const parsed = leadSettingsInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const v = parsed.data;
  const brandId = brandNow();
  const before = await leadSettingsView(brandId);
  const consent = Object.fromEntries(
    Object.entries(v.consent as Record<string, string>)
      .map(([k, t]) => [k, t.trim()] as const)
      .filter(([, t]) => t),
  );
  const changed = JSON.stringify(consent) !== JSON.stringify(before.consent?.texts ?? null);
  const data = {
    fields: v.fields as object,
    statuses: v.statuses as object,
    retentionDays: v.retentionDays,
    consentMaxAgeHours: v.consentMaxAgeHours,
  };
  await prisma.$transaction(async (tx) => {
    await tx.leadSettings.upsert({ where: { brandId }, create: { brandId, ...data }, update: data });
    if (changed)
      await tx.leadConsentText.create({
        data: {
          brandId,
          version: (before.consent?.version ?? 0) + 1,
          texts: consent,
          createdById: staffContext(request)?.userId ?? null,
        },
      });
  });
  const after = await leadSettingsView(brandId);
  await audit(request, 'leads.settings.update', 'lead_settings', brandId, before, after);
  return NextResponse.json(after);
}
