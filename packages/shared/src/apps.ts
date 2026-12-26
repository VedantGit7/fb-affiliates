/**
 * Third-party apps (SPEC APP-1): a support chat (Crisp or Intercom), Google Tag Manager, a CRM
 * sync (HubSpot), guided tours and a help chatbot. Each has its own switch, all off to start,
 * and staff choose who gets it and where. Shared by the server and the browser; no zod here.
 *
 * Fixed on purpose (not settings):
 * - outside scripts (the chat and the tag manager) never load in the back office, nor on pages
 *   with payout details, documents, passwords, API keys, postback addresses or other people's
 *   contact details, nor while staff are signed in as a partner;
 * - the content security policy opens only for the apps that are on, and only on their pages;
 * - without APPS_ALLOW_LIVE on the server, the outside scripts and the CRM go to our local
 *   simulator, so nothing reaches the real providers.
 * Tours and the chatbot are our own code and send nothing to outside scripts.
 */

export type Lang = string;
export type Texts = Record<Lang, string>;

/** Who an app is for: partners (account owners), their team members, staff in the back office */
export const AUDIENCES = ['partners', 'team', 'staff'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const AUDIENCE_LABEL: Record<Audience, string> = {
  partners: 'Partners',
  team: 'Partners’ team members',
  staff: 'Staff (back office)',
};

/**
 * Pages outside scripts may never run on, whatever the settings. Everything in the back office;
 * sign-in, sign-up and password pages; pages with payout details, documents, API keys, postback
 * addresses or team members’ details; links and files we serve.
 */
export const BLOCKED_PAGES = [
  '/admin',
  '/account',
  '/api',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/unsubscribe',
  '/start',
  '/r/',
  '/cr/',
  '/ck/',
  '/affiliate/payouts',
  '/affiliate/settings',
  '/affiliate/compliance',
  '/affiliate/api-keys',
  '/affiliate/postbacks',
  '/affiliate/team',
] as const;

/** The portal pages staff can choose for an outside script. '/affiliate' is the dashboard only. */
export const APP_PAGES: readonly { path: string; label: string }[] = [
  { path: '/affiliate', label: 'Dashboard' },
  { path: '/affiliate/links', label: 'Links' },
  { path: '/affiliate/campaigns', label: 'Campaigns' },
  { path: '/affiliate/creatives', label: 'Creatives' },
  { path: '/affiliate/content-kit', label: 'Content kit' },
  { path: '/affiliate/promo-codes', label: 'Promo codes' },
  { path: '/affiliate/traders', label: 'Traders (shows traders’ details)' },
  { path: '/affiliate/subs', label: 'Sub-affiliates' },
  { path: '/affiliate/earnings', label: 'Earnings' },
  { path: '/affiliate/loyalty', label: 'My level' },
  { path: '/affiliate/competitions', label: 'Competitions' },
  { path: '/affiliate/reports', label: 'Reports' },
  { path: '/affiliate/news', label: 'News' },
  { path: '/affiliate/ib', label: 'IB' },
];
export const APP_PAGE_PATHS = APP_PAGES.map((p) => p.path);

const under = (path: string, prefix: string) =>
  prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`);

/** Whether an outside script may never run on this path */
export function isBlockedPage(path: string): boolean {
  const p = path.split(/[?#]/)[0] || '/';
  return BLOCKED_PAGES.some((b) => under(p, b));
}

/** Whether the path is one of the chosen pages (the dashboard is matched exactly) */
export function onChosenPage(path: string, pages: readonly string[]): boolean {
  const p = (path.split(/[?#]/)[0] || '/').replace(/\/+$/, '') || '/';
  if (isBlockedPage(p)) return false;
  return pages.some((page) => (page === '/affiliate' ? p === page : under(p, page)));
}

// ─── The apps ─────────────────────────────────────────────────────────

export const CHAT_PROVIDERS = ['crisp', 'intercom'] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

/** Who gets an outside script, and where */
export interface Reach {
  audiences: Audience[];
  /** Partner countries (ISO codes); empty means every country */
  countries: string[];
  pages: string[];
}

export interface ChatApp extends Reach {
  enabled: boolean;
  provider: ChatProvider;
  /** Crisp’s website ID or Intercom’s app ID */
  accountId: string;
  /** Tell the chat who the partner is: name, email and partner ID */
  identify: boolean;
  /** Intercom’s identity verification secret is kept encrypted, apart from the settings */
  hasSecret?: boolean;
}

export interface GtmApp extends Reach {
  enabled: boolean;
  containerId: string;
  /** Addresses the tags in the container use, beyond Google’s own (https://…) */
  extraOrigins: string[];
  /** Tell the data layer the partner ID and country (never names or emails) */
  sendPartner: boolean;
}

export const CRM_FIELDS = [
  { key: 'email', label: 'Email (always, to find the contact)', property: 'email', always: true },
  { key: 'firstname', label: 'First name', property: 'firstname' },
  { key: 'lastname', label: 'Last name', property: 'lastname' },
  { key: 'country', label: 'Country', property: 'country' },
  { key: 'phone', label: 'Phone', property: 'phone' },
  { key: 'company', label: 'Company', property: 'company' },
  { key: 'website', label: 'Website', property: 'website' },
  { key: 'referralCode', label: 'Referral code', property: 'fb_referral_code' },
  { key: 'status', label: 'Partner status', property: 'fb_partner_status' },
  { key: 'joinedAt', label: 'Joined on', property: 'fb_joined_at' },
  { key: 'language', label: 'Portal language', property: 'fb_language' },
  { key: 'group', label: 'Partner group', property: 'fb_partner_group' },
  { key: 'manager', label: 'Manager', property: 'fb_manager' },
  { key: 'traders', label: 'Referred traders', property: 'fb_traders' },
  { key: 'earned', label: 'Commissions approved or paid, USD', property: 'fb_earned_usd' },
] as const;
export type CrmFieldKey = (typeof CRM_FIELDS)[number]['key'];

export interface CrmApp {
  enabled: boolean;
  provider: 'hubspot';
  /** The fields that go to the CRM and the CRM property each goes into */
  fields: { key: CrmFieldKey; property: string; on: boolean }[];
  /** Which partners: their statuses, and countries (empty = every country) */
  statuses: string[];
  countries: string[];
  /** How often changed partners are sent, in minutes */
  everyMinutes: number;
  hasToken?: boolean;
}

export interface TourStep {
  page: string;
  /** A CSS selector of what the step points at; empty = the middle of the page */
  target: string;
  title: Texts;
  text: Texts;
}
export interface Tour {
  key: string;
  name: string;
  audience: 'partners' | 'staff';
  active: boolean;
  /** Raised to show a changed tour again to people who saw it */
  version: number;
  steps: TourStep[];
}
export interface ToursApp {
  enabled: boolean;
  tours: Tour[];
}

export interface HelpArticle {
  key: string;
  audience: 'partners' | 'staff' | 'all';
  active: boolean;
  title: Texts;
  body: Texts;
}
export interface ChatbotApp {
  enabled: boolean;
  audiences: Audience[];
  /** Questions each person may ask a day */
  dailyLimit: number;
  welcome: Texts;
  /** What it says when the help texts do not answer the question */
  unknown: Texts;
  articles: HelpArticle[];
}

export interface AppsSettings {
  chat: ChatApp;
  gtm: GtmApp;
  crm: CrmApp;
  tours: ToursApp;
  chatbot: ChatbotApp;
}
export const APP_KEYS = ['chat', 'gtm', 'crm', 'tours', 'chatbot'] as const;
export type AppKey = (typeof APP_KEYS)[number];
export const APP_NAMES: Record<AppKey, string> = {
  chat: 'Support chat',
  gtm: 'Google Tag Manager',
  crm: 'CRM sync',
  tours: 'Guided tours',
  chatbot: 'Help chatbot',
};

/** Our examples to start from; every one of them is a setting */
export const APPS_DEFAULTS: AppsSettings = {
  chat: {
    enabled: false,
    provider: 'crisp',
    accountId: '',
    identify: false,
    audiences: ['partners', 'team'],
    countries: [],
    pages: [
      '/affiliate',
      '/affiliate/links',
      '/affiliate/creatives',
      '/affiliate/reports',
      '/affiliate/news',
    ],
  },
  gtm: {
    enabled: false,
    containerId: '',
    extraOrigins: [],
    sendPartner: false,
    audiences: ['partners'],
    countries: [],
    pages: ['/affiliate', '/affiliate/links', '/affiliate/creatives'],
  },
  crm: {
    enabled: false,
    provider: 'hubspot',
    fields: CRM_FIELDS.map((f) => ({
      key: f.key,
      property: f.property,
      on: ['email', 'firstname', 'lastname', 'country', 'referralCode', 'status', 'joinedAt'].includes(f.key),
    })),
    statuses: ['ACTIVE'],
    countries: [],
    everyMinutes: 60,
  },
  tours: {
    enabled: false,
    tours: [
      {
        key: 'welcome',
        name: 'Welcome to the portal',
        audience: 'partners',
        active: true,
        version: 1,
        steps: [
          {
            page: '/affiliate',
            target: '',
            title: { en: 'Welcome', es: 'Bienvenido' },
            text: {
              en: 'This short tour shows where to find your links, your materials and your results.',
              es: 'Este breve recorrido te muestra dónde están tus enlaces, tus materiales y tus resultados.',
            },
          },
          {
            page: '/affiliate',
            target: '[data-tour="/affiliate/links"]',
            title: { en: 'Your links', es: 'Tus enlaces' },
            text: {
              en: 'Make tracking links here. Every trader who signs up through them is yours.',
              es: 'Crea aquí tus enlaces de seguimiento. Cada trader que se registre con ellos es tuyo.',
            },
          },
          {
            page: '/affiliate',
            target: '[data-tour="/affiliate/creatives"]',
            title: { en: 'Banners and materials', es: 'Banners y materiales' },
            text: {
              en: 'Ready-made banners and texts that already carry your link.',
              es: 'Banners y textos listos que ya llevan tu enlace.',
            },
          },
          {
            page: '/affiliate/reports',
            target: '',
            title: { en: 'Your results', es: 'Tus resultados' },
            text: {
              en: 'Clicks, sign-ups and earnings, by day, country and link.',
              es: 'Clics, registros y ganancias, por día, país y enlace.',
            },
          },
        ],
      },
      {
        key: 'staff-start',
        name: 'Back office basics',
        audience: 'staff',
        active: true,
        version: 1,
        steps: [
          {
            page: '/admin',
            target: '',
            title: { en: 'The back office' },
            text: { en: 'The menu on the left holds every area your role may open.' },
          },
        ],
      },
    ],
  },
  chatbot: {
    enabled: false,
    audiences: ['partners', 'team'],
    dailyLimit: 20,
    welcome: {
      en: 'Ask a question about the partner program. I answer from our help texts.',
      es: 'Haz una pregunta sobre el programa de socios. Respondo a partir de nuestros textos de ayuda.',
    },
    unknown: {
      en: 'I do not know the answer to that. Please ask your manager or our support team.',
      es: 'No sé la respuesta a eso. Pregunta a tu mánager o a nuestro equipo de soporte.',
    },
    articles: [
      {
        key: 'when-paid',
        audience: 'partners',
        active: true,
        title: { en: 'When am I paid?', es: '¿Cuándo me pagan?' },
        body: {
          en: 'Commissions are approved after the hold period and paid in the next payment cycle, once your balance is over the minimum payout. You choose your payout method under Payouts.',
          es: 'Las comisiones se aprueban tras el periodo de espera y se pagan en el siguiente ciclo de pagos, cuando tu saldo supera el pago mínimo. Eliges tu método de cobro en Cobros.',
        },
      },
      {
        key: 'make-link',
        audience: 'partners',
        active: true,
        title: { en: 'How do I make a tracking link?', es: '¿Cómo creo un enlace de seguimiento?' },
        body: {
          en: 'Open Links, choose the page the trader should land on, and copy the link. You can add a sub-ID to tell your channels apart.',
          es: 'Abre Enlaces, elige la página a la que llegará el trader y copia el enlace. Puedes añadir un sub-ID para distinguir tus canales.',
        },
      },
      {
        key: 'staff-approve',
        audience: 'staff',
        active: true,
        title: { en: 'Approving a partner' },
        body: {
          en: 'Open Partners, filter on Pending, open the partner and press Approve. Their documents must be accepted first when the compliance rules ask for them.',
        },
      },
    ],
  },
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The stored settings over the defaults, one app at a time */
export function appsSettings(stored: unknown): AppsSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<AppsSettings>;
  const d = clone(APPS_DEFAULTS);
  return {
    chat: { ...d.chat, ...(s.chat ?? {}) },
    gtm: { ...d.gtm, ...(s.gtm ?? {}) },
    crm: { ...d.crm, ...(s.crm ?? {}) },
    tours: { ...d.tours, ...(s.tours ?? {}) },
    chatbot: { ...d.chatbot, ...(s.chatbot ?? {}) },
  };
}

/** A text in a language, else English */
export const textIn = (t: Texts | undefined, lang: string) => t?.[lang]?.trim() || t?.en || '';

// ─── Who gets an app ──────────────────────────────────────────────────

export interface Viewer {
  kind: Audience;
  country: string | null;
  /** Staff signed in as a partner: outside scripts never load */
  impersonated: boolean;
}

export function reaches(r: Reach, v: Viewer): boolean {
  if (!r.audiences.includes(v.kind)) return false;
  if (v.kind === 'staff') return true;
  return !r.countries.length || (!!v.country && r.countries.includes(v.country));
}

// ─── Where the scripts come from ──────────────────────────────────────

/** The providers’ addresses, live; the simulator stands in for all of them otherwise */
export const LIVE_SOURCES = {
  crisp: {
    script: (_id: string) => 'https://client.crisp.chat/l.js',
    csp: {
      'script-src': ['https://client.crisp.chat', 'https://settings.crisp.chat'],
      'connect-src': [
        'https://client.crisp.chat',
        'https://storage.crisp.chat',
        'wss://client.relay.crisp.chat',
        'wss://stream.relay.crisp.chat',
      ],
      'style-src': ['https://client.crisp.chat'],
      'font-src': ['https://client.crisp.chat'],
      'frame-src': ['https://game.crisp.chat'],
      'media-src': ['https://client.crisp.chat'],
    },
  },
  intercom: {
    script: (id: string) => `https://widget.intercom.io/widget/${encodeURIComponent(id)}`,
    csp: {
      'script-src': ['https://widget.intercom.io', 'https://js.intercomcdn.com'],
      'connect-src': [
        'https://via.intercom.io',
        'https://api.intercom.io',
        'https://api-iam.intercom.io',
        'https://api-ping.intercom.io',
        'https://nexus-websocket-a.intercom.io',
        'wss://nexus-websocket-a.intercom.io',
        'https://uploads.intercomcdn.com',
      ],
      'font-src': ['https://js.intercomcdn.com', 'https://fonts.intercomcdn.com'],
      'frame-src': ['https://intercom-sheets.com', 'https://www.intercom-reporting.com'],
      'media-src': ['https://js.intercomcdn.com'],
    },
  },
  gtm: {
    script: (id: string) => `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`,
    csp: {
      'script-src': ['https://www.googletagmanager.com'],
      'connect-src': [
        'https://www.googletagmanager.com',
        'https://www.google-analytics.com',
        'https://region1.google-analytics.com',
        'https://analytics.google.com',
      ],
      'frame-src': ['https://www.googletagmanager.com'],
    },
  },
} as const;
export type ScriptApp = keyof typeof LIVE_SOURCES;

