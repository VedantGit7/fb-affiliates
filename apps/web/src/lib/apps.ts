/**
 * Third-party apps on the server (SPEC APP-1): the settings and their secrets, what each person’s
 * browser may load, guided tours, the help chatbot and the CRM sync.
 *
 * Without APPS_ALLOW_LIVE=true the outside scripts and the CRM go to the local simulator
 * (APPS_SIMULATOR_URL, on this machine only), so nothing reaches the real providers.
 */
import { createHash, createHmac } from 'node:crypto';
import {
  checkNumbers,
  emailsIn,
  HELP_SCHEMA,
  type HelpInput,
  type HelpReply,
  helpMessage,
  helpSystem,
} from '@fb/ai';
import type { Prisma, PrismaClient } from '@fb/db';
import { msg } from '@fb/i18n';
import {
  type AppsSettings,
  type Audience,
  bestArticles,
  CRM_FIELDS,
  type CrmFieldKey,
  LIVE_SOURCES,
  reaches,
  type ScriptApp,
  simulatorScript,
  textIn,
  type Viewer,
} from '@fb/shared/apps';
import { withBrand } from '@/lib/brand-context';
import { aiSettings, callAi, failure, noSpend } from './ai-reports';
import { apps, appsLive, appsSimulatorUrl, secret } from './apps-settings';
import { allowedFrom, LINK, SHORT } from './content-kit';

type Db = PrismaClient;

export * from './apps-settings';

// ─── What a person’s browser loads ────────────────────────────────────

export interface ScriptToLoad {
  app: ScriptApp;
  src: string;
  pages: string[];
  /** Set on window before the script loads */
  init: Record<string, unknown>;
}

export interface Person {
  userId: string;
  name: string;
  email: string;
  locale: string;
  affiliateId: string | null;
  viewer: Viewer;
}

function scriptSrc(app: ScriptApp, id: string) {
  return appsLive() ? LIVE_SOURCES[app].script(id) : simulatorScript(appsSimulatorUrl(), app, id);
}

/** The scripts, tours and chatbot for one person; nothing outside while staff are signed in as them */
export async function clientConfig(db: Db, brandId: string, p: Person) {
  const s = await apps(db, brandId);
  const lang = p.locale.slice(0, 2);
  const scripts: ScriptToLoad[] = [];
  const outsideOk = !p.viewer.impersonated && p.viewer.kind !== 'staff';
  if (outsideOk && s.chat.enabled && s.chat.accountId && reaches(s.chat, p.viewer)) {
    if (s.chat.provider === 'crisp') {
      scripts.push({
        app: 'crisp',
        src: scriptSrc('crisp', s.chat.accountId),
        pages: s.chat.pages,
        init: {
          CRISP_WEBSITE_ID: s.chat.accountId,
          CRISP_RUNTIME_CONFIG: { locale: lang },
          $crisp: s.chat.identify
            ? [
                ['set', 'user:email', [p.email]],
                ['set', 'user:nickname', [p.name]],
                ['set', 'session:data', [[['partner_id', p.affiliateId ?? '']]]],
              ]
            : [],
        },
      });
    } else {
      const secretKey = s.chat.identify ? await secret(db, brandId, 'intercomSecret') : null;
      scripts.push({
        app: 'intercom',
        src: scriptSrc('intercom', s.chat.accountId),
        pages: s.chat.pages,
        init: {
          intercomSettings: {
            api_base: 'https://api-iam.intercom.io',
            app_id: s.chat.accountId,
            language_override: lang,
            ...(s.chat.identify
              ? {
                  user_id: p.userId,
                  name: p.name,
                  email: p.email,
                  partner_id: p.affiliateId,
                  ...(secretKey
                    ? { user_hash: createHmac('sha256', secretKey).update(p.userId).digest('hex') }
                    : {}),
                }
              : {}),
          },
        },
      });
    }
  }
  if (outsideOk && s.gtm.enabled && s.gtm.containerId && reaches(s.gtm, p.viewer)) {
    scripts.push({
      app: 'gtm',
      src: scriptSrc('gtm', s.gtm.containerId),
      pages: s.gtm.pages,
      init: {
        dataLayer: [
          ...(s.gtm.sendPartner
            ? [{ partner_id: p.affiliateId, partner_country: p.viewer.country, audience: p.viewer.kind }]
            : []),
          { 'gtm.start': Date.now(), event: 'gtm.js' },
        ],
      },
    });
  }
  const audience = p.viewer.kind === 'staff' ? 'staff' : 'partners';
  const seen = s.tours.enabled
    ? await db.appTourView.findMany({ where: { userId: p.userId }, select: { tourKey: true, version: true } })
    : [];
  const tours = s.tours.enabled
    ? s.tours.tours
        .filter((t) => t.active && t.audience === audience && t.steps.length)
        .map((t) => ({
          key: t.key,
          name: t.name,
          version: t.version,
          seen: seen.some((v) => v.tourKey === t.key && v.version >= t.version),
          steps: t.steps.map((st) => ({
            page: st.page,
            target: st.target,
            title: textIn(st.title, lang),
            text: textIn(st.text, lang),
          })),
        }))
    : [];
  const bot = s.chatbot.enabled && s.chatbot.audiences.includes(p.viewer.kind);
  return {
    live: appsLive(),
    scripts,
    tours,
    chatbot: bot
      ? {
          welcome: textIn(s.chatbot.welcome, lang),
          dailyLimit: s.chatbot.dailyLimit,
          used: await helpUsedToday(db, p.userId),
          articles: helpArticles(s, audience, lang),
        }
      : null,
    // What the apps that are on receive, for the partner’s “Apps on this portal”
    notice: {
      chat: s.chat.enabled ? { provider: s.chat.provider, identify: s.chat.identify } : null,
      gtm: s.gtm.enabled ? { sendPartner: s.gtm.sendPartner } : null,
      crm: s.crm.enabled
        ? { fields: s.crm.fields.filter((f) => f.on || f.key === 'email').map((f) => f.key) }
        : null,
      tours: s.tours.enabled,
      chatbot: s.chatbot.enabled,
    },
  };
}

