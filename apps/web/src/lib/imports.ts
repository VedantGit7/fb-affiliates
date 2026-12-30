/**
 * CSV imports (SPEC EVT-7 backfill, BEY-14 moving from another affiliate tool, TRK-13 bulk
 * reassignment). Staff upload a CSV, see a dry run (every row checked, nothing written), then
 * import. Each import is kept with what it created, so it can be undone.
 *
 * Kinds:
 * - EVENTS: sign-ups, purchases, refunds… through the same pipeline as the platform's own events
 *   (source "import"). Commissions are off unless staff turn them on (they were usually paid in
 *   the old system); partners get no emails or postbacks for imported events either way. An
 *   event already received from any source under the same type and ID is skipped.
 * - PARTNERS: partner accounts, keeping their old referral codes so old links still work. No
 *   invitation is sent unless staff ask for it.
 * - TRADERS: traders and the partner they belong to (only traders without a partner yet).
 * - LINKS: short links (keeping old codes) and campaigns.
 * - BALANCES: opening balances, as ledger adjustments.
 * - REASSIGN: traders moved to another partner, today or on a later day (the worker applies
 *   those when due). A past date is refused: events already processed keep their partner.
 * - PARTNER_CHANGES: bulk changes to existing partners (ADM-10): manager, group, tags, country
 *   and a plan of their own from a date. Empty cells leave a field as it is; "none" clears it.
 *
 * Imports run in the request, so files are capped at MAX_ROWS rows.
 *
 * Undo removes what is still safe to remove and says what it kept and why: an event with
 * commissions, a partner or link with traffic, a trader with events. Balances are undone with an
 * opposite adjustment (the ledger is never edited), moves by moving the trader back. Partner
 * changes are put back field by field, unless the field was changed again since; a plan
 * assignment is removed (and the one it ended reopened) unless a later one replaced it.
 */
import type { ImportKind, Prisma } from '@fb/db';
import { autoPlaceBinary, refreshCompliance, setMaster, TreeError } from '@fb/engine';
import { emailHash, ingestEvent, reassignTrader } from '@fb/ingest';
import { type CanonicalEvent, EVENT_TYPES, type EventType } from '@fb/platforms';
import { normaliseCountry } from '@fb/shared/countries';
import { normalisePhone, normaliseTags } from '@fb/shared/partners';
import { addDays } from '@fb/shared/time-zone';
import { isCampaignKey } from '@fb/shared/tracking';
import { refreshDailyStats } from '@fb/stats';
import { brandNow } from '@/lib/brand-context';
import { csvRecords } from '@/lib/csv';
import { landingError, linkSettings, newShortCode } from '@/lib/links';
import { notifySubAddedByStaff } from '@/lib/notify';
import { managerCandidates, setPartnerGroup, setPartnerManager } from '@/lib/partners';
import { targetWhere } from '@/lib/plans';
import { createPlanAssignment, findActivePlan } from '@/lib/plans-db';
import { prisma } from '@/lib/prisma';
import { generateReferralCode } from '@/lib/users';

export const MAX_ROWS = 2000;
export const MAX_FILE_CHARS = 2_000_000;
const MAX_ERRORS = 200;

interface Column {
  name: string;
  required?: boolean;
  help: string;
}

