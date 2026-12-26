/**
 * Step 4.5 against the running app (SPEC RAF-1 to RAF-3, BEY-15): the refer-a-friend screens' API.
 * Everything is editable and used where it should be; rules count from a date and never change what
 * was earned; a second person approves them when that is on; rewards, held purchases and the report
 * stay apart from partner commissions.
 * The programme is one per brand, so this file puts the brand's own back at the end.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, type FriendProgram, type FriendRulesVersion, type Prisma } from '@fb/db';
import {
  encryptCredentials,
  friendWidgetView,
  type IngestContext,
  ingestEvent,
  settleFriendRewards,
} from '@fb/ingest';
import type { CanonicalEvent } from '@fb/platforms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma } from '../helpers/db';
import { signInStaff, TestClient } from '../helpers/http';

type Staff = Awaited<ReturnType<typeof signInStaff>>;
const brandId = DEFAULT_BRAND_ID;
const run = randomBytes(3).toString('hex');
const source = `rafa_${run}`;
const ctx: IngestContext = { brandId, source, connectorId: null, traderPlatform: 'match_trader' };
const DAY = 86_400_000;
let admin: Staff;
let second: Staff;
let marketing: Staff;
let finance: Staff;
let small = '';
let big = '';
let before: { program: FriendProgram | null; versions: FriendRulesVersion[] };
let secondPerson = false;
let n = 0;
const uid = (p: string) => `${p}-${run}-${++n}`;

const program = async (who = admin) => (await who.client.request('/api/admin/friends')).body;
const put = (json: unknown, who = admin) => who.client.request('/api/admin/friends', { method: 'PUT', json });
const act = (json: unknown, who = admin) => who.client.request('/api/admin/friends/actions', { json });
const decide = (json: unknown, who = admin) => who.client.request('/api/admin/friends/decision', { json });
const reward = (json: unknown, who = admin) => who.client.request('/api/admin/friends/rewards', { json });
const rewards = async (state: string, q = run) =>
  (await admin.client.request(`/api/admin/friends/rewards?state=${state}&q=${q}`)).body;
const audits = (action: string) =>
  prisma.auditLog.findMany({ where: { action, actorId: admin.user.id }, orderBy: { createdAt: 'desc' } });

const send = (e: Partial<CanonicalEvent> & Pick<CanonicalEvent, 'type'>) =>
  ingestEvent(
    prisma,
    { externalId: uid('ev'), occurredAt: new Date(), trader: { externalId: uid('tr') }, raw: {}, ...e },
    ctx,
  );
const buy = (trader: string, e: Partial<CanonicalEvent> = {}) =>
  send({
    type: 'PURCHASE',
    trader: { externalId: trader },
    product: { externalId: `small-${run}` },
    amountCents: 10_000,
    currency: 'USD',
    ...e,
  });
const widget = (trader: string, language = 'en') =>
  friendWidgetView(prisma, { brandId, traderExternalId: trader, platform: 'match_trader', language });
/** A trader who bought and opened the widget */
async function inviter() {
  const id = uid('inv');
  await buy(id, { occurredAt: new Date(Date.now() - 100 * DAY) });
  const { view } = await widget(id);
  return { id, code: view.code, view };
}
const friendBuys = async (code: string, e: Partial<CanonicalEvent> = {}) => {
  const id = uid('fr');
  const r = await buy(id, { attribution: { friendCode: code }, ...e });
  return { id, eventId: r.eventId };
};
const wipe = async () => {
  await prisma.friendReward.deleteMany({ where: { brandId, trader: { externalId: { contains: run } } } });
  await prisma.friendReview.deleteMany({ where: { brandId, event: { source } } });
  await prisma.friendMember.deleteMany({ where: { brandId, trader: { externalId: { contains: run } } } });
};

