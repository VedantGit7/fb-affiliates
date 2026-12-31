/**
 * Compliance (SPEC ONB-2, ONB-4, ONB-6, ONB-7, PRT-14, BEY-6, BEY-19, ADM-3): agreements accepted
 * at sign-up and again when a new version asks for it, documents uploaded, stored encrypted and
 * reviewed, profiles by country, and the application form's questions and auto-approve rules.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { refreshCompliance } from '@fb/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, createTestUser, prisma, signupFields, trackUser } from '../helpers/db';
import { uniqueEmail } from '../helpers/env';
import { signInStaff, TestClient } from '../helpers/http';
import { waitForEmail } from '../helpers/mailpit';

const run = randomBytes(3).toString('hex');
let risk: TestClient;
let analyst: TestClient;
const profiles: string[] = [];
const agreements: string[] = [];
let savedApplication: { questions: unknown[]; rules: unknown[] } | null = null;

const pdf = (text = 'hello') =>
  new Blob([`%PDF-1.4\n% ${text} ${run}\n%%EOF\n`], { type: 'application/pdf' });
function form(file: Blob, requirementId: string, fields: Record<string, string> = {}) {
  const f = new FormData();
  f.set('file', file, 'tax form.pdf');
  f.set('requirementId', requirementId);
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

/** A partner who has done nothing yet, signed in. */
async function partner(country: string | null = 'DE') {
  const p = await createTestUser({ role: 'AFFILIATE', compliance: 'none', prefix: `comp-${run}` });
  const id = p.affiliate?.id as string;
  await prisma.affiliate.update({ where: { id }, data: { country } });
  await refreshCompliance(prisma, id);
  const c = new TestClient();
  expect((await c.signIn(p.email, p.password)).status).toBe(200);
  return { ...p, id, c };
}

const item = (body: { items: { type: string; status: string }[] }, type: string) =>
  body.items.find((i) => i.type === type);

async function acceptDue(c: TestClient) {
  const comp = await c.request('/api/affiliate/compliance');
  const r = await c.request('/api/affiliate/compliance/agreements', {
    json: { versionIds: comp.body.agreementsDue },
  });
  expect(r.status).toBe(200);
}

beforeAll(async () => {
  [{ client: risk }, { client: analyst }] = await Promise.all([signInStaff('risk'), signInStaff('analyst')]);
  const app = await risk.request('/api/admin/compliance/application');
  savedApplication = {
    questions: app.body.questions.filter((q: { active: boolean }) => q.active),
    rules: app.body.rules,
  };
});

afterAll(async () => {
  if (savedApplication) {
    await risk.request('/api/admin/compliance/application', {
      method: 'PUT',
      json: {
        questions: (savedApplication.questions as { active?: boolean }[]).map(({ active: _a, ...q }) => q),
        rules: savedApplication.rules,
      },
    });
  }
  await prisma.applicationQuestion.deleteMany({ where: { label: { contains: run } } });
  try {
    await cleanup(); // partners, with their acceptances and documents
  } finally {
    // Profiles and agreements go even if that failed, so the next run can make them again
    await prisma.complianceProfile.deleteMany({ where: { id: { in: profiles } } });
    await prisma.agreementAcceptance.deleteMany({ where: { version: { agreementId: { in: agreements } } } });
    await prisma.agreement.deleteMany({ where: { id: { in: agreements } } });
  }
});

describe('agreements (ONB-2)', () => {
  it('keeps a partner out of the portal until they accept, and records when and from where', async () => {
    const p = await partner();
    const gated = await p.c.request('/api/affiliate/profile');
    expect(gated.status).toBe(403);
    expect(gated.body.code).toBe('AGREEMENT_REQUIRED');

    const comp = await p.c.request('/api/affiliate/compliance');
    expect(comp.status).toBe(200);
    expect(comp.body).toMatchObject({ state: 'ACTION_NEEDED', paymentsHeld: true, country: 'DE' });
    expect(item(comp.body, 'AGREEMENT')?.status).toBe('MISSING');
    expect(item(comp.body, 'TAX_FORM')).toMatchObject({ status: 'MISSING', taxFormLabel: 'W-8BEN' });
    expect(comp.body.agreements[0].body).toMatch(/DRAFT FOR LEGAL REVIEW/);

    // Only the newest published version can be accepted
    expect(
      (await p.c.request('/api/affiliate/compliance/agreements', { json: { versionIds: ['nope'] } })).status,
    ).toBeGreaterThanOrEqual(400);
    await acceptDue(p.c);
    const row = await prisma.agreementAcceptance.findFirstOrThrow({ where: { affiliateId: p.id } });
    expect(row.ipPrefix).toBeTruthy();
    expect(row.ipHash).toMatch(/^[\w-]{20,}$/); // a keyed hash, never the address
    expect(row.ipHash).not.toContain(p.c.ip);
    expect((await p.c.request('/api/affiliate/profile')).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'agreement.accepted', objectId: p.id } })).toBe(1);
  });
});

