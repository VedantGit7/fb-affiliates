/**
 * The content kit's rules (SPEC BEY-18): on or off, approval, limits, tones, allowed and forbidden
 * claims, risk wording per language and country, offers, kinds and sizes, banner templates. Saved
 * one section at a time; every change is audited with before and after. The provider, model and
 * monthly limit are AI reports' (Admin → AI reports → Settings).
 */
import { liveAiAllowed } from '@fb/ai';
import { CONTENT_SECTIONS, type ContentSection } from '@fb/shared/content-kit';
import { type NextRequest, NextResponse } from 'next/server';
import { aiSettings } from '@/lib/ai-reports';
import { logAuditAction } from '@/lib/audit';
import { kitSettings } from '@/lib/content-kit';
import { sectionInput } from '@/lib/content-kit-input';
import { currentBrandId } from '@/lib/current-brand';
import { offeredLanguages } from '@/lib/languages';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

/** JSON with its keys sorted: the database keeps objects' keys in its own order */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q)))
      : x,
  );
}

async function view(brandId: string) {
  const ai = await aiSettings(prisma, brandId);
  return {
    settings: await kitSettings(prisma, brandId),
    languages: ['en', ...(await offeredLanguages())],
    ai: { provider: ai.provider, model: ai.model, live: liveAiAllowed() },
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'content.view');
  if (denied) return denied;
  return NextResponse.json(await view(currentBrandId(request)));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'content.manage');
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { section?: string; value?: unknown } | null;
  const section = body?.section as ContentSection;
  if (!CONTENT_SECTIONS.includes(section))
    return NextResponse.json({ error: 'Choose what to save' }, { status: 400 });
  const parsed = sectionInput[section].safeParse(body?.value);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json(
      { error: i?.message ?? 'Invalid settings', field: i?.path.join('.') },
      { status: 400 },
    );
  }
  const brandId = currentBrandId(request);
  const current = await kitSettings(prisma, brandId);
  const after = parsed.data as Record<string, unknown>;
  const before = Object.fromEntries(Object.keys(after).map((k) => [k, current[k as keyof typeof current]]));
  const changed = Object.keys(after).filter((k) => stable(before[k]) !== stable(after[k]));
  if (changed.length) {
    const settings = { ...current, ...after };
    const userId = staffContext(request)?.userId ?? null;
    await prisma.contentKitSettings.upsert({
      where: { brandId },
      create: { brandId, settings: settings as object, updatedById: userId },
      update: { settings: settings as object, updatedById: userId },
    });
    await logAuditAction({
      request,
      action: 'content.settings',
      objectType: 'content_kit',
      objectId: brandId,
      payload: {
        section,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      },
    });
  }
  return NextResponse.json(await view(brandId));
}
