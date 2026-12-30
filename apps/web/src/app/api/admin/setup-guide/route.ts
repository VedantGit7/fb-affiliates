/**
 * The owner's first steps on the dashboard (4.105, 6.68). Reading needs settings.view; marking a
 * step done (or not) and hiding or showing the list needs settings.manage. Steps the data shows as
 * done stay done whatever is marked.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import {
  detectSetup,
  readGuideState,
  SETUP_STEP_KEYS,
  SETUP_STEPS,
  type SetupStepKey,
} from '@/lib/setup-guide';

async function view(request: NextRequest) {
  const brandId = brandNow();
  const [brand, auto] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { setupGuide: true } }),
    detectSetup(brandId),
  ]);
  const state = readGuideState(brand.setupGuide);
  const steps = SETUP_STEPS.map((s) => ({
    key: s.key,
    title: s.title,
    text: s.text,
    href: s.href,
    canOpen: can(request, s.needs),
    auto: auto[s.key],
    marked: state.done.includes(s.key),
    done: auto[s.key] || state.done.includes(s.key),
  }));
  return {
    hidden: state.hidden,
    canManage: can(request, 'settings.manage'),
    done: steps.filter((s) => s.done).length,
    total: steps.length,
    steps,
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  return NextResponse.json(await view(request));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = z
    .object({
      hidden: z.boolean().optional(),
      step: z.enum(SETUP_STEP_KEYS as [SetupStepKey, ...SetupStepKey[]]).optional(),
      done: z.boolean().optional(),
    })
    .strict()
    .refine((b) => b.hidden !== undefined || (b.step !== undefined && b.done !== undefined))
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      {
        error: `Send { hidden: true | false } or { step: ${SETUP_STEP_KEYS.join(' | ')}, done: true | false }`,
      },
      { status: 400 },
    );
  const brandId = brandNow();
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { setupGuide: true },
  });
  const state = readGuideState(brand.setupGuide);
  const { hidden, step, done } = parsed.data;
  if (hidden !== undefined) state.hidden = hidden;
  if (step) state.done = done ? [...new Set([...state.done, step])] : state.done.filter((k) => k !== step);
  await prisma.brand.update({ where: { id: brandId }, data: { setupGuide: { ...state } } });
  await logAuditAction({
    request,
    action: 'SETUP_GUIDE_CHANGED',
    objectType: 'BRAND',
    objectId: brandId,
    payload: parsed.data,
  });
  return NextResponse.json(await view(request));
}