describe('documents (ONB-4, BEY-19)', () => {
  it('takes real documents only, stores them encrypted, and lets only their owner download them', async () => {
    const p = await partner();
    await acceptDue(p.c);
    const comp = await p.c.request('/api/affiliate/compliance');
    const tax = comp.body.items.find((i: { type: string }) => i.type === 'TAX_FORM');

    const html = new Blob(['<html><script>alert(1)</script>'], { type: 'application/pdf' });
    const refused = await p.c.request('/api/affiliate/compliance/documents', {
      form: form(html, tax.requirementId),
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/PDF|JPEG|PNG/);
    expect(
      (await p.c.request('/api/affiliate/compliance/documents', { form: form(pdf(), 'not-mine') })).status,
    ).toBeGreaterThanOrEqual(400);

    const up = await p.c.request('/api/affiliate/compliance/documents', {
      form: form(pdf('mine'), tax.requirementId, { note: 'Signed today' }),
    });
    expect(up.status).toBe(201);
    const after = await p.c.request('/api/affiliate/compliance');
    expect(after.body.state).toBe('IN_REVIEW');
    expect(item(after.body, 'TAX_FORM')?.status).toBe('IN_REVIEW');

    const doc = await prisma.complianceDocument.findUniqueOrThrow({ where: { id: up.body.id } });
    expect(doc).toMatchObject({ taxForm: 'W8BEN', mimeType: 'application/pdf', fileName: 'tax form.pdf' });
    const onDisk = await readFile(
      path.resolve(process.env.DOCUMENT_STORAGE_DIR || '.data/documents', doc.storageKey),
    );
    expect(onDisk.subarray(0, 4).toString()).toBe('FBE1');
    expect(onDisk.includes(Buffer.from('%PDF'))).toBe(false);

    const mine = await p.c.request(`/api/affiliate/compliance/documents/${doc.id}`);
    expect(mine.status).toBe(200);
    expect(mine.body).toContain(`mine ${run}`);
    expect(mine.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(mine.headers.get('x-content-type-options')).toBe('nosniff');

    const other = await partner();
    await acceptDue(other.c);
    expect((await other.c.request(`/api/affiliate/compliance/documents/${doc.id}`)).status).toBe(404);
  });

  it('lets reviewers reject with a reason and approve, which clears the payment hold', async () => {
    const p = await partner();
    await acceptDue(p.c);
    const tax = (await p.c.request('/api/affiliate/compliance')).body.items.find(
      (i: { type: string }) => i.type === 'TAX_FORM',
    );
    const first = await p.c.request('/api/affiliate/compliance/documents', {
      form: form(pdf('one'), tax.requirementId),
    });

    // Analysts do not see documents
    expect((await analyst.request('/api/admin/compliance/documents')).status).toBe(403);
    expect((await analyst.request(`/api/admin/compliance/documents/${first.body.id}/file`)).status).toBe(403);
    const queue = await risk.request(`/api/admin/compliance/documents?affiliateId=${p.id}`);
    expect(queue.status).toBe(200);
    expect(queue.body.documents.map((d: { id: string }) => d.id)).toEqual([first.body.id]);
    expect(queue.body.counts.PENDING).toBe(1);

    const review = (id: string, json: object) =>
      risk.request(`/api/admin/compliance/documents/${id}`, { json });
    expect((await review(first.body.id, { decision: 'REJECTED' })).status).toBe(400);
    const since = new Date();
    expect(
      (await review(first.body.id, { decision: 'REJECTED', note: 'The form is not signed' })).status,
    ).toBe(200);
    expect((await review(first.body.id, { decision: 'APPROVED' })).status).toBe(409);
    const rejected = await p.c.request('/api/affiliate/compliance');
    expect(item(rejected.body, 'TAX_FORM')).toMatchObject({
      status: 'REJECTED',
      detail: 'The form is not signed',
    });
    expect((await waitForEmail(p.email, since)).Subject).toMatch(/upload your .* again/i);

    const second = await p.c.request('/api/affiliate/compliance/documents', {
      form: form(pdf('two'), tax.requirementId),
    });
    const ok = await review(second.body.id, { decision: 'APPROVED' });
    expect(ok.status).toBe(200);
    // A W-8 runs to the end of the third year after it was signed
    expect(ok.body.expiresAt).toBe(`${new Date().getUTCFullYear() + 3}-12-31T23:59:59.000Z`);
    const done = await p.c.request('/api/affiliate/compliance');
    expect(done.body).toMatchObject({ state: 'COMPLETE', paymentsHeld: false });
    expect(await prisma.affiliate.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
      complianceState: 'COMPLETE',
      compliancePaymentsHeld: false,
    });

    const opened = await risk.request(`/api/admin/compliance/documents/${second.body.id}/file`);
    expect(opened.status).toBe(200);
    expect(opened.body).toContain(`two ${run}`);
    expect(
      await prisma.auditLog.count({ where: { action: 'compliance.document_viewed', objectId: p.id } }),
    ).toBe(1);
  });

  it('lets staff upload for a partner, and change their type and profile', async () => {
    const p = await partner();
    await acceptDue(p.c);
    const tab = await risk.request(`/api/admin/affiliates/${p.id}/compliance`);
    expect(tab.status).toBe(200);
    expect(tab.body.canReview).toBe(true);
    expect(tab.body.accepted[0].ipPrefix).toBeTruthy();
    const tax = tab.body.items.find((i: { type: string }) => i.type === 'TAX_FORM');

    const up = await risk.request(`/api/admin/affiliates/${p.id}/compliance/documents`, {
      form: form(pdf('by staff'), tax.requirementId, { approve: '1', expiresAt: '2030-06-30' }),
    });
    expect(up.status).toBe(201);
    expect(up.body.status).toBe('APPROVED');
    expect((await p.c.request('/api/affiliate/compliance')).body.state).toBe('COMPLETE');

    // A company needs the W-8BEN-E instead
    expect(
      (
        await risk.request(`/api/admin/affiliates/${p.id}/compliance`, {
          method: 'PUT',
          json: { partnerType: 'COMPANY' },
        })
      ).status,
    ).toBe(200);
    const company = await p.c.request('/api/affiliate/compliance');
    expect(item(company.body, 'TAX_FORM')).toMatchObject({ status: 'MISSING', taxFormLabel: 'W-8BEN-E' });

    // Analysts see the status, not the documents or where acceptances came from
    const seen = await analyst.request(`/api/admin/affiliates/${p.id}/compliance`);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ canReview: false, documents: null });
    expect(seen.body.accepted).toBeUndefined();
    expect(
      (
        await analyst.request(`/api/admin/affiliates/${p.id}/compliance`, {
          method: 'PUT',
          json: { partnerType: 'INDIVIDUAL' },
        })
      ).status,
    ).toBe(403);
  });
});

