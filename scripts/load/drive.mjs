#!/usr/bin/env node
/**
 * Drives the tracker and the Events API at a steady rate and reports how they answered (step 5.3,
 * RUNBOOK part 3). TEST installations only: it records real clicks, sign-ups and purchases.
 *
 *   node scripts/load/drive.mjs --seconds 300 --clicks 200 --events 50 \
 *     --connector <file from setup.ts> --out result.json
 *
 *   TRACKER_URL (default http://127.0.0.1:3200)   API_URL (default http://127.0.0.1:3300)
 *   Either may list several addresses, comma-separated: requests take turns (several servers
 *   without a load balancer in front)
 *   --partners 5000   the load partners' codes LD000001… (a few get most traffic, as in fill.sql)
 *   --batch 1         events per Events API request
 *   --max-open 400    requests allowed in flight per stream; past it a request is dropped and
 *                     counted (the service is not keeping up)
 *   --retry-for 600   seconds an event batch is sent again after a 5xx or no answer, as a real
 *                     sender does (same event IDs: the API must not count them twice)
 *   --sockets 64      connections kept open to each server and reused, as a load balancer does;
 *                     a new connection per request runs the sending computer out of ports
 *
 * Arrivals are on a clock (an "open" load), so a slow answer does not slow the senders: that is
 * how real visitors and platforms behave. Clicks come from ever new addresses; their click IDs
 * (from the redirect) are used by later sign-ups, so the click → trader link is exercised too.
 * Event IDs and clicks (sub-ID s2) carry this run's tag, so a rerun never collides and lost or doubled ones can be
 * counted afterwards (`--tag` is printed and stored in the result).
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--'))
      acc.push([a.slice(2), all[i + 1]?.startsWith('--') ? 'true' : (all[i + 1] ?? 'true')]);
    return acc;
  }, []),
);
const num = (k, d) => (args[k] === undefined ? d : Number(args[k]));
const SECONDS = num('seconds', 60);
const CLICKS = num('clicks', 200);
const EVENTS = num('events', 50);
const PARTNERS = num('partners', 5000);
const BATCH = num('batch', 1);
const MAX_OPEN = num('max-open', 400);
const RETRY_FOR = num('retry-for', 600);
const SOCKETS = num('sockets', 64);
const agents = new Map();
/** One HTTP request over the server's pool of kept-open connections (fetch opens too many) */
function send(url, { method = 'GET', headers = {}, body, timeoutMs = 30_000 } = {}) {
  const u = new URL(url);
  let agent = agents.get(u.origin);
  if (!agent) {
    agent = new http.Agent({ keepAlive: true, maxSockets: SOCKETS });
    agents.set(u.origin, agent);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(u, { method, headers, agent, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode ?? 0,
          headers: { get: (k) => res.headers[k.toLowerCase()] ?? null },
          json: async () => JSON.parse(text),
        });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const turns = (list) => {
  const all = list
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  let i = 0;
  return () => all[i++ % all.length];
};
const TRACKER = turns(process.env.TRACKER_URL ?? 'http://127.0.0.1:3200');
const TRACKERS = (process.env.TRACKER_URL ?? '').split(',').filter(Boolean).length;
const API = turns(process.env.API_URL ?? 'http://127.0.0.1:3300');
const TAG = args.tag ?? `run${randomBytes(3).toString('hex')}`;
const connector = EVENTS > 0 ? JSON.parse(readFileSync(args.connector, 'utf8')) : null;

const code = () => `LD${String(1 + Math.floor(PARTNERS * Math.random() ** 3)).padStart(6, '0')}`;
const ip = () =>
  `10.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${1 + ((Math.random() * 253) | 0)}`;
const AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
];

function stream(name) {
  return { name, sent: 0, ok: 0, dropped: 0, open: 0, maxOpen: 0, status: {}, errors: {}, ms: [] };
}
const clicks = stream('clicks');
const events = stream('events');
const recentClicks = []; // click IDs seen in redirects, for sign-ups
let clickIds = 0; // redirects that carried a click ID (the click was stored)
const traders = []; // signed-up traders, for purchases
let seq = 0;
// Everything still going (requests and their retries), awaited before the result is written
const pending = new Set();
const fire = (p) => {
  pending.add(p);
  p.finally(() => pending.delete(p));
};
const sentEvents = []; // every event ID sent, with what the API said

async function timed(s, fn) {
  if (s.open >= MAX_OPEN) {
    s.dropped++;
    return;
  }
  s.open++;
  s.maxOpen = Math.max(s.maxOpen, s.open);
  s.sent++;
  const t0 = performance.now();
  try {
    const status = await fn();
    s.status[status] = (s.status[status] ?? 0) + 1;
    if (status < 400) s.ok++;
  } catch (e) {
    const k = e?.cause?.code ?? e?.name ?? 'error';
    s.errors[k] = (s.errors[k] ?? 0) + 1;
    if (e?.settle) fire(e.settle);
  } finally {
    s.ms.push(performance.now() - t0);
    s.open--;
  }
}

let failovers = 0;
async function click() {
  const path = `/r/${code()}?s1=load&s2=${TAG}`;
  const init = {
    headers: {
      'x-forwarded-for': ip(),
      'user-agent': AGENTS[(Math.random() * AGENTS.length) | 0],
      'accept-language': 'en-GB,en;q=0.9',
    },
  };
  // A tracker that does not answer at all: the next one is asked, as a load balancer would
  let res;
  try {
    res = await send(`${TRACKER()}${path}`, init);
  } catch (e) {
    if (TRACKERS < 2) throw e;
    failovers++;
    res = await send(`${TRACKER()}${path}`, init);
  }
  const id = res.headers.get('location')?.match(/[?&]fbp_cid=([^&]+)/)?.[1];
  if (id) {
    clickIds++;
    recentClicks.push(decodeURIComponent(id));
    if (recentClicks.length > 5000) recentClicks.splice(0, 1000);
  }
  return res.status;
}

function nextEvent() {
  const n = ++seq;
  const at = new Date().toISOString();
  // Four in ten are sign-ups, four purchases of someone already signed up, the rest outcomes
  const r = Math.random();
  if (r < 0.4 || traders.length < 20) {
    const trader = `${TAG}-t${n}`;
    traders.push(trader);
    const viaClick = recentClicks.length && Math.random() < 0.7;
    return {
      type: 'SIGNUP',
      id: `${TAG}-su${n}`,
      occurred_at: at,
      trader: { id: trader, country: 'GB' },
      ...(viaClick
        ? { click_id: recentClicks[(Math.random() * recentClicks.length) | 0] }
        : { referral_code: code() }),
    };
  }
  const trader = traders[(Math.random() * traders.length) | 0];
  if (r < 0.8)
    return {
      type: 'PURCHASE',
      id: `${TAG}-o${n}`,
      occurred_at: at,
      trader: { id: trader },
      amount_cents: [5900, 9900, 19900, 29900][(Math.random() * 4) | 0],
      currency: 'USD',
    };
  return {
    type: Math.random() < 0.6 ? 'CHALLENGE_FAILED' : 'CHALLENGE_PASSED',
    id: `${TAG}-x${n}`,
    occurred_at: at,
    trader: { id: trader },
  };
}

let retries = 0;
let gaveUp = 0;
async function post(body) {
  const t = Math.floor(Date.now() / 1000);
  const sig = `t=${t},v1=${createHmac('sha256', connector.secret).update(`${t}.${body}`).digest('hex')}`;
  return send(`${API()}/v1/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'x-fb-connector': connector.id,
      'x-fb-signature': sig,
    },
    body,
  });
}
async function sendEvents() {
  const batch = Array.from({ length: BATCH }, nextEvent);
  const body = JSON.stringify({ events: batch });
  const first = performance.now();
  let res = null;
  let wait = 1000;
  // The first answer is what the latency counts; later tries happen in the background
  try {
    res = await post(body);
  } catch {
    res = null;
  }
  const status = res?.status ?? 0;
  const settle = async () => {
    while (
      (!res || res.status >= 500 || res.status === 429) &&
      performance.now() - first < RETRY_FOR * 1000
    ) {
      await new Promise((ok) => setTimeout(ok, wait));
      wait = Math.min(wait * 2, 30_000);
      retries++;
      try {
        res = await post(body);
      } catch {
        res = null;
      }
    }
    if (!res || res.status >= 500 || res.status === 429) gaveUp += batch.length;
    const out = res ? await res.json().catch(() => null) : null;
    for (const e of batch) {
      const r = out?.results?.find((x) => x.id === e.id);
      sentEvents.push({
        id: e.id,
        type: e.type,
        http: res?.status ?? 0,
        status: r?.status ?? null,
        duplicate: r?.duplicate ?? null,
      });
    }
  };
  if (status === 0) throw Object.assign(new Error('no answer'), { name: 'no answer', settle: settle() });
  fire(settle());
  return status;
}

function pct(a, p) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
}
function summary(s, rate) {
  return {
    target_per_second: rate,
    achieved_per_second: +(s.sent / SECONDS).toFixed(1),
    sent: s.sent,
    ok: s.ok,
    dropped: s.dropped,
    max_in_flight: s.maxOpen,
    status: s.status,
    errors: s.errors,
    ms: { p50: pct(s.ms, 50), p95: pct(s.ms, 95), p99: pct(s.ms, 99), max: pct(s.ms, 100) },
  };
}

// The clock: every 10 ms send what is due for each stream
const start = performance.now();
const due = { clicks: 0, events: 0 };
const timer = setInterval(() => {
  const elapsed = (performance.now() - start) / 1000;
  if (elapsed >= SECONDS) return;
  while (due.clicks < elapsed * CLICKS) {
    due.clicks++;
    fire(timed(clicks, click));
  }
  while (due.events < (elapsed * EVENTS) / BATCH) {
    due.events++;
    fire(timed(events, sendEvents));
  }
}, 10);
const progress = setInterval(() => {
  const e = Math.round((performance.now() - start) / 1000);
  console.log(
    `${e}s  clicks ${clicks.sent} (open ${clicks.open}, dropped ${clicks.dropped})  events ${events.sent} (open ${events.open}, dropped ${events.dropped})`,
  );
}, 10_000);

await new Promise((ok) => setTimeout(ok, SECONDS * 1000));
clearInterval(timer);
clearInterval(progress);
// Retries add to the set while it is awaited
while (pending.size) await Promise.allSettled([...pending]);
const result = {
  tag: TAG,
  seconds: SECONDS,
  clicks: { ...summary(clicks, CLICKS), with_click_id: clickIds, failovers },
  events: {
    ...summary(events, EVENTS / BATCH),
    batch: BATCH,
    event_count: sentEvents.length,
    retries,
    gave_up: gaveUp,
  },
  events_by_result: sentEvents.reduce((m, e) => {
    const k = `${e.http} ${e.status ?? '-'}${e.duplicate ? ' duplicate' : ''}`;
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {}),
};
if (args.out) writeFileSync(args.out, JSON.stringify({ ...result, sent_events: sentEvents }, null, 1));
console.log(JSON.stringify(result, null, 1));
// The kept-open connections would keep the process alive
for (const a of agents.values()) a.destroy();