// ─── Tours ────────────────────────────────────────────────────────────

export async function recordTour(
  db: Db,
  brandId: string,
  userId: string,
  tourKey: string,
  version: number,
  status: 'done' | 'skipped',
) {
  const s = await apps(db, brandId);
  const tour = s.tours.tours.find((t) => t.key === tourKey);
  if (!tour) return false;
  await db.appTourView.upsert({
    where: { userId_tourKey: { userId, tourKey } },
    create: { brandId, userId, tourKey, version: Math.min(version, tour.version), status },
    update: { version: Math.min(version, tour.version), status },
  });
  return true;
}

// ─── The help chatbot ─────────────────────────────────────────────────

const dayStart = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export const helpUsedToday = (db: Db, userId: string) =>
  db.aiRun.count({ where: { userId, kind: 'help', createdAt: { gte: dayStart() } } });

export function helpArticles(s: AppsSettings, audience: 'partners' | 'staff', lang: string) {
  return s.chatbot.articles
    .filter((a) => a.active && (a.audience === 'all' || a.audience === audience))
    .map((a) => ({ key: a.key, title: textIn(a.title, lang), body: textIn(a.body, lang) }));
}

export type HelpResult =
  | { ok: true; known: true; answer: string; sources: { key: string; title: string; body: string }[] }
  | { ok: true; known: false; answer: string; sources: [] }
  | { ok: false; status: number; error: string };

