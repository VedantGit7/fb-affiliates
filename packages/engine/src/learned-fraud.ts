/**
 * The learned fraud score (SPEC BEY-11), on our own server: no data leaves it.
 *
 *   learnedContext(db, brandId)        the brand's settings and the model that scores sales.
 *   scoreLearned(tx, ev, rules, ctx)   scores an assessed sale. Watching: the score and its
 *                                      reasons are stored and change nothing. On: it adds up to
 *                                      `maxPoints` to the rule score and from `reviewScore` sends
 *                                      the sale to review. It never rejects a sale.
 *   trainModel(db, brandId, opts)      trains a model on the sales staff confirmed (rejected) or
 *                                      cleared (approved), measured on a fifth kept out, against
 *                                      the rules' order of the same sales.
 *   useModel / setLearnedMode          staff choose the model and switch it on or back.
 *   compareWithStaff(db, brandId)      how the stored scores compare with staff decisions.
 *   trainDueModels(db)                 the worker: brands whose model is older than they set.
 */
import type { Prisma, PrismaClient } from '@fb/db';
import { FRAUD_RULE_KEYS, fraudRuleDefinition, type RiskReason } from '@fb/shared/fraud';
import {
  type Case,
  cannotSwitchOn,
  heldOut,
  inputsOf,
  type LearnedMode,
  type LearnedSettings,
  learnedSettings,
  MIN_TO_TRAIN,
  type Model,
  pointsFor,
  rankScore,
  readModel,
  reasonsFor,
  reasonsLine,
  type SignalFacts,
  scoreOf,
  train,
} from '@fb/shared/learned-fraud';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

const DAY = 86_400_000;
const MINUTE = 60_000;
/** The reason key the learned score is stored under among the rule reasons */
export const LEARNED_KEY = 'learned';
/** Review kinds that are fraud decisions (customer quality decisions are not) */
export const FRAUD_HELD_FOR = ['score', 'high_risk_partner', 'learned'] as const;
const SALE_TYPES = ['PURCHASE', 'RESET'] as const;

export interface ActiveModel {
  id: string;
  version: number;
  signals: string[];
  model: Model;
}

export interface LearnedContext {
  settings: LearnedSettings;
  active: ActiveModel | null;
}

export async function learnedContext(db: Db, brandId: string): Promise<LearnedContext> {
  const row = await db.learnedFraudSettings.findUnique({ where: { brandId } });
  const settings = learnedSettings(
    row ? { ...row, signals: row.signals.length ? row.signals : undefined } : null,
  );
  if (!row?.activeModelId || settings.mode === 'off') return { settings, active: null };
  const m = await db.fraudModel.findFirst({ where: { id: row.activeModelId, brandId } });
  const model = m ? readModel(m.model) : null;
  return {
    settings,
    active: m && model ? { id: m.id, version: m.version, signals: m.signals, model } : null,
  };
}

const ruleLabel = (key: string) => fraudRuleDefinition(key)?.label ?? key;
const minutes = (from: Date | null | undefined, to: Date) =>
  from ? Math.max(0, (to.getTime() - from.getTime()) / MINUTE) : null;

/** The rule reasons without the learned score's own */
const ruleReasons = (raw: unknown): RiskReason[] =>
  (Array.isArray(raw) ? (raw as RiskReason[]) : []).filter((r) => r && r.key !== LEARNED_KEY);
const ruleScoreOf = (raw: unknown) =>
  Math.min(
    100,
    ruleReasons(raw).reduce((s, r) => s + (Number(r.points) || 0), 0),
  );

