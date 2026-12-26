/**
 * AI reports (SPEC AI-1, AI-2; P4 step 4.6).
 *
 * - Scheduled summaries: one report of totals written up in plain language and emailed to staff,
 *   with a run history and the figures each run rested on.
 * - Questions: the AI picks one of our reports of totals (the same list the reports API and the
 *   MCP server offer, filtered by what the person may open) and a period; it never writes a
 *   query. We run the report with the asker's own access, and the answer cites the rows it used.
 *
 * What is sent: totals and the top rows only, never names, emails or payout details; partners,
 * sub-IDs and managers as placeholders (@fb/ai). What comes back is checked before anyone sees
 * it: every number must be in the report, every placeholder one we sent, every cited row a row we
 * sent, and no partner the reader may not see and no email address may appear. A text that fails
 * is kept as "blocked" with the reason and never shown or emailed. The check is not a setting.
 *
 * Spending: each request's tokens are priced with the settings' prices; a request that could take
 * the month over the limit is not made.
 */
import {
  AI_LENGTHS,
  AI_PROVIDERS,
  AI_TONES,
  AiError,
  type AiLength,
  type AiProviderKind,
  type AiTone,
  aiProvider,
  allowedNumbers,
  answerSystem,
  checkNumbers,
  citedRows,
  costMillicents,
  DEFAULT_AI_MODEL,
  display,
  emailsIn,
  estimateMillicents,
  type Facts,
  type FigureKind,
  figure,
  type NumberCheck,
  Placeholders,
  planSchema,
  planSystem,
  summarySystem,
  userMessage,
} from '@fb/ai';
import type { AiRun, AiSettings, AiSummary, Prisma, PrismaClient } from '@fb/db';
import { queueEmail } from '@fb/mail';
import { isCountry, normaliseCountry } from '@fb/shared/countries';
import { MEASURES, type NamedReport, namedReport } from '@fb/shared/reports';
import { zonedNow } from '@fb/shared/time-zone';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { withBrand } from '@/lib/brand-context';
import { staffPermissions, visibleAffiliateIdsFor } from './access';
import { resolvePeriod } from './kpis';
import { hiddenFor } from './report-columns';
import { canOpen, openableReports, type ReportCaller } from './report-kinds';
import { nextRun, SCHEDULE_PERIODS } from './report-schedules';
import { ReportError, reportQuery, runReport } from './reports';

const log = logger('ai');

type Db = PrismaClient;

/** Rows sent with a report (the top ones in the report's order). */
export const AI_ROWS = 20;
export const MAX_SUMMARIES = 50;
/** Questions one person may ask a day. */
export const MAX_QUESTIONS_PER_DAY = 50;
const LOCK_MINUTES = 10;

/** Periods a summary or a question can use: moving ones, like scheduled reports. */
export const AI_PERIODS = SCHEDULE_PERIODS;
export function periodLabel(key: string): string {
  return resolvePeriod(new URLSearchParams({ period: key })).label;
}

// ── Settings ──

export type AiSettingsView = Omit<AiSettings, 'createdAt' | 'updatedAt' | 'updatedById' | 'brandId'>;

export const AI_DEFAULTS: AiSettingsView = {
  enabled: false,
  provider: 'simulator',
  model: DEFAULT_AI_MODEL,
  inputPriceCents: 400,
  outputPriceCents: 2000,
  monthlyLimitCents: 5000,
  staffQuestions: true,
  partnerQuestions: false,
  instructions: null,
};

export async function aiSettings(db: Db, brandId: string): Promise<AiSettingsView> {
  const row = await db.aiSettings.findUnique({ where: { brandId } });
  if (!row) return { ...AI_DEFAULTS };
  const { createdAt: _c, updatedAt: _u, updatedById: _b, brandId: _id, ...view } = row;
  return view;
}

export const aiSettingsInput = z
  .object({
    enabled: z.boolean(),
    provider: z.enum(AI_PROVIDERS),
    model: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9.:_/-]{1,79}$/i, 'Enter the model’s id, such as claude-opus-5-5'),
    inputPriceCents: z.number().int().min(0).max(1_000_000),
    outputPriceCents: z.number().int().min(0).max(1_000_000),
    monthlyLimitCents: z.number().int().min(0).max(10_000_000),
    staffQuestions: z.boolean(),
    partnerQuestions: z.boolean(),
    instructions: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .transform((s) => s || null),
  })
  .partial();

