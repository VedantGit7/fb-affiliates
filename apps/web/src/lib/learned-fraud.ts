/**
 * The learned fraud score's staff view (BEY-11): the settings, the trained models with whether
 * each could be switched on, how many sales staff decided, and how the scores compare with their
 * decisions. The engine does the work (@fb/engine learned-fraud).
 */
import { compareWithStaff, decidedCounts, learnedContext } from '@fb/engine';
import {
  cannotSwitchOn,
  DEFAULT_LEARNED_SETTINGS,
  LEARNED_LIMITS,
  MIN_TO_TRAIN,
  SIGNALS,
} from '@fb/shared/learned-fraud';
import { prisma } from '@/lib/prisma';

export async function learnedView(brandId: string) {
  const [ctx, row, models, counts] = await Promise.all([
    learnedContext(prisma, brandId),
    prisma.learnedFraudSettings.findUnique({ where: { brandId } }),
    prisma.fraudModel.findMany({
      where: { brandId },
      orderBy: { version: 'desc' },
      take: 50,
      include: { trainedBy: { select: { name: true } } },
    }),
    decidedCounts(prisma, brandId),
  ]);
  const activeId = row?.activeModelId ?? null;
  return {
    settings: ctx.settings,
    defaults: DEFAULT_LEARNED_SETTINGS,
    limits: LEARNED_LIMITS,
    minToTrain: MIN_TO_TRAIN,
    signals: Object.entries(SIGNALS).map(([key, s]) => ({ key, label: s.label, help: s.help })),
    activeModelId: activeId,
    lastTriedAt: row?.lastTriedAt ?? null,
    lastResult: row?.lastResult ?? null,
    counts,
    models: models.map((m) => ({
      id: m.id,
      version: m.version,
      trigger: m.trigger,
      trainedBy: m.trainedBy?.name ?? null,
      signals: m.signals,
      confirmed: m.confirmed,
      cleared: m.cleared,
      heldBack: m.heldBack,
      modelRank: m.modelRank,
      rulesRank: m.rulesRank,
      createdAt: m.createdAt,
      active: m.id === activeId,
      cannotSwitchOn: cannotSwitchOn(m, ctx.settings),
    })),
    comparison: activeId ? await compareWithStaff(prisma, brandId, activeId) : null,
  };
}