/** What is known about a sale when it happened, from the database */
export async function saleFacts(db: Db, eventId: string, rules: string[]): Promise<SignalFacts> {
  const ev = await db.platformEvent.findUniqueOrThrow({
    where: { id: eventId },
    select: {
      id: true,
      occurredAt: true,
      netBaseCents: true,
      isFirstPurchase: true,
      traderId: true,
      affiliateId: true,
      trader: {
        select: { country: true, signedUpAt: true, click: { select: { createdAt: true, country: true } } },
      },
      affiliate: { select: { createdAt: true } },
    },
  });
  const at = ev.occurredAt;
  const [decided, rejected, traderSales] = await Promise.all([
    ev.affiliateId
      ? db.fraudReview.count({
          where: {
            affiliateId: ev.affiliateId,
            eventId: { not: ev.id },
            status: { in: ['APPROVED', 'REJECTED'] },
            heldFor: { in: [...FRAUD_HELD_FOR] },
            decidedAt: { lt: at },
          },
        })
      : 0,
    ev.affiliateId
      ? db.fraudReview.count({
          where: {
            affiliateId: ev.affiliateId,
            eventId: { not: ev.id },
            status: 'REJECTED',
            heldFor: { in: [...FRAUD_HELD_FOR] },
            decidedAt: { lt: at },
          },
        })
      : 0,
    ev.traderId
      ? db.platformEvent.count({
          where: {
            traderId: ev.traderId,
            id: { not: ev.id },
            type: { in: [...SALE_TYPES] },
            occurredAt: { lt: at },
          },
        })
      : null,
  ]);
  const click = ev.trader?.click ?? null;
  const country = ev.trader?.country ?? null;
  return {
    rules,
    amountCents: ev.netBaseCents,
    clickMinutes: click ? minutes(click.createdAt, at) : null,
    signupMinutes: minutes(ev.trader?.signedUpAt, at),
    firstPurchase: ev.isFirstPurchase,
    countryMismatch: click?.country && country ? click.country !== country : null,
    partnerDays: ev.affiliate ? (at.getTime() - ev.affiliate.createdAt.getTime()) / DAY : null,
    partnerRejectedShare: decided ? rejected / decided : null,
    traderSales,
  };
}

export interface LearnedResult {
  score: number;
  modelId: string;
  reasons: ReturnType<typeof reasonsFor>;
  /** Only when on: the reason added to the rule score (0 points when the score is low) */
  added: RiskReason | null;
  /** Only when on: the learned score reached the review score */
  review: boolean;
}

/**
 * Scores a sale the rules just assessed and stores the score. Returns null when off or there is
 * no model. `rules` are the keys of the rules that fired.
 */
export async function scoreLearned(
  tx: Db,
  eventId: string,
  rules: string[],
  ctx: LearnedContext,
): Promise<LearnedResult | null> {
  if (ctx.settings.mode === 'off' || !ctx.active) return null;
  const facts = await saleFacts(tx, eventId, rules);
  const x = inputsOf(facts, ctx.active.signals, FRAUD_RULE_KEYS);
  const score = scoreOf(ctx.active.model, x);
  const reasons = reasonsFor(ctx.active.model, x, facts, ruleLabel);
  await tx.platformEvent.update({
    where: { id: eventId },
    data: {
      learnedScore: score,
      learnedReasons: reasons as unknown as Prisma.InputJsonArray,
      learnedModelId: ctx.active.id,
    },
  });
  if (ctx.settings.mode !== 'on')
    return { score, modelId: ctx.active.id, reasons, added: null, review: false };
  const points = pointsFor(score, ctx.settings);
  return {
    score,
    modelId: ctx.active.id,
    reasons,
    added: points
      ? {
          key: LEARNED_KEY,
          label: 'Learned fraud score',
          points,
          detail: `Scored ${score} of 100 (model ${ctx.active.version}): ${reasonsLine(reasons)}`,
        }
      : null,
    review: score >= ctx.settings.reviewScore,
  };
}

// ─── Training ────────────────────────────────────────────────────────

/** The decided fraud reviews, as cases: the facts and the rule score at the time */
async function decidedCases(db: Db, brandId: string) {
  const rows = await db.fraudReview.findMany({
    where: { brandId, status: { in: ['APPROVED', 'REJECTED'] }, heldFor: { in: [...FRAUD_HELD_FOR] } },
    select: { eventId: true, status: true, event: { select: { riskReasons: true } } },
    orderBy: { createdAt: 'asc' },
    take: 20_000,
  });
  return rows.map((r) => ({
    eventId: r.eventId,
    y: (r.status === 'REJECTED' ? 1 : 0) as 0 | 1,
    rules: ruleReasons(r.event.riskReasons).map((x) => x.key),
    ruleScore: ruleScoreOf(r.event.riskReasons),
  }));
}