/** What this brand's AI requests cost this calendar month (UTC), in thousandths of a cent. */
export async function monthSpent(db: Db, brandId: string, now = new Date()): Promise<number> {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const r = await db.aiRun.aggregate({
    where: { brandId, createdAt: { gte: from } },
    _sum: { costMillicents: true },
  });
  return r._sum.costMillicents ?? 0;
}

// ── The reports the AI may use ──

/** Reports of totals this caller may open: what a question can choose from. */
export function aiReports(c: ReportCaller): NamedReport[] {
  return openableReports(c).filter((r) => r.kind === 'grouped');
}

export interface ReportChoice {
  report: string;
  period: string;
  country?: string | null;
  measures?: string[];
}

export interface BuiltFacts {
  facts: Facts;
  placeholders: Placeholders;
  query: ReportChoice;
  /** The rows with their real labels, as the reader sees them */
  table: { columns: string[]; rows: { ref: string; cells: string[] }[] };
}

const MEASURE_META = new Map(MEASURES.map((m) => [m.key as string, m]));
const lastDay = (to: string) =>
  new Date(Date.parse(`${to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Runs a report with the caller's access and turns it into what is sent to the AI. */
export async function buildFacts(
  db: Db,
  c: ReportCaller,
  choice: ReportChoice,
  now = new Date(),
): Promise<BuiltFacts> {
  const named = namedReport(choice.report);
  if (named?.kind !== 'grouped') throw new ReportError('Choose a report of totals');
  if (!canOpen(named, c)) throw new ReportError('You do not have access to this report', 403);
  if (!AI_PERIODS.includes(choice.period)) throw new ReportError('Choose a period');
  const q = reportQuery.parse({
    report: named.key,
    period: choice.period,
    ...(choice.country && { country: choice.country }),
    ...(choice.measures?.length && { measures: choice.measures }),
    pageSize: AI_ROWS,
  });
  const r = await runReport(db, q, c.scope, now);
  // The period before, worked out like the dashboard's comparison
  const p = resolvePeriod(new URLSearchParams({ period: choice.period }), zonedNow(now, r.period.timeZone));
  const prevFrom = dayOf(p.previous.from);
  const prevTo = lastDay(dayOf(p.previous.to));
  const prev = await runReport(
    db,
    { ...q, period: 'custom', from: prevFrom, to: prevTo, pageSize: 1 },
    c.scope,
    now,
  );
  const kpis = new Map(r.kpis.map((k) => [k.key, k]));
  const meta = (key: string): { key: string; label: string; kind: FigureKind } => {
    const m = MEASURE_META.get(key) ?? kpis.get(key);
    const kind = (m?.kind ?? 'number') as FigureKind;
    return { key, label: m?.label ?? key, kind };
  };
  const figures = r.measures
    .map((k) => {
      const v = r.totals[k];
      if (v == null || !Number.isFinite(v)) return null;
      const before = prev.totals[k];
      return figure(meta(k), v, before == null ? null : before);
    })
    .filter((f) => f !== null);
  const placeholders = new Placeholders();
  const hide = (dim: string, real: string) =>
    dim === 'affiliate'
      ? placeholders.add('PARTNER', real)
      : dim === 's1'
        ? placeholders.add('SUB', real)
        : dim === 'manager'
          ? placeholders.add('MANAGER', real)
          : placeholders.scrub(real);
  const dimLabel: Record<string, string> = {
    day: 'Day',
    week: 'Week',
    month: 'Month',
    affiliate: 'Partner',
    campaign: 'Campaign',
    s1: 'Sub-ID',
    country: 'Country',
    product: 'Product',
    manager: 'Manager',
  };
  const tableRows: BuiltFacts['table']['rows'] = [];
  const rows = r.rows.map((row, i) => {
    const ref = `R${i + 1}`;
    const real = r.groupBy.map((d) => row.labels[d] ?? row.keys[d] ?? '—');
    const values = r.measures.map((k) => {
      const v = row.values[k];
      return v == null ? '—' : display(v, meta(k).kind);
    });
    tableRows.push({ ref, cells: [...real, ...values] });
    return {
      ref,
      keys: Object.fromEntries(r.groupBy.map((d, j) => [d, hide(d, real[j] ?? '—')])),
      values: Object.fromEntries(r.measures.map((k, j) => [meta(k).label, values[j] ?? '—'])),
    };
  });
  const facts: Facts = {
    report: named.key,
    title: named.label,
    period: { label: r.period.label, from: r.period.from, to: lastDay(r.period.to) },
    previousPeriod: { label: 'The period before', from: prevFrom, to: prevTo },
    figures,
    rows,
    rowsTotal: r.total,
  };
  return {
    facts,
    placeholders,
    query: {
      report: named.key,
      period: choice.period,
      country: choice.country ?? null,
      measures: r.measures,
    },
    table: {
      columns: [...r.groupBy.map((d) => dimLabel[d] ?? d), ...r.measures.map((k) => meta(k).label)],
      rows: tableRows,
    },
  };
}

// ── Who the reader may not see ──

/** Names, codes and emails of partners outside the reader's view (nothing for staff who see all). */
export async function hiddenPartners(db: Db, brandId: string, c: ReportCaller): Promise<string[]> {
  const visible = c.scope.affiliateId ? [c.scope.affiliateId] : c.scope.affiliateIds;
  if (!visible) return [];
  const others = await db.affiliate.findMany({
    where: { brandId, id: { notIn: visible } },
    select: { referralCode: true, companyName: true, user: { select: { name: true, email: true } } },
    take: 50_000,
  });
  const out = new Set<string>();
  for (const a of others)
    for (const v of [a.referralCode, a.companyName, a.user.name, a.user.email])
      if (v && v.trim().length >= 4) out.add(v.trim().toLowerCase());
  return [...out];
}

function firstLeak(text: string, hidden: readonly string[]): string | null {
  const lower = text.toLowerCase();
  for (const h of hidden) {
    let i = lower.indexOf(h);
    while (i >= 0) {
      const before = lower[i - 1];
      const after = lower[i + h.length];
      const word = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
      if (!word(before) && !word(after)) return h;
      i = lower.indexOf(h, i + 1);
    }
  }
  return null;
}

// ── One AI request ──

export interface Spend {
  inputTokens: number;
  outputTokens: number;
  costMillicents: number;
  model: string | null;
}
export const noSpend = (): Spend => ({ inputTokens: 0, outputTokens: 0, costMillicents: 0, model: null });

/**
 * One AI request within the month's limit. `on` is the feature's own switch: AI reports by
 * default; the content kit passes its own (the provider, prices and limit are shared).
 */
export async function callAi(
  db: Db,
  brandId: string,
  s: AiSettingsView,
  req: { system: string; user: string; schema?: Record<string, unknown> },
  spend: Spend,
  now: Date,
  on: { enabled: boolean; message: string } = {
    enabled: s.enabled,
    message: 'AI reports are switched off in AI reports → Settings',
  },
): Promise<string> {
  if (!on.enabled) throw new AiError('off', on.message);
  const prices = { inputCents: s.inputPriceCents, outputCents: s.outputPriceCents };
  const spent = (await monthSpent(db, brandId, now)) + spend.costMillicents;
  if (spent + estimateMillicents(req, prices) > s.monthlyLimitCents * 1000)
    throw new AiError('limit', 'This month’s AI spending limit is reached, so nothing was sent');
  // Defence in depth: nothing that looks like an email address leaves the server
  if (emailsIn(req.user).length)
    throw new AiError('invalid', 'The data to send held an email address, so nothing was sent');
  const provider = aiProvider(s.provider as AiProviderKind);
  const reply = await provider.complete({ model: s.model, ...req });
  spend.inputTokens += reply.inputTokens;
  spend.outputTokens += reply.outputTokens;
  spend.costMillicents += costMillicents(reply, prices);
  spend.model = reply.model;
  return reply.text;
}

export interface Checked {
  ok: boolean;
  reason: string | null;
  aiText: string;
  answer: string;
  numbers: NumberCheck;
  rowsUsed: number[];
}

/** Every check an AI text must pass before anyone sees it. */
export function checkText(
  aiText: string,
  built: Pick<BuiltFacts, 'facts' | 'placeholders'>,
  hidden: readonly string[],
): Checked {
  const restored = built.placeholders.restore(aiText);
  const numbers = checkNumbers(aiText, allowedNumbers(built.facts));
  const rowsUsed = citedRows(aiText);
  let reason: string | null = null;
  if (!numbers.ok) reason = `These numbers are not in the report: ${numbers.wrong.slice(0, 5).join(', ')}`;
  else if (restored.unknown.length)
    reason = `It names a partner, sub-ID or manager that is not in the report: ${restored.unknown.slice(0, 3).join(', ')}`;
  else if (rowsUsed.some((n) => n < 1 || n > built.facts.rows.length))
    reason = 'It cites a row that is not in the report';
  else if (emailsIn(restored.text).length) reason = 'It contains an email address';
  else if (firstLeak(restored.text, hidden)) reason = 'It mentions a partner the reader may not see';
  return { ok: reason === null, reason, aiText, answer: restored.text, numbers, rowsUsed };
}

export function failure(e: unknown): { status: string; reason: string } {
  if (e instanceof AiError)
    return {
      status:
        e.code === 'refused' ? 'refused' : e.code === 'off' ? 'off' : e.code === 'limit' ? 'limit' : 'failed',
      reason: e.message,
    };
  if (e instanceof ReportError) return { status: 'failed', reason: e.message };
  log.warn('AI request failed', e);
  return { status: 'failed', reason: 'Something went wrong; the AI request was not completed' };
}

async function recordRun(
  db: Db,
  data: {
    brandId: string;
    kind: 'summary' | 'question';
    summaryId?: string | null;
    userId?: string | null;
    affiliateId?: string | null;
    question?: string | null;
    built?: BuiltFacts | null;
    checked?: Checked | null;
    status: string;
    reason?: string | null;
    recipients?: string[];
    provider: string;
    spend: Spend;
    now: Date;
  },
): Promise<AiRun> {
  return db.aiRun.create({
    data: {
      brandId: data.brandId,
      kind: data.kind,
      summaryId: data.summaryId ?? null,
      userId: data.userId ?? null,
      affiliateId: data.affiliateId ?? null,
      question: data.question ?? null,
      report: data.built?.query.report ?? null,
      query: (data.built?.query ?? undefined) as Prisma.InputJsonValue | undefined,
      facts: (data.built?.facts ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
      aiText: data.checked?.aiText ?? null,
      // Only a text that passed every check is kept to be shown
      answer: data.checked?.ok ? data.checked.answer : null,
      status: data.status,
      reason: data.reason ?? data.checked?.reason ?? null,
      checks: (data.checked ? data.checked.numbers.numbers : undefined) as Prisma.InputJsonValue | undefined,
      rowsUsed: data.checked?.rowsUsed ?? [],
      recipients: data.recipients ?? [],
      provider: data.provider,
      model: data.spend.model,
      inputTokens: data.spend.inputTokens,
      outputTokens: data.spend.outputTokens,
      costMillicents: data.spend.costMillicents,
      createdAt: data.now,
    },
  });
}

// ── Questions (AI-2) ──

const planAnswer = z.object({
  report: z.string(),
  period: z.string(),
  country: z.string().nullable().optional(),
});

export interface AskInput {
  brandId: string;
  caller: ReportCaller;
  question: string;
  userId?: string | null;
  affiliateId?: string | null;
  /** The asker's portal language: the answer is written in it */
  language?: string | null;
}

/** A question answered from one report, or the reason it was not. */
export async function askQuestion(db: Db, input: AskInput, now = new Date()) {
  const s = await aiSettings(db, input.brandId);
  const partner = !!input.caller.scope.affiliateId;
  const spend = noSpend();
  const reports = aiReports(input.caller);
  let built: BuiltFacts | null = null;
  let checked: Checked | null = null;
  let status = 'answered';
  let reason: string | null = null;
  try {
    if (!reports.length) throw new ReportError('You have no reports of totals to ask about', 403);
    const keys = reports.map((r) => r.key);
    const planned = await callAi(
      db,
      input.brandId,
      s,
      {
        system: planSystem(s.instructions),
        user: userMessage({
          task: 'plan',
          question: input.question,
          reports: reports.map((r) => ({ key: r.key, label: r.label, description: r.description })),
          periods: AI_PERIODS.map((k) => ({ key: k, label: periodLabel(k) })),
        }),
        schema: planSchema(keys, AI_PERIODS),
      },
      spend,
      now,
    );
    let plan: z.infer<typeof planAnswer>;
    try {
      plan = planAnswer.parse(JSON.parse(planned));
    } catch {
      throw new AiError('invalid', 'The AI did not choose a report');
    }
    // Only a report from the list, with our checks; never anything the AI wrote itself
    if (!keys.includes(plan.report) || !AI_PERIODS.includes(plan.period))
      throw new AiError('invalid', 'The AI chose a report or period that is not on the list');
    const country = plan.country && isCountry(plan.country) ? normaliseCountry(plan.country) : null;
    built = await buildFacts(db, input.caller, { report: plan.report, period: plan.period, country }, now);
    const text = await callAi(
      db,
      input.brandId,
      s,
      {
        system: answerSystem({ instructions: s.instructions, partner, language: input.language }),
        user: userMessage({ task: 'answer', question: input.question, data: built.facts }),
      },
      spend,
      now,
    );
    checked = checkText(text, built, await hiddenPartners(db, input.brandId, input.caller));
    if (!checked.ok) {
      status = 'blocked';
      reason = checked.reason;
    }
  } catch (e) {
    ({ status, reason } = failure(e));
  }
  const run = await recordRun(db, {
    brandId: input.brandId,
    kind: 'question',
    userId: input.userId ?? null,
    affiliateId: input.affiliateId ?? null,
    question: input.question,
    built,
    checked,
    status,
    reason,
    provider: s.provider,
    spend,
    now,
  });
  return presentAnswer(run, built);
}

/** What the asker sees: the answer and the rows it used, or why there is none. */
export function presentAnswer(run: AiRun, built: BuiltFacts | null) {
  const facts = built?.facts ?? (run.facts as unknown as Facts | null);
  const used = new Set(run.rowsUsed);
  return {
    id: run.id,
    status: run.status,
    answer: run.status === 'answered' ? run.answer : null,
    reason: run.status === 'answered' ? null : run.reason,
    report: facts ? { key: facts.report, title: facts.title, period: facts.period } : null,
    figures: run.status === 'answered' ? (facts?.figures ?? []) : [],
    columns: built?.table.columns ?? [],
    rows:
      run.status === 'answered' && built
        ? built.table.rows.filter((r) => used.has(Number(r.ref.slice(1))))
        : [],
  };
}

// ── Scheduled summaries (AI-1) ──

export const summaryInput = z
  .object({
    name: z.string().trim().min(1, 'Give the summary a name').max(80),
    report: z.string().trim().max(40),
    period: z.string().refine((p) => AI_PERIODS.includes(p), 'Choose a period'),
    country: z
      .string()
      .trim()
      .nullable()
      .optional()
      .refine((c) => !c || isCountry(c), 'Choose a country from the list')
      .transform((c) => (c ? normaliseCountry(c) : null)),
    measures: z.array(z.string().max(40)).max(12).default([]),
    tone: z.enum(AI_TONES).default('plain'),
    length: z.enum(AI_LENGTHS).default('short'),
    instructions: z
      .string()
      .trim()
      .max(1000)
      .nullable()
      .optional()
      .transform((s) => s || null),
    recipientIds: z.array(z.string().max(40)).min(1, 'Choose who gets it').max(50),
    frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
    dayOfPeriod: z.number().int().min(1).max(28).nullable().optional(),
    hourUtc: z.number().int().min(0).max(23).default(6),
    isActive: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.frequency === 'WEEKLY' && (v.dayOfPeriod == null || v.dayOfPeriod > 7))
      ctx.addIssue({ code: 'custom', path: ['dayOfPeriod'], message: 'Choose a day of the week' });
    if (v.frequency === 'MONTHLY' && v.dayOfPeriod == null)
      ctx.addIssue({ code: 'custom', path: ['dayOfPeriod'], message: 'Choose a day of the month (1 to 28)' });
  });
export type SummaryInput = z.infer<typeof summaryInput>;

/** What is wrong with a summary for this brand and the person saving it, or null. */
export async function summaryProblem(
  db: Db,
  brandId: string,
  v: SummaryInput,
  c: ReportCaller,
): Promise<{ error: string; field: string } | null> {
  if (!aiReports(c).some((r) => r.key === v.report))
    return { error: 'Choose a report of totals you may open', field: 'report' };
  const known = new Set(MEASURES.filter((m) => !('hidden' in m && m.hidden)).map((m) => m.key as string));
  if (v.measures.some((m) => !known.has(m) || c.scope.hidden?.has(m)))
    return { error: 'Choose figures from the list', field: 'measures' };
  const staff = await db.user.count({
    where: { id: { in: v.recipientIds }, brandId, role: 'ADMIN', status: 'ACTIVE' },
  });
  if (staff !== new Set(v.recipientIds).size)
    return { error: 'Choose recipients from the staff list', field: 'recipientIds' };
  return null;
}

/** A staff member's access now, for a summary they own; the reason when they no longer may. */
export async function staffReportCaller(
  db: Db,
  userId: string,
  brandId: string,
  need: readonly string[],
): Promise<
  { caller: ReportCaller; ids: string[] | null; user: { name: string; email: string } } | { error: string }
> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, status: true, staffRole: true, brandId: true, email: true, name: true },
  });
  if (user?.role !== 'ADMIN' || user.status !== 'ACTIVE' || user.brandId !== brandId)
    return { error: 'The account is not active' };
  const permissions = await staffPermissions(user.staffRole);
  if (!need.every((p) => permissions.has(p as never)))
    return { error: 'The account may no longer use AI reports' };
  const ids = await visibleAffiliateIdsFor(userId);
  return {
    caller: {
      scope: {
        ...(ids && { affiliateIds: ids }),
        hidden: await hiddenFor(db, user.staffRole ?? '', user.brandId),
      },
      permissions,
    },
    ids,
    user: { name: user.name, email: user.email },
  };
}

/** Recipients who may read what the owner sees: active staff with ai.view and at least the owner's partners. */
async function allowedRecipients(db: Db, s: AiSummary, ownerIds: string[] | null) {
  const out: { id: string; name: string; email: string }[] = [];
  for (const id of s.recipientIds) {
    const r = await staffReportCaller(db, id, s.brandId, ['ai.view', 'reports.view']);
    if ('error' in r) continue;
    const covers = r.ids === null || ownerIds?.every((a) => r.ids?.includes(a));
    if (covers) out.push({ id, name: r.user.name, email: r.user.email });
  }
  return out;
}

export type SummaryOutcome = { status: string; reason: string | null; runId: string };

/** Writes a summary, checks it and emails it; `manual` ("Run now") leaves the next run where it was. */
export async function runSummary(
  db: Db,
  s: AiSummary,
  opts: { now?: Date; manual?: boolean; userId?: string } = {},
): Promise<SummaryOutcome> {
  const now = opts.now ?? new Date();
  const settings = await aiSettings(db, s.brandId);
  const spend = noSpend();
  let built: BuiltFacts | null = null;
  let checked: Checked | null = null;
  let status = 'sent';
  let reason: string | null = null;
  let recipients: { id: string; name: string; email: string }[] = [];
  let stop = false;
  try {
    const owner = await staffReportCaller(db, s.ownerId, s.brandId, ['ai.manage', 'reports.view']);
    if ('error' in owner) {
      stop = true;
      throw new AiError('off', `Stopped: its owner’s ${owner.error.replace(/^The /, '').toLowerCase()}`);
    }
    built = await buildFacts(
      db,
      owner.caller,
      { report: s.report, period: s.period, country: s.country, measures: s.measures },
      now,
    );
    recipients = await allowedRecipients(db, s, owner.ids);
    if (!recipients.length)
      throw new AiError(
        'invalid',
        'None of its recipients may read it (they need AI reports and the owner’s partners)',
      );
    const text = await callAi(
      db,
      s.brandId,
      settings,
      {
        system: summarySystem({
          tone: s.tone as AiTone,
          length: s.length as AiLength,
          instructions: settings.instructions,
          extra: s.instructions,
        }),
        user: userMessage({ task: 'summary', data: built.facts }),
      },
      spend,
      now,
    );
    checked = checkText(text, built, await hiddenPartners(db, s.brandId, owner.caller));
    if (!checked.ok) {
      status = 'blocked';
      reason = checked.reason;
    }
  } catch (e) {
    if (e instanceof ReportError && e.status === 403) stop = true;
    ({ status, reason } = failure(e));
  }
  const run = await recordRun(db, {
    brandId: s.brandId,
    kind: 'summary',
    summaryId: s.id,
    userId: opts.userId ?? null,
    built,
    checked,
    status,
    reason,
    recipients: status === 'sent' ? recipients.map((r) => r.id) : [],
    provider: settings.provider,
    spend,
    now,
  });
  if (status === 'sent' && checked && built) {
    const facts = built.facts;
    for (const r of recipients)
      await queueEmail(db, {
        kind: 'ai_summary',
        to: r.email,
        userId: r.id,
        data: {
          name: r.name,
          summaryName: s.name,
          title: facts.title,
          period: `${facts.period.label} (${facts.period.from} to ${facts.period.to})`,
          text: checked.answer,
          figures: facts.figures
            .slice(0, 8)
            .map((f) => [f.label, f.change ? `${f.display} (${f.change})` : f.display]),
          url: `/admin/ai?tab=history&run=${run.id}`,
        },
        dedupeKey: opts.manual
          ? `ai:${s.id}:now:${now.toISOString()}:${r.id}`
          : `ai:${s.id}:${s.nextRunAt.toISOString()}:${r.id}`,
        now,
      });
  }
  await db.aiSummary.update({
    where: { id: s.id },
    data: {
      lockedUntil: null,
      lastRunAt: now,
      lastStatus: stop ? 'stopped' : status,
      lastError: reason?.slice(0, 500) ?? null,
      ...(stop && { isActive: false }),
      ...(!opts.manual && { nextRunAt: nextRun(s, now) }),
    },
  });
  return { status: stop ? 'stopped' : status, reason, runId: run.id };
}

/** Runs the summaries that are due (claimed, so another server skips them). */
export async function runDueAiSummaries(
  db: Db,
  opts: { now?: Date; limit?: number; ids?: string[] } = {},
): Promise<{ ran: number; sent: number }> {
  const now = opts.now ?? new Date();
  const only = opts.ids ?? null;
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE ai_summaries SET locked_until = ${new Date(now.getTime() + LOCK_MINUTES * 60_000)}
    WHERE id IN (
      SELECT id FROM ai_summaries
      WHERE is_active AND archived_at IS NULL AND next_run_at <= ${now}
        AND (locked_until IS NULL OR locked_until < ${now})
        AND (${only}::text[] IS NULL OR id = ANY(${only}::text[]))
      ORDER BY next_run_at LIMIT ${opts.limit ?? 5}
      FOR NO KEY UPDATE SKIP LOCKED
    )
    RETURNING id`;
  let sent = 0;
  for (const { id } of claimed) {
    const s = await db.aiSummary.findUnique({ where: { id } });
    if (!s) continue;
    // Each summary in its own brand (ROL-4)
    const r = await withBrand(s.brandId, () => runSummary(db, s, { now }));
    if (r.status === 'sent') sent++;
  }
  return { ran: claimed.length, sent };
}

export function presentSummary(s: AiSummary) {
  return {
    id: s.id,
    name: s.name,
    ownerId: s.ownerId,
    report: s.report,
    period: s.period,
    country: s.country,
    measures: s.measures,
    tone: s.tone,
    length: s.length,
    instructions: s.instructions,
    recipientIds: s.recipientIds,
    frequency: s.frequency,
    dayOfPeriod: s.dayOfPeriod,
    hourUtc: s.hourUtc,
    isActive: s.isActive,
    archivedAt: s.archivedAt,
    nextRunAt: s.nextRunAt,
    lastRunAt: s.lastRunAt,
    lastStatus: s.lastStatus,
    lastError: s.lastError,
  };
}

/** A run as the history shows it, with what was sent and what came back. */
export function presentRun(r: AiRun & { summary?: { name: string } | null }, who?: string | null) {
  return {
    id: r.id,
    kind: r.kind,
    createdAt: r.createdAt,
    summaryId: r.summaryId,
    summaryName: r.summary?.name ?? null,
    who: who ?? null,
    question: r.question,
    report: r.report,
    query: r.query,
    status: r.status,
    reason: r.reason,
    answer: r.answer,
    aiText: r.aiText,
    facts: r.facts,
    checks: r.checks,
    rowsUsed: r.rowsUsed,
    recipients: r.recipients,
    provider: r.provider,
    model: r.model,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costCents: r.costMillicents / 1000,
  };
}