export const IMPORT_KINDS: Record<ImportKind, { label: string; description: string; columns: Column[] }> = {
  EVENTS: {
    label: 'Sign-ups and purchases',
    description:
      'Backfill platform events (sign-ups, purchases, resets, refunds, challenge results). They go through the same processing as live events.',
    columns: [
      { name: 'type', required: true, help: EVENT_TYPES.join(', ') },
      {
        name: 'external_id',
        required: true,
        help: 'The event’s ID on the platform (keeps it from being counted twice)',
      },
      {
        name: 'occurred_at',
        required: true,
        help: 'When it happened, e.g. 2026-03-01 or 2026-03-01T14:30:00Z',
      },
      { name: 'trader_id', required: true, help: 'The trader’s ID on the platform' },
      { name: 'email', help: 'The trader’s email (stored only as a hash)' },
      { name: 'country', help: 'Two-letter country code' },
      { name: 'partner', help: 'Referral code of the partner the trader came from' },
      { name: 'promo_code', help: 'Promo code used' },
      { name: 'product_id', help: 'The product’s ID on the platform' },
      { name: 'order_id', help: 'Order ID (refunds and chargebacks need the purchase’s order ID)' },
      { name: 'amount', help: 'Amount paid, e.g. 99.00' },
      { name: 'currency', help: 'Three-letter currency code (needed with an amount)' },
    ],
  },
  PARTNERS: {
    label: 'Partners',
    description:
      'Partner accounts, from another affiliate tool or a list of sub-affiliates: old referral codes are kept, with a master each joins under that partner (as Add sub-affiliate does), and with a plan each gets that commission plan of their own.',
    columns: [
      { name: 'email', required: true, help: 'Login email' },
      { name: 'name', required: true, help: 'Name shown in the back office' },
      { name: 'referral_code', help: 'Their code in the old tool (a new one is made if empty)' },
      { name: 'country', help: 'Two-letter country code' },
      {
        name: 'master',
        help: 'Referral code or email of the partner they join under (a partner already here, or one higher up in the file)',
      },
      { name: 'phone', help: 'With the country code, e.g. +971 50 123 4567' },
      { name: 'company', help: 'Company name' },
      {
        name: 'plan',
        help: 'Name or ID of an active commission plan, theirs from today (empty: the usual plan)',
      },
    ],
  },
  TRADERS: {
    label: 'Traders',
    description: 'Traders and the partner they belong to. Only traders without a partner are changed.',
    columns: [
      { name: 'trader_id', required: true, help: 'The trader’s ID on the platform' },
      { name: 'partner', required: true, help: 'Referral code or email of the partner' },
      { name: 'email', help: 'The trader’s email (stored only as a hash)' },
      { name: 'country', help: 'Two-letter country code' },
      { name: 'signed_up_at', help: 'When they signed up' },
    ],
  },
  LINKS: {
    label: 'Links and campaigns',
    description: 'Partners’ short links (old codes are kept, so old links keep working) and campaigns.',
    columns: [
      { name: 'partner', required: true, help: 'Referral code or email of the partner' },
      { name: 'campaign', help: 'Campaign key (letters, digits, - and _); made if new' },
      { name: 'short_code', help: 'The link’s code in the old tool (3–16 letters and digits); new if empty' },
      { name: 'name', help: 'A name for the link' },
      { name: 'url', help: 'Landing page (must be on an allowed site)' },
      { name: 's1', help: 'Sub-ID s1 (also s2 … s5)' },
    ],
  },
  BALANCES: {
    label: 'Opening balances',
    description: 'What partners were owed in the old tool, added to their balance as an adjustment.',
    columns: [
      { name: 'partner', required: true, help: 'Referral code or email of the partner' },
      { name: 'amount', required: true, help: 'In the base currency, e.g. 250.00 (negative if they owe)' },
      { name: 'note', help: 'Shown on the adjustment' },
    ],
  },
  PARTNER_CHANGES: {
    label: 'Changes to partners',
    description:
      'Change many partners at once: manager, group, tags, country and a plan of their own. An empty cell leaves that field as it is; “none” clears it.',
    columns: [
      { name: 'partner', required: true, help: 'Referral code or email of the partner' },
      { name: 'manager', help: 'Email of a staff member who can see partners, or none' },
      { name: 'group', help: 'Partner group name, or none' },
      { name: 'add_tags', help: 'Tags to add, separated by ;' },
      { name: 'remove_tags', help: 'Tags to remove, separated by ;' },
      { name: 'country', help: 'Two-letter country code' },
      { name: 'plan', help: 'Plan name or ID, assigned to the partner' },
      { name: 'effective_date', help: 'When the plan starts, YYYY-MM-DD (today if empty)' },
      { name: 'applies_to_existing', help: 'yes: the plan also covers traders they already have' },
    ],
  },
  REASSIGN: {
    label: 'Move traders to another partner',
    description:
      'Bulk reassignment. A move dated today happens at once; a later date is scheduled. Past dates are refused, because events already processed keep their partner.',
    columns: [
      { name: 'trader_id', required: true, help: 'The trader’s ID on the platform' },
      { name: 'partner', required: true, help: 'Referral code or email of the new partner' },
      { name: 'effective_date', help: 'YYYY-MM-DD, today or later (today if empty)' },
      { name: 'reason', help: 'Why (the import’s reason is used if empty)' },
    ],
  },
};

export interface ImportOptions {
  /** EVENTS: work out commissions for the imported events */
  commissions?: boolean;
  /** EVENTS, TRADERS, REASSIGN: whose IDs the trader IDs are */
  traderPlatform?: string;
  /** PARTNERS: email each new partner an invitation to set a password */
  invite?: boolean;
  /** REASSIGN: the reason for rows without one */
  reason?: string;
}

export interface RowError {
  line: number;
  message: string;
}