describe('deleting a partner', () => {
  it('removes their documents and the stored files', async () => {
    const p = await partner();
    await acceptDue(p.c);
    const tax = (await p.c.request('/api/affiliate/compliance')).body.items.find(
      (i: { type: string }) => i.type === 'TAX_FORM',
    );
    const up = await p.c.request('/api/affiliate/compliance/documents', {
      form: form(pdf('bye'), tax.requirementId),
    });
    const doc = await prisma.complianceDocument.findUniqueOrThrow({ where: { id: up.body.id } });
    expect(doc.uploadedById).toBeNull(); // only staff uploads record who uploaded
    const file = path.resolve(process.env.DOCUMENT_STORAGE_DIR || '.data/documents', doc.storageKey);
    await readFile(file);

    const { client: admin } = await signInStaff('super_admin');
    // Deleting needs the partner's code and a reason (6.71)
    expect((await admin.request(`/api/admin/affiliates/${p.id}`, { method: 'DELETE' })).status).toBe(400);
    expect(
      (
        await admin.request(`/api/admin/affiliates/${p.id}`, {
          method: 'DELETE',
          json: { confirm: p.affiliate!.referralCode, reason: 'Test clean-up' },
        })
      ).status,
    ).toBe(200);
    expect(await prisma.complianceDocument.count({ where: { affiliateId: p.id } })).toBe(0);
    await expect(readFile(file)).rejects.toThrow();
  });
});

