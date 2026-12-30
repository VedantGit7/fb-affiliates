/**
 * Payment settings (SPEC FIN-2, FIN-4, FIN-4b): when cycles close, how long a new payout account
 * is held, and each payout method's switch, countries, minimum, fee rule and processing time.
 */
import type { Prisma } from '@fb/db';
import { readFeeRule } from '@fb/engine';
import { payoutProvider } from '@fb/payouts';
import { readApprovalSettings } from '@fb/shared/approval-stages';
import { METHOD_COIN } from '@fb/shared/currencies';
import { isPayoutMethodKey, PAYOUT_METHODS } from '@fb/shared/payout-methods';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { paymentSettingsSchema } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function load() {
  const [brand, methods] = await Promise.all([
    prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: {
        baseCurrency: true,
        paymentCycleDay: true,
        paymentCycleWeekday: true,
        payoutAccountHoldHours: true,
        approvalSettings: true,
        paymentRequests: true,
        splitPayments: true,
      },
    }),
    prisma.payoutMethodSetting.findMany({
      where: { brandId: brandNow() },
      orderBy: [{ sortOrder: 'asc' }, { methodKey: 'asc' }],
      include: { _count: { select: { accounts: true } } },
    }),
  ]);
  return {
    ...brand,
    approvalSettings: readApprovalSettings(brand.approvalSettings),
    methods: methods.map((m) => ({
      methodKey: m.methodKey,
      label: isPayoutMethodKey(m.methodKey) ? PAYOUT_METHODS[m.methodKey].label : m.methodKey,
      enabled: m.enabled,
      countries: m.countries,
      currencies: m.currencies,
      // Crypto methods pay in their coin; the list is fixed
      coin: METHOD_COIN[m.methodKey] ?? null,
      minAmountCents: m.minAmountCents,
      feeRule: readFeeRule(m.feeRule),
      processingDays: m.processingDays,
      accounts: m._count.accounts,
      providerId: m.providerId,
    })),
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  return NextResponse.json(await load());
}

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = paymentSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid settings', issues: parsed.error.issues }, { status: 400 });
  const { methods, ...brand } = parsed.data;
  for (const m of methods ?? []) {
    if (!isPayoutMethodKey(m.methodKey))
      return NextResponse.json({ error: `Unknown payout method ${m.methodKey}` }, { status: 400 });
    if (m.providerId) {
      const account = await prisma.payoutProviderAccount.findFirst({
        where: { id: m.providerId, brandId: brandNow() },
        select: { provider: true, name: true },
      });
      const def = account && payoutProvider(account.provider);
      if (!account || !def)
        return NextResponse.json({ error: 'That payout provider does not exist' }, { status: 400 });
      if (!(m.methodKey in def.methods))
        return NextResponse.json(
          { error: `${account.name} cannot pay ${PAYOUT_METHODS[m.methodKey].label}` },
          { status: 400 },
        );
    }
  }

  if (brand.approvalSettings) {
    const now = await prisma.brand.findUniqueOrThrow({
      where: { id: brandNow() },
      select: { approvalSettings: true },
    });
    const kept = readApprovalSettings(now.approvalSettings);
    brand.approvalSettings = {
      ...brand.approvalSettings,
      autoSend: brand.approvalSettings.autoSend ?? kept.autoSend,
      confirmApprove: brand.approvalSettings.confirmApprove ?? kept.confirmApprove,
    };
  }

  await prisma.$transaction(async (tx) => {
    if (Object.keys(brand).length) await tx.brand.update({ where: { id: brandNow() }, data: brand });
    for (const m of methods ?? []) {
      const data: Prisma.PayoutMethodSettingUncheckedUpdateInput = {
        ...(m.enabled !== undefined && { enabled: m.enabled }),
        ...(m.minAmountCents !== undefined && { minAmountCents: m.minAmountCents }),
        ...(m.feeRule && { feeRule: m.feeRule }),
        ...(m.processingDays !== undefined && { processingDays: m.processingDays }),
        ...(m.countries && { countries: m.countries }),
        ...(m.providerId !== undefined && { providerId: m.providerId }),
        ...(m.currencies && !(m.methodKey in METHOD_COIN) ? { currencies: m.currencies } : {}),
      };
      await tx.payoutMethodSetting.upsert({
        where: { brandId_methodKey: { brandId: brandNow(), methodKey: m.methodKey } },
        update: data,
        create: {
          ...(data as Prisma.PayoutMethodSettingUncheckedCreateInput),
          brandId: brandNow(),
          methodKey: m.methodKey,
        },
      });
    }
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'payment_settings.update',
    objectType: 'brand',
    objectId: brandNow(),
    payload: parsed.data,
  });
  return NextResponse.json(await load());
}