export interface ImportCounts {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

/** What an import made or changed, for the undo */
interface Created {
  events?: string[];
  traders?: string[];
  tradersAssigned?: { id: string; affiliateId: string }[];
  affiliates?: string[];
  shortLinks?: string[];
  campaigns?: string[];
  ledgerEntries?: string[];
  moved?: { traderId: string; from: string | null; to: string }[];
  scheduled?: string[];
  /** Days the imported events fall on, to refresh the report totals after an undo */
  days?: { from: string; to: string };
  /** PARTNER_CHANGES: each field before and after, to put it back */
  partnerChanges?: { id: string; before: PartnerFields; after: PartnerFields }[];
  /** PARTNER_CHANGES: plan assignments made, and the ones each ended */
  planAssignments?: { id: string; ended: { id: string; effectiveTo: string | null }[] }[];
}

interface PartnerFields {
  managerId?: string | null;
  partnerGroupId?: string | null;
  tags?: string[];
  country?: string | null;
}

export interface ImportReport {
  kind: ImportKind;
  dryRun: boolean;
  rows: number;
  counts: ImportCounts;
  errors: RowError[];
  /** Partners to invite (PARTNERS with invite on), sent by the caller after the import */
  invite?: string[];
  jobId?: string;
}

// ── Reading values ──

const money = (v: string): number | null => {
  if (!/^-?\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
};
const when = (v: string): Date | null => {
  if (!v) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** UTC days as report days: in another time zone a row may fall on the day before or after. */
const around = (r: { from: string; to: string }) => ({ from: addDays(r.from, -1), to: addDays(r.to, 1) });
const CURRENCY = /^[A-Z]{3}$/;
const REFERRAL_CODE = /^[A-Za-z0-9_-]{3,32}$/;
const SHORT_CODE = /^[A-Za-z0-9]{3,16}$/;

class RowProblem extends Error {}
const fail = (message: string): never => {
  throw new RowProblem(message);
};

type Partner = { id: string; referralCode: string; active: boolean };

/** Partners by referral code (any case) or email, cached for the file. */
function partnerFinder(brandId: string) {
  const cache = new Map<string, Partner | null>();
  return async (value: string): Promise<Partner> => {
    const key = value.trim().toLowerCase();
    if (!key) fail('partner is empty');
    if (!cache.has(key)) {
      const a = await prisma.affiliate.findFirst({
        where: {
          brandId,
          OR: [{ referralCode: { equals: value.trim(), mode: 'insensitive' } }, { user: { email: key } }],
        },
        select: { id: true, referralCode: true, status: true },
      });
      cache.set(key, a ? { id: a.id, referralCode: a.referralCode, active: a.status === 'ACTIVE' } : null);
    }
    return cache.get(key) ?? fail(`no partner with code or email "${value}"`);
  };
}

async function findTrader(brandId: string, platform: string, id: string) {
  return prisma.trader.findFirst({
    where: { brandId, OR: [{ platform, externalId: id }, { id }] },
    select: { id: true, affiliateId: true },
  });
}

// ── Running an import ──

export interface ImportInput {
  kind: ImportKind;
  fileName: string;
  csv: string;
  options: ImportOptions;
  dryRun: boolean;
  staffId: string | null;
  brandId?: string;
  now?: Date;
}

export async function runImport(input: ImportInput): Promise<ImportReport> {
  const brandId = input.brandId ?? brandNow();
  const now = input.now ?? new Date();
  const records = csvRecords(input.csv);
  const spec = IMPORT_KINDS[input.kind];
  const report: ImportReport = {
    kind: input.kind,
    dryRun: input.dryRun,
    rows: records.length,
    counts: { created: 0, updated: 0, skipped: 0, failed: 0 },
    errors: [],
  };
  const fileError = (message: string) => {
    report.errors.push({ line: 1, message });
    report.counts.failed = records.length;
    return report;
  };
  if (!records.length) return fileError('The file has no rows under its header row');
  if (records.length > MAX_ROWS) return fileError(`At most ${MAX_ROWS} rows a file; split it`);
  const headers = Object.keys(records[0] ?? {});
  const missing = spec.columns.filter((c) => c.required && !headers.includes(c.name)).map((c) => c.name);
  if (missing.length)
    return fileError(`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`);

  const created: Created = {};
  const add = <K extends keyof Created>(k: K, v: NonNullable<Created[K]> extends (infer T)[] ? T : never) => {
    const list = (created[k] ?? []) as unknown[];
    list.push(v);
    created[k] = list as Created[K];
  };
  const ctx: RowContext = {
    brandId,
    now,
    dryRun: input.dryRun,
    options: input.options,
    staffId: input.staffId,
    partner: partnerFinder(brandId),
    add,
    created,
    seen: new Set(),
    invite: [],
  };
  const handle = HANDLERS[input.kind];
  for (const [i, r] of records.entries()) {
    const line = i + 2; // the header is line 1
    try {
      const outcome = await handle(r, ctx);
      report.counts[outcome]++;
    } catch (e) {
      report.counts.failed++;
      if (report.errors.length < MAX_ERRORS)
        report.errors.push({
          line,
          message: e instanceof RowProblem ? e.message : `could not be imported: ${(e as Error).message}`,
        });
    }
  }
  if (ctx.invite.length) report.invite = ctx.invite;
  if (input.dryRun) return report;

  // Totals for the days the events fall on (the refresh only sees processed events)
  if (created.days) await refreshDailyStats(prisma, { range: around(created.days) }).catch(() => null);
  const job = await prisma.importJob.create({
    data: {
      brandId,
      kind: input.kind,
      status: report.counts.failed ? 'PARTIAL' : 'APPLIED',
      fileName: input.fileName.slice(0, 200),
      options: input.options as Prisma.InputJsonObject,
      rows: records.length,
      counts: report.counts as unknown as Prisma.InputJsonObject,
      errors: report.errors as unknown as Prisma.InputJsonArray,
      created: created as unknown as Prisma.InputJsonObject,
      createdById: input.staffId,
      createdAt: now,
    },
    select: { id: true },
  });
  if (created.scheduled?.length)
    await prisma.scheduledReassignment.updateMany({
      where: { id: { in: created.scheduled } },
      data: { importId: job.id },
    });
  report.jobId = job.id;
  return report;
}

type Outcome = keyof ImportCounts;
interface RowContext {
  brandId: string;
  now: Date;
  dryRun: boolean;
  options: ImportOptions;
  staffId: string | null;
  partner: (value: string) => Promise<Partner>;
  add: <K extends keyof Created>(k: K, v: NonNullable<Created[K]> extends (infer T)[] ? T : never) => void;
  created: Created;
  /** Keys seen earlier in the file, to catch a row given twice */
  seen: Set<string>;
  invite: string[];
  /** PARTNER_CHANGES: staff who can be managers, loaded once */
  staff?: { id: string; email: string }[];
}
type Handler = (r: Record<string, string>, ctx: RowContext) => Promise<Outcome>;

const once = (ctx: RowContext, key: string, what: string) => {
  if (ctx.seen.has(key)) fail(`${what} is in the file twice`);
  ctx.seen.add(key);
};

const HANDLERS: Record<ImportKind, Handler> = {
  async EVENTS(r, ctx) {
    const type = r.type?.toUpperCase() as EventType;
    if (!EVENT_TYPES.includes(type)) fail(`type must be one of ${EVENT_TYPES.join(', ')}`);
    const externalId = r.external_id ?? '';
    if (!externalId || externalId.length > 191) fail('external_id is empty or too long');
    once(ctx, `${type}:${externalId}`, `${type} ${externalId}`);
    const occurredAt = when(r.occurred_at ?? '') ?? fail('occurred_at is not a date');
    if (occurredAt > ctx.now) fail('occurred_at is in the future');
    const traderId = r.trader_id ?? '';
    if (!traderId) fail('trader_id is empty');
    const amountCents = r.amount
      ? (money(r.amount) ?? fail('amount must be a number like 99.00'))
      : undefined;
    const currency = r.currency?.toUpperCase() || undefined;
    if (currency && !CURRENCY.test(currency)) fail('currency must be a three-letter code');
    if (amountCents != null && !currency) fail('an amount needs a currency');
    if ((type === 'REFUND' || type === 'CHARGEBACK') && !r.order_id) fail('a refund needs order_id');
    const country = r.country
      ? (normaliseCountry(r.country) ?? fail('country is not a country code'))
      : undefined;
    if (r.partner) await ctx.partner(r.partner);
    const existing = await prisma.platformEvent.findFirst({
      where: { brandId: ctx.brandId, type, externalId },
      select: { source: true },
    });
    if (existing) return 'skipped'; // already received (from the platform or an earlier import)
    if (ctx.dryRun) return 'created';

    const platform = ctx.options.traderPlatform || 'match_trader';
    const traderBefore = await prisma.trader.findUnique({
      where: { brandId_platform_externalId: { brandId: ctx.brandId, platform, externalId: traderId } },
      select: { id: true },
    });
    const ev: CanonicalEvent = {
      type,
      externalId,
      occurredAt,
      trader: { externalId: traderId, email: r.email || undefined, country },
      attribution: {
        ...(r.partner && { referralCode: r.partner.trim() }),
        ...(r.promo_code && { promoCode: r.promo_code.trim() }),
      },
      ...(r.product_id && { product: { externalId: r.product_id } }),
      ...(r.order_id && { orderId: r.order_id }),
      ...(amountCents != null && { amountCents, currency }),
      raw: { imported: true },
    };
    const res = await ingestEvent(
      prisma,
      ev,
      { brandId: ctx.brandId, source: 'import', traderPlatform: platform },
      { now: ctx.now, options: { commissions: !!ctx.options.commissions, notify: false } },
    );
    if (res.duplicate) return 'skipped';
    ctx.add('events', res.eventId);
    if (!traderBefore) {
      const t = await prisma.trader.findUnique({
        where: { brandId_platform_externalId: { brandId: ctx.brandId, platform, externalId: traderId } },
        select: { id: true },
      });
      if (t && !ctx.created.traders?.includes(t.id)) ctx.add('traders', t.id);
    }
    const day = dayOf(occurredAt);
    const next = dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000));
    const d = ctx.created.days;
    ctx.created.days = d
      ? { from: day < d.from ? day : d.from, to: next > d.to ? next : d.to }
      : { from: day, to: next };
    if (res.status === 'FAILED') fail(`stored, but could not be processed: ${res.error ?? 'unknown'}`);
    return 'created';
  },

  async PARTNERS(r, ctx) {
    const email = (r.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
      fail('email is not an email address');
    const name = (r.name ?? '').trim();
    if (!name || name.length > 100) fail('name is empty or too long');
    once(ctx, `email:${email}`, email);
    const code = (r.referral_code ?? '').trim();
    if (code) {
      if (!REFERRAL_CODE.test(code)) fail('referral_code: use 3–32 letters, digits, - and _');
      once(ctx, `code:${code.toLowerCase()}`, `referral code ${code}`);
      const taken = await prisma.affiliate.findFirst({
        where: { referralCode: { equals: code, mode: 'insensitive' } },
        select: { id: true },
      });
      if (taken) fail(`referral code ${code} is taken`);
    }
    const country = r.country ? (normaliseCountry(r.country) ?? fail('country is not a country code')) : null;
    const phone = r.phone
      ? (normalisePhone(r.phone) ?? fail('phone: give the country code, e.g. +971 50 123 4567'))
      : null;
    const companyName = (r.company ?? '').trim() || null;
    if (companyName && companyName.length > 200) fail('company is too long');
    // The master: a partner here, or one made by a row higher up (in a check, it is not made yet)
    const masterKey = (r.master ?? '').trim();
    const planned = (k: string) => ctx.seen.has(`planned:${k.toLowerCase()}`);
    if (masterKey && (masterKey.toLowerCase() === email || masterKey.toLowerCase() === code.toLowerCase()))
      fail('a partner cannot be their own master');
    const master = masterKey && !(ctx.dryRun && planned(masterKey)) ? await ctx.partner(masterKey) : null;
    // A plan of their own (6.69), as Add a partner sets it
    const planCell = (r.plan ?? '').trim();
    const plan = planCell ? ((await findActivePlan(planCell)) ?? fail(`no active plan "${planCell}"`)) : null;
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return 'skipped';
    if (ctx.dryRun) {
      ctx.seen.add(`planned:${email}`);
      if (code) ctx.seen.add(`planned:${code.toLowerCase()}`);
      return 'created';
    }
    const affiliate = await prisma
      .$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email, name, role: 'AFFILIATE', status: 'ACTIVE' } });
        const a = await tx.affiliate.create({
          data: {
            brandId: ctx.brandId,
            userId: user.id,
            referralCode: code || generateReferralCode(name),
            country,
            phone,
            companyName,
            payoutDetails: {},
            status: 'ACTIVE',
            approvedAt: ctx.now,
            statusReason: master ? 'Imported as a sub-affiliate' : 'Imported from another affiliate tool',
          },
          select: { id: true },
        });
        if (master) {
          await setMaster(tx, {
            affiliateId: a.id,
            masterId: master.id,
            reason: 'Imported',
            by: ctx.staffId,
            via: 'STAFF',
          });
          await autoPlaceBinary(tx, a.id, master.id, ctx.now);
        }
        // A new partner has no plan of their own yet, so nothing to end first
        if (plan)
          await tx.planAssignment.create({
            data: { planId: plan.id, affiliateId: a.id, effectiveFrom: ctx.now, createdById: ctx.staffId },
          });
        return a;
      })
      .catch((e) => (e instanceof TreeError ? fail(`master: ${e.message}`) : Promise.reject(e)));
    ctx.add('affiliates', affiliate.id);
    if (ctx.options.invite) ctx.invite.push(email);
    if (master) await notifySubAddedByStaff(master.id, name);
    return 'created';
  },

  async TRADERS(r, ctx) {
    const externalId = r.trader_id ?? '';
    if (!externalId || externalId.length > 191) fail('trader_id is empty or too long');
    once(ctx, externalId, `trader ${externalId}`);
    const partner = await ctx.partner(r.partner ?? '');
    if (!partner.active) fail('the partner is not active');
    const country = r.country ? (normaliseCountry(r.country) ?? fail('country is not a country code')) : null;
    const signedUpAt = r.signed_up_at ? (when(r.signed_up_at) ?? fail('signed_up_at is not a date')) : null;
    const platform = ctx.options.traderPlatform || 'match_trader';
    const existing = await prisma.trader.findUnique({
      where: { brandId_platform_externalId: { brandId: ctx.brandId, platform, externalId } },
      select: { id: true, affiliateId: true },
    });
    if (existing?.affiliateId === partner.id) return 'skipped';
    if (existing?.affiliateId) fail('the trader already has a partner (use a “move traders” import)');
    if (ctx.dryRun) return existing ? 'updated' : 'created';
    const data = {
      affiliateId: partner.id,
      attributionMethod: 'MANUAL' as const,
      ...(country && { country }),
      ...(signedUpAt && { signedUpAt }),
      ...(r.email && { emailHash: emailHash(r.email) }),
    };
    const trader = existing
      ? await prisma.trader.update({ where: { id: existing.id }, data, select: { id: true } })
      : await prisma.trader.create({
          data: { brandId: ctx.brandId, platform, externalId, ...data },
          select: { id: true },
        });
    await prisma.traderAttribution.create({
      data: {
        traderId: trader.id,
        toAffiliateId: partner.id,
        method: 'MANUAL',
        reason: 'Imported',
        changedById: ctx.staffId,
        effectiveAt: ctx.now,
      },
    });
    if (existing) ctx.add('tradersAssigned', { id: trader.id, affiliateId: partner.id });
    else ctx.add('traders', trader.id);
    return existing ? 'updated' : 'created';
  },

  async LINKS(r, ctx) {
    const partner = await ctx.partner(r.partner ?? '');
    const campaign = (r.campaign ?? '').trim().toLowerCase();
    if (campaign && !isCampaignKey(campaign)) fail('campaign: use letters, digits, - and _ (up to 64)');
    const code = (r.short_code ?? '').trim();
    if (code) {
      if (!SHORT_CODE.test(code)) fail('short_code: use 3–16 letters and digits');
      once(ctx, `code:${code}`, `short code ${code}`);
      if (await prisma.shortLink.findUnique({ where: { code }, select: { id: true } }))
        fail(`short code ${code} is taken`);
    }
    if (r.url) {
      const settings = await linkSettings(prisma, ctx.brandId);
      const bad = landingError(r.url, settings.allowedHosts);
      if (bad) fail(bad);
    }
    if (!campaign && !code && !r.name && !r.url) fail('nothing to import: give a campaign or a link');
    if (ctx.dryRun) return 'created';
    let campaignId: string | null = null;
    if (campaign) {
      const found = await prisma.campaign.findUnique({
        where: { affiliateId_key: { affiliateId: partner.id, key: campaign } },
        select: { id: true },
      });
      campaignId =
        found?.id ??
        (
          await prisma.campaign.create({
            data: { affiliateId: partner.id, key: campaign, name: campaign },
            select: { id: true },
          })
        ).id;
      if (!found) ctx.add('campaigns', campaignId);
    }
    // A row with only a campaign makes no link
    if (!code && !r.name && !r.url && !['s1', 's2', 's3', 's4', 's5'].some((k) => r[k])) return 'created';
    const params: Record<string, string> = {};
    for (const k of ['s1', 's2', 's3', 's4', 's5', 'url'] as const)
      if (r[k]) params[k] = r[k].slice(0, k === 'url' ? 2048 : 255);
    const link = await prisma.shortLink.create({
      data: {
        affiliateId: partner.id,
        code: code || newShortCode(),
        name: r.name?.slice(0, 80) || null,
        campaignId,
        params,
      },
      select: { id: true },
    });
    ctx.add('shortLinks', link.id);
    return 'created';
  },

  async BALANCES(r, ctx) {
    const partner = await ctx.partner(r.partner ?? '');
    once(ctx, partner.id, `partner ${partner.referralCode}`);
    const cents = money(r.amount ?? '') ?? fail('amount must be a number like 250.00');
    if (cents === 0) return 'skipped';
    if (ctx.dryRun) return 'created';
    const entry = await prisma.ledgerEntry.create({
      data: {
        brandId: ctx.brandId,
        affiliateId: partner.id,
        type: 'ADJUSTMENT',
        amountBaseCents: cents,
        note: (r.note || 'Opening balance imported from another affiliate tool').slice(0, 500),
        createdById: ctx.staffId,
        createdAt: ctx.now,
      },
      select: { id: true },
    });
    ctx.add('ledgerEntries', entry.id);
    return 'created';
  },

  async PARTNER_CHANGES(r, ctx) {
    const partner = await ctx.partner(r.partner ?? '');
    once(ctx, partner.id, `partner ${partner.referralCode}`);
    const a = await prisma.affiliate.findUniqueOrThrow({
      where: { id: partner.id },
      select: { managerId: true, partnerGroupId: true, tags: true, country: true },
    });
    const before: PartnerFields = {};
    const after: PartnerFields = {};
    const cell = (k: string) => (r[k] ?? '').trim();
    const none = (v: string) => v.toLowerCase() === 'none';

    const manager = cell('manager');
    if (manager) {
      let id: string | null = null;
      if (!none(manager)) {
        ctx.staff ??= await managerCandidates(prisma);
        id =
          ctx.staff.find((s) => s.email.toLowerCase() === manager.toLowerCase())?.id ??
          fail(`no active staff member who can see partners has the email "${manager}"`);
      }
      if (id !== a.managerId) {
        before.managerId = a.managerId;
        after.managerId = id;
      }
    }
    const group = cell('group');
    if (group) {
      let id: string | null = null;
      if (!none(group)) {
        const g = await prisma.partnerGroup.findFirst({
          where: { brandId: ctx.brandId, name: { equals: group, mode: 'insensitive' } },
          select: { id: true },
        });
        id = g?.id ?? fail(`no partner group named "${group}"`);
      }
      if (id !== a.partnerGroupId) {
        before.partnerGroupId = a.partnerGroupId;
        after.partnerGroupId = id;
      }
    }
    const tagList = (k: string) => {
      const raw = cell(k)
        .split(';')
        .map((t) => t.trim())
        .filter(Boolean);
      const { tags, invalid } = normaliseTags(raw);
      if (invalid.length) fail(`${k}: not a valid tag "${invalid[0]}"`);
      return tags;
    };
    const add = tagList('add_tags');
    const remove = new Set(tagList('remove_tags'));
    if (add.length || remove.size) {
      const tags = [
        ...new Set([...a.tags.filter((t) => !remove.has(t)), ...add.filter((t) => !remove.has(t))]),
      ];
      if (tags.length > 20) fail('a partner can have at most 20 tags');
      if (tags.join('\u0000') !== a.tags.join('\u0000')) {
        before.tags = a.tags;
        after.tags = tags;
      }
    }
    const country = cell('country');
    if (country) {
      const c = normaliseCountry(country) ?? fail('country is not a country code');
      if (c !== a.country) {
        before.country = a.country;
        after.country = c;
      }
    }
    const planCell = cell('plan');
    const plan = planCell ? ((await findActivePlan(planCell)) ?? fail(`no active plan "${planCell}"`)) : null;
    const date = cell('effective_date');
    if (date && !plan) fail('effective_date needs a plan');
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))))
      fail('effective_date must be YYYY-MM-DD');
    const existing = cell('applies_to_existing').toLowerCase();
    if (existing && !['yes', 'no', 'true', 'false', '1', '0'].includes(existing))
      fail('applies_to_existing must be yes or no');
    const from = date && date !== dayOf(ctx.now) ? new Date(`${date}T00:00:00Z`) : ctx.now;
    if (plan) {
      const clash = await prisma.planAssignment.findFirst({
        where: { affiliateId: partner.id, effectiveFrom: { gte: from } },
        select: { id: true },
      });
      if (clash) fail('the partner has a plan assignment starting on or after that date (end it first)');
    }

    if (!Object.keys(after).length && !plan) return 'skipped';
    if (ctx.dryRun) return 'updated';
    if ('managerId' in after) {
      const res = await setPartnerManager(prisma, {
        affiliateId: partner.id,
        managerId: after.managerId ?? null,
        actorId: ctx.staffId ?? 'import',
      });
      if (!res.ok) fail(res.error ?? 'manager not changed');
    }
    if ('partnerGroupId' in after) await setPartnerGroup(prisma, partner.id, after.partnerGroupId ?? null);
    if ('tags' in after || 'country' in after)
      await prisma.affiliate.update({
        where: { id: partner.id },
        data: {
          ...('tags' in after && { tags: after.tags }),
          ...('country' in after && { country: after.country }),
        },
      });
    // The country picks the compliance profile (ONB-6)
    if ('country' in after) await refreshCompliance(prisma, partner.id).catch(() => null);
    if (Object.keys(after).length) ctx.add('partnerChanges', { id: partner.id, before, after });
    if (plan) {
      const res = await createPlanAssignment({
        planId: plan.id,
        where: targetWhere('affiliate', partner.id),
        effectiveFrom: from,
        appliesToExisting: ['yes', 'true', '1'].includes(existing),
        staffId: ctx.staffId,
      });
      if ('error' in res) fail(res.error ?? 'plan not assigned');
      else
        ctx.add('planAssignments', {
          id: res.created.id,
          ended: res.ended.map((e) => ({ id: e.id, effectiveTo: e.effectiveTo?.toISOString() ?? null })),
        });
    }
    return 'updated';
  },

  async REASSIGN(r, ctx) {
    const externalId = r.trader_id ?? '';
    if (!externalId) fail('trader_id is empty');
    once(ctx, externalId, `trader ${externalId}`);
    const trader =
      (await findTrader(ctx.brandId, ctx.options.traderPlatform || 'match_trader', externalId)) ??
      fail(`no trader ${externalId}`);
    const partner = await ctx.partner(r.partner ?? '');
    if (!partner.active) fail('the new partner is not active');
    const today = dayOf(ctx.now);
    const date = (r.effective_date ?? '').trim() || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
      fail('effective_date must be YYYY-MM-DD');
    if (date < today)
      fail(
        'effective_date is in the past: events already processed keep their partner, so moves start today or later',
      );
    const reason = (r.reason || ctx.options.reason || '').trim().slice(0, 500);
    if (!reason) fail('give a reason (in the row or for the whole import)');
    const pending = await prisma.scheduledReassignment.findFirst({
      where: { traderId: trader.id, appliedAt: null, cancelledAt: null, error: null },
      select: { id: true },
    });
    if (pending) fail('the trader already has a move scheduled (cancel it first)');
    if (date === today) {
      if (trader.affiliateId === partner.id) return 'skipped';
      if (ctx.dryRun) return 'updated';
      const res = await reassignTrader(prisma, {
        traderId: trader.id,
        toAffiliateId: partner.id,
        reason,
        staffId: ctx.staffId,
        now: ctx.now,
      });
      if (!res.ok) fail(res.error ?? 'could not be moved');
      ctx.add('moved', { traderId: trader.id, from: res.fromAffiliateId ?? null, to: partner.id });
      return 'updated';
    }
    if (ctx.dryRun) return 'created';
    const s = await prisma.scheduledReassignment.create({
      data: {
        traderId: trader.id,
        toAffiliateId: partner.id,
        effectiveAt: new Date(`${date}T00:00:00Z`),
        reason,
        createdById: ctx.staffId,
      },
      select: { id: true },
    });
    ctx.add('scheduled', s.id);
    return 'created';
  },
};