describe('profiles by country (ONB-6)', () => {
  it('asks partners of listed countries for more, refuses applications where told, and keeps one default', async () => {
    const created = await risk.request('/api/admin/compliance/profiles', {
      json: {
        name: `Iceland ${run}`,
        countries: ['IS'],
        requirements: [
          { type: 'AGREEMENT', agreementId: 'agr_partner', label: 'Partner Agreement' },
          { type: 'ID_DOCUMENT', label: 'Passport', validDays: 365 },
        ],
      },
    });
    expect(created.status).toBe(201);
    profiles.push(created.body.id);
    expect(
      (
        await risk.request('/api/admin/compliance/profiles', {
          json: { name: `Dup ${run}`, countries: ['IS'] },
        })
      ).body.error,
    ).toMatch(/Iceland is already in the profile/);
    expect((await analyst.request('/api/admin/compliance/profiles', { json: { name: 'x' } })).status).toBe(
      403,
    );

    const p = await partner('IS');
    await acceptDue(p.c);
    const comp = await p.c.request('/api/affiliate/compliance');
    expect(comp.body.profile).toMatchObject({ name: `Iceland ${run}`, via: 'country' });
    expect(comp.body.items.map((i: { label: string }) => i.label)).toEqual(['Partner Agreement', 'Passport']);
    expect(comp.body.paymentsHeld).toBe(true);

    const blocked = await risk.request('/api/admin/compliance/profiles', {
      json: { name: `Closed ${run}`, countries: ['KP'], blockSignups: true },
    });
    expect(blocked.status).toBe(201);
    profiles.push(blocked.body.id);
    const app = await new TestClient().request('/api/auth/application?country=KP');
    expect(app.body.blocked).toBe(true);
    const email = uniqueEmail(`kp-${run}`);
    const reg = await new TestClient().request('/api/auth/register', {
      json: { name: 'Refused', email, password: 'a-long-password-1', country: 'KP', acceptedVersionIds: [] },
    });
    expect(reg.status).toBe(403);
    expect(await prisma.user.count({ where: { email } })).toBe(0);

    const def = await prisma.complianceProfile.findFirstOrThrow({ where: { isDefault: true } });
    expect(
      (await risk.request(`/api/admin/compliance/profiles/${def.id}`, { method: 'DELETE' })).status,
    ).toBe(400);
  });

  it('refuses a sign-up that has not ticked the agreement, and records the one that has', async () => {
    const c = new TestClient();
    const email = uniqueEmail(`tick-${run}`);
    const json = { name: 'Tick Test', email, password: 'a-long-password-1' };
    const unticked = await c.request('/api/auth/register', {
      json: { ...json, country: 'DE', acceptedVersionIds: [] },
    });
    expect(unticked.status).toBe(400);
    expect(unticked.body.message).toMatch(/accept the Partner Agreement/);
    expect(
      (await c.request('/api/auth/register', { json: { ...json, ...(await signupFields()), country: 'ZZ' } }))
        .status,
    ).toBe(400);
    expect(
      (await c.request('/api/auth/register', { json: { ...json, ...(await signupFields()) } })).status,
    ).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { affiliates: true } });
    trackUser(user.id);
    expect(user.affiliates[0]).toMatchObject({ country: 'DE', partnerType: 'INDIVIDUAL' });
    expect(await prisma.agreementAcceptance.count({ where: { affiliateId: user.affiliates[0]?.id } })).toBe(
      1,
    );
  });
});

describe('application form (BEY-6)', () => {
  it('asks the questions and approves applications that match a rule by themselves', async () => {
    const label = `Where do you post? ${run}`;
    const saved = await risk.request('/api/admin/compliance/application', {
      method: 'PUT',
      json: {
        questions: [
          ...((savedApplication?.questions ?? []) as object[]),
          { label, kind: 'SELECT', options: ['YouTube', 'Telegram'], required: true },
        ],
        rules: savedApplication?.rules,
      },
    });
    expect(saved.status).toBe(200);
    const q = saved.body.questions.find((x: { label: string }) => x.label === label);
    const withRule = await risk.request('/api/admin/compliance/application', {
      method: 'PUT',
      json: {
        questions: saved.body.questions.filter((x: { active: boolean }) => x.active),
        rules: [
          ...((savedApplication?.rules ?? []) as object[]),
          {
            name: `YouTubers in Iceland ${run}`,
            countries: ['IS'],
            answers: [{ questionId: q.id, values: ['YouTube'] }],
          },
        ],
      },
    });
    expect(withRule.status).toBe(200);
    expect(
      (
        await risk.request('/api/admin/compliance/application', {
          method: 'PUT',
          json: { questions: [], rules: [{ name: 'Everyone', countries: [], answers: [] }] },
        })
      ).body.error,
    ).toMatch(/add a condition/);
    expect(
      (await analyst.request('/api/admin/compliance/application', { method: 'PUT', json: {} })).status,
    ).toBe(403);

    const form = await new TestClient().request('/api/auth/application?country=IS');
    expect(form.body.questions.map((x: { label: string }) => x.label)).toContain(label);

    const apply = async (answer: string | null) => {
      const email = uniqueEmail(`rule-${run}`);
      const r = await new TestClient().request('/api/auth/register', {
        json: {
          name: 'Rule Test',
          email,
          password: 'a-long-password-1',
          ...(await signupFields('IS')),
          answers: answer ? [{ questionId: q.id, value: answer }] : [],
        },
      });
      const user = await prisma.user.findUnique({ where: { email }, include: { affiliates: true } });
      if (user) trackUser(user.id);
      return { status: r.status, body: r.body, user };
    };
    expect((await apply(null)).body.message).toMatch(/Please answer/);
    expect((await apply('Instagram')).status).toBe(400);
    const pending = await apply('Telegram');
    expect(pending.user?.status).toBe('PENDING');
    const approved = await apply('YouTube');
    expect(approved.user?.status).toBe('ACTIVE');
    expect(approved.user?.affiliates[0]?.applicationAnswers).toEqual([
      { questionId: q.id, label, value: 'YouTube' },
    ]);
    const change = await prisma.affiliateStatusChange.findFirstOrThrow({
      where: { affiliateId: approved.user?.affiliates[0]?.id },
    });
    expect(change.reason).toBe(`Approved automatically (rule: YouTubers in Iceland ${run})`);

    // Staff see the answers on the partner's Compliance tab
    const tab = await risk.request(`/api/admin/affiliates/${approved.user?.affiliates[0]?.id}/compliance`);
    expect(tab.body.answers[0]).toMatchObject({ label, value: 'YouTube' });
  });
});

