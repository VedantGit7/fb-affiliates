/**
 * Step 4.7 against the running app and the AI simulator (SPEC BEY-18): the AI content kit.
 * Nothing leaves without the partner's tracking link and the current risk wording; made-up bad AI
 * answers (a forbidden claim, a number not in the offer, a link, no JSON) are never shown; a
 * partner cannot save a forbidden claim; with approval on only what staff approved leaves; staff
 * see everything and a withdrawn banner disappears from partners' sites. Every rule is a setting,
 * saved and audited. The settings are one row per brand, so this file puts the brand's own back.
 */

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_BRAND_ID, type ContentKitSettings as Row } from '@fb/db';
import { CONTENT_DEFAULTS } from '@fb/shared/content-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, setPartnerStatus } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const brandId = DEFAULT_BRAND_ID;
const SIM = process.env.AI_SIMULATOR_URL || 'http://127.0.0.1:4010/ai';
const run = randomBytes(3).toString('hex');
let admin: Staff;
let marketing: Staff;
let analyst: Staff;
let finance: Staff;
let risk: Staff;
let manager: Staff;
let a: Awaited<ReturnType<typeof partner>>;
let b: Awaited<ReturnType<typeof partner>>;
const pa = new TestClient();
const pb = new TestClient();
const anyone = new TestClient();
let before: Row | null = null;
let portalLanguages: string[] = [];

async function partner() {
  const p = await createTestUser({ role: 'AFFILIATE', status: 'ACTIVE' });
  if (!p.affiliate) throw new Error('No partner made');
  await prisma.user.update({
    where: { id: p.user.id },
    data: { name: `Kit ${run} ${p.affiliate.referralCode}` },
  });
  return { ...p, affiliate: p.affiliate };
}

const sim = async (p: string, json?: unknown) => {
  const res = await fetch(`${SIM}${p}`, {
    method: json === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return res.json();
};
const next = (text: string) => sim('/_sim/next', { text });
const simLog = async (): Promise<{ system: string; user: string }[]> => (await sim('/_sim/log')).requests;
const words = (o: Partial<{ headline: string; text: string; cta: string }>) =>
  JSON.stringify({ headline: '', text: '', cta: '', ...o });

const save = (section: string, value: unknown, who = admin) =>
  who.client.request('/api/admin/content-kit/settings', { method: 'PUT', json: { section, value } });
const make = (json: Record<string, unknown>, who = pa) =>
  who.request('/api/affiliate/content-kit', { json: { language: 'en', offerKey: 'two-step', ...json } });
const item = (id: string, who = pa) => who.request(`/api/affiliate/content-kit/${id}`);
const act = (id: string, action: string, who = pa) =>
  who.request(`/api/affiliate/content-kit/${id}`, { json: { action } });
const review = (id: string, action: string, note?: string, who = risk) =>
  who.client.request(`/api/admin/content-kit/items/${id}`, { json: { action, note } });
const contentRuns = () =>
  prisma.aiRun.findMany({
    where: { affiliateId: a.affiliate.id, kind: 'content' },
    orderBy: { createdAt: 'desc' },
  });
const wordingEn = CONTENT_DEFAULTS.riskWordings[0]?.text ?? '';
const rules = (o: Partial<ContentKitSettings_>) => ({
  enabled: true,
  approval: false,
  dailyLimit: 50,
  aiDailyLimit: 50,
  instructions: null,
  tones: CONTENT_DEFAULTS.tones,
  ...o,
});
type ContentKitSettings_ = typeof CONTENT_DEFAULTS;

beforeAll(async () => {
  [admin, marketing, analyst, finance, risk, manager] = await Promise.all([
    signInStaff(),
    signInStaff('marketing'),
    signInStaff('analyst'),
    signInStaff('finance'),
    signInStaff('risk'),
    signInStaff('affiliate_manager'),
  ]);
  before = await prisma.contentKitSettings.findUnique({ where: { brandId } });
  await prisma.contentKitSettings.deleteMany({ where: { brandId } });
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandId },
    select: { portalLanguages: true },
  });
  portalLanguages = brand.portalLanguages;
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages: ['en', 'es'] } });
  [a, b] = await Promise.all([partner(), partner()]);
  await prisma.user.update({ where: { id: manager.user.id }, data: { dataScope: 'ASSIGNED' } });
  await prisma.affiliate.update({ where: { id: a.affiliate.id }, data: { managerId: manager.user.id } });
  await Promise.all([pa.signIn(a.email, a.password), pb.signIn(b.email, b.password)]);
  await sim('/_sim/reset', {});
});

