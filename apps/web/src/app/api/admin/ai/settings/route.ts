/**
 * AI reports settings (SPEC AI-1, AI-2): provider, model, prices, the monthly limit, who may ask
 * and the instructions given to the AI. One row per brand; every change is audited with before
 * and after. The number check of AI texts is not a setting.
 */
import { AI_MODELS, AI_PROVIDER_LABEL, AI_PROVIDERS, liveAiAllowed } from '@fb/ai';
import { type NextRequest, NextResponse } from 'next/server';
import { aiSettings, aiSettingsInput, monthSpent } from '@/lib/ai-reports';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function view(brandId: string) {
  return {
    settings: await aiSettings(prisma, brandId),
    spentCents: (await monthSpent(prisma, brandId)) / 1000,
    liveAllowed: liveAiAllowed(),
    providers: AI_PROVIDERS.map((key) => ({ key, label: AI_PROVIDER_LABEL[key] })),
    models: AI_MODELS,
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'ai.view');
  if (denied) return denied;
  return NextResponse.json(await view(currentBrandId(request)));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'ai.manage');
  if (denied) return denied;
  const parsed = aiSettingsInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json({ error: i?.message ?? 'Invalid settings', field: i?.path[0] }, { status: 400 });
  }
  const brandId = currentBrandId(request);
  const before = await aiSettings(prisma, brandId);
  const changes = Object.fromEntries(
    Object.entries(parsed.data).filter(([k, v]) => before[k as keyof typeof before] !== v),
  );
  if (Object.keys(changes).length) {
    await prisma.aiSettings.upsert({
      where: { brandId },
      create: { brandId, ...before, ...changes, updatedById: staffContext(request)?.userId ?? null },
      update: { ...changes, updatedById: staffContext(request)?.userId ?? null },
    });
    await logAuditAction({
      request,
      action: 'ai.settings',
      objectType: 'ai_settings',
      objectId: brandId,
      payload: {
        before: Object.fromEntries(Object.keys(changes).map((k) => [k, before[k as keyof typeof before]])),
        after: changes,
      },
    });
  }
  return NextResponse.json(await view(brandId));
}
