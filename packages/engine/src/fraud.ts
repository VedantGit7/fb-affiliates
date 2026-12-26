/**
 * Fraud rules, risk scores and the review hold (SPEC FRD-2, FRD-3, FRD-4, BEY-10).
 *
 *   assessEvent(tx, eventId)        scores a processed event against the brand's rule pack. An
 *                                   event that can earn and scores at least the threshold for the
 *                                   partner's trust level (or any such event of a HIGH-risk
 *                                   partner) is held: reviewStatus PENDING and a fraud_reviews row.
 *                                   A held event earns nothing (applyEvent skips it) until staff
 *                                   approve it.
 *   refreshPartnerRisk(tx, id)      the partner's score, level and reasons: the partner-level
 *                                   rules, half their sales' average score and rejected sales.
 *   refreshStalePartnerRisk(db)     the worker: partners not checked for a day, a batch a tick.
 *   payoutFingerprint(details)      a keyed hash of where a payout account sends money.
 *
 * What the rules know about a buyer comes from the trader, their click and what each of their
 * events carried (payload.event.fraud: keyed hashes of IP, device, email alias, name and payment
 * details). Rules that need IP_HASH_SECRET are skipped without it.
 */
import { Prisma, type PrismaClient } from '@fb/db';
import {
  canonicalEmail,
  canonicalName,
  canonicalPaymentDetail,
  type FraudRuleConfig,
  type FraudRuleKey,
  type FraudSettings,
  fraudRuleConfigs,
  fraudRuleDefinition,
  fraudSettings,
  isDisposableDomain,
  PAYOUT_IDENTITY_FIELDS,
  type RiskLevel,
  type RiskReason,
  riskLevelFor,
} from '@fb/shared/fraud';
import { hashIp, hashToken } from '@fb/shared/ip';
import { decryptJson } from '@fb/shared/secret-box';
import { type LearnedContext, learnedContext, scoreLearned } from './learned-fraud';
import { QUALITY_HELD_FOR } from './quality';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

/** Events the rules score. Refunds, chargebacks and trader payouts never are. */
export const ASSESSED_EVENT_TYPES = ['SIGNUP', 'PURCHASE', 'RESET', 'CHALLENGE_PASSED', 'FUNDED'] as const;
/** Events that can earn, and so can be held for review */
export const REVIEWED_EVENT_TYPES = ['PURCHASE', 'RESET', 'CHALLENGE_PASSED', 'FUNDED'] as const;
const SALE_TYPES = ['PURCHASE', 'RESET'] as const;
const DAY = 86_400_000;

/** The secret the IP, device and payment hashes are keyed with (the tracker's), or null. */
export function fingerprintSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const s = env.IP_HASH_SECRET ?? '';
  return s.length >= 32 ? s : null;
}

/** What one event carried about the buyer, hashed on arrival (kept in payload.event.fraud). */
export interface EventFraudFacts {
  ip?: string;
  device?: string;
  payment?: string;
  emailAlias?: string;
  name?: string;
  emailDomain?: string;
  /** Country of the payment */
  country?: string;
  /** Why the buyer's user agent is not a person's browser */
  bot?: string;
  /** VPN, proxy or data-centre IP */
  dataCentre?: boolean;
}

export const emailAliasHash = (email: string, secret: string) =>
  hashToken('email', canonicalEmail(email), secret);
export function nameHash(name: string, secret: string): string | null {
  const n = canonicalName(name);
  return n ? hashToken('name', n, secret) : null;
}
export function paymentHash(value: string, secret: string): string | null {
  const v = canonicalPaymentDetail(value);
  return v ? hashToken('pay', v, secret) : null;
}
export const deviceHash = (deviceId: string, secret: string) => hashToken('device', deviceId.trim(), secret);

/** Where a payout account sends money, as a keyed hash (the wallet, IBAN, account or email). */
export function payoutFingerprint(details: Record<string, unknown>, secret: string | null): string | null {
  if (!secret) return null;
  for (const k of PAYOUT_IDENTITY_FIELDS) {
    const v = details[k];
    if (typeof v === 'string') {
      const h = paymentHash(v, secret);
      if (h) return h;
    }
  }
  return null;
}

// ─── The brand's rules and settings ──────────────────────────────────

export interface FraudContext {
  rules: FraudRuleConfig[];
  settings: FraudSettings;
  /** The learned fraud score (BEY-11): watching or on, with its model; off when left out */
  learned?: LearnedContext;
}