beforeAll(async () => {
  [admin, second, marketing, finance] = await Promise.all([
    signInStaff(),
    signInStaff(),
    signInStaff('marketing'),
    signInStaff('finance'),
  ]);
  before = {
    program: await prisma.friendProgram.findUnique({ where: { brandId } }),
    versions: await prisma.friendRulesVersion.findMany({ where: { brandId } }),
  };
  expect(
    await prisma.friendReward.count({ where: { brandId } }),
    'these tests start the programme afresh, which needs a database without real rewards',
  ).toBe(0);
  const brand = await prisma.brand.findUniqueOrThrow({ where: { id: brandId } });
  secondPerson = brand.planChangeApproval;
  await prisma.brand.update({ where: { id: brandId }, data: { planChangeApproval: false } });
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  const product = (externalId: string, priceCents: number) =>
    prisma.product.create({ data: { brandId, externalId, name: `Test ${externalId}`, priceCents } });
  small = (await product(`small-${run}`, 10_000)).id;
  big = (await product(`big-${run}`, 50_000)).id;
});
afterAll(async () => {
  await wipe();
  await prisma.platformEvent.deleteMany({ where: { source } });
  await prisma.trader.deleteMany({ where: { brandId, externalId: { contains: run } } });
  await prisma.product.deleteMany({ where: { id: { in: [small, big] } } });
  await prisma.friendRulesVersion.deleteMany({ where: { brandId } });
  await prisma.friendProgram.deleteMany({ where: { brandId } });
  if (before.program)
    await prisma.friendProgram.create({ data: before.program as Prisma.FriendProgramUncheckedCreateInput });
  for (const v of before.versions)
    await prisma.friendRulesVersion.create({ data: v as Prisma.FriendRulesVersionUncheckedCreateInput });
  await prisma.brand.update({ where: { id: brandId }, data: { planChangeApproval: secondPerson } });
  await cleanup();
  await prisma.$disconnect();
});

describe('before it starts', () => {
  it('shows an example, and cannot be switched on without saved rules', async () => {
    const p = await program();
    expect(p).toMatchObject({ enabled: false, draft: true, inForce: null, versions: [] });
    expect(p.rules.rewards[0]).toMatchObject({
      productIds: [],
      referrer: { kind: 'DISCOUNT', percent: 20 },
      friend: { kind: 'DISCOUNT', percent: 10 },
    });
    const r = await act({ action: 'on' });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('save them first');
  });

  it('rewrites the draft in place until somebody joins', async () => {
    const { rules } = await program();
    const a = await put({ part: 'rules', value: { ...rules, waitDays: 7, needsPurchase: false } });
    expect(a.body).toMatchObject({ outcome: 'saved' });
    const b = await put({ part: 'rules', value: { ...rules, waitDays: 5 } });
    expect(b.body.program.versions).toHaveLength(1);
    expect(b.body.program.inForce).toMatchObject({ version: 1, rules: { waitDays: 5 } });
    const same = await put({ part: 'rules', value: { ...rules, waitDays: 5 } });
    expect(same.body.outcome).toBe('unchanged');
    const [log] = await audits('friends.rules');
    expect(log?.payload).toMatchObject({ changed: { waitDays: { from: 7, to: 5 } } });
  });

  it('refuses rules that make no sense, and cash while the lawyer has not answered', async () => {
    const { rules, cashAllowed } = await program();
    expect(cashAllowed).toBe(false);
    const row = rules.rewards[0];
    const bad = async (value: Record<string, unknown>) => {
      const r = await put({ part: 'rules', value: { ...rules, ...value } });
      expect(r.status).toBe(400);
      return r.body.error as string;
    };
    expect(await bad({ rewards: [{ ...row, referrer: { kind: 'CASH', cents: 1000 } }] })).toContain('Cash');
    expect(await bad({ rewards: [{ ...row, productIds: ['nope'] }] })).toContain('no longer exists');
    expect(await bad({ rewards: [{ ...row, referrer: null, friend: null }] })).toContain('gives something');
    expect(await bad({ waitDays: -1 })).toContain('at least 0');
    expect(await bad({ memberCountries: { mode: 'only', codes: ['Atlantis'] } })).toContain('Atlantis');
  });

  it('works out what rules cost before they are saved', async () => {
    const { rules } = await program();
    const value = {
      ...rules,
      minSaleCents: 20_000,
      rewards: [
        { id: 'a', productIds: [big], referrer: { kind: 'CREDIT', cents: 5000 }, friend: null },
        ...rules.rewards,
      ],
    };
    const r = await admin.client.request('/api/admin/friends/preview', { json: value });
    expect(r.status).toBe(200);
    const of = (id: string) => r.body.products.find((p: { id: string }) => p.id === id);
    expect(of(big)).toMatchObject({ counts: true, referrerCents: 5000, friendCents: 0, percent: 10 });
    // Below the smallest sale that counts
    expect(of(small)).toMatchObject({ counts: false, referrerCents: null });
  });
});