/** Answers a question from the help texts only; says so when they do not answer it */
export async function askHelp(
  db: Db,
  o: {
    brandId: string;
    userId: string;
    affiliateId: string | null;
    audience: Audience;
    locale: string;
    question: string;
  },
  now = new Date(),
): Promise<HelpResult> {
  const s = await apps(db, o.brandId);
  const lang = o.locale.slice(0, 2);
  const unknown = textIn(s.chatbot.unknown, lang);
  if (!s.chatbot.enabled || !s.chatbot.audiences.includes(o.audience))
    return { ok: false, status: 403, error: msg('The help chatbot is not on') };
  if ((await helpUsedToday(db, o.userId)) >= s.chatbot.dailyLimit)
    return { ok: false, status: 429, error: msg('You have asked all the questions you may ask today') };
  const audience = o.audience === 'staff' ? 'staff' : 'partners';
  const articles = bestArticles(o.question, helpArticles(s, audience, lang));
  const ai = await aiSettings(db, o.brandId);
  const spend = noSpend();
  const record = (data: Partial<Prisma.AiRunUncheckedCreateInput>) =>
    db.aiRun.create({
      data: {
        brandId: o.brandId,
        kind: 'help',
        userId: o.userId,
        affiliateId: o.affiliateId,
        question: o.question.slice(0, 500),
        facts: { articles: articles.map((a) => a.key) } as Prisma.InputJsonValue,
        provider: ai.provider,
        model: spend.model,
        inputTokens: spend.inputTokens,
        outputTokens: spend.outputTokens,
        costMillicents: spend.costMillicents,
        createdAt: now,
        status: 'failed',
        ...data,
      },
    });
  // No help text shares a word with the question: nothing to ask the AI
  if (!articles.length) {
    await record({ status: 'unknown', reason: 'No help text matches the question', answer: unknown });
    return { ok: true, known: false, answer: unknown, sources: [] };
  }
  const input: HelpInput = {
    task: 'help',
    language: lang,
    question: o.question,
    articles: articles.map(({ key, title, body }) => ({ key, title, body })),
  };
  // Nothing that looks like an email address is sent to the AI
  if (emailsIn(o.question).length) {
    await record({ status: 'invalid', reason: 'The question held an email address', question: null });
    return { ok: false, status: 400, error: msg('Please ask without an email address: nothing was sent') };
  }
  let text: string;
  try {
    text = await callAi(
      db,
      o.brandId,
      ai,
      { system: helpSystem({ language: lang }), user: helpMessage(input), schema: HELP_SCHEMA },
      spend,
      now,
      { enabled: s.chatbot.enabled, message: 'The help chatbot is switched off' },
    );
  } catch (e) {
    const f = failure(e);
    await record({ status: f.status, reason: f.reason });
    return {
      ok: false,
      status: 503,
      error: msg('The help chatbot cannot answer right now. Please try again later.'),
    };
  }
  const r = parseHelp(text);
  const check = r
    ? checkHelp(r, articles)
    : { ok: false, reason: 'The AI’s answer was not in the expected form' };
  if (!r || !check.ok) {
    await record({ aiText: text, status: 'blocked', reason: check.reason, answer: unknown });
    return { ok: true, known: false, answer: unknown, sources: [] };
  }
  if (!r.known) {
    await record({
      aiText: text,
      status: 'unknown',
      reason: 'The help texts do not answer it',
      answer: unknown,
    });
    return { ok: true, known: false, answer: unknown, sources: [] };
  }
  const used = articles.filter((a) => r.sources.includes(a.key));
  await record({ aiText: text, status: 'answered', answer: r.answer });
  return {
    ok: true,
    known: true,
    answer: r.answer,
    sources: used.map(({ key, title, body }) => ({ key, title, body })),
  };
}

function parseHelp(text: string): HelpReply | null {
  try {
    const j = JSON.parse(text) as Partial<HelpReply>;
    if (typeof j?.known !== 'boolean' || typeof j.answer !== 'string' || !Array.isArray(j.sources))
      return null;
    return { known: j.known, answer: j.answer.trim(), sources: j.sources.map(String) };
  } catch {
    return null;
  }
}

/** A known answer must name help texts it was given, and only use their numbers; no links */
export function checkHelp(
  r: HelpReply,
  articles: readonly { key: string; title: string; body: string }[],
): { ok: boolean; reason: string | null } {
  if (!r.known) return { ok: true, reason: null };
  if (!r.answer) return { ok: false, reason: 'It said it knew but gave no answer' };
  if (r.answer.length > 1200) return { ok: false, reason: 'The answer is too long' };
  if (!r.sources.length) return { ok: false, reason: 'It named no help text' };
  const keys = new Set(articles.map((a) => a.key));
  const strange = r.sources.filter((k) => !keys.has(k));
  if (strange.length)
    return { ok: false, reason: `It named help texts it was not given: ${strange.join(', ')}` };
  const sources = articles
    .filter((a) => r.sources.includes(a.key))
    .map((a) => `${a.title}\n${a.body}`)
    .join('\n');
  const allowed = allowedFrom(sources);
  const numbers = checkNumbers(r.answer, allowed.numbers);
  const short = [...r.answer.matchAll(SHORT)]
    .map((m) => m[0])
    .filter((x) => !allowed.short.has(x.replace(/\s/g, '').toLowerCase()));
  if (!numbers.ok || short.length)
    return {
      ok: false,
      reason: `These numbers are not in the help texts: ${[...numbers.wrong, ...short].slice(0, 5).join(', ')}`,
    };
  if (LINK.test(r.answer) || emailsIn(r.answer).length)
    return { ok: false, reason: 'It wrote a link or an email address' };
  return { ok: true, reason: null };
}

