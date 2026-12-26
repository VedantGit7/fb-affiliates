/**
 * The offers marketplace (NET-3): what partners see of the brand's offers, asking to promote
 * one, and staff deciding. An offer is listed when it is active and public, or private and the
 * partner was let in. How partners join is the offer's own choice (staff edit it):
 *
 *   OPEN    every partner may promote it at once, no request
 *   AUTO    partners answer its questions and are let in at once
 *   REVIEW  partners answer its questions and staff let them in or turn them down
 *
 * Partners only ever see their own payout, never what the advertiser pays or the margin.
 */
import { networkCapUse } from '@fb/engine';
import { msg } from '@fb/i18n';
import { createNotification, offeredLanguage, translateFor } from '@fb/mail';
import {
  checkAnswers,
  needsAccess,
  type OfferQuestion,
  readPortalTexts,
  readQuestions,
  readShows,
  readStatuses,
  textIn,
} from '@fb/shared/offers';
import { reportTimeZone } from '@fb/stats';
import { linkSettings } from '@/lib/links';
import { prisma } from '@/lib/prisma';

type PartnerState = 'JOINED' | 'PENDING' | 'REJECTED' | 'CAN_APPLY' | 'CAN_PROMOTE';

/** The offers a partner sees, in their language, with what they may do with each. */
export async function partnerOffers(
  affiliate: { id: string; brandId: string; referralCode: string },
  lang: string,
) {
  const [network, offers, access, applications, links] = await Promise.all([
    prisma.networkSettings.findUnique({
      where: { brandId: affiliate.brandId },
      select: { advertiserStatuses: true },
    }),
    prisma.offer.findMany({
      where: {
        status: 'ACTIVE',
        OR: [
          { visibility: 'PUBLIC' },
          { visibility: 'PRIVATE', access: { some: { affiliateId: affiliate.id } } },
        ],
      },
      orderBy: { name: 'asc' },
      include: {
        advertiser: { select: { status: true } },
        category: { select: { name: true } },
        landingPages: { select: { language: true, url: true } },
        goals: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } },
      },
    }),
    prisma.offerAccess.findMany({ where: { affiliateId: affiliate.id }, select: { offerId: true } }),
    prisma.offerApplication.findMany({
      where: { affiliateId: affiliate.id },
      select: { offerId: true, status: true, reason: true },
    }),
    linkSettings(prisma),
  ]);
  const active = new Set(
    readStatuses(network?.advertiserStatuses)
      .filter((s) => s.active)
      .map((s) => s.key),
  );
  const letIn = new Set(access.map((a) => a.offerId));
  const asked = new Map(applications.map((a) => [a.offerId, a]));
  const zone = await reportTimeZone(prisma, affiliate.brandId);
  const now = new Date();
  const listed = offers.filter((o) => active.has(o.advertiser.status));
  return Promise.all(
    listed.map(async (o) => {
      const shows = readShows(o.shows);
      const texts = readPortalTexts(o.portalTexts);
      const app = asked.get(o.id);
      const state: PartnerState = !needsAccess(o)
        ? 'CAN_PROMOTE'
        : letIn.has(o.id)
          ? 'JOINED'
          : app?.status === 'PENDING'
            ? 'PENDING'
            : app?.status === 'REJECTED'
              ? 'REJECTED'
              : 'CAN_APPLY';
      const mayPromote = state === 'CAN_PROMOTE' || state === 'JOINED';
      const landing =
        o.landingPages.find((l) => l.language === lang) ??
        o.landingPages.find((l) => l.language === 'default') ??
        o.landingPages[0];
      const use =
        shows.caps && (o.dailyCap != null || o.monthlyCap != null)
          ? await networkCapUse(prisma, { offerId: o.id }, now, zone)
          : null;
      return {
        id: o.id,
        name: textIn(texts.title, lang) || o.name,
        description: textIn(texts.description, lang) || o.description || '',
        // The terms are for partners who may promote it or are asking
        terms: textIn(texts.terms, lang),
        category: shows.category ? (o.category?.name ?? null) : null,
        countries: shows.countries ? o.countries : null,
        caps: use
          ? { daily: o.dailyCap, monthly: o.monthlyCap, usedToday: use.today, usedThisMonth: use.month }
          : null,
        landing: shows.landing && landing ? landing.url : null,
        goals: shows.payouts
          ? o.goals.map((g) => ({
              name: g.name,
              type: g.partnerType,
              value: Number(g.partnerValue),
              firstOnly: g.firstOnly,
            }))
          : null,
        joining: o.joining,
        state,
        reason: state === 'REJECTED' ? (app?.reason ?? null) : null,
        questions:
          state === 'CAN_APPLY' || state === 'REJECTED'
            ? readQuestions(o.questions).map((q) => ({
                key: q.key,
                label: textIn(q.label, lang),
                type: q.type,
                options: q.options?.map((x) => textIn(x, lang)),
                required: q.required,
              }))
            : [],
        link: mayPromote ? `${links.trackerUrl}/o/${o.id}/${affiliate.referralCode}` : null,
      };
    }),
  );
}

