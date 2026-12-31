/**
 * Every platform event goes through here, whatever sent it: Match-Trader webhooks, the scheduled
 * sync, the Events API, a manual entry or an import (SPEC EVT-1..6).
 *
 * 1. ingestEvent stores the event once. The key is (brand, source, type, external ID), so a
 *    webhook sent twice, or seen again by the sync, is a no-op (EVT-4).
 * 2. processEvent finds or creates the trader, works out the affiliate, converts the amount to
 *    the base currency and links the product and trading account. It runs in one transaction with
 *    the trader's row locked, so two events of one trader never race.
 * 3. An event that cannot be processed yet stays RECEIVED with the reason in `error`: no exchange
 *    rate for its date yet, or a refund that arrived before its purchase. processPending retries
 *    those and gives up after RETRY_DAYS.
 *
 * 4. In the same transaction, the commission engine (@fb/engine) turns a processed purchase into
 *    commissions and a processed refund or chargeback into reversals. Events attached to the
 *    trader later (retroactive attribution) get theirs then.
 * 5. Still in the transaction, the affiliate's matching postbacks are queued (./postbacks); the
 *    connector worker sends them.
 * 6. Before the engine, the fraud rules (@fb/engine fraud) score each event that can earn. One
 *    at or over the review threshold is held: no commissions, postbacks or emails until staff
 *    approve it (./reviews). The partner's risk score is then worked out again.
 *
 * 7. Beside all that, refer a friend (./friends): who invited a new trader, and what both get.
 *
 * An imported event (EVT-7 backfill) can be stored with options in its payload: no commissions
 * (they were paid in the old system) and no partner emails or postbacks (old news). The options
 * stay with the event, so a retry by processPending honours them too.
 *
 * Attribution (TRK-5..7) uses attribute() from @fb/shared/tracking, at the time the event happened.
 * A trader keeps their affiliate for life; only staff can change it.
 */

import type { EventStatus, Prisma, PrismaClient } from '@fb/db';
import {
  applyEvent,
  assessEvent,
  deviceHash,
  type EventFraudFacts,
  emailAliasHash,
  fingerprintSecret,
  fraudContext,
  holdForQuality,
  nameHash,
  paymentHash,
  qualityRules,
  refreshPartnerRisk,
} from '@fb/engine';
import { notifyStaff, queueEventEmails } from '@fb/mail';
import type { CanonicalEvent } from '@fb/platforms';
import { normaliseCountry } from '@fb/shared/countries';
import { couponNotCounted, couponState } from '@fb/shared/coupons';
import { botUserAgent, emailDomain } from '@fb/shared/fraud';
import { type Cidr, hashIp, inAnyCidr, parseCidrList } from '@fb/shared/ip';
import { type AttributionMethodKey, attribute } from '@fb/shared/tracking';
import { friendStep } from './friends';
import { fxRate } from './fx';
import { queuePostbacks } from './postbacks';
import { emailHash, redact } from './redact';
import { queueWebhookEvents } from './webhooks';

type Tx = Prisma.TransactionClient;

/** How long a stuck event is retried before it is marked FAILED. */
export const RETRY_DAYS = 7;

export interface IngestContext {
  brandId: string;
  /** Platform key of the sender ("match_trader", "events_api") or "manual" / "import". */
  source: string;
  connectorId?: string | null;
  /** Platform key whose IDs the trader and trading-account IDs are. */
  traderPlatform: string;
}

export interface ProcessResult {
  eventId: string;
  status: EventStatus;
  affiliateId: string | null;
  error: string | null;
}

export interface IngestResult extends ProcessResult {
  duplicate: boolean;
}

/**
 * What processing needs, kept in payload.event (personal data replaced: the email is kept only
 * as a hash). The platform's own record is kept, redacted, in payload.raw.
 */
