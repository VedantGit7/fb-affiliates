/**
 * The partner's side of leads (LEAD-1): the offers they may send leads to, with the fields, rules
 * and consent wording in their language; their own leads, with emails and phones masked.
 */
import type { Prisma } from '@fb/db';
import { offeredLanguage } from '@fb/mail';
import { readDuplicateRule } from '@fb/shared/leads';
import { readStatuses, textIn } from '@fb/shared/offers';
import { leadSettings, partnerLeadView } from '@/lib/leads';
import { prisma } from '@/lib/prisma';

export async function partnerLanguage(affiliate: { userId: string; brandId: string }) {
  const user = await prisma.user.findUnique({ where: { id: affiliate.userId }, select: { locale: true } });
  return offeredLanguage(prisma, user?.locale, affiliate.brandId);
}

/** Offers taking leads that this partner may promote */
export async function partnerLeadProducts(affiliate: { id: string; brandId: string }, language: string) {
  const [offers, settings, network] = await Promise.all([
    prisma.offer.findMany({
      where: {
        brandId: affiliate.brandId,
        status: 'ACTIVE',
        leadProduct: { enabled: true },
        OR: [{ visibility: 'PUBLIC', joining: 'OPEN' }, { access: { some: { affiliateId: affiliate.id } } }],
      },
      include: { leadProduct: true, advertiser: { select: { status: true } } },
      orderBy: { name: 'asc' },
    }),
    leadSettings(prisma, affiliate.brandId),
    prisma.networkSettings.findUnique({
      where: { brandId: affiliate.brandId },
      select: { advertiserStatuses: true },
    }),
  ]);
  const active = new Set(
    readStatuses(network?.advertiserStatuses)
      .filter((s) => s.active)
      .map((s) => s.key),
  );
  const consent = settings.consent[0] ?? null;
  return {
    consent: consent ? { version: consent.version, text: textIn(consent.texts, language) } : null,
    consentMaxAgeHours: settings.consentMaxAgeHours,
    products: offers
      .filter((o) => active.has(o.advertiser.status))
      .map((o) => {
        const p = o.leadProduct as NonNullable<typeof o.leadProduct>;
        const dup = readDuplicateRule(p.duplicate);
        return {
          id: o.id,
          name: textIn((o.portalTexts as { title?: unknown } | null)?.title, language) || o.name,
          countries: p.countries.length ? p.countries : o.countries,
          fields: settings.fields.map((f) => ({
            key: f.key,
            label: textIn(f.label, language),
            type: f.type,
            required: f.required || p.alsoRequired.includes(f.key),
            ...(f.options && { options: f.options }),
          })),
          duplicate: { match: dup.match, days: dup.days },
          partner_daily_cap: p.partnerDailyCap,
          partner_monthly_cap: p.partnerMonthlyCap,
        };
      }),
  };
}

export async function partnerLeads(
  affiliate: { id: string; brandId: string },
  language: string,
  q: { offer?: string | null; state?: string | null; page?: number },
) {
  const where: Prisma.LeadWhereInput = {
    affiliateId: affiliate.id,
    ...(q.offer && { offerId: q.offer }),
    ...(q.state && { state: q.state as never }),
  };
  const PAGE = 100;
  const [rows, total, settings] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page ?? 0) * PAGE,
      take: PAGE,
      include: { offer: { select: { name: true, portalTexts: true } } },
    }),
    prisma.lead.count({ where }),
    leadSettings(prisma, affiliate.brandId),
  ]);
  return {
    total,
    page: q.page ?? 0,
    leads: rows.map((l) => partnerLeadView(l, settings.statuses, language)),
  };
}
