/**
 * Stand-ins for the third-party apps (APP-1). DEVELOPMENT AND TESTS ONLY. Served under /apps:
 *
 *   GET  /crisp/l.js, /intercom/widget/:id, /gtm/gtm.js   small scripts in place of Crisp’s,
 *        Intercom’s and Google Tag Manager’s: each tells us it loaded, on which page and with
 *        what it was given, and the chats show a small button
 *   POST /_sim/hit                                         where those scripts report
 *   /hubspot/crm/v3/...                                    HubSpot’s contacts API: batch upsert,
 *        GDPR delete and a one-contact read to test the token
 *   GET /_sim/log, POST /_sim/reset, POST /_sim/next       what came in; the next HubSpot answer
 */
import { Hono } from 'hono';

interface Hit {
  app: string;
  page: string;
  given: unknown;
  at: string;
}
interface CrmRequest {
  path: string;
  auth: string | null;
  body: unknown;
}
const SIM_HUBSPOT_TOKEN = 'sim-hubspot-token';

const js = (body: string) =>
  new Response(body, {
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    },
  });

/** Reports to /_sim/hit; `self` is where this script was loaded from */
const report = (app: string, given: string) => `
  (function () {
    var me = document.currentScript && document.currentScript.src;
    var base = me ? me.slice(0, me.indexOf('/apps/') + 5) : '';
    try {
      fetch(base + '/_sim/hit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: ${JSON.stringify(app)}, page: location.pathname, given: ${given} }),
      });
    } catch (e) {}
  })();`;

const bubble = (name: string) => `
  (function () {
    if (document.getElementById('sim-chat')) return;
    var b = document.createElement('div');
    b.id = 'sim-chat';
    b.setAttribute('data-testid', 'sim-chat');
    b.setAttribute('data-provider', ${JSON.stringify(name)});
    b.textContent = ${JSON.stringify(`${name} chat (simulator)`)};
    b.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:60;background:#22335F;color:#fff;padding:10px 14px;border-radius:999px;font:13px Arial,sans-serif';
    document.body.appendChild(b);
  })();`;

export function createAppsSimulator() {
  const hits: Hit[] = [];
  const crm: CrmRequest[] = [];
  const contacts = new Map<string, { id: string; properties: Record<string, string> }>();
  const next: { status: number }[] = [];
  let seq = 1000;
  const app = new Hono();

  app.get('/crisp/l.js', () =>
    js(
      report(
        'crisp',
        '{ website: window.CRISP_WEBSITE_ID || null, queue: (window.$crisp || []).slice(0, 20) }',
      ) + bubble('Crisp'),
    ),
  );
  app.get('/intercom/widget/:id', (c) =>
    js(
      report(
        'intercom',
        `{ appId: ${JSON.stringify(c.req.param('id'))}, settings: window.intercomSettings || null }`,
      ) +
        `window.Intercom = window.Intercom || function () {};` +
        bubble('Intercom'),
    ),
  );
  app.get('/gtm/gtm.js', (c) =>
    js(
      report(
        'gtm',
        `{ id: ${JSON.stringify(c.req.query('id') ?? '')}, dataLayer: (window.dataLayer || []).slice(0, 20) }`,
      ) + 'window.__simGtm = true;',
    ),
  );
  app.post('/_sim/hit', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<Hit>;
    hits.push({
      app: String(b.app),
      page: String(b.page),
      given: b.given ?? null,
      at: new Date().toISOString(),
    });
    if (hits.length > 500) hits.shift();
    return c.json({ ok: true }, 200, { 'access-control-allow-origin': '*' });
  });
  app.options(
    '/_sim/hit',
    () =>
      new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'content-type',
        },
      }),
  );

  // ─── HubSpot ───────────────────────────────────────────────────────
  const hub = new Hono();
  hub.use('*', async (c, nextHandler) => {
    const auth = c.req.header('authorization') ?? null;
    crm.push({
      path: c.req.path,
      auth,
      body: await c.req.raw
        .clone()
        .json()
        .catch(() => null),
    });
    if (crm.length > 500) crm.shift();
    if (auth !== `Bearer ${SIM_HUBSPOT_TOKEN}`)
      return c.json(
        {
          status: 'error',
          category: 'INVALID_AUTHENTICATION',
          message: 'Authentication credentials not found',
        },
        401,
      );
    const forced = next.shift();
    if (forced)
      return c.json(
        { status: 'error', category: 'SIMULATED', message: `Simulated ${forced.status}` },
        forced.status as 500,
      );
    await nextHandler();
  });
  hub.get('/crm/v3/objects/contacts', (c) =>
    c.json({ results: [...contacts.values()].slice(0, Number(c.req.query('limit') ?? 10)) }),
  );
  hub.post('/crm/v3/objects/contacts/batch/upsert', async (c) => {
    const b = (await c.req.json()) as {
      inputs?: { idProperty?: string; id?: string; properties?: Record<string, string> }[];
    };
    const inputs = b.inputs ?? [];
    if (!inputs.length || inputs.length > 100)
      return c.json(
        { status: 'error', category: 'VALIDATION_ERROR', message: 'Between 1 and 100 inputs' },
        400,
      );
    const results = [];
    for (const i of inputs) {
      if (i.idProperty !== 'email' || !i.id || !i.id.includes('@'))
        return c.json(
          { status: 'error', category: 'VALIDATION_ERROR', message: 'idProperty email needs an email' },
          400,
        );
      const known = contacts.get(i.id);
      const row = {
        id: known?.id ?? String(seq++),
        properties: { ...(known?.properties ?? {}), ...(i.properties ?? {}), email: i.id },
      };
      contacts.set(i.id, row);
      results.push({ id: row.id, properties: row.properties, new: !known });
    }
    return c.json({ status: 'COMPLETE', results });
  });
  hub.post('/crm/v3/objects/contacts/gdpr-delete', async (c) => {
    const b = (await c.req.json()) as { objectId?: string; idProperty?: string };
    const key =
      b.idProperty === 'email'
        ? b.objectId
        : [...contacts.values()].find((x) => x.id === b.objectId)?.properties.email;
    if (key) contacts.delete(key);
    return c.body(null, 204);
  });
  app.route('/hubspot', hub);

  app.get('/_sim/log', (c) => c.json({ hits, crm, contacts: [...contacts.values()] }));
  app.post('/_sim/reset', (c) => {
    hits.length = 0;
    crm.length = 0;
    contacts.clear();
    next.length = 0;
    return c.json({ ok: true });
  });
  app.post('/_sim/next', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { status?: number };
    next.push({ status: b.status ?? 500 });
    return c.json({ queued: next.length });
  });
  return { app, hits, crm, contacts };
}