describe('who may do what', () => {
  it('keeps partners out, and each role to its part', async () => {
    const { email, password } = await createTestUser({ role: 'AFFILIATE' });
    const partner = new TestClient();
    await partner.signIn(email, password);
    expect((await partner.request('/api/admin/friends')).status).toBe(403);
    // Marketing sets it up but does not approve rewards; finance the other way round
    const p = await program(marketing);
    expect((await put({ part: 'settings', value: { ...p.settings, linkDays: 31 } }, marketing)).status).toBe(
      200,
    );
    expect((await put({ part: 'settings', value: p.settings }, finance)).status).toBe(403);
    expect((await reward({ ids: ['x'], action: 'approve' }, marketing)).status).toBe(403);
    expect((await reward({ ids: ['x'], action: 'approve' }, finance)).status).toBe(404);
    expect((await finance.client.request('/api/admin/friends/reviews')).status).toBe(403);
  });

  it('shows people only to staff who may see every partner', async () => {
    await prisma.user.update({ where: { id: marketing.user.id }, data: { dataScope: 'ASSIGNED' } });
    for (const list of ['rewards', 'referrals', 'members', 'report'])
      expect((await marketing.client.request(`/api/admin/friends/${list}`)).body.code, list).toBe(
        'DATA_SCOPE',
      );
    await prisma.user.update({ where: { id: marketing.user.id }, data: { dataScope: 'ALL' } });
  });
});

describe('settings, texts and fraud rules count at once', () => {
  it('checks them', async () => {
    const { settings, look, fraud } = await program();
    const bad = async (part: string, value: unknown) => {
      const r = await put({ part, value });
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      return r.body.error as string;
    };
    expect(await bad('settings', { ...settings, codePattern: 'FRIEND' })).toContain('{6}');
    expect(await bad('settings', { ...settings, landingUrl: 'https://evil.example/x' })).toContain(
      'must be on',
    );
    expect(await bad('settings', { ...settings, sites: ['http://shop.example'] })).toContain('https://');
    expect(await bad('settings', { ...settings, traderPlatform: 'nothing' })).toContain('platform');
    expect(await bad('look', { ...look, accent: 'red' })).toContain('colour');
    expect(await bad('look', { ...look, texts: { xx: { title: 'Hi' } } })).toContain('xx');
    expect(await bad('look', { ...look, texts: { en: { nothing: 'Hi' } } })).toBeTruthy();
    expect(await bad('fraud', { ...fraud, threshold: 0 })).toContain('Review from');
  });

  it('uses the new code pattern, texts and order in the widget', async () => {
    const p = await program();
    await put({
      part: 'settings',
      value: { ...p.settings, codePattern: 'pal-{8}', sites: ['https://app.example.com/'] },
    });
    const parts = [...p.look.parts]
      .reverse()
      .map((x: { key: string }) => ({ key: x.key, on: x.key !== 'terms' }));
    const r = await put({
      part: 'look',
      value: { ...p.look, accent: '#AA0000', parts, texts: { en: { title: 'Bring a mate' }, es: {} } },
    });
    expect(r.body.outcome).toBe('saved');
    const on = await act({ action: 'on' });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.program).toMatchObject({
      enabled: true,
      settings: { sites: ['https://app.example.com'] },
    });
    // The tracker needs this key before the first link is opened
    expect((await prisma.friendProgram.findUniqueOrThrow({ where: { brandId } })).linkKeyEnc).toBeTruthy();
    const t = await inviter();
    expect(t.code).toMatch(/^PAL-[A-Z2-9]{8}$/);
    const { look } = await widget(t.id);
    expect(look).toMatchObject({ accent: '#AA0000', texts: { en: { title: 'Bring a mate' } } });
    expect(look.parts[0]).toEqual({ key: 'terms', on: false });
  });

  it('shows the signing key once and writes it nowhere else', async () => {
    const r = await act({ action: 'widget_key' });
    expect(r.body.key).toMatch(/^fbw_[\w-]{43}$/);
    expect(JSON.stringify(await program())).not.toContain(r.body.key);
    const [log] = await audits('friends.widget_key');
    expect(JSON.stringify(log)).not.toContain(r.body.key);
    expect((await act({ action: 'widget_key' })).body.program.widgetKey.oldUntil).toBeTruthy();
  });
});