/** The simulator’s address for each script (development and tests) */
export function simulatorScript(base: string, app: ScriptApp, id: string): string {
  const b = base.replace(/\/+$/, '');
  if (app === 'crisp') return `${b}/crisp/l.js`;
  if (app === 'intercom') return `${b}/intercom/widget/${encodeURIComponent(id)}`;
  return `${b}/gtm/gtm.js?id=${encodeURIComponent(id)}`;
}

export type CspExtra = Partial<Record<string, string[]>>;

/** The outside scripts that may run on a path for anyone: the ones that are on, on their pages */
export function scriptAppsOn(s: AppsSettings, path: string): ScriptApp[] {
  const on: ScriptApp[] = [];
  if (s.chat.enabled && s.chat.accountId && onChosenPage(path, s.chat.pages)) on.push(s.chat.provider);
  if (s.gtm.enabled && s.gtm.containerId && onChosenPage(path, s.gtm.pages)) on.push('gtm');
  return on;
}

/** What the content security policy adds on a page: nothing when no outside script may run there */
export function appsCsp(s: AppsSettings, path: string, live: boolean, simulatorOrigin: string): CspExtra {
  const apps = scriptAppsOn(s, path);
  const out: Record<string, Set<string>> = {};
  const add = (d: string, v: readonly string[]) => {
    out[d] ??= new Set();
    for (const x of v) out[d].add(x);
  };
  for (const app of apps) {
    if (!live) {
      for (const d of ['script-src', 'connect-src', 'style-src', 'img-src']) add(d, [simulatorOrigin]);
      continue;
    }
    for (const [d, v] of Object.entries(LIVE_SOURCES[app].csp)) add(d, v);
    if (app === 'gtm') {
      add('script-src', s.gtm.extraOrigins);
      add('connect-src', s.gtm.extraOrigins);
      add('frame-src', s.gtm.extraOrigins);
    }
  }
  return Object.fromEntries(Object.entries(out).map(([d, v]) => [d, [...v]]));
}

