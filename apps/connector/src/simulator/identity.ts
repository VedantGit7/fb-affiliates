/**
 * Identity provider simulator (SPEC ONB-5): answers the requests @fb/identity makes to Sumsub,
 * with the shapes Sumsub documents (our reading), and serves a stand-in for Sumsub's own page
 * where the "partner" types the name on their ID and sends it. The review then ends the way the
 * mode says (approved by default) and a signed webhook goes to the app, as Sumsub would send.
 *
 * DEVELOPMENT AND TESTS ONLY: the /_sim control endpoints have no authentication. Served by the
 * Match-Trader simulator under /identity:
 *
 *   /identity/sumsub/resources/sdkIntegrations/levels/-/websdkLink   POST (a link)
 *   /identity/sumsub/resources/applicants/-;externalUserId={id}/one  GET (the applicant)
 *   /identity/sumsub/websdk/{token}                                  GET page, POST send
 *   /identity/_sim   GET state, POST reset, POST mode {outcome approve|retry|reject|manual,
 *                    clientComment, moderationComment, rejectLabels}, POST review
 *                    {externalUserId, answer GREEN|RED, rejectType RETRY|FINAL, ...},
 *                    POST config {webhookUrl}
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';

/** Test values for the simulator only; never real credentials. */
export const SIM_IDENTITY_CREDENTIALS = {
  sumsub: {
    appToken: 'sim-sumsub-token',
    secretKey: 'sim-sumsub-secret',
    webhookSecret: 'sim-sumsub-webhook',
  },
};

type Outcome = 'approve' | 'retry' | 'reject' | 'manual';

export interface SimApplicant {
  id: string;
  externalUserId: string;
  levelName: string;
  email: string | null;
  type: 'individual' | 'company';
  info: {
    firstName?: string;
    lastName?: string;
    country?: string;
    companyInfo?: { companyName: string; country?: string };
  };
  reviewStatus: 'init' | 'pending' | 'completed';
  reviewResult: {
    reviewAnswer?: 'GREEN' | 'RED';
    reviewRejectType?: 'RETRY' | 'FINAL';
    rejectLabels?: string[];
    clientComment?: string;
    moderationComment?: string;
  };
  createDate: string | null;
  checks: number;
}