describe('rewards', () => {
  let t: Awaited<ReturnType<typeof inviter>>;
  let f: Awaited<ReturnType<typeof friendBuys>>;
  const ids = async (trader: string) =>
    (await prisma.friendReward.findMany({ where: { member: { trader: { externalId: trader } } } })).map(
      (r) => r.id,
    );

  it('are approved by staff after the waiting time, once, and never touch partner money', async () => {
    const commissions = await prisma.commission.count();
    const ledger = await prisma.ledgerEntry.count();
    // As if the programme had begun a month ago: rules never count for purchases before them
    await prisma.friendRulesVersion.updateMany({
      where: { brandId },
      data: { effectiveFrom: new Date(Date.now() - 30 * DAY) },
    });
    t = await inviter();
    f = await friendBuys(t.code, { occurredAt: new Date(Date.now() - 6 * DAY) });
    const members = [(await prisma.friendMember.findFirstOrThrow({ where: { code: t.code } })).id];
    expect((await rewards('WAITING', f.id)).rewards).toHaveLength(2);
    await settleFriendRewards(prisma, { memberIds: members });
    const list = await rewards('TO_APPROVE', f.id);
    expect(list.rewards.map((r: any) => [r.side, r.terms.percent, r.costCents]).sort()).toEqual([
      ['FRIEND', 10, 1000],
      ['REFERRER', 20, 2000],
    ]);
    const [a, b] = list.rewards;
    expect((await reward({ ids: [a.id, b.id], action: 'refuse' })).body.error).toContain('Write why');
    const done = await reward({ ids: [a.id], action: 'approve' });
    expect(done.body).toEqual({ done: [a.id], skipped: 0 });
    expect((await reward({ ids: [a.id], action: 'approve' })).status).toBe(409);
    expect((await reward({ ids: [b.id], action: 'refuse', note: 'A test' })).status).toBe(200);
    expect((await reward({ ids: [a.id], action: 'given' })).body.error).toContain('how it was given');
    expect((await reward({ ids: [a.id], action: 'given', reference: 'By hand 1' })).status).toBe(200);
    const given = (await rewards('GIVEN', f.id)).rewards[0];
    expect(given).toMatchObject({ reference: 'By hand 1', givenBy: 'Test ADMIN', approvedBy: 'Test ADMIN' });
    expect((await audits('friend_reward.refuse'))[0]?.payload).toMatchObject({ note: 'A test' });
    expect(await prisma.commission.count()).toBe(commissions);
    expect(await prisma.ledgerEntry.count()).toBe(ledger);
  });

  it('are in a report of their own', async () => {
    const r = (await admin.client.request('/api/admin/friends/report')).body;
    const row = r.traders.find((x: any) => x.trader.externalId === t.id);
    expect(row).toMatchObject({ joined: 1, bought: 1, purchases: 1, saleCents: 10_000, takenBackCents: 0 });
    expect(row.givenCents + row.waitingCents).toBeGreaterThanOrEqual(1000);
    await send({
      type: 'REFUND',
      trader: { externalId: f.id },
      orderId: (await prisma.platformEvent.findUniqueOrThrow({ where: { id: f.eventId } })).externalId,
      amountCents: 10_000,
      currency: 'USD',
    });
    const after = (await admin.client.request('/api/admin/friends/report')).body;
    expect(after.traders.find((x: any) => x.trader.externalId === t.id)).toMatchObject({
      refundedCents: 10_000,
      givenCents: 0,
    });
    expect(
      after.months.reduce((s: number, m: any) => s + m.saleCents, 0),
      'the months add up to the total',
    ).toBe(after.total.saleCents);
    const csv = await admin.client.request('/api/admin/friends/report?format=csv');
    expect(String(csv.body)).toContain(t.id);
    const past = (await admin.client.request('/api/admin/friends/report?from=2020-01-01&to=2020-02-01')).body;
    expect(past.total).toMatchObject({ joined: 0, saleCents: 0 });
    expect(
      (await admin.client.request('/api/admin/friends/report?from=2026-02-01&to=2026-01-01')).status,
    ).toBe(400);
  });

  it('new rules count from their date, and what was earned keeps the old ones', async () => {
    const inv = await inviter();
    await friendBuys(inv.code);
    const { rules } = await program();
    const half = (percent: number) => ({
      ...rules,
      rewards: [{ ...rules.rewards[0], referrer: { kind: 'DISCOUNT', percent } }],
    });
    const past = await put({
      part: 'rules',
      value: half(50),
      effectiveFrom: new Date(Date.now() - DAY).toISOString(),
    });
    expect(past.body.error).toContain('not from a day in the past');
    const later = new Date(Date.now() + 10 * DAY).toISOString();
    const planned = await put({ part: 'rules', value: half(50), effectiveFrom: later });
    expect(planned.body).toMatchObject({ outcome: 'planned', program: { planned: { version: 2 } } });
    // A newer change takes its place
    const again = await put({ part: 'rules', value: half(40), effectiveFrom: later });
    expect(again.body.program.planned).toMatchObject({ version: 3 });
    expect(again.body.program.inForce).toMatchObject({ version: 1 });
    await act({ action: 'withdraw', versionId: again.body.program.planned.id });
    expect((await program()).planned).toBeNull();
    expect((await act({ action: 'withdraw', versionId: again.body.program.inForce.id })).status).toBe(409);
    const now = await put({ part: 'rules', value: half(30), note: 'Better' });
    expect(now.body).toMatchObject({
      outcome: 'saved',
      program: { inForce: { version: 4, note: 'Better' } },
    });
    await friendBuys(inv.code, { occurredAt: new Date(Date.now() + 1000) });
    const mine = await prisma.friendReward.findMany({
      where: { side: 'REFERRER', member: { code: inv.code } },
      orderBy: { purchasedAt: 'asc' },
    });
    expect(mine.map((r) => r.percent)).toEqual([20, 30]);
    const preview = await admin.client.request('/api/admin/friends/preview', { json: half(100) });
    expect(preview.body.past.purchases).toBeGreaterThanOrEqual(2);
    expect(preview.body.past.nowCents).toBeGreaterThan(preview.body.past.wasCents);
  });

  it('new rules wait for a second person when plan changes do', async () => {
    await prisma.brand.update({ where: { id: brandId }, data: { planChangeApproval: true } });
    try {
      const { rules, inForce } = await program();
      const asked = await put({ part: 'rules', value: { ...rules, waitDays: 21 } });
      expect(asked.body).toMatchObject({ outcome: 'waiting', program: { inForce: { id: inForce.id } } });
      const versionId = asked.body.program.waiting.id;
      expect((await put({ part: 'rules', value: { ...rules, waitDays: 22 } })).status).toBe(409);
      expect((await decide({ versionId, decision: 'approve' })).status).toBe(403);
      expect((await decide({ versionId, decision: 'approve' }, marketing)).status).toBe(403);
      const ok = await decide({ versionId, decision: 'approve' }, second);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.program).toMatchObject({
        waiting: null,
        inForce: { id: versionId, rules: { waitDays: 21 } },
      });
      expect((await decide({ versionId, decision: 'reject' }, second)).status).toBe(409);
    } finally {
      await prisma.brand.update({ where: { id: brandId }, data: { planChangeApproval: false } });
    }
  });

  it('held purchases are decided in the review queue', async () => {
    const { fraud } = await program();
    const strict = {
      threshold: 1,
      rules: fraud.rules.map((r: any) => ({
        ...r,
        enabled: r.key === 'burst',
        ...(r.key === 'burst' && { weight: 33, params: { friends: 2, hours: 24 } }),
      })),
    };
    expect((await put({ part: 'fraud', value: strict })).status).toBe(200);
    const inv = await inviter();
    await friendBuys(inv.code);
    const bad = await friendBuys(inv.code);
    const good = await friendBuys(inv.code);
    const list = (await admin.client.request('/api/admin/friends/reviews')).body;
    const of = (x: typeof bad) => list.reviews.find((r: any) => r.friend.externalId === x.id);
    expect(of(bad)).toMatchObject({ score: 33, threshold: 1, reasons: [{ key: 'burst', points: 33 }] });
    const say = (json: unknown) => admin.client.request('/api/admin/friends/reviews', { json });
    expect((await say({ id: of(bad).id, decision: 'REJECTED' })).body.error).toContain('Write why');
    expect((await say({ id: of(bad).id, decision: 'REJECTED', note: 'One household' })).body.rewards).toBe(2);
    expect((await say({ id: of(good).id, decision: 'APPROVED' })).status).toBe(200);
    expect((await say({ id: of(good).id, decision: 'APPROVED' })).status).toBe(409);
    expect((await rewards('WAITING', good.id)).total).toBe(2);
    expect((await rewards('REJECTED', bad.id)).rewards[0]).toMatchObject({
      reason: 'Rejected in review',
      note: 'One household',
    });
    await put({ part: 'fraud', value: { ...fraud, threshold: 100 } });
  });

  it('a trader can be blocked, and given another code', async () => {
    const inv = await inviter();
    await friendBuys(inv.code);
    const find = async (q: string) =>
      (await admin.client.request(`/api/admin/friends/members?q=${q}`)).body.traders[0];
    const m = await find(inv.id);
    expect(m).toMatchObject({ code: inv.code, friends: 1, waiting: 1, status: 'ACTIVE' });
    const change = (json: object) =>
      admin.client.request('/api/admin/friends/members', { json: { memberId: m.id, ...json } });
    expect((await change({ action: 'code', code: t.code })).status).toBe(409);
    expect((await change({ action: 'code', code: 'a b' })).status).toBe(400);
    expect((await change({ action: 'code', code: `joe-${run}` })).status).toBe(200);
    expect((await widget(inv.id)).view.code).toBe(`JOE-${run}`.toUpperCase());
    await friendBuys(`joe-${run}`);
    expect((await find(inv.id)).friends).toBe(2);
    expect((await change({ action: 'block', reason: '' })).status).toBe(400);
    expect((await change({ action: 'block', reason: 'Spam' })).body.rewardsRefused).toBe(2);
    expect((await widget(inv.id)).view.status).toBe('not_available');
    const refused = await friendBuys(`joe-${run}`);
    const friends = await admin.client.request(`/api/admin/friends/referrals?q=${refused.id}&status=REFUSED`);
    expect(friends.body.friends[0].refusal).toContain('blocked');
    expect((await change({ action: 'unblock' })).status).toBe(200);
    expect((await widget(inv.id)).view.status).toBe('ok');
    expect(await ids(inv.id)).toHaveLength(4);
  });

  it('a trader’s own data holds their part, and erasing it stops their link', async () => {
    const inv = await inviter();
    await friendBuys(inv.code);
    const trader = await prisma.trader.findFirstOrThrow({ where: { externalId: inv.id } });
    const url = `/api/admin/traders/${trader.id}/privacy`;
    const data = (await admin.client.request(url)).body;
    expect(JSON.stringify(data)).toContain(inv.code);
    const erased = await admin.client.request(url, { method: 'DELETE' });
    expect(erased.status, JSON.stringify(erased.body)).toBe(200);
    expect(await prisma.friendMember.findUnique({ where: { traderId: trader.id } })).toMatchObject({
      status: 'BLOCKED',
    });
  });

  it('switching off closes the widget for new friends and keeps the rewards', async () => {
    const inv = await inviter();
    await friendBuys(inv.code);
    expect((await act({ action: 'off' })).body.program.enabled).toBe(false);
    const { view } = await widget(inv.id);
    expect(view.status).toBe('off');
    expect(view.rewards).toHaveLength(1);
    const late = await friendBuys(inv.code);
    expect(await prisma.friendReferral.count({ where: { trader: { externalId: late.id } } })).toBe(0);
  });
});

