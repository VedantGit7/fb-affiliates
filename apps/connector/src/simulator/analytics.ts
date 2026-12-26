/**
 * Stand-in for Google Analytics, Plausible and Matomo (API-5): takes page views the way they do and
 * keeps them for tests. DEVELOPMENT AND TESTS ONLY. Served under /analytics:
 *
 *   POST /mp/collect, /debug/mp/collect   Google's Measurement Protocol
 *   POST /api/event                       Plausible
 *   POST /matomo.php                      Matomo
 *   GET /_sim/log, POST /_sim/reset       what came in
 */
import { Hono } from 'hono';

interface Hit {
  provider: 'ga4' | 'plausible' | 'matomo';
  site: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export function createAnalyticsSimulator() {
  const hits: Hit[] = [];
  const app = new Hono();
  const keep = (hit: Hit) => {
    hits.push(hit);
    if (hits.length > 500) hits.shift();
  };
  for (const path of ['/mp/collect', '/debug/mp/collect'])
    app.post(path, async (c) => {
      const body = await c.req.text();
      const site = c.req.query('measurement_id') ?? '';
      const event = (JSON.parse(body) as { events?: { params?: { page_location?: string } }[] }).events?.[0];
      const problems = [
        !c.req.query('api_secret') && 'api_secret is missing',
        !event?.params?.page_location && 'page_location is missing',
      ].filter(Boolean);
      if (path.startsWith('/debug'))
        return c.json({ validationMessages: problems.map((description) => ({ description })) });
      keep({ provider: 'ga4', site, url: event?.params?.page_location ?? '', headers: c.req.header(), body });
      // Google answers 204 whether or not it accepted the event
      return c.body(null, 204);
    });
  app.post('/api/event', async (c) => {
    const body = await c.req.text();
    const b = JSON.parse(body) as { domain?: string; url?: string; name?: string };
    if (!b.domain || !b.url || !b.name) return c.json({ errors: {} }, 400);
    keep({ provider: 'plausible', site: b.domain, url: b.url, headers: c.req.header(), body });
    return c.text('ok', 202);
  });
  app.post('/matomo.php', async (c) => {
    const body = await c.req.text();
    const b = new URLSearchParams(body);
    if (!b.get('idsite') || b.get('rec') !== '1') return c.text('bad request', 400);
    keep({
      provider: 'matomo',
      site: b.get('idsite') ?? '',
      url: b.get('url') ?? '',
      headers: c.req.header(),
      body,
    });
    return c.body(null, 204);
  });
  app.get('/_sim/log', (c) => c.json({ hits }));
  app.post('/_sim/reset', (c) => {
    hits.length = 0;
    return c.json({ ok: true });
  });
  return { app, hits };
}