// ─── Checks ───────────────────────────────────────────────────────────

export const GTM_ID = /^GTM-[A-Z0-9]{4,12}$/;
export const CRISP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const INTERCOM_ID = /^[a-z0-9]{6,12}$/;
export const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d{2,5})?$/;
/** A CSS selector for a tour step: no quotes other than in [data-…="…"], no code */
export const TOUR_TARGET = /^[a-zA-Z0-9_\-#.[\]="/: >]*$/;

export function accountIdProblem(provider: ChatProvider | 'gtm', id: string): string | null {
  if (!id) return null;
  if (provider === 'gtm') return GTM_ID.test(id) ? null : 'A container ID looks like GTM-ABC1234';
  if (provider === 'crisp')
    return CRISP_ID.test(id) ? null : 'A Crisp website ID looks like 1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f';
  return INTERCOM_ID.test(id) ? null : 'An Intercom app ID is 6 to 12 lower-case letters and digits';
}

// ─── The help chatbot ─────────────────────────────────────────────────

const WORD = /[\p{L}\p{N}]+/gu;
const STOP = new Set(
  'a an the and or of to in on at for is are am be do does did i my me you your we our it this that how what when where why who can with el la los las un una y o de del en a para por es son mi me tu que como cuando donde por qué quien con se'.split(
    ' ',
  ),
);
const words = (t: string) =>
  [...t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').matchAll(WORD)]
    .map((m) => m[0])
    .filter((w) => w.length > 1 && !STOP.has(w));

/** The help texts most likely to answer a question, best first; none when no word matches */
export function bestArticles(
  question: string,
  articles: readonly { key: string; title: string; body: string }[],
  max = 6,
): { key: string; title: string; body: string; score: number }[] {
  const q = new Set(words(question));
  if (!q.size) return [];
  return articles
    .map((a) => {
      const t = words(a.title);
      const b = words(a.body);
      const score = t.filter((w) => q.has(w)).length * 3 + new Set(b.filter((w) => q.has(w))).size;
      return { ...a, score };
    })
    .filter((a) => a.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, max);
}

// ─── The privacy notice ───────────────────────────────────────────────

export interface PrivacyEntry {
  app: AppKey;
  name: string;
  on: boolean;
  provider: string;
  receives: string[];
  who: string;
  where: string;
}

const audienceText = (a: readonly Audience[]) =>
  a.map((x) => AUDIENCE_LABEL[x].toLowerCase()).join(', ') || 'nobody';

/** What each app gets, for the privacy notice; worded from the current settings */
export function privacyList(s: AppsSettings): PrivacyEntry[] {
  const fields = s.crm.fields
    .filter((f) => f.on)
    .map((f) => CRM_FIELDS.find((c) => c.key === f.key)?.label ?? f.key);
  const pages = (r: Reach) =>
    r.pages.map((p) => APP_PAGES.find((x) => x.path === p)?.label ?? p).join(', ') || 'no pages';
  return [
    {
      app: 'chat',
      name: APP_NAMES.chat,
      on: s.chat.enabled,
      provider: s.chat.provider === 'crisp' ? 'Crisp (crisp.chat)' : 'Intercom (intercom.com)',
      receives: [
        'The address of the page, the browser and the IP address, as with any website the browser loads from',
        'What the partner writes in the chat',
        ...(s.chat.identify ? ['The partner’s name, email address and partner ID'] : []),
      ],
      who: audienceText(s.chat.audiences),
      where: pages(s.chat),
    },
    {
      app: 'gtm',
      name: APP_NAMES.gtm,
      on: s.gtm.enabled,
      provider: 'Google (googletagmanager.com), and the services of the tags in the container',
      receives: [
        'The address of the page, the browser and the IP address',
        'Whatever the tags in the container collect, which staff set in Google Tag Manager',
        ...(s.gtm.sendPartner ? ['The partner ID and country (never names or emails)'] : []),
      ],
      who: audienceText(s.gtm.audiences),
      where: pages(s.gtm),
    },
    {
      app: 'crm',
      name: APP_NAMES.crm,
      on: s.crm.enabled,
      provider: 'HubSpot (hubspot.com), sent by our server',
      receives: fields,
      who: `partners with the status ${s.crm.statuses.join(', ').toLowerCase()}${s.crm.countries.length ? ` in ${s.crm.countries.join(', ')}` : ''}`,
      where: 'not on pages: our server sends them',
    },
    {
      app: 'tours',
      name: APP_NAMES.tours,
      on: s.tours.enabled,
      provider: 'None: part of this portal',
      receives: ['Which tours a person finished or skipped, kept in our database'],
      who: 'the audience of each tour',
      where: 'the pages of each tour',
    },
    {
      app: 'chatbot',
      name: APP_NAMES.chatbot,
      on: s.chatbot.enabled,
      provider: 'The AI provider of AI reports (Anthropic, or our simulator), sent by our server',
      receives: [
        'The question as typed and the help texts that may answer it; never the partner’s name, email or figures',
      ],
      who: audienceText(s.chatbot.audiences),
      where: 'every portal page, in the help button',
    },
  ];
}