// Only with the real worker and simulator running (WITH_WORKER=1): start the worker after this test,
// on its own: -t "real worker running"
describe.runIf(process.env.WITH_WORKER === '1')('with the real worker running', () => {
  // The worker gives codes through a connected platform that takes promo codes: the simulator.
  // (The app reaches it as 127.0.0.1:4010, on this machine and in the containers alike.)
  const SIM_TOKEN = process.env.MT_SIM_TOKEN || 'sim-token';
  let connectorId = '';
  beforeAll(async () => {
    const c = await prisma.connector.create({
      data: {
        platform: 'match_trader',
        name: `raf sim ${run}`,
        environment: 'SIMULATOR',
        baseUrl: 'http://127.0.0.1:4010',
        status: 'ACTIVE',
      },
    });
    connectorId = c.id;
    await prisma.connector.update({
      where: { id: c.id },
      data: { credentialsEncrypted: encryptCredentials(c.id, { apiToken: SIM_TOKEN }) },
    });
  });
  afterAll(async () => {
    if (connectorId) await prisma.connector.delete({ where: { id: connectorId } }).catch(() => {});
  });

  it('a purchase becomes a code that works on the platform, and a refund switches it off', {
    timeout: 420_000,
  }, async () => {
    const p = await program();
    await put({ part: 'settings', value: { ...p.settings, approval: 'AUTO' } });
    await put({ part: 'rules', value: { ...p.rules, waitDays: 0, welcomePercent: 5 } });
    expect((await act({ action: 'on' })).status).toBe(200);
    const inv = await inviter();
    const f = await friendBuys(inv.code);
    const given = () => prisma.friendReward.count({ where: { status: 'GIVEN', member: { code: inv.code } } });
    await expect.poll(given, { timeout: 400_000, interval: 1000 }).toBe(2);
    const codes = async (): Promise<{ code: string; value: number; active: boolean }[]> =>
      (
        await fetch('http://localhost:4010/v1/prop/discount-codes', {
          headers: { authorization: `Bearer ${SIM_TOKEN}` },
        })
      ).json();
    const mine = (await widget(inv.id)).view.rewards[0]?.code as string;
    expect(await codes()).toContainEqual(expect.objectContaining({ code: mine, value: 20, active: true }));
    expect(await codes()).toContainEqual(expect.objectContaining({ code: inv.code, value: 5, active: true }));
    await send({
      type: 'REFUND',
      trader: { externalId: f.id },
      orderId: (await prisma.platformEvent.findUniqueOrThrow({ where: { id: f.eventId } })).externalId,
      amountCents: 10_000,
      currency: 'USD',
    });
    await expect
      .poll(async () => (await codes()).find((c) => c.code === mine)?.active, {
        timeout: 400_000,
        interval: 1000,
      })
      .toBe(false);
  });
});