export type ApplyResult =
  | { ok: true; status: 'APPROVED' | 'PENDING'; joined: boolean }
  | { ok: false; status: number; error: string; key?: string };

/** A partner asks to promote an offer, answering its questions. */
export async function applyToOffer(
  affiliate: { id: string; brandId: string },
  offerId: string,
  answers: unknown,
): Promise<ApplyResult> {
  const offer = await prisma.offer.findFirst({
    where: {
      id: offerId,
      status: 'ACTIVE',
      OR: [
        { visibility: 'PUBLIC' },
        { visibility: 'PRIVATE', access: { some: { affiliateId: affiliate.id } } },
      ],
    },
    select: { id: true, visibility: true, joining: true, questions: true },
  });
  if (!offer) return { ok: false, status: 404, error: msg('Offer not found') };
  if (!needsAccess(offer))
    return {
      ok: false,
      status: 400,
      error: msg('Every partner may promote this offer: no request is needed'),
    };
  if (
    await prisma.offerAccess.findUnique({
      where: { offerId_affiliateId: { offerId, affiliateId: affiliate.id } },
    })
  )
    return { ok: false, status: 409, error: msg('You may already promote this offer') };
  const pending = await prisma.offerApplication.findUnique({
    where: { offerId_affiliateId: { offerId, affiliateId: affiliate.id } },
    select: { status: true },
  });
  if (pending?.status === 'PENDING')
    return { ok: false, status: 409, error: msg('Your request is waiting for an answer') };
  const questions: OfferQuestion[] = readQuestions(offer.questions);
  const checked = checkAnswers(questions, answers);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error, key: checked.key };
  const auto = offer.joining === 'AUTO';
  const now = new Date();
  const data = {
    status: auto ? ('APPROVED' as const) : ('PENDING' as const),
    answers: checked.answers,
    asked: questions.map((q) => ({
      key: q.key,
      label: textIn(q.label, 'en'),
      type: q.type,
      options: q.options ?? [],
    })),
    reason: null,
    decidedAt: auto ? now : null,
    decidedById: null,
  };
  await prisma.$transaction(async (tx) => {
    await tx.offerApplication.upsert({
      where: { offerId_affiliateId: { offerId, affiliateId: affiliate.id } },
      create: { brandId: affiliate.brandId, offerId, affiliateId: affiliate.id, ...data },
      update: data,
    });
    if (auto)
      await tx.offerAccess.upsert({
        where: { offerId_affiliateId: { offerId, affiliateId: affiliate.id } },
        create: { offerId, affiliateId: affiliate.id },
        update: {},
      });
  });
  return { ok: true, status: data.status, joined: auto };
}

/** Staff let a partner in or turn the request down; the partner is told in their language. */
export async function decideApplication(
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  reason: string | null,
  staffId: string,
) {
  const app = await prisma.offerApplication.findUnique({
    where: { id },
    include: {
      offer: { select: { id: true, name: true, portalTexts: true } },
      affiliate: { select: { id: true, userId: true, brandId: true } },
    },
  });
  if (!app) return null;
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    if (decision === 'APPROVED')
      await tx.offerAccess.upsert({
        where: { offerId_affiliateId: { offerId: app.offerId, affiliateId: app.affiliateId } },
        create: { offerId: app.offerId, affiliateId: app.affiliateId, grantedById: staffId },
        update: {},
      });
    else await tx.offerAccess.deleteMany({ where: { offerId: app.offerId, affiliateId: app.affiliateId } });
    return tx.offerApplication.update({
      where: { id },
      data: {
        status: decision,
        reason: decision === 'REJECTED' ? reason : null,
        decidedAt: now,
        decidedById: staffId,
      },
    });
  });
  const tr = await translateFor(prisma, app.affiliate.userId);
  const user = await prisma.user.findUnique({
    where: { id: app.affiliate.userId },
    select: { locale: true },
  });
  const lang = await offeredLanguage(prisma, user?.locale, app.affiliate.brandId);
  const offer = textIn(readPortalTexts(app.offer.portalTexts).title, lang) || app.offer.name;
  await createNotification(prisma, {
    userId: app.affiliate.userId,
    brandId: app.affiliate.brandId,
    category: 'account',
    kind: decision === 'APPROVED' ? 'offer_approved' : 'offer_rejected',
    title:
      decision === 'APPROVED'
        ? tr('You may now promote {offer}', { offer })
        : tr('Your request to promote {offer} was turned down', { offer }),
    body: decision === 'APPROVED' ? tr('Your link is on the Offers page.') : (reason ?? undefined),
    url: '/affiliate/offers',
    now,
  }).catch(() => null);
  return { before: app.status, after: updated };
}
