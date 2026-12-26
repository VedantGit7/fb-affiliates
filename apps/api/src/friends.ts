/**
 * The refer-a-friend widget for Funded Beyond's own website and trader dashboard (RAF-1, BEY-15).
 *
 *   GET  /friends/widget.js   the script the website loads; it puts the widget in a frame
 *   GET  /friends/widget      the page in the frame; the token is after the # and never in a log
 *   POST /friends/view        what the frame shows, for a signed token
 *   GET  /friends/me          the same as JSON, for a design of the website's own
 *
 * The website signs who the trader is with its widget key (@fb/shared/friend-tokens). Without that
 * signature nothing is shown, so nobody can open another trader's widget. Browsers refuse the frame
 * on any website staff have not listed.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_BRAND_ID, hitRateLimit, type PrismaClient } from '@fb/db';
import { friendProgram, friendWidgetView, widgetKeys } from '@fb/ingest';
import { verifyWidgetToken } from '@fb/shared/friend-tokens';
import {
  friendWidgetCss,
  renderFriendWidget,
  renderMessage,
  type WidgetView,
} from '@fb/shared/friend-widget';
import { friendText, isFriendLanguage } from '@fb/shared/friends';
import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context, Env } from 'hono';
import { ErrorSchema } from './schemas';

/** Views per caller address per minute, when rate limits are on */
export const FRIEND_VIEWS_PER_MINUTE = 120;

const Terms = z
  .object({
    kind: z.enum(['DISCOUNT', 'CREDIT', 'CASH']),
    percent: z.number().optional(),
    cents: z.number().optional(),
  })
  .nullable();
export const FriendViewSchema = z
  .object({
    status: z.enum(['ok', 'not_yet', 'not_available', 'off']),
    language: z.string(),
    currency: z.string(),
    link: z.string(),
    code: z.string(),
    welcome_percent: z.number().nullable(),
    wait_days: z.number(),
    offers: z.array(z.object({ products: z.array(z.string()), mine: Terms, friend: Terms })),
    totals: z.object({ friends: z.number(), bought: z.number(), waiting: z.number(), given: z.number() }),
    friends: z.array(
      z.object({
        number: z.number(),
        joined_at: z.string(),
        state: z.enum(['joined', 'bought', 'refunded']),
      }),
    ),
    rewards: z.array(
      z.object({
        friend: z.number().nullable(),
        terms: Terms,
        state: z.enum(['waiting', 'checking', 'given', 'taken_back', 'rejected']),
        ready_at: z.string(),
        code: z.string().nullable(),
        code_until: z.string().nullable(),
        code_used: z.boolean(),
      }),
    ),
  })
  .openapi('FriendView');

/** Our field names as the API writes them: joinedAt → joined_at */
function snake(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(snake);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snake(x)]),
  );
}

const error = (description: string) => ({
  description,
  content: { 'application/json': { schema: ErrorSchema } },
});
const meRoute = createRoute({
  method: 'get',
  path: '/friends/me',
  summary: 'Refer a friend: one trader’s link, friends and rewards',
  description:
    'What the widget shows, as data, for a design of your own. Send the token the website signs for the trader as "Authorization: Bearer <token>": a JSON Web Token (HS256, signed with the widget key) with sub (the trader’s ID on the platform) and exp (at most an hour ahead).',
  security: [{ widgetToken: [] }],
  responses: {
    200: {
      description: 'The trader’s view',
      content: { 'application/json': { schema: FriendViewSchema } },
    },
    401: error('Missing, wrong or expired token'),
    429: error('Too many requests (see the Retry-After header)'),
  },
});

type Seen = { ok: true; view: WidgetView; css: string; html: string } | { ok: false; response: Response };

