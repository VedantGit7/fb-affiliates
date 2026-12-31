/**
 * Notifications (SPEC COMM-3, PRT-16, BEY-16): the categories people choose from, the in-app and
 * push defaults, the languages system emails can be written in, and the push services the app
 * will send to. Partners who connected the Telegram bot also choose what it tells them.
 *
 * Partners keep their email choices on the partner account (PARTNER_NOTIFICATIONS); these
 * choices are per person and cover the bell in the app and push to their devices.
 */

export type Audience = 'partner' | 'staff';

export interface CategoryDef {
  label: string;
  audience: Audience;
  inApp: boolean;
  push: boolean;
  /** Always shown in the app (payments, account changes): only push can be turned off */
  required?: boolean;
}

export const NOTIFICATION_CATEGORIES = {
  // Partners
  account: {
    label: 'My account and payments (approval, documents, payments)',
    audience: 'partner',
    inApp: true,
    push: true,
    required: true,
  },
  new_trader: { label: 'A trader signs up through my link', audience: 'partner', inApp: true, push: false },
  new_commission: { label: 'I earn a commission', audience: 'partner', inApp: true, push: true },
  commission_reversed: {
    label: 'A commission is reversed (refund or chargeback)',
    audience: 'partner',
    inApp: true,
    push: true,
  },
  sale_reviews: {
    label: 'A sale of mine goes to review or is rejected, and why',
    audience: 'partner',
    inApp: true,
    push: true,
  },
  loyalty: {
    label: 'My loyalty level changes or is at risk',
    audience: 'partner',
    inApp: true,
    push: true,
  },
  competitions: {
    label: 'Competitions: new ones, changes and my prizes',
    audience: 'partner',
    inApp: true,
    push: true,
  },
  program_news: { label: 'Program news and offers', audience: 'partner', inApp: true, push: false },
  integrations: {
    label: 'My postbacks are failing',
    audience: 'partner',
    inApp: true,
    push: false,
  },
  // Staff
  applications: { label: 'New partner applications to review', audience: 'staff', inApp: true, push: false },
  documents: { label: 'Compliance documents to review', audience: 'staff', inApp: true, push: false },
  payment_requests: { label: 'Partners asking to be paid', audience: 'staff', inApp: true, push: false },
  payouts: {
    label: 'Payouts through PayPal, Wise or crypto that need me (refused, failed or unclear)',
    audience: 'staff',
    inApp: true,
    push: true,
  },
  fraud: {
    label: 'Sales held for review (fraud or customer quality)',
    audience: 'staff',
    inApp: true,
    push: true,
  },
  tasks: { label: 'Task reminders', audience: 'staff', inApp: true, push: true, required: true },
  webhooks: {
    label: 'Outgoing webhooks or chat alerts failing',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  data_sources: {
    label: 'A data source needs me (a payment that could not be recorded, a dispute won)',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  system: {
    label: 'Something stopped working or fell behind, or the nightly check of the money found a difference',
    audience: 'staff',
    inApp: true,
    push: true,
  },
  friend_rewards: {
    label: 'Refer a friend: rewards to approve or pay',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  competition_prizes: {
    label: 'Competitions that ended, with prizes to approve',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  plan_changes: {
    label: 'Commission plan changes waiting for approval, and decisions on mine',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  coupon_requests: {
    label: 'Promo codes partners ask for',
    audience: 'staff',
    inApp: true,
    push: false,
  },
  sign_in_trouble: {
    label: 'Partners who cannot sign in, and help asked for from the sign-in page',
    audience: 'staff',
    inApp: true,
    push: false,
  },
} as const satisfies Record<string, CategoryDef>;

export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;
export const NOTIFICATION_CATEGORY_KEYS = Object.keys(NOTIFICATION_CATEGORIES) as NotificationCategory[];

export const isNotificationCategory = (v: unknown): v is NotificationCategory =>
  typeof v === 'string' && Object.hasOwn(NOTIFICATION_CATEGORIES, v);

export function categoriesFor(audience: Audience): NotificationCategory[] {
  return NOTIFICATION_CATEGORY_KEYS.filter((k) => NOTIFICATION_CATEGORIES[k].audience === audience);
}

export interface NotificationSettings {
  inApp: Record<NotificationCategory, boolean>;
  push: Record<NotificationCategory, boolean>;
  /** Only means something once the person connected the bot, which is the choice itself: on at first */
  telegram: Record<NotificationCategory, boolean>;
}

/** The stored choices merged over the defaults; unknown keys are dropped, required ones stay on. */
export function notificationSettings(stored: unknown): NotificationSettings {
  const s = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const part = (key: 'inApp' | 'push' | 'telegram') => {
    const v = s[key] && typeof s[key] === 'object' ? (s[key] as Record<string, unknown>) : {};
    return Object.fromEntries(
      NOTIFICATION_CATEGORY_KEYS.map((k) => {
        const def = NOTIFICATION_CATEGORIES[k] as CategoryDef;
        if (key === 'inApp' && def.required) return [k, true];
        return [k, typeof v[k] === 'boolean' ? v[k] : key === 'telegram' ? true : def[key]];
      }),
    ) as Record<NotificationCategory, boolean>;
  };
  const inApp = part('inApp');
  const push = part('push');
  const telegram = part('telegram');
  // No push or Telegram message for what is not shown in the app
  for (const k of NOTIFICATION_CATEGORY_KEYS) if (!inApp[k]) push[k] = telegram[k] = false;
  return { inApp, push, telegram };
}

// ─── Email languages (COMM-1 editor) ───────────────────────────────────

/** Languages staff can write system emails in, and people can choose. English is the built-in one. */
export const EMAIL_LANGUAGES = {
  en: 'English',
  es: 'Español',
  pt: 'Português',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  pl: 'Polski',
  tr: 'Türkçe',
  ar: 'العربية',
  vi: 'Tiếng Việt',
  th: 'ไทย',
  id: 'Bahasa Indonesia',
} as const;

export type EmailLanguage = keyof typeof EMAIL_LANGUAGES;
export const EMAIL_LANGUAGE_KEYS = Object.keys(EMAIL_LANGUAGES) as EmailLanguage[];
export const isEmailLanguage = (v: unknown): v is EmailLanguage =>
  typeof v === 'string' && Object.hasOwn(EMAIL_LANGUAGES, v);

// ─── Web push (BEY-16) ─────────────────────────────────────────────────

/**
 * Push services browsers use. A subscription's endpoint is a URL the browser gives us; sending
 * only to these hosts stops it being used to make the server call anywhere else.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

/** Extra hosts allowed for tests (PUSH_EXTRA_HOSTS, comma-separated host names). */
export function isPushEndpoint(raw: string, env: Record<string, string | undefined> = process.env): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const extra = (env.PUSH_EXTRA_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes(u.host.toLowerCase())) return u.protocol === 'https:' || u.protocol === 'http:';
  return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => h.test(u.hostname.toLowerCase()));
}

// ─── Staff daily summary (6.69) ────────────────────────────────────────

/** The lines of the staff daily summary email, in order; each needs its permission */
export const DIGEST_LINES = [
  { key: 'applications', label: 'Applications to decide', permission: 'affiliates.approve' },
  { key: 'documents', label: 'Documents to review', permission: 'compliance.review' },
  { key: 'to_approve', label: 'Payments to approve', permission: 'payouts.approve' },
  { key: 'to_send', label: 'Approved payments to send', permission: 'payouts.execute' },
  { key: 'held_sales', label: 'Held sales to decide', permission: 'fraud.review' },
  { key: 'plan_changes', label: 'Plan changes to approve', permission: 'plans.approve' },
  { key: 'coupon_requests', label: 'Promo codes partners asked for', permission: 'promo.manage' },
  { key: 'tasks', label: 'Your tasks due today or late', permission: 'affiliates.notes' },
] as const;
export type DigestLineKey = (typeof DIGEST_LINES)[number]['key'];
/** The hour a summary goes when someone turns it on */
export const DIGEST_DEFAULT_HOUR = 8;