// ─── The CRM sync (HubSpot) ───────────────────────────────────────────

export const SIM_HUBSPOT_TOKEN = 'sim-hubspot-token';
export const HUBSPOT_LIVE = 'https://api.hubapi.com';

async function hubspot(db: Db, brandId: string) {
  if (appsLive()) {
    const token = await secret(db, brandId, 'hubspotToken');
    if (!token) throw new Error('There is no HubSpot access token yet');
    return { base: HUBSPOT_LIVE, token };
  }
  return { base: `${appsSimulatorUrl()}/hubspot`, token: SIM_HUBSPOT_TOKEN };
}

async function hubspotCall(
  h: { base: string; token: string },
  path: string,
  init: { method?: string; json?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${h.base}${path}`, {
    method: init.method ?? (init.json === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${h.token}`, 'content-type': 'application/json' },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* keep the text */
  }
  return { status: res.status, body };
}

const crmMessage = (r: { status: number; body: unknown }) =>
  `HubSpot answered ${r.status}${(r.body as { message?: string } | null)?.message ? `: ${(r.body as { message: string }).message}` : ''}`.slice(
    0,
    500,
  );

/** Tries the token with one small read */
export async function testCrm(db: Db, brandId: string): Promise<{ ok: boolean; message: string }> {
  try {
    const r = await hubspotCall(await hubspot(db, brandId), '/crm/v3/objects/contacts?limit=1');
    return r.status === 200
      ? {
          ok: true,
          message: appsLive()
            ? 'HubSpot accepted the token'
            : 'The simulator accepted the request (live apps are off)',
        }
      : { ok: false, message: crmMessage(r) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** The CRM properties of partners, as chosen in the settings */
export async function crmRows(db: Db, brandId: string, s: AppsSettings, affiliateIds?: string[]) {
  const on = new Set(s.crm.fields.filter((f) => f.on || f.key === 'email').map((f) => f.key));
  const property = (k: CrmFieldKey) =>
    s.crm.fields.find((f) => f.key === k)?.property ?? CRM_FIELDS.find((f) => f.key === k)?.property ?? k;
  const partners = await db.affiliate.findMany({
    where: {
      brandId,
      ...(affiliateIds ? { id: { in: affiliateIds } } : {}),
      status: { in: s.crm.statuses as never[] },
      ...(s.crm.countries.length ? { country: { in: s.crm.countries } } : {}),
    },
    select: {
      id: true,
      country: true,
      phone: true,
      companyName: true,
      website: true,
      referralCode: true,
      createdAt: true,
      managerId: true,
      partnerGroup: { select: { name: true } },
      status: true,
      user: { select: { email: true, name: true, locale: true } },
      _count: { select: { traders: true } },
    },
  });
  const earned = on.has('earned')
    ? await db.commission.groupBy({
        by: ['affiliateId'],
        where: { affiliateId: { in: partners.map((p) => p.id) }, status: { in: ['APPROVED', 'PAID'] } },
        _sum: { amountCents: true },
      })
    : [];
  const managers = on.has('manager')
    ? await db.user.findMany({
        where: { id: { in: [...new Set(partners.map((p) => p.managerId).filter(Boolean) as string[])] } },
        select: { id: true, name: true },
      })
    : [];
  return partners.map((p) => {
    const [first, ...rest] = (p.user.name ?? '').trim().split(/\s+/);
    const all: Record<CrmFieldKey, string> = {
      email: p.user.email,
      firstname: first ?? '',
      lastname: rest.join(' '),
      country: p.country ?? '',
      phone: p.phone ?? '',
      company: p.companyName ?? '',
      website: p.website ?? '',
      referralCode: p.referralCode,
      status: p.status,
      joinedAt: p.createdAt.toISOString().slice(0, 10),
      language: p.user.locale,
      group: p.partnerGroup?.name ?? '',
      manager: managers.find((m) => m.id === p.managerId)?.name ?? '',
      traders: String(p._count.traders),
      earned: (((earned.find((e) => e.affiliateId === p.id)?._sum.amountCents ?? 0) as number) / 100).toFixed(
        2,
      ),
    };
    const properties: Record<string, string> = {};
    for (const k of on) properties[property(k as CrmFieldKey)] = all[k as CrmFieldKey];
    return { affiliateId: p.id, email: p.user.email.toLowerCase(), properties };
  });
}

const fingerprint = (p: Record<string, string>) =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(p).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex');

/** Sends the partners whose CRM properties changed since the last run (all of them with `all`) */
export async function syncCrm(
  db: Db,
  brandId: string,
  o: { trigger: 'manual' | 'schedule'; byId?: string | null; all?: boolean },
) {
  const s = await apps(db, brandId);
  const run = await db.crmSyncRun.create({ data: { brandId, trigger: o.trigger, byId: o.byId ?? null } });
  const done = (data: Partial<Prisma.CrmSyncRunUncheckedUpdateInput>) =>
    db.crmSyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), ...data } });
  if (!s.crm.enabled) return done({ error: 'The CRM sync is switched off' });
  let h: { base: string; token: string };
  try {
    h = await hubspot(db, brandId);
  } catch (e) {
    return done({ error: e instanceof Error ? e.message : String(e) });
  }
  const rows = await crmRows(db, brandId, s);
  const known = new Map(
    (
      await db.crmContact.findMany({
        where: { brandId },
        select: { affiliateId: true, hash: true, email: true, syncedAt: true },
      })
    ).map((c) => [c.affiliateId, c]),
  );
  const changed = rows
    .map((r) => ({ ...r, hash: fingerprint(r.properties) }))
    .filter((r) => o.all || known.get(r.affiliateId)?.hash !== r.hash || !known.get(r.affiliateId)?.syncedAt);
  let sent = 0;
  let failed = 0;
  let error: string | null = null;
  for (let i = 0; i < changed.length; i += 100) {
    const batch = changed.slice(i, i + 100);
    let r: { status: number; body: unknown };
    try {
      r = await hubspotCall(h, '/crm/v3/objects/contacts/batch/upsert', {
        json: { inputs: batch.map((b) => ({ idProperty: 'email', id: b.email, properties: b.properties })) },
      });
    } catch (e) {
      r = { status: 0, body: { message: e instanceof Error ? e.message : String(e) } };
    }
    const ok = r.status >= 200 && r.status < 300;
    const results = ok
      ? ((r.body as { results?: { id: string; properties?: { email?: string } }[] })?.results ?? [])
      : [];
    for (const b of batch) {
      const external = results.find((x) => x.properties?.email?.toLowerCase() === b.email)?.id ?? null;
      const data = ok
        ? { externalId: external, email: b.email, hash: b.hash, syncedAt: new Date(), error: null }
        : { email: b.email, hash: '', error: crmMessage(r) };
      await db.crmContact.upsert({
        where: { affiliateId: b.affiliateId },
        create: { brandId, affiliateId: b.affiliateId, ...data },
        update: data,
      });
    }
    if (ok) sent += batch.length;
    else {
      failed += batch.length;
      error = crmMessage(r);
    }
  }
  return done({ sent, failed, unchanged: rows.length - changed.length, error });
}