/** How many sales staff confirmed and cleared, for the settings screen */
export async function decidedCounts(db: Db, brandId: string) {
  const where = { brandId, heldFor: { in: [...FRAUD_HELD_FOR] } };
  const [confirmed, cleared] = await Promise.all([
    db.fraudReview.count({ where: { ...where, status: 'REJECTED' } }),
    db.fraudReview.count({ where: { ...where, status: 'APPROVED' } }),
  ]);
  return { confirmed, cleared };
}

export type TrainResult =
  | { ok: true; modelId: string; version: number; becameActive: boolean }
  | { ok: false; reason: string };

/**
 * Trains a new model (version last + 1) on the decided sales with the signals in the settings.
 * It becomes the model that scores sales at once unless the score is on, where staff choose it.
 */
export async function trainModel(
  db: PrismaClient,
  brandId: string,
  opts: { trigger: 'staff' | 'schedule'; userId?: string | null; now?: Date },
): Promise<TrainResult> {
  const ctx = await learnedContext(db, brandId);
  const cases = await decidedCases(db, brandId);
  const confirmed = cases.filter((c) => c.y === 1).length;
  const cleared = cases.length - confirmed;
  if (confirmed < MIN_TO_TRAIN || cleared < MIN_TO_TRAIN)
    return {
      ok: false,
      reason: `Training needs at least ${MIN_TO_TRAIN} confirmed and ${MIN_TO_TRAIN} cleared sales; there are ${confirmed} and ${cleared}`,
    };
  const signals = ctx.settings.signals;
  const all: (Case & { ruleScore: number })[] = [];
  for (const c of cases) {
    const facts = await saleFacts(db, c.eventId, c.rules);
    all.push({ id: c.eventId, x: inputsOf(facts, signals, FRAUD_RULE_KEYS), y: c.y, ruleScore: c.ruleScore });
  }
  const test = all.filter((c) => heldOut(c.id));
  const model = train(all.filter((c) => !heldOut(c.id)));
  const modelRank = rankScore(test.map((c) => ({ score: scoreOf(model, c.x), y: c.y })));
  const rulesRank = rankScore(test.map((c) => ({ score: c.ruleScore, y: c.y })));
  const last = await db.fraudModel.findFirst({
    where: { brandId },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const version = (last?.version ?? 0) + 1;
  const row = await db.fraudModel.create({
    data: {
      brandId,
      version,
      trigger: opts.trigger,
      trainedById: opts.userId ?? null,
      signals,
      model: model as unknown as Prisma.InputJsonObject,
      confirmed,
      cleared,
      heldBack: test.length,
      modelRank,
      rulesRank,
      ...(opts.now ? { createdAt: opts.now } : {}),
    },
  });
  const becameActive = ctx.settings.mode !== 'on';
  await db.learnedFraudSettings.upsert({
    where: { brandId },
    create: { brandId, signals, ...(becameActive ? { activeModelId: row.id } : {}) },
    update: becameActive ? { activeModelId: row.id } : {},
  });
  return { ok: true, modelId: row.id, version, becameActive };
}

export class LearnedError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

/** Why the model cannot score sales while the score is on, with the current settings */
export async function switchOnProblems(db: Db, brandId: string, modelId: string): Promise<string[]> {
  const [m, ctx] = await Promise.all([
    db.fraudModel.findFirst({ where: { id: modelId, brandId } }),
    learnedContext(db, brandId),
  ]);
  if (!m) return ['There is no such model'];
  return cannotSwitchOn(m, ctx.settings);
}

/** Staff choose the model that scores sales (going back is choosing an older one) */
export async function useModel(db: PrismaClient, brandId: string, modelId: string) {
  const ctx = await learnedContext(db, brandId);
  const m = await db.fraudModel.findFirst({ where: { id: modelId, brandId } });
  if (!m) throw new LearnedError('There is no such model', 404);
  if (ctx.settings.mode === 'on') {
    const problems = cannotSwitchOn(m, ctx.settings);
    if (problems.length)
      throw new LearnedError(`While the score is on, the model must qualify: ${problems.join('; ')}`);
  }
  await db.learnedFraudSettings.upsert({
    where: { brandId },
    create: { brandId, activeModelId: m.id },
    update: { activeModelId: m.id },
  });
  return m;
}

/** Off, watching or on. On needs a model that qualifies; off and watching are always allowed. */
export async function setLearnedMode(db: PrismaClient, brandId: string, mode: LearnedMode) {
  if (mode === 'on') {
    const row = await db.learnedFraudSettings.findUnique({ where: { brandId } });
    if (!row?.activeModelId) throw new LearnedError('Train a model and watch it first');
    const problems = await switchOnProblems(db, brandId, row.activeModelId);
    if (problems.length) throw new LearnedError(`It cannot be switched on yet: ${problems.join('; ')}`);
  }
  await db.learnedFraudSettings.upsert({ where: { brandId }, create: { brandId, mode }, update: { mode } });
}

// ─── Comparing with staff ───────────────────────────────────────────

export interface Comparison {
  /** Decided sales that had a learned score when they were assessed */
  cases: number;
  confirmed: number;
  cleared: number;
  /** Order of confirmed above cleared: 1 perfect, 0.5 chance */
  learnedRank: number | null;
  rulesRank: number | null;
  /** At the review score: confirmed sales it would have sent, cleared ones it would have sent */
  confirmedCaught: number;
  clearedFlagged: number;
  reviewScore: number;
}

export async function compareWithStaff(db: Db, brandId: string, modelId?: string): Promise<Comparison> {
  const { settings } = await learnedContext(db, brandId);
  const rows = await db.fraudReview.findMany({
    where: {
      brandId,
      status: { in: ['APPROVED', 'REJECTED'] },
      heldFor: { in: [...FRAUD_HELD_FOR] },
      event: { learnedScore: { not: null }, ...(modelId ? { learnedModelId: modelId } : {}) },
    },
    select: { status: true, event: { select: { learnedScore: true, riskReasons: true } } },
    orderBy: { decidedAt: 'desc' },
    take: 5000,
  });
  const items = rows.map((r) => ({
    y: (r.status === 'REJECTED' ? 1 : 0) as 0 | 1,
    learned: r.event.learnedScore ?? 0,
    rules: ruleScoreOf(r.event.riskReasons),
  }));
  const confirmed = items.filter((i) => i.y === 1);
  return {
    cases: items.length,
    confirmed: confirmed.length,
    cleared: items.length - confirmed.length,
    learnedRank: rankScore(items.map((i) => ({ score: i.learned, y: i.y }))),
    rulesRank: rankScore(items.map((i) => ({ score: i.rules, y: i.y }))),
    confirmedCaught: confirmed.filter((i) => i.learned >= settings.reviewScore).length,
    clearedFlagged: items.filter((i) => i.y === 0 && i.learned >= settings.reviewScore).length,
    reviewScore: settings.reviewScore,
  };
}

// ─── The worker ──────────────────────────────────────────────────────

/**
 * Trains brands whose score is watching or on and whose last try is older than they set (0 days:
 * only when staff ask). Returns the models trained.
 */
export async function trainDueModels(db: PrismaClient, opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const rows = await db.learnedFraudSettings.findMany({
    where: { mode: { in: ['watch', 'on'] }, trainEveryDays: { gt: 0 } },
  });
  let trained = 0;
  for (const s of rows) {
    const [last] = await db.fraudModel.findMany({
      where: { brandId: s.brandId },
      orderBy: { createdAt: 'desc' },
      take: 1,
      select: { createdAt: true },
    });
    const since = Math.max(last?.createdAt.getTime() ?? 0, s.lastTriedAt?.getTime() ?? 0);
    if (now.getTime() - since < s.trainEveryDays * DAY) continue;
    const r = await trainModel(db, s.brandId, { trigger: 'schedule', now });
    if (r.ok) trained++;
    await db.learnedFraudSettings.update({
      where: { brandId: s.brandId },
      data: {
        lastTriedAt: now,
        lastResult: r.ok
          ? `Trained model ${r.version}${r.becameActive ? '; it now scores sales' : '; staff choose whether it scores sales'}`
          : r.reason.slice(0, 300),
      },
    });
  }
  return trained;
}