export function friendRoutes<E extends Env>(
  app: OpenAPIHono<E>,
  deps: {
    prisma: PrismaClient;
    now: () => Date;
    /** The caller's key for rate limits; null when they are off */
    callerKey: ((c: Context<E>) => string) | null;
  },
) {
  const { prisma, now } = deps;
  // Public friend pages are the first brand's; other brands' trader pages are an open item (ROL-4)
  const brandId = DEFAULT_BRAND_ID;

  async function see(c: Context<E>): Promise<Seen> {
    const refuse = (
      status: 401 | 429,
      code: string,
      message: string,
      headers: Record<string, string> = {},
    ) => ({
      ok: false as const,
      response: Response.json({ error: code, message }, { status, headers }),
    });
    if (deps.callerKey) {
      const r = await hitRateLimit(prisma, 'friend_view', deps.callerKey(c), {
        max: FRIEND_VIEWS_PER_MINUTE,
        windowSeconds: 60,
      });
      if (!r.allowed)
        return refuse(429, 'rate_limited', 'too many requests', { 'Retry-After': String(r.retryAfter) });
    }
    const token = /^Bearer ([\w.-]+)$/.exec(c.req.header('authorization') ?? '')?.[1];
    if (!token) return refuse(401, 'unauthorized', 'send the token as "Authorization: Bearer <token>"');
    const check = verifyWidgetToken(token, await widgetKeys(prisma, brandId, now()), now());
    if (!check.ok) return refuse(401, check.expired ? 'expired' : 'unauthorized', check.reason);
    const { view, look } = await friendWidgetView(prisma, {
      brandId,
      traderExternalId: check.claims.sub,
      platform: check.claims.platform,
      language: check.claims.lang,
      now: now(),
    });
    return { ok: true, view, html: renderFriendWidget(view, look), css: friendWidgetCss(look) };
  }

  app.get('/friends/widget.js', (c) =>
    c.body(LOADER, 200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    }),
  );

  app.get('/friends/widget', async (c) => {
    const { settings } = await friendProgram(prisma, brandId);
    const portal = origin(process.env.NEXT_PUBLIC_APP_URL);
    const sites = [...new Set([...settings.sites, ...(portal ? [portal] : [])])];
    const nonce = randomBytes(16).toString('base64');
    return c.html(framePage(nonce), 200, {
      'Content-Security-Policy': [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${sites.length ? sites.join(' ') : "'none'"}`,
      ].join('; '),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
  });

  app.post('/friends/view', async (c) => {
    c.header('Cache-Control', 'no-store');
    const r = await see(c);
    if (r.ok) return c.json({ html: r.html, css: r.css, language: r.view.language });
    // The trader reads a sentence in their language; the reason is for who builds it in
    const { look } = await friendProgram(prisma, brandId);
    const lang = (c.req.header('accept-language') ?? 'en').slice(0, 2).toLowerCase();
    const language = isFriendLanguage(lang) ? lang : 'en';
    const body = (await r.response.json()) as { error: string; message: string };
    return c.json(
      { ...body, html: renderMessage(friendText(look, 'expired', language)), css: friendWidgetCss(look) },
      r.response.status as 401 | 429,
    );
  });

  // The website's own pages may ask from the browser; others get no permission from it
  app.use('/friends/me', async (c, next) => {
    const from = c.req.header('origin');
    if (from && (await friendProgram(prisma, brandId)).settings.sites.includes(from)) {
      c.header('Access-Control-Allow-Origin', from);
      c.header('Access-Control-Allow-Headers', 'Authorization');
      c.header('Access-Control-Max-Age', '600');
    }
    c.header('Vary', 'Origin');
    c.header('Cache-Control', 'no-store');
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    await next();
  });
  app.openapi(meRoute, async (c) => {
    const r = await see(c as unknown as Context<E>);
    if (!r.ok) return r.response as never;
    return c.json(snake(r.view) as z.infer<typeof FriendViewSchema>, 200);
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'widgetToken', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Signed by the website with the widget key (HS256)',
  });
}

function origin(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

/**
 * The website's side:
 *
 *   <div id="invite"></div>
 *   <script src="https://<api>/friends/widget.js" data-target="invite" data-token="<token>" async></script>
 *
 * or, in a page that changes without loading again:
 *   FundedBeyondFriends.show(document.getElementById('invite'), token)
 */
const LOADER = `/* Funded Beyond: invite a friend */
(function () {
  'use strict';
  var el = document.currentScript;
  var api = el && el.src ? new URL(el.src).origin : '';
  var frames = [];
  window.addEventListener('message', function (e) {
    if (e.origin !== api || !e.data || e.data.type !== 'fb-friends:height') return;
    for (var i = 0; i < frames.length; i++)
      if (frames[i].contentWindow === e.source)
        frames[i].style.height = Math.min(20000, Math.max(80, Number(e.data.height) || 0)) + 'px';
  });
  function show(target, token) {
    if (!target || !token) return null;
    var f = document.createElement('iframe');
    f.title = 'Invite a friend';
    f.setAttribute('allow', 'clipboard-write');
    f.setAttribute('scrolling', 'no');
    f.style.cssText = 'display:block;width:100%;height:320px;border:0;color-scheme:normal';
    f.src = api + '/friends/widget#' + encodeURIComponent(token);
    target.textContent = '';
    target.appendChild(f);
    frames.push(f);
    return f;
  }
  window.FundedBeyondFriends = { show: show };
  var token = el && el.getAttribute('data-token');
  var id = el && el.getAttribute('data-target');
  if (!token) return;
  var start = function () {
    var target = id ? document.getElementById(id) : null;
    if (!target && el.parentNode) { target = document.createElement('div'); el.parentNode.insertBefore(target, el); }
    show(target, token);
  };
  if (id && !document.getElementById(id) && document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start);
  else start();
})();
`;

const framePage = (nonce: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invite a friend</title><style nonce="${nonce}" id="look">body{margin:0}</style></head>
<body><main id="widget" aria-live="polite"></main>
<script nonce="${nonce}">
(function () {
  'use strict';
  var box = document.getElementById('widget');
  var token = decodeURIComponent(location.hash.slice(1));
  var tell = function () {
    parent.postMessage({ type: 'fb-friends:height', height: Math.ceil(box.getBoundingClientRect().height) }, '*');
  };
  fetch('/friends/view', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, credentials: 'omit' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (d.error) console.error('Invite a friend: ' + d.message);
      if (d.language) document.documentElement.lang = d.language;
      document.getElementById('look').textContent = d.css || '';
      box.innerHTML = d.html || '';
      tell();
      if (window.ResizeObserver) new ResizeObserver(tell).observe(box);
    })
    .catch(function (e) { console.error('Invite a friend could not be loaded', e); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-copy]') : null;
    if (!b) return;
    var input = document.getElementById(b.getAttribute('data-copy'));
    var done = function () {
      var before = b.textContent;
      if (before === b.getAttribute('data-done')) return;
      b.textContent = b.getAttribute('data-done');
      setTimeout(function () { b.textContent = before; }, 2000);
    };
    var byHand = function () { input.focus(); input.select(); if (document.execCommand('copy')) done(); };
    if (navigator.clipboard) navigator.clipboard.writeText(input.value).then(done, byHand); else byHand();
  });
})();
</script></body></html>`;