/** Runs the sync for each brand whose interval has passed (called once a minute) */
export async function runDueCrmSyncs(db: Db, now = new Date()) {
  let ran = 0;
  for (const row of await db.appSettings.findMany({ select: { brandId: true } })) {
    const s = await apps(db, row.brandId);
    if (!s.crm.enabled) continue;
    const last = await db.crmSyncRun.findFirst({
      where: { brandId: row.brandId },
      orderBy: { startedAt: 'desc' },
    });
    if (last && now.getTime() - last.startedAt.getTime() < s.crm.everyMinutes * 60_000) continue;
    await withBrand(row.brandId, () => syncCrm(db, row.brandId, { trigger: 'schedule' }));
    ran++;
  }
  return ran;
}

/** On erasure: the contact is deleted in the CRM too (HubSpot’s GDPR delete) */
export async function forgetCrmContact(db: Db, affiliateId: string): Promise<string | null> {
  const c = await db.crmContact.findUnique({ where: { affiliateId } });
  if (!c) return null;
  try {
    const r = await hubspotCall(await hubspot(db, c.brandId), '/crm/v3/objects/contacts/gdpr-delete', {
      json: { idProperty: 'email', objectId: c.email },
    });
    if (r.status >= 300) return crmMessage(r);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    await db.crmContact.deleteMany({ where: { affiliateId } });
  }
  return null;
}