export async function fraudContext(db: Db, brandId: string): Promise<FraudContext> {
  const [rows, brand, learned] = await Promise.all([
    db.fraudRule.findMany({ where: { brandId } }),
    db.brand.findUniqueOrThrow({ where: { id: brandId }, select: { fraudSettings: true } }),
    learnedContext(db, brandId),
  ]);
  return { rules: fraudRuleConfigs(rows), settings: fraudSettings(brand.fraudSettings), learned };
}

function reason(cfg: FraudRuleConfig, detail: string): RiskReason {
  return { key: cfg.key, label: fraudRuleDefinition(cfg.key)?.label ?? cfg.key, points: cfg.weight, detail };
}

const pct = (n: number, of: number) => (of ? Math.round((n * 1000) / of) / 10 : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ─── Event rules ─────────────────────────────────────────────────────

type Check = (cfg: FraudRuleConfig) => Promise<string | null>;

interface EventInput {
  ev: {
    id: string;
    brandId: string;
    type: string;
    traderId: string;
    affiliateId: string;
    occurredAt: Date;
    clientIpHash: string | null;
    clientDeviceHash: string | null;
  };
  trader: {
    id: string;
    country: string | null;
    emailDomain: string | null;
    attributionMethod: string | null;
    signedUpAt: Date | null;
    click: {
      affiliateId: string;
      ipHash: string | null;
      country: string | null;
      createdAt: Date;
    } | null;
  };
  affiliate: { id: string; userId: string; email: string; name: string };
  facts: EventFraudFacts[];
}

function eventChecks(tx: Db, input: EventInput, secret: string | null): Record<string, Check> {
  const { ev, trader, affiliate, facts } = input;
  const at = ev.occurredAt;
  const click = trader.click;
  const set = (pick: (f: EventFraudFacts) => string | undefined) =>
    new Set(facts.map(pick).filter((v): v is string => !!v));
  const ips = set((f) => f.ip);
  if (click?.ipHash) ips.add(click.ipHash);
  if (ev.clientIpHash) ips.add(ev.clientIpHash);
  const devices = set((f) => f.device);
  if (ev.clientDeviceHash) devices.add(ev.clientDeviceHash);

  const partnerClickShare = async (
    cfg: FraudRuleConfig,
    where: Prisma.ClickWhereInput,
  ): Promise<{ n: number; total: number } | null> => {
    const base: Prisma.ClickWhereInput = {
      affiliateId: affiliate.id,
      createdAt: { gt: new Date(at.getTime() - cfg.params.days * DAY), lte: at },
    };
    const total = await tx.click.count({ where: base });
    if (total < cfg.params.minClicks) return null;
    // `where` names bot clicks only, which an index of its own keeps cheap (step 5.3)
    const n = await tx.click.count({ where: { ...base, ...where } });
    return pct(n, total) >= cfg.params.percent ? { n, total } : null;
  };

  return {
    same_ip_as_partner: async (cfg) => {
      if (!secret || !ips.size) return null;
      const sessions = await tx.session.findMany({
        where: {
          userId: affiliate.userId,
          updatedAt: { gte: new Date(at.getTime() - cfg.params.days * DAY) },
        },
        select: { ipAddress: true },
        take: 500,
      });
      const partner = sessions.some((s) => {
        const h = s.ipAddress ? hashIp(s.ipAddress, secret) : null;
        return h != null && ips.has(h);
      });
      return partner ? 'The buyer’s IP was used to sign in to the partner’s account' : null;
    },

    self_referral: async () => {
      if (!secret) return null;
      const why: string[] = [];
      if (set((f) => f.emailAlias).has(emailAliasHash(affiliate.email, secret)))
        why.push('the buyer’s email is an alias of the partner’s');
      const n = nameHash(affiliate.name, secret);
      if (n && set((f) => f.name).has(n)) why.push('the buyer has the partner’s name');
      const payments = set((f) => f.payment);
      if (payments.size) {
        const own = await partnerFingerprints(tx, affiliate.id, secret);
        if (own.some((h) => payments.has(h))) why.push('the buyer paid with the partner’s payout details');
      }
      return why.length ? capitalise(why.join('; ')) : null;
    },

    datacentre_ip: async (cfg) => {
      if (facts.some((f) => f.dataCentre)) return 'The buyer used a VPN, proxy or data-centre IP';
      const share = await partnerClickShare(cfg, { isBot: true, botReason: 'data-centre IP' });
      return share
        ? `${pct(share.n, share.total)}% of the partner’s ${share.total} clicks in ${cfg.params.days} days came from data centres`
        : null;
    },

    bot_traffic: async (cfg) => {
      const bot = facts.find((f) => f.bot)?.bot;
      if (bot) return `The buyer’s browser: ${bot}`;
      const share = await partnerClickShare(cfg, { isBot: true, NOT: { botReason: 'data-centre IP' } });
      return share
        ? `${pct(share.n, share.total)}% of the partner’s ${share.total} clicks in ${cfg.params.days} days were bots`
        : null;
    },

    click_flooding: async (cfg) => {
      const from = new Date(at.getTime() - cfg.params.hours * 3_600_000);
      const [top] = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM clicks
        WHERE affiliate_id = ${affiliate.id} AND ip_hash IS NOT NULL
          AND created_at > ${from} AND created_at <= ${at}
        GROUP BY ip_hash ORDER BY n DESC LIMIT 1`;
      const n = Number(top?.n ?? 0);
      return n >= cfg.params.clicks
        ? `${n} clicks from one IP on the partner’s links within ${plural(cfg.params.hours, 'hour')}`
        : null;
    },

    fast_conversion: async (cfg) => {
      if (!click || click.affiliateId !== affiliate.id) return null;
      const gaps: [string, number][] = [];
      if (trader.signedUpAt)
        gaps.push(['signed up', trader.signedUpAt.getTime() - click.createdAt.getTime()]);
      if (ev.type !== 'SIGNUP')
        gaps.push([
          ev.type === 'PURCHASE' ? 'bought' : 'converted',
          at.getTime() - click.createdAt.getTime(),
        ]);
      const fast = gaps
        .filter(([, ms]) => ms >= 0 && ms < cfg.params.seconds * 1000)
        .sort((a, b) => a[1] - b[1])[0];
      return fast ? `The trader ${fast[0]} ${Math.round(fast[1] / 1000)} s after the click` : null;
    },

    many_signups_one_device: async (cfg) => {
      if (!ips.size && !devices.size) return null;
      const since = new Date(at.getTime() - cfg.params.days * DAY);
      const others = new Set<string>();
      if (ips.size) {
        const viaClick = await tx.trader.findMany({
          where: {
            brandId: ev.brandId,
            id: { not: trader.id },
            createdAt: { gte: since },
            click: { ipHash: { in: [...ips] } },
          },
          select: { id: true },
          take: 1000,
        });
        for (const t of viaClick) others.add(t.id);
      }
      const viaEvents = await tx.platformEvent.findMany({
        where: {
          brandId: ev.brandId,
          traderId: { not: null },
          NOT: { traderId: trader.id },
          occurredAt: { gte: since },
          OR: [
            ...(ips.size ? [{ clientIpHash: { in: [...ips] } }] : []),
            ...(devices.size ? [{ clientDeviceHash: { in: [...devices] } }] : []),
          ],
        },
        distinct: ['traderId'],
        select: { traderId: true },
        take: 1000,
      });
      for (const e of viaEvents) if (e.traderId) others.add(e.traderId);
      const n = others.size + 1;
      return n >= cfg.params.traders
        ? `${n} traders on one IP or device within ${plural(cfg.params.days, 'day')}`
        : null;
    },

    country_mismatch: async () => {
      const seen: [string, string][] = [];
      if (click?.country) seen.push(['click', click.country]);
      if (trader.country) seen.push(['sign-up', trader.country]);
      const paid = facts.find((f) => f.country)?.country;
      if (paid) seen.push(['payment', paid]);
      return new Set(seen.map(([, c]) => c)).size >= 2 ? seen.map(([w, c]) => `${w} ${c}`).join(', ') : null;
    },

    disposable_email: async (cfg) => {
      const domain = trader.emailDomain ?? facts.find((f) => f.emailDomain)?.emailDomain;
      return domain && isDisposableDomain(domain, cfg.domains) ? `A throwaway address at ${domain}` : null;
    },

    promo_code_leak: async (cfg) => {
      if (trader.attributionMethod !== 'PROMO_CODE' || !trader.country) return null;
      const where: Prisma.ClickWhereInput = {
        affiliateId: affiliate.id,
        isBot: false,
        country: { not: null },
        createdAt: { gt: new Date(at.getTime() - cfg.params.days * DAY), lte: at },
      };
      const total = await tx.click.count({ where });
      if (total < cfg.params.minClicks) return null;
      const there = await tx.click.count({ where: { ...where, country: trader.country } });
      return there === 0
        ? `The promo code was used from ${trader.country}; none of the partner’s ${total} clicks came from there`
        : null;
    },
  };
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ─── Partner rules ───────────────────────────────────────────────────

async function partnerFingerprints(tx: Db, affiliateId: string, secret: string): Promise<string[]> {
  const accounts = await tx.affiliatePayoutAccount.findMany({
    where: { affiliateId },
    select: { id: true, detailsEncrypted: true, detailsFingerprint: true },
  });
  const out: string[] = [];
  for (const a of accounts) {
    let fp = a.detailsFingerprint;
    if (!fp) {
      // Accounts added before fingerprints existed: worked out once, when the keys are here
      try {
        fp = payoutFingerprint(
          decryptJson<Record<string, unknown>>(a.detailsEncrypted, `payout_account:${affiliateId}`),
          secret,
        );
      } catch {
        fp = null;
      }
      if (fp)
        await tx.affiliatePayoutAccount.update({ where: { id: a.id }, data: { detailsFingerprint: fp } });
    }
    if (fp) out.push(fp);
  }
  return out;
}

async function partnerChecks(
  tx: Db,
  affiliateId: string,
  at: Date,
  rules: FraudRuleConfig[],
  secret: string | null,
): Promise<RiskReason[]> {
  // The refund and chargeback rules usually ask for the same window: counted once (step 5.3)
  const counted = new Map<string, Promise<number>>();
  const sales = (from: Date, to: Date) => {
    const key = `${from.getTime()}:${to.getTime()}`;
    let n = counted.get(key);
    if (!n) {
      n = tx.platformEvent.count({
        where: {
          affiliateId,
          status: 'PROCESSED',
          type: { in: [...SALE_TYPES] },
          occurredAt: { gt: from, lte: to },
        },
      });
      counted.set(key, n);
    }
    return n;
  };
  const rate = async (cfg: FraudRuleConfig, type: 'REFUND' | 'CHARGEBACK', word: string) => {
    const from = new Date(at.getTime() - cfg.params.days * DAY);
    const n = await sales(from, at);
    if (n < cfg.params.minSales) return null;
    const bad = await tx.platformEvent.count({
      where: { affiliateId, status: 'PROCESSED', type, occurredAt: { gt: from, lte: at } },
    });
    return pct(bad, n) >= cfg.params.percent
      ? `${plural(bad, word)} on ${plural(n, 'sale')} (${pct(bad, n)}%) in ${cfg.params.days} days`
      : null;
  };
  const checks: Partial<Record<FraudRuleKey, Check>> = {
    refund_rate: (cfg) => rate(cfg, 'REFUND', 'refund'),
    chargeback_rate: (cfg) => rate(cfg, 'CHARGEBACK', 'chargeback'),
    shared_payout_details: async () => {
      if (!secret) return null;
      const own = await partnerFingerprints(tx, affiliateId, secret);
      if (!own.length) return null;
      const other = await tx.affiliatePayoutAccount.findMany({
        where: { detailsFingerprint: { in: own }, affiliateId: { not: affiliateId } },
        select: { affiliate: { select: { referralCode: true } } },
        distinct: ['affiliateId'],
        take: 5,
      });
      return other.length
        ? `Same payout details as ${other.map((o) => o.affiliate.referralCode).join(', ')}`
        : null;
    },
    sales_spike: async (cfg) => {
      const dayAgo = new Date(at.getTime() - DAY);
      const last = await sales(dayAgo, at);
      if (last < cfg.params.minSales) return null;
      const before = await sales(new Date(dayAgo.getTime() - 30 * DAY), dayAgo);
      const avg = before / 30;
      return last >= cfg.params.multiple * avg
        ? `${plural(last, 'sale')} in 24 hours; usually ${Math.round(avg * 10) / 10} a day`
        : null;
    },
  };
  const out: RiskReason[] = [];
  for (const cfg of rules) {
    const check = checks[cfg.key];
    if (!check || !cfg.enabled) continue;
    const detail = await check(cfg);
    if (detail) out.push(reason(cfg, detail));
  }
  return out;
}

// ─── Assessing an event ──────────────────────────────────────────────

export interface Assessment {
  score: number;
  reasons: RiskReason[];
  /** Why it is held for review, or null when it earns as usual */
  heldFor: 'score' | 'high_risk_partner' | 'learned' | null;
  threshold: number;
  /** The learned score (BEY-11), when it is watching or on and has a model */
  learnedScore: number | null;
}

/** Facts from the trader's events (most recent first), as stored by the pipeline. */
async function traderFacts(tx: Db, traderId: string): Promise<EventFraudFacts[]> {
  const rows = await tx.platformEvent.findMany({
    where: { traderId },
    orderBy: { occurredAt: 'desc' },
    select: { payload: true },
    take: 50,
  });
  return rows
    .map((r) => (r.payload as { event?: { fraud?: EventFraudFacts } } | null)?.event?.fraud)
    .filter((f): f is EventFraudFacts => !!f);
}

/**
 * Scores a processed event and holds it for review when it should be (no-op for events the
 * rules do not score). Returns null when nothing was scored.
 */
export async function assessEvent(
  tx: Tx,
  eventId: string,
  opts: { now?: Date; context?: FraudContext; secret?: string | null } = {},
): Promise<Assessment | null> {
  const ev = await tx.platformEvent.findUniqueOrThrow({
    where: { id: eventId },
    select: {
      id: true,
      brandId: true,
      type: true,
      status: true,
      traderId: true,
      affiliateId: true,
      occurredAt: true,
      clientIpHash: true,
      clientDeviceHash: true,
      reviewStatus: true,
    },
  });
  if (
    ev.status !== 'PROCESSED' ||
    !ev.affiliateId ||
    !ev.traderId ||
    ev.reviewStatus ||
    !(ASSESSED_EVENT_TYPES as readonly string[]).includes(ev.type)
  )
    return null;
  const secret = opts.secret === undefined ? fingerprintSecret() : opts.secret;
  const [ctx, trader, affiliate, facts] = await Promise.all([
    opts.context ?? fraudContext(tx, ev.brandId),
    tx.trader.findUniqueOrThrow({
      where: { id: ev.traderId },
      select: {
        id: true,
        country: true,
        emailDomain: true,
        attributionMethod: true,
        signedUpAt: true,
        click: { select: { affiliateId: true, ipHash: true, country: true, createdAt: true } },
      },
    }),
    tx.affiliate.findUniqueOrThrow({
      where: { id: ev.affiliateId },
      select: {
        id: true,
        userId: true,
        riskLevel: true,
        trustLevel: true,
        user: { select: { email: true, name: true } },
      },
    }),
    traderFacts(tx, ev.traderId),
  ]);
  const input: EventInput = {
    ev: { ...ev, traderId: ev.traderId, affiliateId: ev.affiliateId },
    trader,
    affiliate: {
      id: affiliate.id,
      userId: affiliate.userId,
      email: affiliate.user.email,
      name: affiliate.user.name,
    },
    facts,
  };
  const checks = eventChecks(tx, input, secret);
  const reasons: RiskReason[] = [];
  for (const cfg of ctx.rules) {
    const check = checks[cfg.key];
    if (!check || !cfg.enabled) continue;
    const detail = await check(cfg);
    if (detail) reasons.push(reason(cfg, detail));
  }
  reasons.push(...(await partnerChecks(tx, affiliate.id, ev.occurredAt, ctx.rules, secret)));
  const reviewed = (REVIEWED_EVENT_TYPES as readonly string[]).includes(ev.type);
  // The learned score (BEY-11) sits beside the rules: watching it only stores its score; on, it
  // adds points and can send the sale to review, never more
  const learned =
    reviewed && ctx.learned
      ? await scoreLearned(
          tx,
          ev.id,
          reasons.map((r) => r.key),
          ctx.learned,
        )
      : null;
  if (learned?.added) reasons.push(learned.added);
  const score = Math.min(
    100,
    reasons.reduce((s, r) => s + r.points, 0),
  );
  let threshold = ctx.settings.thresholds[affiliate.trustLevel];
  let heldFor: Assessment['heldFor'] = null;
  if (reviewed) {
    if (score >= threshold) heldFor = 'score';
    else if (affiliate.riskLevel === 'HIGH' && ctx.settings.reviewAllHighRisk) heldFor = 'high_risk_partner';
    else if (learned?.review && ctx.learned) {
      heldFor = 'learned';
      threshold = ctx.learned.settings.reviewScore;
    }
  }
  const json = reasons as unknown as Prisma.InputJsonArray;
  await tx.platformEvent.update({
    where: { id: ev.id },
    data: { riskScore: score, riskReasons: json, reviewStatus: heldFor ? 'PENDING' : null },
  });
  if (heldFor) {
    await tx.fraudReview.upsert({
      where: { eventId: ev.id },
      create: {
        brandId: ev.brandId,
        eventId: ev.id,
        affiliateId: affiliate.id,
        score,
        reasons: json,
        heldFor,
        threshold,
      },
      update: {
        score,
        reasons: json,
        heldFor,
        threshold,
        status: 'PENDING',
        note: null,
        partnerNote: null,
        holdUntil: null,
        rules: Prisma.DbNull,
        decidedAt: null,
        decidedById: null,
      },
    });
  }
  return { score, reasons, heldFor, threshold, learnedScore: learned?.score ?? null };
}

// ─── The partner's risk ──────────────────────────────────────────────

export interface PartnerRisk {
  score: number;
  level: RiskLevel;
  reasons: RiskReason[];
  locked: boolean;
}

/** Works out the partner's risk score and level (unless staff locked the level) and stores it. */
export async function refreshPartnerRisk(
  tx: Db,
  affiliateId: string,
  opts: { now?: Date; context?: FraudContext; secret?: string | null } = {},
): Promise<PartnerRisk> {
  const now = opts.now ?? new Date();
  const secret = opts.secret === undefined ? fingerprintSecret() : opts.secret;
  const affiliate = await tx.affiliate.findUniqueOrThrow({
    where: { id: affiliateId },
    select: { brandId: true, riskLevel: true, riskLevelLocked: true },
  });
  const ctx = opts.context ?? (await fraudContext(tx, affiliate.brandId));
  const reasons = await partnerChecks(tx, affiliateId, now, ctx.rules, secret);
  const since = new Date(now.getTime() - 90 * DAY);
  const [scored, rejected] = await Promise.all([
    tx.platformEvent.aggregate({
      where: {
        affiliateId,
        riskScore: { not: null },
        type: { in: [...REVIEWED_EVENT_TYPES] },
        occurredAt: { gte: since },
      },
      _avg: { riskScore: true },
      _count: { _all: true },
    }),
    // A customer who failed a quality rule (DRM-1) says nothing about the partner's fraud
    tx.fraudReview.count({
      where: {
        affiliateId,
        status: 'REJECTED',
        decidedAt: { gte: since },
        heldFor: { notIn: [...QUALITY_HELD_FOR] },
      },
    }),
  ]);
  const avg = Math.round(scored._avg.riskScore ?? 0);
  if (avg >= 2)
    reasons.push({
      key: 'event_scores',
      label: 'Risky sales',
      points: Math.round(avg / 2),
      detail: `Average risk of ${plural(scored._count._all, 'sale')} in 90 days: ${avg}`,
    });
  if (rejected)
    reasons.push({
      key: 'rejected_sales',
      label: 'Rejected sales',
      points: Math.min(30, rejected * 15),
      detail: `${plural(rejected, 'sale')} rejected in review in 90 days`,
    });
  const score = Math.min(
    100,
    reasons.reduce((s, r) => s + r.points, 0),
  );
  const level = affiliate.riskLevelLocked ? affiliate.riskLevel : riskLevelFor(score, ctx.settings);
  await tx.affiliate.update({
    where: { id: affiliateId },
    data: {
      riskScore: score,
      riskLevel: level,
      riskReasons: reasons as unknown as Prisma.InputJsonArray,
      riskUpdatedAt: now,
    },
  });
  return { score, level, reasons, locked: affiliate.riskLevelLocked };
}

/** The worker: partners whose risk was not worked out in the last day, oldest first. */
export async function refreshStalePartnerRisk(
  prisma: PrismaClient,
  opts: { now?: Date; batch?: number } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const stale = await prisma.affiliate.findMany({
    where: { OR: [{ riskUpdatedAt: null }, { riskUpdatedAt: { lt: new Date(now.getTime() - DAY) } }] },
    orderBy: { riskUpdatedAt: { sort: 'asc', nulls: 'first' } },
    select: { id: true, brandId: true },
    take: opts.batch ?? 100,
  });
  const contexts = new Map<string, FraudContext>();
  for (const a of stale) {
    let context = contexts.get(a.brandId);
    if (!context) {
      context = await fraudContext(prisma, a.brandId);
      contexts.set(a.brandId, context);
    }
    await refreshPartnerRisk(prisma, a.id, { now, context });
  }
  return stale.length;
}
