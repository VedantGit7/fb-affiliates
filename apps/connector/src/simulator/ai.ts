/**
 * A stand-in for Anthropic's Messages API (SPEC AI-1, AI-2), so AI reports can be built and tested
 * without an account or any cost. DEVELOPMENT AND TESTS ONLY. Nothing here reaches a real AI.
 *
 * Under /ai:
 *   POST /v1/messages        the Messages API as our adapter calls it (key sim-ai-key, as a bearer token or x-api-key).
 *                            It reads the task in the user message (packages/ai/src/prompts.ts)
 *                            and answers like a careful model would: a plan picks a report from
 *                            words in the question; a summary or an answer uses only the figures
 *                            it was sent, copied exactly, and cites the rows.
 *                            A content request (content kit) gets words made from its offer and claims.
 *   POST /_sim/next          { text } the next answer word for word (made-up wrong answers for
 *                            the tests); { refuse: true } declines; { status } answers that error
 *   GET  /_sim/log           what was received (to prove no names or emails were sent)
 *   POST /_sim/reset
 */
import { Hono } from 'hono';

const KEY = 'sim-ai-key';

interface Figure {
  label: string;
  display: string;
  change?: string;
}
interface Row {
  ref: string;
  keys: Record<string, string>;
  values: Record<string, string>;
}
interface Data {
  title: string;
  period: { label: string; from: string; to: string };
  figures: Figure[];
  rows: Row[];
}
type Next = { text?: string; refuse?: boolean; status?: number };

function plan(input: { question?: string; reports?: { key: string }[]; periods?: { key: string }[] }) {
  const q = (input.question ?? '').toLowerCase();
  const keys = (input.reports ?? []).map((r) => r.key);
  const want = [
    [/countr|where|spain|germany|uk\b/, 'countries'],
    [/product|challenge|plan size/, 'products'],
    [/campaign/, 'campaigns'],
    [/sub-?id|s1|source/, 'subids'],
    [/partner|affiliate|who/, 'affiliates'],
  ] as const;
  const report = want.find(([re, k]) => re.test(q) && keys.includes(k))?.[1] ?? keys[0] ?? 'daily';
  const periods = (input.periods ?? []).map((p) => p.key);
  const period =
    [
      [/last month/, 'lastMonth'],
      [/this month/, 'mtd'],
      [/yesterday/, 'yesterday'],
      [/last week/, 'lastWeek'],
      [/year/, '12m'],
      [/90 days|quarter/, '90d'],
      [/7 days|week/, '7d'],
    ].find(([re, k]) => (re as RegExp).test(q) && periods.includes(k as string))?.[1] ??
    (periods.includes('30d') ? '30d' : periods[0]);
  const country = /spain/.test(q) ? 'ES' : /germany/.test(q) ? 'DE' : null;
  return JSON.stringify({ report, period, country });
}

const nameOf = (r: Row) => Object.values(r.keys).join(' / ');

function write(task: string, d: Data): string {
  const parts: string[] = [];
  const [first, second] = d.figures;
  if (!first) return `The report ${d.title} has no figures for ${d.period.label}.`;
  parts.push(
    `In ${d.period.label} (${d.period.from} to ${d.period.to}), ${first.label.toLowerCase()} came to ${first.display}${first.change ? ` (${first.change} against the period before)` : ''}.`,
  );
  if (second)
    parts.push(
      `${second.label} was ${second.display}${second.change ? `, ${second.change} against the period before` : ''}.`,
    );
  const top = d.rows[0];
  if (top) {
    const [label, value] = Object.entries(top.values)[0] ?? [];
    parts.push(
      label
        ? `The largest part came from ${nameOf(top)} [${top.ref}], with ${value} ${label.toLowerCase()}.`
        : `The first row is ${nameOf(top)} [${top.ref}].`,
    );
  }
  if (task === 'answer' && !top) parts.push('The report has no rows for this question.');
  return parts.join(' ');
}

interface ContentData {
  kind?: { type?: string; maxChars?: number | null };
  language?: string;
  offer?: { title: string; details: string; code: string | null } | null;
  claims?: string[];
}