// ── Undo ──

export interface UndoResult {
  removed: number;
  kept: { id: string; reason: string }[];
}

export async function undoImport(
  jobId: string,
  staffId: string | null,
  now = new Date(),
): Promise<UndoResult> {
  const job = await prisma.importJob.findUniqueOrThrow({ where: { id: jobId } });
  if (job.status === 'UNDONE') throw new Error('This import was already undone');
  const c = (job.created ?? {}) as Created;
  const result: UndoResult = { removed: 0, kept: [] };
  const keep = (id: string, reason: string) => result.kept.push({ id, reason });

  // Events: only those that earned nothing
  for (const id of c.events ?? []) {
    const earned = await prisma.commission.count({ where: { eventId: id } });
    if (earned) {
      keep(id, 'event has commissions (reverse them in Commissions first)');
      continue;
    }
    try {
      await prisma.platformEvent.delete({ where: { id } });
      result.removed++;
    } catch {
      keep(id, 'event is linked to other records');
    }
  }
  for (const id of c.traders ?? []) {
    const left = await prisma.platformEvent.count({ where: { traderId: id } });
    if (left) {
      keep(id, 'trader has other events');
      continue;
    }
    try {
      await prisma.trader.delete({ where: { id } });
      result.removed++;
    } catch {
      keep(id, 'trader is linked to other records');
    }
  }
  for (const t of c.tradersAssigned ?? []) {
    const done = await prisma.trader.updateMany({
      where: { id: t.id, affiliateId: t.affiliateId },
      data: { affiliateId: null, attributionMethod: null },
    });
    if (done.count) result.removed++;
    else keep(t.id, 'trader has moved to another partner since');
  }
  // Links before campaigns, campaigns before partners
  for (const id of c.shortLinks ?? []) {
    if (await prisma.click.count({ where: { shortLinkId: id } })) keep(id, 'link has clicks');
    else {
      await prisma.shortLink
        .delete({ where: { id } })
        .catch(() => keep(id, 'link is linked to other records'));
      result.removed++;
    }
  }
  for (const id of c.campaigns ?? []) {
    const used =
      (await prisma.click.count({ where: { campaignId: id } })) +
      (await prisma.shortLink.count({ where: { campaignId: id } }));
    if (used) keep(id, 'campaign has clicks or links');
    else
      await prisma.campaign
        .delete({ where: { id } })
        .then(() => result.removed++)
        .catch(() => keep(id, 'campaign is linked to other records'));
  }
  // Newest first: a sub made by the file goes before their master (the binary tree keeps a master)
  for (const id of [...(c.affiliates ?? [])].reverse()) {
    const a = await prisma.affiliate.findUnique({
      where: { id },
      select: {
        userId: true,
        _count: { select: { traders: true, clicks: true, ledgerEntries: true, commissions: true } },
      },
    });
    if (!a) continue;
    const n = a._count;
    if (n.traders + n.clicks + n.ledgerEntries + n.commissions) {
      keep(id, 'partner has traders, clicks or money');
      continue;
    }
    try {
      await prisma.$transaction([
        prisma.affiliate.delete({ where: { id } }),
        prisma.user.delete({ where: { id: a.userId } }),
      ]);
      result.removed++;
    } catch {
      keep(id, 'partner is linked to other records (e.g. signed in already)');
    }
  }
  // The ledger is never edited: an opposite adjustment
  for (const id of c.ledgerEntries ?? []) {
    const e = await prisma.ledgerEntry.findUnique({ where: { id } });
    if (!e) continue;
    await prisma.ledgerEntry.create({
      data: {
        brandId: e.brandId,
        affiliateId: e.affiliateId,
        type: 'ADJUSTMENT',
        amountBaseCents: -e.amountBaseCents,
        note: `Undo of imported balance (${job.fileName})`.slice(0, 500),
        createdById: staffId,
        createdAt: now,
      },
    });
    result.removed++;
  }
  for (const m of c.moved ?? []) {
    if (!m.from) {
      keep(m.traderId, 'trader had no partner before the move');
      continue;
    }
    const t = await prisma.trader.findUnique({ where: { id: m.traderId }, select: { affiliateId: true } });
    if (t?.affiliateId !== m.to) {
      keep(m.traderId, 'trader has moved again since');
      continue;
    }
    const r = await reassignTrader(prisma, {
      traderId: m.traderId,
      toAffiliateId: m.from,
      reason: `Undo of import ${job.fileName}`,
      staffId,
      now,
    });
    if (r.ok) result.removed++;
    else keep(m.traderId, r.error ?? 'could not be moved back');
  }
  if (c.scheduled?.length) {
    const cancelled = await prisma.scheduledReassignment.updateMany({
      where: { id: { in: c.scheduled }, appliedAt: null, cancelledAt: null },
      data: { cancelledAt: now },
    });
    result.removed += cancelled.count;
    const applied = await prisma.scheduledReassignment.findMany({
      where: { id: { in: c.scheduled }, appliedAt: { not: null } },
      select: { traderId: true },
    });
    for (const a of applied)
      keep(a.traderId, 'scheduled move already happened (move the trader back on their page)');
  }
  for (const ch of c.partnerChanges ?? []) {
    const a = await prisma.affiliate.findUnique({
      where: { id: ch.id },
      select: { managerId: true, partnerGroupId: true, tags: true, country: true },
    });
    if (!a) continue;
    const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
    const back: PartnerFields = {};
    const changedSince: string[] = [];
    for (const k of Object.keys(ch.after) as (keyof PartnerFields)[]) {
      if (same(a[k], ch.after[k])) Object.assign(back, { [k]: ch.before[k] ?? (k === 'tags' ? [] : null) });
      else changedSince.push(k === 'partnerGroupId' ? 'group' : k === 'managerId' ? 'manager' : k);
    }
    if ('managerId' in back)
      await setPartnerManager(prisma, {
        affiliateId: ch.id,
        managerId: back.managerId ?? null,
        actorId: staffId ?? 'import',
      }).catch(() => changedSince.push('manager'));
    if ('partnerGroupId' in back) await setPartnerGroup(prisma, ch.id, back.partnerGroupId ?? null);
    if ('tags' in back || 'country' in back) {
      await prisma.affiliate.update({
        where: { id: ch.id },
        data: {
          ...('tags' in back && { tags: back.tags }),
          ...('country' in back && { country: back.country }),
        },
      });
      if ('country' in back) await refreshCompliance(prisma, ch.id).catch(() => null);
    }
    if (Object.keys(back).length) result.removed++;
    if (changedSince.length) keep(ch.id, `partner's ${changedSince.join(', ')} changed again since`);
  }
  for (const pa of c.planAssignments ?? []) {
    const row = await prisma.planAssignment.findUnique({ where: { id: pa.id } });
    if (!row) continue;
    const later = await prisma.planAssignment.count({
      where: { affiliateId: row.affiliateId, effectiveFrom: { gt: row.effectiveFrom } },
    });
    if (later || row.effectiveTo) {
      keep(pa.id, 'a later plan assignment replaced this one (change it on the partner page)');
      continue;
    }
    await prisma.$transaction([
      prisma.planAssignment.delete({ where: { id: pa.id } }),
      ...pa.ended.map((e) =>
        prisma.planAssignment.update({
          where: { id: e.id },
          data: { effectiveTo: e.effectiveTo ? new Date(e.effectiveTo) : null },
        }),
      ),
    ]);
    result.removed++;
  }
  if (c.days) await refreshDailyStats(prisma, { range: around(c.days) }).catch(() => null);
  await prisma.importJob.update({
    where: { id: jobId },
    data: {
      status: 'UNDONE',
      undoneAt: now,
      undoneById: staffId,
      undoResult: result as unknown as Prisma.InputJsonObject,
    },
  });
  return result;
}

