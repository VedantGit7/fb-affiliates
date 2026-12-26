/**
 * Step 4.6 against the running app and the AI simulator (SPEC AI-1, AI-2): AI reports.
 * Made-up wrong answers (a false number, another partner's code, a placeholder or row that is not
 * in the report) never reach the reader or an inbox; the AI gets totals with placeholders instead
 * of partner names and never an email address; a partner's question only uses their own rows;
 * each setting is saved, audited and used where it should be; the limit, the off switches and
 * live AI being off stop the request before anything is sent.
 * The settings are one row per brand, so this file puts the brand's own back at the end.
 */
import { randomBytes } from 'node:crypto';
import { type AiSettings, DEFAULT_BRAND_ID } from '@fb/db';
import { refreshDailyStats } from '@fb/stats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDueAiSummaries } from '../../src/lib/ai-reports';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const brandId = DEFAULT_BRAND_ID;
const SIM = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const run = randomBytes(3).toString('hex');
const WRONG = 987_654_321;
let admin: Staff;
let manager: Staff;
let analyst: Staff;
let marketing: Staff;
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
const pa = new TestClient();
let before: AiSettings | null = null;
let summaryId = '';

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  await prisma.user.update({
    where: { id: p.user.id },
    data: { name: `Zed ${run} ${p.affiliate.referralCode}` },
  });
  return { ...p, affiliate: p.affiliate };
}

