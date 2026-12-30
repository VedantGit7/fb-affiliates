/**
 * Partner (affiliate) account rules shared by the back office and the portal (SPEC ADM-2, ADM-5,
 * PRT-9): statuses and the changes allowed between them, tags, and the partner's email choices.
 */

// ─── Statuses (ADM-2) ────────────────────────────────────────────────

export const PARTNER_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED'] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];
/** The user status column also holds Refferq's INACTIVE; it is treated like SUSPENDED. */
export type StoredStatus = PartnerStatus | 'INACTIVE';

export const PARTNER_STATUS_LABELS: Record<StoredStatus, string> = {
  PENDING: 'Pending approval',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  REJECTED: 'Rejected',
  TERMINATED: 'Terminated',
  INACTIVE: 'Inactive',
};

/** What each status means for the partner, shown next to the status picker. */
export const PARTNER_STATUS_HELP: Record<PartnerStatus, string> = {
  PENDING: 'Applied and waiting for approval. Cannot sign in; links do not track.',
  ACTIVE: 'Can sign in; links track and traders earn commission.',
  SUSPENDED: 'Cannot sign in; links stop tracking. Earned commissions stay. Can be reactivated.',
  REJECTED: 'Application turned down. Cannot sign in.',
  TERMINATED: 'Closed for good. Cannot sign in; links stop tracking. Cannot be undone.',
};

/** The changes staff can make from each status. TERMINATED is final. */
export const PARTNER_STATUS_MOVES: Record<StoredStatus, readonly PartnerStatus[]> = {
  PENDING: ['ACTIVE', 'REJECTED'],
  ACTIVE: ['SUSPENDED', 'TERMINATED'],
  SUSPENDED: ['ACTIVE', 'TERMINATED'],
  REJECTED: ['ACTIVE'],
  TERMINATED: [],
  INACTIVE: ['ACTIVE', 'SUSPENDED', 'TERMINATED'],
};

/** Changes that must carry a reason (kept in the history and shown to staff). */
export const REASON_REQUIRED: readonly PartnerStatus[] = ['SUSPENDED', 'REJECTED', 'TERMINATED'];

/** The verb for the action that moves a partner into the status, for buttons and the audit log. */
export const PARTNER_STATUS_ACTIONS: Record<PartnerStatus, string> = {
  PENDING: 'Return to pending',
  ACTIVE: 'Approve',
  SUSPENDED: 'Suspend',
  REJECTED: 'Reject',
  TERMINATED: 'Terminate',
};

export function canMoveStatus(from: StoredStatus, to: PartnerStatus): boolean {
  return PARTNER_STATUS_MOVES[from]?.includes(to) ?? false;
}

/**
 * Checks a status change. Returns an error to show, or null if the change is allowed.
 * An ACTIVE partner moving to ACTIVE again is refused like any other non-move.
 */
export function checkStatusChange(
  from: StoredStatus,
  to: PartnerStatus,
  reason?: string | null,
): string | null {
  if (from === to) return `The partner is already ${PARTNER_STATUS_LABELS[to].toLowerCase()}`;
  if (!canMoveStatus(from, to))
    return `A ${PARTNER_STATUS_LABELS[from].toLowerCase()} partner cannot be moved to ${PARTNER_STATUS_LABELS[to].toLowerCase()}`;
  if (REASON_REQUIRED.includes(to) && !reason?.trim()) return 'Enter a reason';
  return null;
}

/** "Reactivate" reads better than "Approve" for a suspended partner. */
export function statusActionLabel(from: StoredStatus, to: PartnerStatus): string {
  if (to === 'ACTIVE' && from !== 'PENDING' && from !== 'REJECTED') return 'Reactivate';
  return PARTNER_STATUS_ACTIONS[to];
}

// ─── Tags (ADM-5) ────────────────────────────────────────────────────

export const MAX_TAGS = 20;
const TAG = /^[a-z0-9][a-z0-9 _-]{0,31}$/;

/** Lower-cased, trimmed, inner spaces collapsed; null if not a valid tag (1–32 of a-z 0-9 space _ -). */
export function normaliseTag(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return TAG.test(t) ? t : null;
}

/** Where a partner added by staff lands to choose their password (Better Auth adds the token) */
export const PARTNER_INVITE_REDIRECT = '/reset-password?invite=partner';

/** Valid tags, de-duplicated, in the order given; invalid ones are reported. */
export function normaliseTags(raw: readonly string[]): { tags: string[]; invalid: string[] } {
  const tags: string[] = [];
  const invalid: string[] = [];
  for (const r of raw) {
    const t = normaliseTag(r);
    if (!t) invalid.push(r);
    else if (!tags.includes(t)) tags.push(t);
  }
  return { tags, invalid };
}

// ─── Email choices (PRT-9) ───────────────────────────────────────────

/**
 * Optional emails a partner can turn off. Security emails (sign-in codes, password resets,
 * payout account changes) and payment results are always sent.
 */
export const PARTNER_NOTIFICATIONS = {
  new_trader: { label: 'A trader signs up through my link', default: false },
  new_commission: { label: 'I earn a commission', default: true },
  commission_reversed: { label: 'A commission is reversed (refund or chargeback)', default: true },
  // A held or rejected sale, and why (6.69); the bell had it already
  sale_reviews: { label: 'A sale of mine goes to review or is rejected, and why', default: true },
  loyalty: { label: 'My loyalty level changes or is at risk', default: true },
  competitions: { label: 'Competitions: new ones, changes and my prizes', default: true },
  program_news: { label: 'Program news and offers', default: true },
} as const;

export type PartnerNotification = keyof typeof PARTNER_NOTIFICATIONS;
export const PARTNER_NOTIFICATION_KEYS = Object.keys(PARTNER_NOTIFICATIONS) as PartnerNotification[];

/** The stored choices merged over the defaults; unknown keys are dropped. */
export function notificationPrefs(stored: unknown): Record<PartnerNotification, boolean> {
  const s = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  return Object.fromEntries(
    PARTNER_NOTIFICATION_KEYS.map((k) => [
      k,
      typeof s[k] === 'boolean' ? s[k] : PARTNER_NOTIFICATIONS[k].default,
    ]),
  ) as Record<PartnerNotification, boolean>;
}

// ─── Contact fields ──────────────────────────────────────────────────

/** A Telegram handle: @name with 5–32 letters, digits or underscores. Returns it with the @, or null. */
export function normaliseTelegram(raw: string): string | null {
  const t = raw
    .trim()
    .replace(/^https?:\/\/t\.me\//i, '')
    .replace(/^@?/, '@');
  return /^@[A-Za-z0-9_]{5,32}$/.test(t) ? t : null;
}

/** A phone or WhatsApp number in international form: + and 7–15 digits (spaces and dashes removed). */
export function normalisePhone(raw: string): string | null {
  const t = raw.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{6,14}$/.test(t) ? t : null;
}