interface StoredEvent {
  trader: { externalId: string; emailHash?: string; country?: string };
  /** What the fraud rules need, as keyed hashes (FRD-2) */
  fraud?: EventFraudFacts;
  attribution?: {
    clickId?: string;
    referralCode?: string;
    /** Refer a friend: the signed parameter, or a trader's code the buyer typed (RAF-1) */
    friendToken?: string;
    friendCode?: string;
  };
  product?: { externalId?: string; name?: string };
  /** Network mode: the offer and goal an advertiser named (NET-2, NET-5) */
  offer?: { id?: string; goal?: string };
  tradingAccount?: {
    externalId: string;
    stage?: 'PHASE_1' | 'PHASE_2' | 'FUNDED';
    status?: 'ACTIVE' | 'PASSED' | 'FAILED' | 'CLOSED';
    productExternalId?: string;
    openedAt?: string;
  };
}

const CURRENCY = /^[A-Z]{3}$/;

let dataCentres: Cidr[] | null = null;

/** The buyer facts the fraud rules use, hashed with the IP secret; raw values are never kept. */
function fraudFacts(ev: CanonicalEvent): EventFraudFacts | undefined {
  const secret = fingerprintSecret();
  const c = ev.client;
  dataCentres ??= parseCidrList(process.env.TRACKER_DATACENTRE_RANGES);
  const paid = normaliseCountry(c?.country);
  const f: EventFraudFacts = {
    emailDomain: (ev.trader.email && emailDomain(ev.trader.email)) || undefined,
    country: paid ?? undefined,
    bot: (c?.userAgent != null && botUserAgent(c.userAgent)) || undefined,
    dataCentre:
      c?.proxy === true || (!!c?.ip && dataCentres.length > 0 && inAnyCidr(c.ip, dataCentres)) || undefined,
  };
  if (secret) {
    f.ip = (c?.ip && hashIp(c.ip, secret)) || undefined;
    f.device = c?.deviceId?.trim() ? deviceHash(c.deviceId, secret) : undefined;
    f.payment = (c?.paymentFingerprint && paymentHash(c.paymentFingerprint, secret)) || undefined;
    f.emailAlias = ev.trader.email ? emailAliasHash(ev.trader.email, secret) : undefined;
    f.name = (ev.trader.name && nameHash(ev.trader.name, secret)) || undefined;
  }
  const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
  return Object.keys(clean).length ? (clean as EventFraudFacts) : undefined;
}