const sim = async (path: string, json?: unknown) => {
  const res = await fetch(`${SIM}${path}`, {
    method: json === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return res.json();
};
/** The next AI answers, in order: `{}` lets the simulator answer as usual */
const next = async (...answers: unknown[]) => {
  for (const x of answers) await sim('/_sim/next', x);
};
const simLog = async (): Promise<{ system: string; user: string; betas: string | null }[]> =>
  (await sim('/_sim/log')).requests;
const settings = (json: unknown, who = admin) =>
  who.client.request('/api/admin/ai/settings', { method: 'PUT', json });
const ask = (question: string, who = admin) =>
  who.client.request('/api/admin/ai/ask', { json: { question } });
const partnerAsk = (question: string, language?: string) =>
  pa.request('/api/affiliate/ai', { json: { question, ...(language && { language }) } });
const lastRun = () => prisma.aiRun.findFirstOrThrow({ where: { brandId }, orderBy: { createdAt: 'desc' } });

beforeAll(async () => {
  [admin, manager, analyst, marketing] = await Promise.all([
    signInStaff(),
    signInStaff('affiliate_manager'),
    signInStaff('analyst'),
    signInStaff('marketing'),
  ]);
  before = await prisma.aiSettings.findUnique({ where: { brandId } });
  await prisma.aiSettings.deleteMany({ where: { brandId } });
  [a, b] = await Promise.all([partner(), partner()]);
  // The manager sees partner A only
  await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
  await prisma.affiliate.update({ where: { id: a.affiliate.id }, data: { managerId: manager.user.id } });
  // A: three clicks from Germany and two from Spain; B: four from Germany; all an hour ago
  const t = new Date(Date.now() - 3_600_000);
  await prisma.click.createMany({
    data: [
      ...Array.from({ length: 3 }, () => ({ affiliateId: a.affiliate.id, country: 'DE', createdAt: t })),
      ...Array.from({ length: 2 }, () => ({ affiliateId: a.affiliate.id, country: 'ES', createdAt: t })),
      ...Array.from({ length: 4 }, () => ({ affiliateId: b.affiliate.id, country: 'DE', createdAt: t })),
    ],
  });
  const day = (d: Date) => d.toISOString().slice(0, 10);
  await refreshDailyStats(prisma, {
    range: {
      from: day(new Date(Date.now() - 2 * 86_400_000)),
      to: day(new Date(Date.now() + 2 * 86_400_000)),
    },
  });
  await pa.signIn(a.email, a.password);
  await sim('/_sim/reset', {});
});

afterAll(async () => {
  await sim('/_sim/reset', {});
  const mine = [admin, manager, analyst, marketing].map((s) => s.user.id);
  await prisma.emailMessage.deleteMany({ where: { kind: 'ai_summary', userId: { in: mine } } });
  await prisma.aiRun.deleteMany({
    where: { OR: [{ userId: { in: mine } }, { affiliateId: { in: [a.affiliate.id, b.affiliate.id] } }] },
  });
  await prisma.aiRun.deleteMany({ where: { summary: { ownerId: { in: mine } } } });
  await prisma.aiSummary.deleteMany({ where: { ownerId: { in: mine } } });
  await prisma.click.deleteMany({ where: { affiliateId: { in: [a.affiliate.id, b.affiliate.id] } } });
  await prisma.aiSettings.deleteMany({ where: { brandId } });
  if (before) await prisma.aiSettings.create({ data: before });
  await cleanup();
});

describe('AI settings (editable, audited)', () => {
  it('starts off with the simulator, and nothing is answered while it is off', async () => {
    const r = await admin.client.request('/api/admin/ai/settings');
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({ enabled: false, provider: 'simulator', partnerQuestions: false });
    expect(r.body.liveAllowed).toBe(false);
    expect(r.body.models.map((m: { id: string }) => m.id)).toContain('claude-opus-5-5');
    expect((await ask('How many clicks last week?')).status).toBe(409);
    expect((await pa.request('/api/affiliate/ai')).body.open).toBe(false);
    expect((await partnerAsk('How many clicks did I get?')).status).toBe(403);
    expect(await simLog()).toHaveLength(0);
  });

  it('needs ai.view to read and ai.manage to change', async () => {
    expect((await marketing.client.request('/api/admin/ai/settings')).status).toBe(403);
    expect((await analyst.client.request('/api/admin/ai/settings')).status).toBe(200);
    expect((await settings({ enabled: true }, analyst)).status).toBe(403);
    expect((await settings({ model: 'not a model!' })).status).toBe(400);
  });

  it('saves each setting and audits it with before and after', async () => {
    const r = await settings({
      enabled: true,
      partnerQuestions: true,
      model: 'claude-sonnet-5-5',
      inputPriceCents: 200,
      outputPriceCents: 1000,
      monthlyLimitCents: 2500,
      instructions: `Call challenges evaluations ${run}`,
    });
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({
      enabled: true,
      partnerQuestions: true,
      model: 'claude-sonnet-5-5',
      monthlyLimitCents: 2500,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'ai.settings', actorId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit.payload)).toContain('claude-sonnet-5-5');
    expect(JSON.stringify(audit.payload)).toContain('"monthlyLimitCents":5000');
    expect((await pa.request('/api/affiliate/ai')).body.open).toBe(true);
  });
});

describe('Questions (AI-2)', () => {
  it('answers a staff question from a report, with the rows it used and the model and instructions set', async () => {
    const r = await ask('Which country brought the most clicks in the last 30 days?');
    expect(r.status).toBe(200);
    expect(r.body.status, r.body.reason).toBe('answered');
    expect(r.body.report.key).toBe('countries');
    expect(r.body.answer).toMatch(/\[R1\]/);
    expect(r.body.rows.length).toBeGreaterThan(0);
    expect(r.body.figures.length).toBeGreaterThan(0);
    const log = await simLog();
    expect(log).toHaveLength(2);
    // The model chosen and the team's instructions reach the AI, with the fallback beta
    const run1 = await lastRun();
    expect(run1.model).toBe('claude-sonnet-5-5');
    expect(log[1]?.system).toContain(`Call challenges evaluations ${run}`);
    expect(log[1]?.betas).toContain('server-side-fallback');
    expect(run1.costMillicents).toBeGreaterThan(0);
  });

  it('sends totals with placeholders, never partner names, codes or emails', async () => {
    await sim('/_sim/reset', {});
    const r = await ask('Which partners brought the most clicks in the last 30 days?', manager);
    expect(r.body.status, r.body.reason).toBe('answered');
    expect(r.body.report.key).toBe('affiliates');
    // The manager sees partner A only, and the answer names A for real
    expect(r.body.rows).toHaveLength(1);
    expect(r.body.rows[0].cells.join(' ')).toContain(a.affiliate.referralCode);
    expect(r.body.answer).toContain(a.affiliate.referralCode);
    const sent = (await simLog()).map((l) => l.user).join('\n');
    expect(sent).toContain('{{PARTNER_1}}');
    for (const p of [a, b]) {
      expect(sent).not.toContain(p.affiliate.referralCode);
      expect(sent).not.toContain(p.email);
    }
    expect(sent).not.toContain(`Zed ${run}`);
    expect(sent).not.toMatch(/@/);
  });

  it('blocks an answer with a number that is not in the report', async () => {
    await next({}, { text: `Germany brought ${WRONG.toLocaleString('en-US')} clicks [R1].` });
    const r = await ask('Which country brought the most clicks in the last 30 days?');
    expect(r.body.status, r.body.reason).toBe('blocked');
    expect(r.body.answer).toBeNull();
    expect(r.body.reason).toContain('987,654,321');
    const saved = await lastRun();
    expect(saved.answer).toBeNull();
    expect(saved.aiText).toContain('987,654,321');
    // A wrong percentage too, beside right numbers
    await next({}, { text: 'Clicks rose by 4,321.5% [R1].' });
    expect((await ask('How did clicks change in the last 30 days?')).body.status).toBe('blocked');
  });

  it('blocks a placeholder or row that is not in the report', async () => {
    await next({}, { text: 'The top partner was {{PARTNER_99}} [R1].' });
    const r1 = await ask('Which partners brought the most clicks in the last 30 days?', manager);
    expect(r1.body.status, r1.body.reason).toBe('blocked');
    expect(r1.body.reason).toContain('{{PARTNER_99}}');
    await next({}, { text: 'Most clicks came from the row [R99].' });
    const r2 = await ask('Which country brought the most clicks in the last 30 days?');
    expect(r2.body.status, r2.body.reason).toBe('blocked');
    expect(r2.body.reason).toContain('row');
  });

  it('blocks another partner’s code or name for a reader who may not see them', async () => {
    await next({}, { text: `Partner ${b.affiliate.referralCode} did better [R1].` });
    const r = await ask('Which partners brought the most clicks in the last 30 days?', manager);
    expect(r.body.status, r.body.reason).toBe('blocked');
    expect(r.body.reason).toContain('may not see');
    expect(JSON.stringify(r.body)).not.toContain(b.affiliate.referralCode);
  });

  it('answers a partner from their own rows only, and blocks other partners’ data', async () => {
    await sim('/_sim/reset', {});
    const r = await partnerAsk('Which country brought me the most clicks in the last 30 days?', 'es');
    expect(r.status).toBe(200);
    expect(r.body.status, r.body.reason).toBe('answered');
    expect(r.body.report.key).toBe('countries');
    const clicks = r.body.figures.find((f: { key: string }) => f.key === 'clicks');
    expect(clicks.display).toBe('5');
    expect(r.body.rows.map((x: { cells: string[] }) => x.cells[0])).toEqual(['DE']);
    expect(r.body.rows[0].cells).toContain('3');
    // The partner's language reaches the AI
    expect((await simLog())[1]?.system).toContain('Spanish');
    // B's four clicks from Germany would make a true staff number but not a true partner one
    await next({}, { text: 'Germany brought 7 clicks [R1].' });
    const wrong = await partnerAsk('Which country brought me the most clicks in the last 30 days?');
    expect(wrong.body.status, wrong.body.reason).toBe('blocked');
    expect(wrong.body.reason).toBeNull();
    await next(
      {},
      { text: `You did better than ${b.email.split('@')[0]} and ${b.affiliate.referralCode} [R1].` },
    );
    const leak = await partnerAsk('Which country brought me the most clicks in the last 30 days?');
    expect(leak.body.status, leak.body.reason).toBe('blocked');
    expect(JSON.stringify(leak.body)).not.toContain(b.affiliate.referralCode);
    expect((await lastRun()).reason).toContain('may not see');
    // A partner cannot pick a staff-only report: the list sent to the AI has none
    const plan = JSON.parse((await simLog()).at(-2)?.user ?? '{}');
    expect(plan.reports.map((x: { key: string }) => x.key)).not.toContain('affiliates');
  });

  it('records a refusal, a provider error and a question with an email address without answering', async () => {
    await next({}, { refuse: true });
    expect((await ask('Which country brought the most clicks in the last 30 days?')).body.status).toBe(
      'refused',
    );
    await next({ status: 500 });
    expect((await ask('Which country brought the most clicks in the last 30 days?')).body.status).toBe(
      'failed',
    );
    const count = (await simLog()).length;
    const r = await ask(`How many clicks came from ${b.email} last month?`);
    expect(r.body.status, r.body.reason).toBe('failed');
    expect((await simLog()).length).toBe(count);
  });

  it('stops at the monthly limit and while live AI is off, before anything is sent', async () => {
    const count = (await simLog()).length;
    await settings({ monthlyLimitCents: 0 });
    const r = await ask('Which country brought the most clicks in the last 30 days?');
    expect(r.body.status, r.body.reason).toBe('limit');
    await settings({ monthlyLimitCents: 2500, provider: 'anthropic' });
    const live = await ask('Which country brought the most clicks in the last 30 days?');
    expect(live.body.status, live.body.reason).toBe('off');
    expect(live.body.reason).toContain('AI_ALLOW_LIVE');
    expect((await simLog()).length).toBe(count);
    await settings({ provider: 'simulator' });
  });

  it('closes questions to staff or partners when switched off', async () => {
    await settings({ staffQuestions: false, partnerQuestions: false });
    expect((await ask('Which country brought the most clicks?')).status).toBe(403);
    expect((await pa.request('/api/affiliate/ai')).body.open).toBe(false);
    expect((await partnerAsk('Which country brought me the most clicks?')).status).toBe(403);
    await settings({ staffQuestions: true, partnerQuestions: true });
    expect(
      (await marketing.client.request('/api/admin/ai/ask', { json: { question: 'Hello there' } })).status,
    ).toBe(403);
  });
});

describe('Privacy', () => {
  it('puts a partner’s questions in their data export', async () => {
    const r = await pa.request('/api/affiliate/privacy');
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.body);
    expect(text).toContain('aiQuestions');
    expect(text).toContain('Which country brought me the most clicks');
  });
});

describe('Scheduled summaries (AI-1)', () => {
  const base = () => ({
    name: `Weekly countries ${run}`,
    report: 'countries',
    period: '30d',
    measures: ['clicks'],
    tone: 'formal',
    length: 'long',
    instructions: `Start with Spain ${run}`,
    recipientIds: [admin.user.id],
    frequency: 'WEEKLY',
    dayOfPeriod: 1,
    hourUtc: 6,
  });

  it('needs ai.manage and the full data scope', async () => {
    expect((await analyst.client.request('/api/admin/ai/summaries', { json: base() })).status).toBe(403);
    expect((await manager.client.request('/api/admin/ai/summaries')).status).toBe(403);
    const bad = await admin.client.request('/api/admin/ai/summaries', {
      json: { ...base(), recipientIds: [a.user.id] },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.field).toBe('recipientIds');
  });

  it('is created and audited, and Run now writes, checks and emails it with its tone and length', async () => {
    const r = await admin.client.request('/api/admin/ai/summaries', { json: base() });
    expect(r.status).toBe(201);
    summaryId = r.body.summary.id;
    expect(await prisma.auditLog.count({ where: { action: 'ai.summary.create', objectId: summaryId } })).toBe(
      1,
    );
    await sim('/_sim/reset', {});
    const now = await admin.client.request(`/api/admin/ai/summaries/${summaryId}/run`, { json: {} });
    expect(now.status).toBe(200);
    expect(now.body.status, now.body.reason).toBe('sent');
    const log = await simLog();
    expect(log).toHaveLength(1);
    expect(log[0]?.system).toContain(`Start with Spain ${run}`);
    expect(log[0]?.system).toMatch(/formal/i);
    expect(JSON.parse(log[0]?.user ?? '{}').data.figures.map((f: { key: string }) => f.key)).toEqual([
      'clicks',
    ]);
    const mail = await prisma.emailMessage.findFirstOrThrow({
      where: { kind: 'ai_summary', userId: admin.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(mail.toEmail).toBe(admin.email);
    expect(JSON.stringify(mail.data)).toContain('[R1]');
  });

  it('never sends a summary with a wrong number', async () => {
    const mails = await prisma.emailMessage.count({ where: { kind: 'ai_summary', userId: admin.user.id } });
    await next({ text: `Clicks came to ${WRONG} in the period [R1].` });
    const r = await admin.client.request(`/api/admin/ai/summaries/${summaryId}/run`, { json: {} });
    expect(r.body.status, r.body.reason).toBe('blocked');
    expect(await prisma.emailMessage.count({ where: { kind: 'ai_summary', userId: admin.user.id } })).toBe(
      mails,
    );
    const list = await admin.client.request('/api/admin/ai/summaries');
    const s = list.body.summaries.find((x: { id: string }) => x.id === summaryId);
    expect(s.lastStatus).toBe('blocked');
    const runs = await admin.client.request(`/api/admin/ai/runs?summary=${summaryId}`);
    expect(runs.body.runs[0].status).toBe('blocked');
    expect(runs.body.runs[0].answer).toBeNull();
    expect(runs.body.runs[0].checks.some((c: { ok: boolean }) => !c.ok)).toBe(true);
  });

  it('runs when due on its schedule, and a change is audited and used', async () => {
    const patch = await admin.client.request(`/api/admin/ai/summaries/${summaryId}`, {
      method: 'PATCH',
      json: { tone: 'friendly', length: 'short' },
    });
    expect(patch.status).toBe(200);
    expect(patch.body.summary).toMatchObject({ tone: 'friendly', length: 'short' });
    await prisma.aiSummary.update({
      where: { id: summaryId },
      data: { nextRunAt: new Date(Date.now() - 60_000) },
    });
    await sim('/_sim/reset', {});
    const r = await runDueAiSummaries(prisma, { ids: [summaryId] });
    expect(r).toEqual({ ran: 1, sent: 1 });
    expect((await simLog())[0]?.system).toMatch(/friendly/i);
    const s = await prisma.aiSummary.findUniqueOrThrow({ where: { id: summaryId } });
    expect(s.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    expect(await prisma.auditLog.count({ where: { action: 'ai.summary.update', objectId: summaryId } })).toBe(
      1,
    );
  });

  it('skips while AI reports are off, and is archived rather than deleted once it has run', async () => {
    await settings({ enabled: false });
    const off = await admin.client.request(`/api/admin/ai/summaries/${summaryId}/run`, { json: {} });
    expect(off.body.status, off.body.reason).toBe('off');
    await settings({ enabled: true });
    const del = await admin.client.request(`/api/admin/ai/summaries/${summaryId}`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    const s = await prisma.aiSummary.findUniqueOrThrow({ where: { id: summaryId } });
    expect(s.archivedAt).not.toBeNull();
    expect(s.isActive).toBe(false);
  });
});

describe('Erasure', () => {
  it('clears a partner’s questions and answers when they are erased, keeping the cost', async () => {
    const before = await prisma.aiRun.findMany({ where: { affiliateId: a.affiliate.id } });
    expect(before.some((r) => r.question)).toBe(true);
    await setPartnerStatus(a.user.id, 'TERMINATED');
    const r = await admin.client.request(`/api/admin/affiliates/${a.affiliate.id}/privacy`, {
      method: 'DELETE',
      json: { confirm: a.affiliate.referralCode },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await prisma.aiRun.findMany({ where: { affiliateId: a.affiliate.id } });
    expect(after.every((x) => x.question === null && x.answer === null && x.aiText === null)).toBe(true);
    expect(after.reduce((n, x) => n + x.costMillicents, 0)).toBe(
      before.reduce((n, x) => n + x.costMillicents, 0),
    );
  });
});