/** A template CSV for a kind: the header row and one example row. */
export function importTemplate(kind: ImportKind): string {
  const examples: Record<ImportKind, string[]> = {
    EVENTS: [
      'PURCHASE',
      'order-1001',
      '2026-03-01T14:30:00Z',
      'trader-42',
      'trader@example.com',
      'GB',
      'PARTNER-1',
      '',
      'offer-10k-2step',
      'order-1001',
      '99.00',
      'USD',
    ],
    PARTNERS: [
      'partner@example.com',
      'Example Partner',
      'OLDCODE1',
      'AE',
      '',
      '+971501234567',
      'Example Media',
    ],
    TRADERS: ['trader-42', 'OLDCODE1', 'trader@example.com', 'GB', '2026-03-01'],
    LINKS: ['OLDCODE1', 'youtube', 'abc123', 'YouTube bio', '', 'video-1'],
    BALANCES: ['OLDCODE1', '250.00', 'Opening balance'],
    REASSIGN: ['trader-42', 'NEWCODE2', '', 'Partner left the program'],
    PARTNER_CHANGES: ['OLDCODE1', 'manager@example.com', 'VIP', 'latam;youtube', 'new', 'BR', '', '', ''],
  };
  const cols = IMPORT_KINDS[kind].columns.map((c) => c.name);
  return `${cols.join(',')}\r\n${examples[kind].join(',')}\r\n`;
}