describe('agreement versions (ONB-7)', () => {
  it('asks partners to accept a new version at their next sign-in, but not for a correction', async () => {
    const made = await risk.request('/api/admin/compliance/agreements', {
      json: { title: `Data terms ${run}`, body: 'Version one of the data terms. '.repeat(3) },
    });
    expect(made.status).toBe(201);
    const id = made.body.id;
    agreements.push(id);
    const publish = (requireReacceptance: boolean) =>
      risk.request(`/api/admin/compliance/agreements/${id}/publish`, { json: { requireReacceptance } });
    expect((await publish(false)).status).toBe(200);
    expect((await publish(false)).status).toBe(400); // no draft left

    // The Iceland profile asks for it too
    const iceland = profiles[0];
    const prof = (await risk.request('/api/admin/compliance/profiles')).body.profiles.find(
      (x: { id: string }) => x.id === iceland,
    );
    const put = await risk.request(`/api/admin/compliance/profiles/${iceland}`, {
      method: 'PUT',
      json: {
        ...prof,
        requirements: [
          ...prof.requirements,
          { type: 'AGREEMENT', agreementId: id, label: `Data terms ${run}` },
        ],
      },
    });
    expect(put.status).toBe(200);

    const p = await partner('IS');
    await acceptDue(p.c);
    expect((await p.c.request('/api/affiliate/profile')).status).toBe(200);

    const draft = (body: string, changes: string) =>
      risk.request(`/api/admin/compliance/agreements/${id}`, {
        method: 'PUT',
        json: { draft: { body, changes } },
      });
    expect(
      (await draft('Version two of the data terms, with a new section.', 'Adds section 2')).body.draftVersion,
    ).toBe(2);
    expect((await publish(true)).body.version).toBe(2);
    const gated = await p.c.request('/api/affiliate/profile');
    expect(gated.body.code).toBe('AGREEMENT_REQUIRED');
    const comp = await p.c.request('/api/affiliate/compliance');
    const v2 = comp.body.agreements.find(
      (a: { version: number; title: string }) => a.title === `Data terms ${run}`,
    );
    expect(v2).toMatchObject({ version: 2, changes: 'Adds section 2' });
    expect(comp.body.items.find((i: { label: string }) => i.label === `Data terms ${run}`).status).toBe(
      'NEW_VERSION',
    );
    await acceptDue(p.c);
    expect((await p.c.request('/api/affiliate/profile')).status).toBe(200);

    await draft('Version three: a typo fixed in the data terms.', 'Typo');
    expect((await publish(false)).body.version).toBe(3);
    expect((await p.c.request('/api/affiliate/profile')).status).toBe(200);

    const history = await risk.request(`/api/admin/compliance/agreements/${id}`);
    expect(
      history.body.versions.map((v: { version: number; acceptances: number }) => [v.version, v.acceptances]),
    ).toEqual([
      [3, 0],
      [2, 1],
      [1, 1],
    ]);
    expect((await risk.request(`/api/admin/compliance/agreements/${id}`, { method: 'DELETE' })).status).toBe(
      400,
    );
  });
});
