/**
 * Exchange rates for payouts (P2 step 2.7). GET lists the currencies partners are paid in, with the
 * rate an approval would use today (ECB, manual, or the one-dollar stablecoin rate) and how many
 * accounts use each; POST enters a rate for a day (finance), which also overrides that day's ECB
 * rate. Rates are stored as US dollars per unit.
 */
import { MAX_RATE_AGE_DAYS, usdRate, utcDay } from '@fb/engine';
import { currencyName, isCurrency, PEGGED_TO_USD } from '@fb/shared/currencies';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const DAY = 86_400_000;
const MAX_RATE = 1e9;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.view');
  if (denied) return denied;
  const now = new Date();
  const [brand, accounts, waiting, recent] = await Promise.all([
    prisma.brand.findUniqueOrThrow({ where: { id: brandNow() }, select: { baseCurrency: true } }),
    prisma.affiliatePayoutAccount.groupBy({
      by: ['currency'],
      where: { affiliate: { brandId: brandNow() } },
      _count: { _all: true },
    }),
    // Payments in approval whose partner is paid in each currency (default account)
    prisma.affiliatePayoutAccount.groupBy({
      by: ['currency'],
      where: {
        isDefault: true,
        affiliate: {
          brandId: brandNow(),
          payments: { some: { status: { in: ['IN_APPROVAL', 'ON_HOLD'] } } },
        },
      },
      _count: { _all: true },
    }),
    prisma.fxRate.findMany({
      where: { rateDate: { gte: new Date(now.getTime() - 30 * DAY) } },
      orderBy: [{ rateDate: 'desc' }, { currency: 'asc' }],
      take: 200,
      include: { createdBy: { select: { name: true } } },
    }),
  ]);
  const base = brand.baseCurrency;
  const codes = [
    ...new Set([
      ...accounts.map((a) => a.currency),
      ...recent.filter((r) => r.source === 'manual').map((r) => r.currency),
    ]),
  ]
    .filter((c) => c !== 'USD' || base !== 'USD')
    .sort();
  const currencies = await Promise.all(
    codes.map(async (code) => {
      const r = await usdRate(prisma, code, now);
      return {
        code,
        name: currencyName(code),
        accounts: accounts.find((a) => a.currency === code)?._count._all ?? 0,
        waiting: waiting.find((a) => a.currency === code)?._count._all ?? 0,
        pegged: PEGGED_TO_USD.has(code),
        rate: r
          ? {
              usdPerUnit: r.usdPerUnit,
              date: r.date,
              source: r.source,
              ageDays: r.date ? Math.floor((utcDay(now).getTime() - r.date.getTime()) / DAY) : 0,
            }
          : null,
      };
    }),
  );
  return NextResponse.json({
    base,
    maxAgeDays: MAX_RATE_AGE_DAYS,
    currencies,
    manual: recent
      .filter((r) => r.source === 'manual')
      .slice(0, 50)
      .map((r) => ({
        currency: r.currency,
        date: r.rateDate,
        usdPerUnit: Number(r.usdPerUnit),
        by: r.createdBy?.name ?? null,
        at: r.createdAt,
      })),
  });
}

const rateSchema = z
  .object({
    currency: z.string().trim().toUpperCase().refine(isCurrency, 'Choose a currency from the list'),
    /** US dollars for one unit of the currency */
    usdPerUnit: z.number().positive().max(MAX_RATE).optional(),
    /** Units of the currency for one US dollar (how most rates are quoted) */
    unitsPerUsd: z.number().positive().max(MAX_RATE).optional(),
    date: z.iso.date().optional(),
  })
  .strict()
  .refine(
    (v) => (v.usdPerUnit == null) !== (v.unitsPerUsd == null),
    'Give the rate one way: per dollar or in dollars',
  );

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.approve');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = rateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid rate', issues: parsed.error.issues },
      { status: 400 },
    );
  const { currency, date } = parsed.data;
  if (currency === 'USD') return NextResponse.json({ error: 'The US dollar is always 1' }, { status: 400 });
  const today = utcDay(new Date());
  const rateDate = date ? new Date(`${date}T00:00:00Z`) : today;
  if (rateDate > today)
    return NextResponse.json({ error: 'A rate cannot be dated in the future' }, { status: 400 });
  if (today.getTime() - rateDate.getTime() > 30 * DAY)
    return NextResponse.json({ error: 'A rate can be dated at most 30 days back' }, { status: 400 });
  const usdPerUnit = parsed.data.usdPerUnit ?? 1 / (parsed.data.unitsPerUsd as number);
  if (usdPerUnit < 1e-10) return NextResponse.json({ error: 'The rate is too small' }, { status: 400 });
  const value = usdPerUnit.toFixed(10);
  await prisma.fxRate.upsert({
    where: { currency_rateDate: { currency, rateDate } },
    create: { currency, rateDate, usdPerUnit: value, source: 'manual', createdById: staff?.userId ?? null },
    update: {
      usdPerUnit: value,
      source: 'manual',
      createdById: staff?.userId ?? null,
      createdAt: new Date(),
    },
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'fx_rate.set',
    objectType: 'fx_rate',
    objectId: `${currency}:${rateDate.toISOString().slice(0, 10)}`,
    payload: { currency, date: rateDate.toISOString().slice(0, 10), usdPerUnit: Number(value) },
  });
  return NextResponse.json({ currency, date: rateDate, usdPerUnit: Number(value) }, { status: 201 });
}