afterAll(async () => {
  await sim('/_sim/reset', {});
  await prisma.contentItem.deleteMany({ where: { affiliateId: { in: [a.affiliate.id, b.affiliate.id] } } });
  await prisma.aiRun.deleteMany({ where: { affiliateId: { in: [a.affiliate.id, b.affiliate.id] } } });
  await prisma.contentKitSettings.deleteMany({ where: { brandId } });
  if (before)
    await prisma.contentKitSettings.create({ data: { ...before, settings: before.settings as object } });
  await prisma.brand.update({ where: { id: brandId }, data: { portalLanguages } });
  await cleanup();
});

describe('content kit settings (editable, audited)', () => {
  it('starts off: partners cannot use it and nothing is sent to the AI', async () => {
    const r = await admin.client.request('/api/admin/content-kit/settings');
    expect(r.status).toBe(200);
    expect(r.body.settings.enabled).toBe(false);
    expect((await pa.request('/api/affiliate/content-kit')).body).toEqual({ open: false });
    expect((await make({ kind: 'social', ai: true })).status).toBe(403);
    expect(await simLog()).toHaveLength(0);
  });

  it('needs content.view to read and content.manage to change', async () => {
    expect((await finance.client.request('/api/admin/content-kit/settings')).status).toBe(403);
    expect((await analyst.client.request('/api/admin/content-kit/settings')).status).toBe(200);
    expect((await save('rules', rules({}), analyst)).status).toBe(403);
    expect((await save('rules', rules({}), risk)).status).toBe(403);
    expect((await save('rules', rules({}), marketing)).status).toBe(200);
  });

  it('refuses rules that would break what always holds', async () => {
    const low = { ...CONTENT_DEFAULTS.templates[0], text: '#22335F' };
    expect((await save('templates', { templates: [low] })).body.error).toMatch(/contrast/);
    expect(
      (await save('wording', { riskWordings: [{ language: 'es', country: null, text: 'x'.repeat(30) }] }))
        .body.error,
    ).toMatch(/English for every country/);
    expect(
      (
        await save('kinds', {
          kinds: [{ key: 'x', label: 'X', type: 'text', maxChars: null, enabled: true }],
          sizes: [{ w: 300, h: 250 }],
        })
      ).status,
    ).toBe(400);
    expect((await save('nonsense', {})).status).toBe(400);
  });

  it('saves every section and audits it with before and after', async () => {
    expect(
      (await save('rules', rules({ instructions: `Mention support in two languages ${run}` }))).status,
    ).toBe(200);
    const claims = {
      allowedClaims: {
        en: ['Keep up to 80% of the profits', 'Clear rules shown before you buy'],
        es: ['Quédate hasta con el 80% de los beneficios'],
      },
      forbiddenClaims: [...CONTENT_DEFAULTS.forbiddenClaims, { phrase: `moon ${run}`, why: 'Hype' }],
    };
    expect((await save('claims', claims)).status).toBe(200);
    const offers = [
      {
        key: 'two-step',
        active: true,
        code: 'KIT10',
        until: null,
        texts: {
          en: { title: 'Two-step challenge', details: 'A $100,000 account after two steps.' },
          es: { title: 'Desafío de dos fases', details: 'Una cuenta de $100,000 tras dos fases.' },
        },
      },
      {
        key: 'ended',
        active: true,
        code: null,
        until: '2020-01-01',
        texts: { en: { title: 'Old', details: '' } },
      },
    ];
    expect((await save('offers', { offers })).status).toBe(200);
    const r = await save('kinds', {
      kinds: CONTENT_DEFAULTS.kinds.map((k) =>
        k.key === 'x' ? { ...k, maxChars: 400, names: { es: 'Post en X' } } : k,
      ),
      sizes: CONTENT_DEFAULTS.sizes,
    });
    expect(r.status).toBe(200);
    expect(r.body.settings.kinds.find((k: { key: string }) => k.key === 'x')).toMatchObject({
      maxChars: 400,
      names: { es: 'Post en X' },
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'content.settings', objectId: brandId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit.payload).toMatchObject({ section: 'kinds' });
    expect(JSON.stringify((audit.payload as { before: unknown }).before)).toContain('"maxChars":600');
    expect(JSON.stringify((audit.payload as { after: unknown }).after)).toContain('"maxChars":400');
    // A save that changes nothing is not audited
    const n = await prisma.auditLog.count({ where: { action: 'content.settings' } });
    await save('offers', { offers });
    expect(await prisma.auditLog.count({ where: { action: 'content.settings' } })).toBe(n);
  });
});

describe('what the AI writes', () => {
  let id = '';
  it('writes from the offer and the claims only, and sends no partner details', async () => {
    await sim('/_sim/reset', {});
    const r = await make({ kind: 'social', tone: 'friendly', ai: true });
    expect(r.status).toBe(201);
    id = r.body.item.id;
    expect(r.body.item.body).toContain('Two-step challenge');
    expect(r.body.item.aiWritten).toBe(true);
    const [req] = await simLog();
    expect(req?.system).toContain(`Mention support in two languages ${run}`);
    expect(req?.system).toContain('"guaranteed profit"');
    expect(req?.system).toContain(`"moon ${run}"`);
    const input = JSON.parse(req?.user ?? '{}');
    expect(input).toMatchObject({
      task: 'content',
      language: 'en',
      offer: { code: 'KIT10' },
      tone: { label: 'Friendly' },
    });
    for (const secret of [a.email, a.affiliate.referralCode, `Kit ${run}`])
      expect(req?.user).not.toContain(secret);
    const runRow = (await contentRuns())[0];
    expect(runRow).toMatchObject({ status: 'answered', kind: 'content' });
  });

  it('always adds the tracking link and the current risk wording after the text', async () => {
    const r = await item(id);
    const out: string = r.body.item.output;
    expect(out.startsWith(r.body.item.body)).toBe(true);
    expect(out).toContain(`/r/${a.affiliate.referralCode}`);
    expect(out.endsWith(wordingEn)).toBe(true);
    // Staff change the wording: what leaves from now on has the new one
    const newWording = `Trading is risky; ${run} evaluations use simulated accounts only.`;
    await save('wording', {
      riskWordings: [{ language: 'en', country: null, text: newWording }, CONTENT_DEFAULTS.riskWordings[1]],
    });
    expect((await item(id)).body.item.output.endsWith(newWording)).toBe(true);
    // A country's own wording wins for an audience in that country
    await save('wording', {
      riskWordings: [
        ...CONTENT_DEFAULTS.riskWordings,
        { language: 'en', country: 'GB', text: `UK wording ${run} for the risk of trading.` },
      ],
    });
    const gb = await make({ kind: 'ad', ai: false, country: 'GB' });
    await pa.request(`/api/affiliate/content-kit/${gb.body.item.id}`, {
      method: 'PATCH',
      json: { body: 'Hello' },
    });
    expect((await item(gb.body.item.id)).body.item.output).toMatch(new RegExp(`UK wording ${run}`));
    expect((await item(id)).body.item.output.endsWith(wordingEn)).toBe(true);
  });

  it('never shows made-up bad answers, and keeps them as blocked', async () => {
    const bad: [string, RegExp][] = [
      [words({ text: 'Guaranteed profit with our two-step challenge.' }), /forbidden claim/],
      [words({ text: `To the moon ${run} with the two-step challenge.` }), /forbidden claim/],
      [words({ text: 'Keep 95% of the profits on a funded account.' }), /not in the offer.*95%/],
      [words({ text: 'Trade a $500k account.' }), /not in the offer.*\$500k/],
      [words({ text: 'Sign up at www.example.com today.' }), /link/],
      [words({ text: 'Write to me at someone@example.com' }), /link or an email/],
      ['Sure! Here is your post: Trade with us.', /expected form/],
      [words({ text: 'x'.repeat(2100) }), /longer than this kind/],
    ];
    const items = await prisma.contentItem.count({ where: { affiliateId: a.affiliate.id } });
    for (const [text, reason] of bad) {
      await next(text);
      const r = await make({ kind: 'social', ai: true });
      expect(r.status, text).toBe(422);
      expect(r.body.error).toMatch(/did not pass our checks/);
      expect(r.body.error).not.toMatch(/forbidden|95|500k/);
      const last = (await contentRuns())[0];
      expect(last?.status).toBe('blocked');
      expect(last?.reason).toMatch(reason);
      expect(last?.answer).toBeNull();
    }
    expect(await prisma.contentItem.count({ where: { affiliateId: a.affiliate.id } })).toBe(items);
    // The numbers that are in the offer or the claims pass
    await next(words({ text: 'Keep up to 80% of the profits on a $100,000 account. Use code KIT10.' }));
    expect((await make({ kind: 'social', ai: true })).status).toBe(201);
  });

  it('a banner needs a headline and a short button, and a refusal or error shows nothing', async () => {
    await next(words({ headline: '', cta: 'Go' }));
    expect((await make({ kind: 'banner', ai: true })).status).toBe(422);
    await next(words({ headline: 'Two-step challenge', cta: 'Start your challenge today now' }));
    expect((await make({ kind: 'banner', ai: true })).status).toBe(422);
    await sim('/_sim/next', { refuse: true });
    const r = await make({ kind: 'banner', ai: true });
    expect(r.status).toBe(422);
    expect(r.body.aiStatus).toBe('refused');
    await sim('/_sim/next', { status: 500 });
    expect((await make({ kind: 'banner', ai: true })).body.error).toMatch(/cannot write right now/);
  });

  it('refuses a language without risk wording and an offer that has ended', async () => {
    expect((await make({ kind: 'social', ai: true, language: 'fr' })).status).toBe(400);
    expect((await make({ kind: 'social', ai: true, offerKey: 'ended' })).status).toBe(400);
  });
});

describe('what partners edit', () => {
  let id = '';
  it('cannot save a forbidden claim or a text that is too long', async () => {
    id = (await make({ kind: 'x', ai: false })).body.item.id;
    const patch = (json: unknown) =>
      pa.request(`/api/affiliate/content-kit/${id}`, { method: 'PATCH', json });
    const r = await patch({ body: 'Totally RISK FREE trading!' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/not allowed: “risk-free”/);
    expect((await patch({ body: 'Sin riesgo para ti' })).body.error).toMatch(/sin riesgo/);
    expect((await patch({ body: 'y'.repeat(390) })).body.error).toMatch(/too long/);
    const ok = await patch({ body: 'My own words about the two-step challenge.' });
    expect(ok.status).toBe(200);
    expect(ok.body.item.edited).toBe(true);
    expect(ok.body.item.output.length).toBeLessThanOrEqual(400);
  });

  it('counts copies and downloads, and only of what may leave', async () => {
    expect((await act(id, 'use')).body.item.uses).toBe(1);
    expect((await item(id, pb)).status).toBe(404);
  });

  it('respects the daily limits', async () => {
    await save('rules', rules({ dailyLimit: 1 }));
    expect((await make({ kind: 'social', ai: false })).body.error).toMatch(/up to 1 pieces a day/);
    const used = (await pa.request('/api/affiliate/content-kit')).body.used.ai;
    await save('rules', rules({ aiDailyLimit: used }));
    const r = await make({ kind: 'social', ai: true });
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/AI to write up to/);
    await save('rules', rules({}));
  });
});

describe('approval, review and withdrawal', () => {
  let banner = '';
  let file = '';
  it('a banner is drawn from our template with the logo file as it is', async () => {
    const r = await make({ kind: 'banner', ai: true, templateKey: 'light', size: '300x250' });
    expect(r.status).toBe(201);
    banner = r.body.item.id;
    const svg = await pa.request(`/api/affiliate/content-kit/${banner}/banner?size=300x250&download=1`);
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-type')).toMatch(/image\/svg\+xml/);
    expect(svg.headers.get('content-security-policy')).toMatch(/sandbox/);
    file = svg.body;
    const logo = readFileSync(
      path.join(process.cwd(), 'public/brand/fundedbeyond-lockup-navy-registered.svg'),
    ).toString('base64');
    expect(file).toContain(`data:image/svg+xml;base64,${logo}`);
    expect(file.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain(wordingEn);
    expect(file).toContain(`/r/${a.affiliate.referralCode}`);
    expect(file).not.toMatch(/<script|on\w+=/i);
    expect((await anyone.request(`/ck/${banner}?size=300x250`)).status).toBe(200);
    expect((await anyone.request(`/ck/${banner}?size=301x250`)).status).toBe(404);
  });

  it('with approval on, nothing leaves until staff approve it', async () => {
    await save('rules', rules({ approval: true }));
    const it_ = (await item(banner)).body.item;
    expect(it_.mayLeave).toBe(false);
    expect(it_.embed).toBeNull();
    expect((await act(banner, 'use')).status).toBe(403);
    expect(
      (await pa.request(`/api/affiliate/content-kit/${banner}/banner?size=300x250&download=1`)).status,
    ).toBe(403);
    expect((await pa.request(`/api/affiliate/content-kit/${banner}/banner?size=300x250`)).body).toContain(
      'PREVIEW',
    );
    expect((await anyone.request(`/ck/${banner}?size=300x250`)).status).toBe(404);
    expect((await act(banner, 'submit')).body.item.status).toBe('PENDING');
    const list = await risk.client.request('/api/admin/content-kit/items?status=PENDING');
    expect(list.body.pending).toBeGreaterThanOrEqual(1);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(banner);
    expect((await review(banner, 'approve', undefined, analyst)).status).toBe(403);
    expect((await review(banner, 'reject')).status).toBe(400);
    expect((await review(banner, 'approve')).body.status).toBe('APPROVED');
    expect((await item(banner)).body.item.embed).toContain(`/ck/${banner}?size=300x250`);
    expect((await anyone.request(`/ck/${banner}?size=300x250`)).status).toBe(200);
    // An edit after approval needs approval again
    await pa.request(`/api/affiliate/content-kit/${banner}`, {
      method: 'PATCH',
      json: { headline: 'Two steps, one funded account' },
    });
    expect((await item(banner)).body.item.status).toBe('DRAFT');
    expect((await anyone.request(`/ck/${banner}?size=300x250`)).status).toBe(404);
    await act(banner, 'submit');
    await review(banner, 'approve');
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'content.approve', objectId: banner },
    });
    expect(audit.payload).toMatchObject({ before: 'PENDING', after: 'APPROVED' });
  });

  it('a rejected piece goes back with the note', async () => {
    const t = (await make({ kind: 'ad', ai: true })).body.item.id;
    await act(t, 'submit');
    expect((await review(t, 'reject', 'Say which offer it is')).body.status).toBe('REJECTED');
    const r = (await item(t)).body.item;
    expect(r).toMatchObject({
      status: 'REJECTED',
      reviewNote: 'Say which offer it is',
      mayLeave: false,
      output: null,
    });
  });

  it('staff can withdraw anything; a withdrawn banner disappears from partners’ sites', async () => {
    expect((await review(banner, 'withdraw')).status).toBe(400);
    expect((await review(banner, 'withdraw', 'The offer changed')).body.status).toBe('WITHDRAWN');
    expect((await anyone.request(`/ck/${banner}?size=300x250`)).status).toBe(404);
    expect((await act(banner, 'use')).status).toBe(409);
    const edit = await pa.request(`/api/affiliate/content-kit/${banner}`, {
      method: 'PATCH',
      json: { headline: 'Back again' },
    });
    expect(edit.status).toBe(409);
    expect((await item(banner)).body.item).toMatchObject({
      status: 'WITHDRAWN',
      reviewNote: 'The offer changed',
      embed: null,
    });
    expect(await prisma.auditLog.count({ where: { action: 'content.withdraw', objectId: banner } })).toBe(1);
  });

  it('staff see what partners removed, within their data scope', async () => {
    const t = (await make({ kind: 'ad', ai: false })).body.item.id;
    expect((await pa.request(`/api/affiliate/content-kit/${t}`, { method: 'DELETE' })).status).toBe(200);
    expect((await item(t)).status).toBe(404);
    const removed = await admin.client.request('/api/admin/content-kit/items?status=REMOVED');
    expect(removed.body.items.map((i: { id: string }) => i.id)).toContain(t);
    await save('rules', rules({ approval: false }));
    const bItem = (await make({ kind: 'ad', ai: false }, pb)).body.item.id;
    const mine = await manager.client.request('/api/admin/content-kit/items');
    const ids = mine.body.items.map((i: { id: string }) => i.id);
    expect(ids).not.toContain(bItem);
    expect(ids.length).toBeGreaterThan(0);
    expect((await manager.client.request(`/api/admin/content-kit/items/${bItem}`)).status).toBe(404);
    expect((await admin.client.request(`/api/admin/content-kit/items/${bItem}`)).status).toBe(200);
    const detail = await admin.client.request(`/api/admin/content-kit/items/${banner}`);
    expect(detail.body.run.aiText).toContain('headline');
  });

  it('the AI history shows content requests with their cost', async () => {
    const r = await admin.client.request('/api/admin/ai/runs?kind=content');
    expect(r.status).toBe(200);
    expect(r.body.runs.every((x: { kind: string }) => x.kind === 'content')).toBe(true);
  });
});

describe('privacy', () => {
  it('the export includes what the partner made, and erasure removes it', async () => {
    const r = await pa.request('/api/affiliate/privacy');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).toContain('contentKit');
    expect(JSON.stringify(r.body)).toContain('My own words about the two-step challenge.');
    const { erasePartner } = await import('../../src/lib/privacy');
    await setPartnerStatus(b.user.id, 'TERMINATED');
    const done = await erasePartner(b.affiliate.id);
    expect(done.ok).toBe(true);
    expect(await prisma.contentItem.count({ where: { affiliateId: b.affiliate.id } })).toBe(0);
  });
});