/** Content kit: words made only from the offer and the allowed claims, as JSON. */
function contentWords(d: ContentData): string {
  const es = d.language === 'es';
  const claim = d.claims?.[0] ?? '';
  if (d.kind?.type === 'banner')
    return JSON.stringify({
      headline: (d.offer?.title ?? claim).slice(0, 60),
      text: '',
      cta: es ? 'Empieza ahora' : 'Start now',
    });
  const parts = [d.offer ? `${d.offer.title}: ${d.offer.details}` : '', claim ? `${claim}.` : ''];
  if (d.offer?.code) parts.push(es ? `Usa el código ${d.offer.code}.` : `Use code ${d.offer.code}.`);
  const max = Math.max(80, (d.kind?.maxChars ?? 600) - 250);
  return JSON.stringify({ headline: '', text: parts.filter(Boolean).join(' ').slice(0, max), cta: '' });
}

interface HelpData {
  language?: string;
  question?: string;
  articles?: { key: string; title: string; body: string }[];
}

/** Help chatbot: the first sentence of the help text sharing most words with the question. */
function helpAnswer(d: HelpData): string {
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const q = words(d.question ?? '');
  const best = (d.articles ?? [])
    .map((a) => ({ a, n: [...words(`${a.title} ${a.body}`)].filter((w) => q.has(w)).length }))
    .sort((x, y) => y.n - x.n)[0];
  if (!best || best.n === 0) return JSON.stringify({ known: false, answer: '', sources: [] });
  const first = best.a.body.split(/(?<=[.!?])\s/)[0] ?? best.a.body;
  return JSON.stringify({ known: true, answer: first, sources: [best.a.key] });
}

export function createAiSimulator() {
  const app = new Hono();
  const queue: Next[] = [];
  const log: { at: string; model: string; system: string; user: string; betas: string | null }[] = [];

  app.post('/v1/messages', async (c) => {
    // Current SDKs send the key as a bearer token; older ones as x-api-key
    const auth = c.req.header('authorization');
    if (c.req.header('x-api-key') !== KEY && auth !== `Bearer ${KEY}`)
      return c.json(
        { type: 'error', error: { type: 'authentication_error', message: 'invalid API key' } },
        401,
      );
    const body = (await c.req.json().catch(() => null)) as {
      model?: string;
      system?: string;
      messages?: { content: string | { type: string; text?: string }[] }[];
      output_config?: { format?: unknown };
    } | null;
    const content = body?.messages?.[0]?.content;
    const user = typeof content === 'string' ? content : (content ?? []).map((b) => b.text ?? '').join('');
    if (!body?.model || !user)
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'model and messages are required' },
        },
        400,
      );
    log.push({
      at: new Date().toISOString(),
      model: body.model,
      system: body.system ?? '',
      user,
      betas: c.req.header('anthropic-beta') ?? null,
    });
    if (log.length > 200) log.shift();
    const next = queue.shift();
    if (next?.status)
      return c.json(
        { type: 'error', error: { type: 'api_error', message: 'simulated error' } },
        next.status as 500,
      );
    let text: string;
    let stop = 'end_turn';
    if (next?.refuse) {
      text = '';
      stop = 'refusal';
    } else if (next?.text !== undefined) {
      text = next.text;
    } else {
      let input: { task?: string; data?: Data } & Parameters<typeof plan>[0];
      try {
        input = JSON.parse(user);
      } catch {
        input = {};
      }
      text =
        input.task === 'help'
          ? helpAnswer(input as unknown as HelpData)
          : input.task === 'content'
            ? contentWords(input as unknown as ContentData)
            : input.task === 'plan'
              ? plan(input)
              : input.data
                ? write(input.task ?? 'summary', input.data)
                : 'I can only read the report data I am sent.';
    }
    return c.json({
      id: `msg_sim_${Date.now().toString(36)}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: stop === 'refusal' ? [] : [{ type: 'text', text }],
      stop_reason: stop,
      stop_sequence: null,
      ...(stop === 'refusal' && {
        stop_details: { type: 'refusal', category: null, explanation: 'simulated' },
      }),
      usage: {
        input_tokens: Math.ceil(((body.system ?? '').length + user.length) / 4),
        output_tokens: Math.max(1, Math.ceil(text.length / 4)),
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    });
  });

  app.post('/_sim/next', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Next;
    queue.push(b);
    return c.json({ queued: queue.length });
  });
  app.get('/_sim/log', (c) => c.json({ requests: log, queued: queue.length }));
  app.post('/_sim/reset', (c) => {
    queue.length = 0;
    log.length = 0;
    return c.json({ ok: true });
  });
  return { app };
}