function toStored(ev: CanonicalEvent): StoredEvent {
  // Known ISO codes only ("UK" is read as GB), the same list as every country field
  const country = normaliseCountry(ev.trader.country);
  const ta = ev.tradingAccount;
  return {
    fraud: fraudFacts(ev),
    trader: {
      externalId: ev.trader.externalId,
      emailHash: ev.trader.email ? emailHash(ev.trader.email) : undefined,
      country: country ?? undefined,
    },
    attribution: ev.attribution
      ? {
          clickId: ev.attribution.clickId,
          referralCode: ev.attribution.referralCode,
          friendToken: ev.attribution.friendToken,
          friendCode: ev.attribution.friendCode,
        }
      : undefined,
    product: ev.product,
    offer:
      ev.offer?.id || ev.offer?.goal ? { id: ev.offer.id?.trim(), goal: ev.offer.goal?.trim() } : undefined,
    tradingAccount: ta ? { ...ta, openedAt: ta.openedAt?.toISOString() } : undefined,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

/** Checks the shape the database needs; the adapters and the Events API validate the rest. */
function check(ev: CanonicalEvent): string | null {
  if (!ev.externalId?.trim()) return 'externalId is missing';
  const reverses = (ev.type === 'REFUND' || ev.type === 'CHARGEBACK') && !!ev.orderId;
  if (!ev.trader?.externalId?.trim() && !reverses) return 'trader.externalId is missing';
  if (!(ev.occurredAt instanceof Date) || Number.isNaN(ev.occurredAt.getTime()))
    return 'occurredAt is not a date';
  for (const k of ['amountCents', 'discountCents', 'taxCents', 'feeCents'] as const) {
    const v = ev[k];
    if (v != null && (!Number.isSafeInteger(v) || v < 0))
      return `${k} must be a whole number of cents, 0 or more`;
  }
  if (ev.currency != null && !CURRENCY.test(ev.currency)) return 'currency must be a 3-letter ISO code';
  return null;
}

/** How an imported event is processed (kept in its payload). */
export interface EventOptions {
  /** false: no commissions (and no fraud scoring) for this event */
  commissions?: boolean;
  /** false: no partner emails and no postbacks */
  notify?: boolean;
}

const eventOptions = (payload: unknown): EventOptions =>
  ((payload as { options?: EventOptions } | null)?.options ?? {}) as EventOptions;

/** Stores the event (once) and processes it. Calling it again with the same event is safe. */
export async function ingestEvent(
  prisma: PrismaClient,
  ev: CanonicalEvent,
  ctx: IngestContext,
  opts: { now?: Date; options?: EventOptions } = {},
): Promise<IngestResult> {
  const invalid = check(ev);
  if (invalid) throw new Error(`Invalid event: ${invalid}`);
  const key = { brandId: ctx.brandId, source: ctx.source, type: ev.type, externalId: ev.externalId };
  const stored = toStored(ev);

  let id: string;
  try {
    const row = await prisma.platformEvent.create({
      data: {
        ...key,
        connectorId: ctx.connectorId ?? null,
        orderId: ev.orderId ?? null,
        traderExternalId: ev.trader.externalId || null,
        traderPlatform: ctx.traderPlatform,
        productExternalId: ev.product?.externalId ?? ev.tradingAccount?.productExternalId ?? null,
        amountCents: ev.amountCents ?? null,
        discountCents: ev.discountCents ?? 0,
        taxCents: ev.taxCents ?? 0,
        // A fee is only kept when there is an amount it was taken from (the database checks it)
        feeCents:
          ev.amountCents != null && ev.feeCents != null && ev.feeCents <= ev.amountCents ? ev.feeCents : null,
        currency: ev.currency ?? null,
        coupon: ev.attribution?.promoCode?.trim() || null,
        paymentMethod: ev.paymentMethod?.slice(0, 64) ?? null,
        occurredAt: ev.occurredAt,
        receivedAt: opts.now,
        clientIpHash: stored.fraud?.ip ?? null,
        clientDeviceHash: stored.fraud?.device ?? null,
        payload: JSON.parse(
          JSON.stringify({
            event: stored,
            raw: redact(ev.raw) ?? null,
            ...(opts.options && { options: opts.options }),
          }),
        ) as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    id = row.id;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const existing = await prisma.platformEvent.findUniqueOrThrow({
      where: { brandId_source_type_externalId: key },
      select: { id: true, status: true, affiliateId: true, error: true },
    });
    return { eventId: existing.id, ...existing, duplicate: true };
  }
  return { ...(await processEvent(prisma, id, opts)), duplicate: false };
}

/**
 * Processes a RECEIVED event. Any other status is returned as it is. Two first events of a new
 * trader can both try to create the trader row: the loser retries and finds it.
 */
export async function processEvent(
  prisma: PrismaClient,
  eventId: string,
  opts: { now?: Date } = {},
): Promise<ProcessResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await processOnce(prisma, eventId, opts);
    } catch (e) {
      if (attempt >= 3 || !isUniqueViolation(e)) throw e;
    }
  }
}

async function processOnce(
  prisma: PrismaClient,
  eventId: string,
  opts: { now?: Date },
): Promise<ProcessResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId} FOR NO KEY UPDATE`;
      const ev = await tx.platformEvent.findUniqueOrThrow({ where: { id: eventId } });
      if (ev.status !== 'RECEIVED') {
        return { eventId, status: ev.status, affiliateId: ev.affiliateId, error: ev.error };
      }
      const wait = async (error: string): Promise<ProcessResult> => {
        await tx.platformEvent.update({ where: { id: eventId }, data: { error } });
        return { eventId, status: 'RECEIVED', affiliateId: null, error };
      };
      const finish = async (data: Prisma.PlatformEventUncheckedUpdateInput & { status: EventStatus }) => {
        const row = await tx.platformEvent.update({
          where: { id: eventId },
          data: { ...data, processedAt: now },
          select: { status: true, affiliateId: true, error: true },
        });
        return { eventId, ...row };
      };

      const stored = (ev.payload as { event?: StoredEvent }).event;
      const isReversal = ev.type === 'REFUND' || ev.type === 'CHARGEBACK';
      if (!stored?.trader || (!stored.trader.externalId && !(isReversal && ev.orderId)))
        return finish({ status: 'FAILED', error: 'payload.event is missing' });
      const brand = await tx.brand.findUniqueOrThrow({ where: { id: ev.brandId } });
      let platform = ev.traderPlatform ?? ev.source;
      let traderExternalId = stored.trader.externalId;

      // ── Refunds and chargebacks follow their purchase (same affiliate, same currency) ──
      let purchase: Awaited<ReturnType<typeof findPurchase>> = null;
      if (isReversal) {
        if (!ev.orderId) return finish({ status: 'FAILED', error: 'a refund or chargeback needs orderId' });
        purchase = await findPurchase(tx, ev.brandId, ev.source, ev.orderId, {
          platform,
          externalId: traderExternalId,
        });
        if (!purchase || purchase.status === 'RECEIVED') return wait(`waiting for purchase ${ev.orderId}`);
        // A payment provider's refund does not name the trader: it is the purchase's
        if (!traderExternalId) {
          if (!purchase.trader) return finish({ status: 'FAILED', error: 'the purchase has no trader' });
          platform = purchase.trader.platform;
          traderExternalId = purchase.trader.externalId;
        }
      }
      const amountCents = ev.amountCents ?? purchase?.amountCents ?? null;
      const currency = ev.currency ?? purchase?.currency ?? null;

      // ── Currency (EVT-6): checked first, so a missing rate changes nothing ──
      let rate: number | null = null;
      let netBaseCents: number | null = null;
      if (amountCents != null) {
        if (!currency) return finish({ status: 'FAILED', error: 'an amount needs a currency' });
        rate = await fxRate(tx, currency, brand.baseCurrency, ev.occurredAt);
        if (rate == null) {
          return wait(
            `no ${currency}→${brand.baseCurrency} rate for ${ev.occurredAt.toISOString().slice(0, 10)}`,
          );
        }
        netBaseCents = Math.round((amountCents - ev.taxCents) * rate);
      }
      // The payment fee in the base currency (COM-18), at the same rate
      const feeBaseCents = ev.feeCents != null && rate != null ? Math.round(ev.feeCents * rate) : null;

      // ── The trader, locked for the rest of the transaction ──
      const trader = await tx.trader.upsert({
        where: {
          brandId_platform_externalId: {
            brandId: ev.brandId,
            platform,
            externalId: traderExternalId,
          },
        },
        create: {
          brandId: ev.brandId,
          platform,
          externalId: traderExternalId,
          emailHash: stored.trader.emailHash,
          emailDomain: stored.fraud?.emailDomain,
          country: stored.trader.country,
        },
        update: {},
      });
      await tx.$queryRaw`SELECT id FROM traders WHERE id = ${trader.id} FOR NO KEY UPDATE`;
      const t = await tx.trader.findUniqueOrThrow({ where: { id: trader.id } });
      const traderUpdate: Prisma.TraderUncheckedUpdateInput = {};
      if (!t.emailHash && stored.trader.emailHash) traderUpdate.emailHash = stored.trader.emailHash;
      if (!t.emailDomain && stored.fraud?.emailDomain) traderUpdate.emailDomain = stored.fraud.emailDomain;
      if (!t.country && stored.trader.country) traderUpdate.country = stored.trader.country;
      if (ev.type === 'SIGNUP' && (!t.signedUpAt || ev.occurredAt < t.signedUpAt))
        traderUpdate.signedUpAt = ev.occurredAt;

      // ── Who gets it ──
      let attached: { id: string; occurredAt: Date }[] = [];
      let affiliateId: string | null = t.affiliateId;
      let status: EventStatus = affiliateId ? 'PROCESSED' : 'UNATTRIBUTED';
      let error: string | null = null;
      if (purchase) {
        affiliateId = purchase.affiliateId;
        status = affiliateId ? 'PROCESSED' : 'UNATTRIBUTED';
      } else if (!t.affiliateId) {
        const found = await findAttribution(tx, ev, stored, t.emailHash ?? stored.trader.emailHash, brand);
        if (found.selfReferral) {
          status = 'IGNORED';
          error = found.reason;
        } else if (found.affiliateId && found.method) {
          affiliateId = found.affiliateId;
          status = 'PROCESSED';
          Object.assign(traderUpdate, {
            affiliateId,
            attributionMethod: found.method,
            clickId: found.method === 'COOKIE' ? found.clickId : t.clickId,
            promoCode: found.method === 'PROMO_CODE' ? ev.coupon : t.promoCode,
          });
          await tx.traderAttribution.create({
            data: { traderId: t.id, toAffiliateId: affiliateId, method: found.method, reason: found.reason },
          });
          // Earlier events of this trader that came in without attribution: their signup, and
          // anything that happened after the evidence (e.g. a purchase whose signup, with the
          // click, arrived late). A purchase made before a promo code was used stays unattributed.
          attached = await tx.platformEvent.findMany({
            where: {
              traderId: t.id,
              status: 'UNATTRIBUTED',
              OR: [{ type: 'SIGNUP' }, { occurredAt: { gte: found.evidenceAt } }],
            },
            select: { id: true, occurredAt: true },
          });
          await tx.platformEvent.updateMany({
            where: { id: { in: attached.map((a) => a.id) } },
            data: { affiliateId, status: 'PROCESSED' },
          });
        } else {
          error = found.reason;
        }
      }

      // ── Product and trading account (a product is found by its ID or by an ID mapped to it) ──
      const productExternalId = ev.productExternalId;
      const product = productExternalId ? await findProduct(tx, ev.brandId, productExternalId) : null;
      let tradingAccountId: string | null = null;
      const ta = stored.tradingAccount;
      if (ta?.externalId) {
        const taProduct =
          ta.productExternalId && ta.productExternalId !== productExternalId
            ? await findProduct(tx, ev.brandId, ta.productExternalId)
            : product;
        const closed = ta.status === 'FAILED' || ta.status === 'CLOSED';
        const account = await tx.tradingAccount.upsert({
          where: {
            brandId_platform_externalId: { brandId: ev.brandId, platform, externalId: ta.externalId },
          },
          create: {
            brandId: ev.brandId,
            platform,
            externalId: ta.externalId,
            traderId: t.id,
            productId: taProduct?.id,
            stage: ta.stage,
            status: ta.status,
            openedAt: ta.openedAt ? new Date(ta.openedAt) : ev.occurredAt,
            closedAt: closed ? ev.occurredAt : undefined,
          },
          update: {
            ...(ta.stage && { stage: ta.stage }),
            ...(ta.status && { status: ta.status }),
            ...(taProduct && { productId: taProduct.id }),
            ...(closed && { closedAt: ev.occurredAt }),
          },
          select: { id: true },
        });
        tradingAccountId = account.id;
      }

      // ── First purchase (CPA is usually paid once): order by when it happened, not arrival ──
      let isFirstPurchase: boolean | null = null;
      if (ev.type === 'PURCHASE') {
        const earlier = await tx.platformEvent.count({
          where: {
            traderId: t.id,
            type: 'PURCHASE',
            id: { not: ev.id },
            status: { in: ['PROCESSED', 'UNATTRIBUTED', 'IGNORED'] },
            OR: [
              { occurredAt: { lt: ev.occurredAt } },
              { occurredAt: ev.occurredAt, externalId: { lt: ev.externalId } },
            ],
          },
        });
        isFirstPurchase = earlier === 0;
        if (isFirstPurchase) {
          // A purchase that arrived late but happened first takes over
          await tx.platformEvent.updateMany({
            where: { traderId: t.id, type: 'PURCHASE', isFirstPurchase: true, id: { not: ev.id } },
            data: { isFirstPurchase: false },
          });
        }
        if (!t.firstPurchaseAt || ev.occurredAt < t.firstPurchaseAt)
          traderUpdate.firstPurchaseAt = ev.occurredAt;
      }

      if (Object.keys(traderUpdate).length)
        await tx.trader.update({ where: { id: t.id }, data: traderUpdate });

      // ── Network mode (NET-2): an advertiser's result is for one of its offers ──
      const offer = await findOffer(tx, ev, stored, {
        purchaseOfferId: purchase?.offerId ?? null,
        clickId: (traderUpdate.clickId as string | null | undefined) ?? t.clickId,
      });
      if (offer.error && status === 'PROCESSED') {
        status = 'IGNORED';
        error = offer.error;
      }
      if (offer.offerId && attached.length)
        await tx.platformEvent.updateMany({
          where: { id: { in: attached.map((a) => a.id) }, offerId: null, connectorId: ev.connectorId },
          data: { offerId: offer.offerId },
        });

      const result = await finish({
        offerId: offer.offerId,
        status,
        error,
        traderId: t.id,
        traderExternalId,
        affiliateId,
        productId: product?.id ?? null,
        tradingAccountId,
        amountCents,
        currency,
        fxRate: rate == null ? null : rate.toFixed(10),
        netBaseCents,
        feeBaseCents,
        isFirstPurchase,
      });

      // ── Refer a friend (RAF): who invited this trader, beside the partner programme. It reads
      // what was just decided about the partner and never changes it
      if (eventOptions(ev.payload).commissions !== false)
        await friendStep(tx, {
          eventId,
          purchaseId: purchase?.id,
          evidence: { token: stored.attribution?.friendToken, code: stored.attribution?.friendCode },
          now,
        });

      // ── Commissions (COM): in the order things happened ──
      const toApply = [...attached, { id: eventId, occurredAt: ev.occurredAt }].sort(
        (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
      );
      // An imported event may be stored without commissions or notices (see EventOptions)
      const options = eventOptions(ev.payload);
      if (options.commissions === false) {
        // Only this event: earlier events attached to the trader still earn as usual
        const others = toApply.filter((e) => e.id !== eventId);
        toApply.length = 0;
        toApply.push(...others);
      }
      // A sale the fraud rules flag is held for review and earns nothing yet (FRD-2, FRD-3)
      const fraud =
        affiliateId && status === 'PROCESSED' && toApply.length ? await fraudContext(tx, ev.brandId) : null;
      // Then a sale a customer quality rule matches waits out the rule's window (DRM-1)
      const quality =
        affiliateId && status === 'PROCESSED' && toApply.length ? await qualityRules(tx, ev.brandId) : [];
      const held = new Set<string>();
      const waiting = new Set<string>();
      let assessed = false;
      for (const e of toApply) {
        const a = fraud ? await assessEvent(tx, e.id, { now, context: fraud }) : null;
        if (a) assessed = true;
        if (a?.heldFor) held.add(e.id);
        else if (quality.length && (await holdForQuality(tx, e.id, { rules: quality }))) waiting.add(e.id);
        else await applyEvent(tx, e.id, { now });
      }
      if (fraud && assessed && affiliateId)
        await refreshPartnerRisk(tx, affiliateId, { now, context: fraud });
      // Staff who review fraud hear about a held sale (COMM-3)
      if (held.size && affiliateId)
        await notifyStaff(tx, {
          permission: 'fraud.review',
          affiliateId,
          category: 'fraud',
          kind: 'staff.fraud_hold',
          title:
            held.size === 1
              ? 'A sale is held for fraud review'
              : `${held.size} sales are held for fraud review`,
          body: ev.traderExternalId ? `Trader ${ev.traderExternalId}` : null,
          url: '/admin/fraud',
          dedupeKey: `fraud_hold:${[...held].sort()[0]}`,
          now,
        });
      const live = toApply
        .filter(
          (e) => !held.has(e.id) && !waiting.has(e.id) && (options.notify !== false || e.id !== eventId),
        )
        .map((e) => e.id);
      // ── Postbacks (API-2): queued with the commissions, sent by the worker ──
      await queuePostbacks(tx, live, { now });
      // ── Partner emails (COMM-1): new trader, commission earned or reversed; sent by the worker ──
      await queueEventEmails(tx, live, { now });
      // ── Webhooks to Funded Beyond's own systems (API-4): sent by the worker ──
      await queueWebhookEvents(tx, live, { now });
      return result;
    },
    // A burst (a platform sending its backlog) waits for a free connection instead of failing
    // after Prisma's 2 s (step 5.3)
    { timeout: 20_000, maxWait: 15_000 },
  );
}

/** A product by its platform ID, or by an ID staff mapped to it (Product.aliases). */
async function findProduct(tx: Tx, brandId: string, externalId: string): Promise<{ id: string } | null> {
  return (
    (await tx.product.findUnique({
      where: { brandId_externalId: { brandId, externalId } },
      select: { id: true },
    })) ??
    (await tx.product.findFirst({
      where: { brandId, aliases: { has: externalId } },
      select: { id: true },
    }))
  );
}

/**
 * The purchase (or reset) a refund or chargeback reverses. Order IDs are only unique within a source, so the
 * same source is searched, except for a refund entered by hand (source "manual"), which reverses
 * the same trader's purchase from any source.
 */
function findPurchase(
  tx: Tx,
  brandId: string,
  source: string,
  orderId: string,
  trader: { platform: string; externalId: string },
) {
  return tx.platformEvent.findFirst({
    where: {
      brandId,
      ...(source === 'manual' ? { trader: { brandId, ...trader } } : { source }),
      type: { in: ['PURCHASE', 'RESET'] },
      OR: [{ orderId }, { externalId: orderId }],
    },
    orderBy: { receivedAt: 'asc' },
    select: {
      id: true,
      status: true,
      affiliateId: true,
      amountCents: true,
      currency: true,
      offerId: true,
      trader: { select: { platform: true, externalId: true } },
    },
  });
}

/**
 * The offer an event is for. Only an advertiser's connector reports offer results: the offer it
 * names (one of its own), else the offer of the trader's offer click, else the purchase's for a
 * refund. Any other source has no offer, whatever it sends.
 */
async function findOffer(
  tx: Tx,
  ev: { brandId: string; connectorId: string | null },
  stored: StoredEvent,
  from: { purchaseOfferId: string | null; clickId: string | null | undefined },
): Promise<{ offerId: string | null; error?: string }> {
  const connector = ev.connectorId
    ? await tx.connector.findUnique({ where: { id: ev.connectorId }, select: { advertiserId: true } })
    : null;
  const advertiserId = connector?.advertiserId;
  if (!advertiserId) return { offerId: null };
  if (from.purchaseOfferId) return { offerId: from.purchaseOfferId };
  const named = stored.offer?.id;
  if (named) {
    const o = await tx.offer.findFirst({
      where: { id: named, brandId: ev.brandId, advertiserId },
      select: { id: true },
    });
    return o ? { offerId: o.id } : { offerId: null, error: `offer ${named} is not one of this advertiser’s` };
  }
  if (from.clickId) {
    const click = await tx.click.findUnique({
      where: { id: from.clickId },
      select: { offerId: true, offer: { select: { advertiserId: true } } },
    });
    if (click?.offerId && click.offer?.advertiserId === advertiserId) return { offerId: click.offerId };
  }
  return {
    offerId: null,
    error: 'an advertiser’s result needs its offer: send offer.id, or the trader comes by an offer link',
  };
}

type Found =
  | {
      affiliateId: string;
      method: AttributionMethodKey;
      reason: string;
      clickId: string | null;
      evidenceAt: Date;
      selfReferral?: false;
    }
  | { affiliateId: null; method: null; reason: string; selfReferral?: boolean };

/** Click, referral code and promo code → one affiliate, by the brand's rules. */
async function findAttribution(
  tx: Tx,
  ev: { brandId: string; occurredAt: Date; coupon: string | null },
  stored: StoredEvent,
  traderEmailHash: string | null | undefined,
  brand: { attributionWindowDays: number; promoCodeBeatsClick: boolean },
): Promise<Found> {
  const active = { status: 'ACTIVE' as const };
  const clickId = stored.attribution?.clickId;
  const click = clickId
    ? await tx.click.findFirst({
        where: { id: clickId, brandId: ev.brandId, affiliate: active },
        select: { id: true, affiliateId: true, createdAt: true, isBot: true },
      })
    : null;
  const code = stored.attribution?.referralCode;
  // The code as sent first (its unique index), then in any case (that reads every partner, step 5.3)
  const byCode = code
    ? ((await tx.affiliate.findFirst({
        where: { brandId: ev.brandId, referralCode: code, ...active },
        select: { id: true },
      })) ??
      (await tx.affiliate.findFirst({
        where: { brandId: ev.brandId, referralCode: { equals: code, mode: 'insensitive' }, ...active },
        select: { id: true },
      })))
    : null;
  const found = ev.coupon
    ? await tx.coupon.findFirst({
        where: {
          brandId: ev.brandId,
          code: { equals: ev.coupon, mode: 'insensitive' },
          affiliateId: { not: null },
          affiliate: active,
        },
        select: { affiliateId: true, isActive: true, startsAt: true, expiresAt: true, maxUses: true },
      })
    : null;
  // A code credits its partner only while it is on, inside its dates and not used up (6.70): the
  // uses are the purchases with it before this one. Otherwise the link or referral code decides.
  let couponOff: string | null = null;
  if (found) {
    const usesBefore =
      found.maxUses == null
        ? 0
        : await tx.platformEvent.count({
            where: {
              brandId: ev.brandId,
              coupon: { equals: ev.coupon ?? '', mode: 'insensitive' },
              status: 'PROCESSED',
              type: { in: ['PURCHASE', 'RESET'] },
              occurredAt: { lt: ev.occurredAt },
            },
          });
    const why = couponNotCounted(couponState(found, usesBefore, ev.occurredAt));
    if (why) couponOff = `promo code ${ev.coupon} not counted: ${why}`;
  }
  const coupon = found && !couponOff ? found : null;

  const result = attribute(
    {
      now: ev.occurredAt,
      click: click ? { affiliateId: click.affiliateId, at: click.createdAt, isBot: click.isBot } : null,
      referralCodeAffiliateId: byCode?.id ?? null,
      promoCodeAffiliateId: coupon?.affiliateId ?? null,
    },
    { attributionWindowDays: brand.attributionWindowDays, promoCodeBeatsClick: brand.promoCodeBeatsClick },
  );
  if (!result.affiliateId || result.method === 'EXISTING') {
    const missing = [
      clickId && !click && 'click not found',
      code && !byCode && 'referral code not found',
      couponOff,
    ]
      .filter(Boolean)
      .join(', ');
    return {
      affiliateId: null,
      method: null,
      reason: missing ? `${result.reason}; ${missing}` : result.reason,
    };
  }

  // Self-referral: the trader's email is the affiliate's own (SPEC fraud rules)
  if (traderEmailHash) {
    const aff = await tx.affiliate.findUnique({
      where: { id: result.affiliateId },
      select: { user: { select: { email: true } } },
    });
    if (aff && emailHash(aff.user.email) === traderEmailHash) {
      return {
        affiliateId: null,
        method: null,
        reason: 'self-referral: the trader is the affiliate',
        selfReferral: true,
      };
    }
  }

  const evidenceAt = result.method === 'COOKIE' && click ? click.createdAt : ev.occurredAt;
  return {
    affiliateId: result.affiliateId,
    method: result.method,
    reason: couponOff ? `${result.reason}; ${couponOff}` : result.reason,
    clickId: result.method === 'COOKIE' ? (click?.id ?? null) : null,
    evidenceAt,
  };
}

/**
 * Retries events left RECEIVED (no rate yet, refund before its purchase). Oldest first.
 * After RETRY_DAYS they are marked FAILED with the last reason, for staff to look at.
 */
export async function processPending(
  prisma: PrismaClient,
  opts: { now?: Date; limit?: number } = {},
): Promise<{ processed: number; waiting: number; failed: number }> {
  const now = opts.now ?? new Date();
  const pending = await prisma.platformEvent.findMany({
    where: { status: 'RECEIVED' },
    orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }],
    take: opts.limit ?? 500,
    select: { id: true, receivedAt: true },
  });
  const giveUp = new Date(now.getTime() - RETRY_DAYS * 86_400_000);
  let processed = 0;
  let waiting = 0;
  let failed = 0;
  for (const p of pending) {
    let r: ProcessResult;
    try {
      r = await processEvent(prisma, p.id, { now });
    } catch (e) {
      r = {
        eventId: p.id,
        status: 'RECEIVED',
        affiliateId: null,
        error: e instanceof Error ? e.message : String(e),
      };
      await prisma.platformEvent.update({ where: { id: p.id }, data: { error: r.error?.slice(0, 1000) } });
    }
    if (r.status !== 'RECEIVED') processed++;
    else if (p.receivedAt < giveUp) {
      await prisma.platformEvent.updateMany({
        where: { id: p.id, status: 'RECEIVED' },
        data: {
          status: 'FAILED',
          processedAt: now,
          error: `gave up after ${RETRY_DAYS} days: ${r.error ?? 'unknown'}`,
        },
      });
      failed++;
    } else waiting++;
  }
  return { processed, waiting, failed };
}