interface Link {
  token: string;
  externalUserId: string;
  levelName: string;
  email: string | null;
  returnUrl: string | null;
  expiresAt: number;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export function createIdentitySimulator(opts: { webhookUrl?: string } = {}) {
  const creds = SIM_IDENTITY_CREDENTIALS.sumsub;
  const applicants = new Map<string, SimApplicant>();
  const links = new Map<string, Link>();
  const webhooks: { type: string; externalUserId: string; status: number | null }[] = [];
  let mode: {
    outcome: Outcome;
    clientComment?: string;
    moderationComment?: string;
    rejectLabels?: string[];
  } = { outcome: 'approve' };
  const homeUrl =
    opts.webhookUrl ??
    process.env.IDENTITY_SIM_WEBHOOK_URL ??
    'http://127.0.0.1:3100/api/webhook/identity/sumsub';
  let webhookUrl = homeUrl;

  const app = new Hono();

  /** Checks Sumsub's request signature; the signed path starts at /resources. */
  async function signedOk(c: {
    req: { header(n: string): string | undefined; url: string; method: string; text(): Promise<string> };
  }) {
    const url = new URL(c.req.url);
    const path = url.pathname.slice(url.pathname.indexOf('/resources')) + url.search;
    const ts = c.req.header('x-app-access-ts') ?? '';
    const body = c.req.method === 'GET' ? '' : await c.req.text();
    const want = createHmac('sha256', creds.secretKey)
      .update(ts + c.req.method + path + body)
      .digest('hex');
    const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 600;
    return {
      ok:
        c.req.header('x-app-token') === creds.appToken && c.req.header('x-app-access-sig') === want && fresh,
      body,
    };
  }
  const unauthorized = {
    description: 'Request signature mismatch',
    code: 401,
    errorName: 'app-token-invalid',
  };

  function sendWebhook(a: SimApplicant, type: string) {
    const payload = JSON.stringify({
      applicantId: a.id,
      inspectionId: a.id,
      correlationId: randomUUID(),
      externalUserId: a.externalUserId,
      levelName: a.levelName,
      type,
      reviewStatus: a.reviewStatus,
      ...(a.reviewResult.reviewAnswer && { reviewResult: { reviewAnswer: a.reviewResult.reviewAnswer } }),
      createdAtMs: now(),
    });
    const digest = createHmac('sha256', creds.webhookSecret).update(payload).digest('hex');
    const entry = { type, externalUserId: a.externalUserId, status: null as number | null };
    webhooks.push(entry);
    return fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payload-digest': digest,
        'x-payload-digest-alg': 'HMAC_SHA256_HEX',
      },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    })
      .then((r) => {
        entry.status = r.status;
      })
      .catch(() => {
        entry.status = 0;
      });
  }

  function review(a: SimApplicant, r: SimApplicant['reviewResult']) {
    a.reviewStatus = 'completed';
    a.reviewResult = r;
    return sendWebhook(a, 'applicantReviewed');
  }

  function decide(a: SimApplicant) {
    if (mode.outcome === 'manual') return Promise.resolve();
    if (mode.outcome === 'approve') return review(a, { reviewAnswer: 'GREEN', rejectLabels: [] });
    return review(a, {
      reviewAnswer: 'RED',
      reviewRejectType: mode.outcome === 'reject' ? 'FINAL' : 'RETRY',
      rejectLabels: mode.rejectLabels ?? [mode.outcome === 'reject' ? 'FORGERY' : 'BAD_PROOF_OF_IDENTITY'],
      clientComment:
        mode.clientComment ??
        (mode.outcome === 'reject' ? 'We could not verify you.' : 'The photo of your ID is not clear.'),
      moderationComment: mode.moderationComment ?? 'Simulator review',
    });
  }

  // ── Sumsub API ────────────────────────────────────────────────
  app.post('/sumsub/resources/sdkIntegrations/levels/-/websdkLink', async (c) => {
    const { ok, body } = await signedOk(c);
    if (!ok) return c.json(unauthorized, 401);
    const b = JSON.parse(body || '{}') as {
      levelName?: string;
      userId?: string;
      ttlInSecs?: number;
      applicantIdentifiers?: { email?: string };
      redirect?: { successUrl?: string };
    };
    if (!b.levelName || !b.userId)
      return c.json({ description: 'levelName and userId are required', code: 400 }, 400);
    const token = randomBytes(12).toString('hex');
    links.set(token, {
      token,
      externalUserId: b.userId,
      levelName: b.levelName,
      email: b.applicantIdentifiers?.email ?? null,
      returnUrl: b.redirect?.successUrl ?? null,
      expiresAt: Date.now() + (b.ttlInSecs ?? 1800) * 1000,
    });
    const url = new URL(c.req.url);
    const base = url.pathname.slice(0, url.pathname.indexOf('/resources'));
    return c.json({ url: `${url.origin}${base}/websdk/${token}` });
  });

  app.get('/sumsub/resources/applicants/*', async (c) => {
    const { ok } = await signedOk(c);
    if (!ok) return c.json(unauthorized, 401);
    const m = decodeURIComponent(new URL(c.req.url).pathname).match(/;externalUserId=([^/]+)\/one$/);
    const a = m ? applicants.get(m[1] as string) : undefined;
    if (!a) return c.json({ description: 'Applicant not found', code: 404, errorName: 'not-found' }, 404);
    a.checks++;
    return c.json({
      id: a.id,
      createdAt: a.createDate,
      externalUserId: a.externalUserId,
      type: a.type,
      email: a.email,
      info: a.info,
      review: {
        reviewStatus: a.reviewStatus,
        createDate: a.createDate,
        levelName: a.levelName,
        ...(a.reviewStatus === 'completed' && { reviewResult: a.reviewResult }),
      },
    });
  });

  // ── The stand-in for Sumsub's own page ────────────────────────
  const page = (title: string, inner: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>body{font:15px system-ui,sans-serif;max-width:520px;margin:32px auto;padding:0 16px;color:#123}label{display:block;margin:12px 0 4px}input{width:100%;padding:8px;box-sizing:border-box}button{margin-top:16px;padding:10px 16px}.note{color:#666;font-size:13px}</style></head>
<body><p class="note">Identity check simulator: a stand-in for Sumsub's page. Not a real check.</p>${inner}</body></html>`;

  app.get('/sumsub/websdk/:token', (c) => {
    const l = links.get(c.req.param('token'));
    if (!l || l.expiresAt < Date.now())
      return c.html(page('Link expired', '<h1>This link has expired</h1>'), 410);
    const company = /kyb|company/i.test(l.levelName);
    const a = applicants.get(l.externalUserId);
    if (
      a &&
      a.reviewStatus !== 'init' &&
      !(a.reviewStatus === 'completed' && a.reviewResult.reviewRejectType === 'RETRY')
    )
      return c.html(
        page(
          'Sent',
          `<h1>Your documents were sent</h1>${l.returnUrl ? `<p><a href="${esc(l.returnUrl)}">Back to the partner portal</a></p>` : ''}`,
        ),
      );
    return c.html(
      page(
        'Verify your identity',
        `<h1>Verify your ${company ? 'company' : 'identity'}</h1>
<p>Level: ${esc(l.levelName)}</p>
<form method="post">
${company ? '<label for="companyName">Company name</label><input id="companyName" name="companyName" required>' : '<label for="firstName">First name</label><input id="firstName" name="firstName" required><label for="lastName">Last name</label><input id="lastName" name="lastName" required>'}
<label for="country">Country of the document (3 letters, e.g. DEU)</label><input id="country" name="country" required maxlength="3">
<button type="submit">Send for checking</button></form>`,
      ),
    );
  });

  app.post('/sumsub/websdk/:token', async (c) => {
    const l = links.get(c.req.param('token'));
    if (!l || l.expiresAt < Date.now())
      return c.html(page('Link expired', '<h1>This link has expired</h1>'), 410);
    const f = await c.req.parseBody();
    const s = (k: string) => (typeof f[k] === 'string' ? (f[k] as string).trim().slice(0, 100) : '');
    const company = /kyb|company/i.test(l.levelName);
    const a: SimApplicant = applicants.get(l.externalUserId) ?? {
      id: randomBytes(12).toString('hex'),
      externalUserId: l.externalUserId,
      levelName: l.levelName,
      email: l.email,
      type: company ? 'company' : 'individual',
      info: {},
      reviewStatus: 'init',
      reviewResult: {},
      createDate: null,
      checks: 0,
    };
    a.info = company
      ? { companyInfo: { companyName: s('companyName'), country: s('country').toUpperCase() } }
      : { firstName: s('firstName'), lastName: s('lastName'), country: s('country').toUpperCase() };
    a.reviewStatus = 'pending';
    a.reviewResult = {};
    a.createDate = now();
    applicants.set(a.externalUserId, a);
    await sendWebhook(a, 'applicantPending');
    await decide(a);
    return c.html(
      page(
        'Sent',
        `<h1>Your documents were sent</h1><p>We will let the partner programme know the result.</p>${l.returnUrl ? `<p><a href="${esc(l.returnUrl)}">Back to the partner portal</a></p>` : ''}`,
      ),
    );
  });

  // ── Control ───────────────────────────────────────────────────
  app.get('/_sim/state', (c) =>
    c.json({ mode, webhookUrl, applicants: [...applicants.values()], links: links.size, webhooks }),
  );
  app.post('/_sim/reset', (c) => {
    applicants.clear();
    links.clear();
    webhooks.length = 0;
    mode = { outcome: 'approve' };
    webhookUrl = homeUrl;
    return c.json({ ok: true });
  });
  app.post('/_sim/mode', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as typeof mode;
    if (!['approve', 'retry', 'reject', 'manual'].includes(b.outcome))
      return c.json({ error: 'outcome' }, 400);
    mode = b;
    return c.json({ mode });
  });
  app.post('/_sim/config', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { webhookUrl?: string };
    if (b.webhookUrl) webhookUrl = b.webhookUrl;
    return c.json({ webhookUrl });
  });
  app.post('/_sim/review', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as SimApplicant['reviewResult'] & {
      externalUserId?: string;
      answer?: 'GREEN' | 'RED';
      rejectType?: 'RETRY' | 'FINAL';
    };
    const a = b.externalUserId ? applicants.get(b.externalUserId) : undefined;
    if (!a) return c.json({ error: 'no such applicant' }, 404);
    await review(a, {
      reviewAnswer: b.answer ?? 'GREEN',
      ...(b.answer === 'RED' && { reviewRejectType: b.rejectType ?? 'RETRY' }),
      rejectLabels: b.rejectLabels ?? [],
      clientComment: b.clientComment,
      moderationComment: b.moderationComment,
    });
    return c.json({ applicant: a });
  });

  return { app, applicants, webhooks };
}
