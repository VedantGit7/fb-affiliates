/**
 * The partner's own profile (SPEC PRT-9): personal or company details, contact, and which
 * optional emails they get. The email address is not changed here (it is the sign-in); password
 * and two-factor are on /account/security; payout methods on the Payouts page.
 */
import { refreshCompliance } from '@fb/engine';
import {
  normalisePhone,
  normaliseTelegram,
  notificationPrefs,
  PARTNER_NOTIFICATION_KEYS,
  PARTNER_NOTIFICATIONS,
} from '@fb/shared/partners';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { optionalCountry } from '@/lib/country-input';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: {
      referralCode: true,
      companyName: true,
      country: true,
      phone: true,
      telegram: true,
      website: true,
      address: true,
      taxId: true,
      notificationPrefs: true,
      createdAt: true,
      user: { select: { name: true, email: true, twoFactorEnabled: true } },
      brand: { select: { defaultPhoneCountry: true } },
    },
  });
  return NextResponse.json({
    name: a.user.name,
    email: a.user.email,
    twoFactorEnabled: a.user.twoFactorEnabled,
    referralCode: a.referralCode,
    companyName: a.companyName,
    country: a.country,
    phone: a.phone,
    // The phone field's first country code when they have no number and no country yet
    phoneCountry: a.country ?? a.brand.defaultPhoneCountry,
    telegram: a.telegram,
    website: a.website,
    address: a.address,
    taxId: a.taxId,
    joinedAt: a.createdAt,
    notifications: notificationPrefs(a.notificationPrefs),
    notificationOptions: PARTNER_NOTIFICATION_KEYS.map((k) => ({
      key: k,
      label: PARTNER_NOTIFICATIONS[k].label,
    })),
  });
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .optional();

const input = z
  .object({
    name: z.string().trim().min(2, 'Enter your name').max(100).optional(),
    companyName: text(200),
    // Set once by the partner if it is empty; after that staff change it (it picks the compliance profile)
    country: optionalCountry.optional(),
    phone: text(32),
    telegram: text(64),
    website: text(512),
    address: text(512),
    taxId: text(64),
    notifications: z.record(z.string(), z.boolean()).optional(),
  })
  .strict();

export async function PUT(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.profile.manage' });
  if ('response' in me) return me.response;
  const parsed = input.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { name, notifications, ...rest } = parsed.data;
  if (rest.phone) {
    const p = normalisePhone(rest.phone);
    if (!p)
      return NextResponse.json(
        { error: 'Enter your phone number with its country code, e.g. +971 50 123 4567' },
        { status: 400 },
      );
    rest.phone = p;
  }
  if (rest.telegram) {
    const t = normaliseTelegram(rest.telegram);
    if (!t) return NextResponse.json({ error: 'Enter your Telegram username, e.g. @name' }, { status: 400 });
    rest.telegram = t;
  }
  if (rest.website && !/^https?:\/\/\S+$/i.test(rest.website))
    return NextResponse.json({ error: 'The website must start with https:// or http://' }, { status: 400 });

  const current = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { notificationPrefs: true, country: true },
  });
  // The country decides which documents and tax form are asked for, so a partner cannot move it
  if (rest.country !== undefined) {
    if (rest.country === current.country) delete rest.country;
    else if (current.country)
      return NextResponse.json(
        {
          error: 'Your country is already set. To change it, ask your manager or write to support.',
          code: 'COUNTRY_LOCKED',
        },
        { status: 403 },
      );
  }
  const prefs = notifications
    ? {
        ...notificationPrefs(current.notificationPrefs),
        ...Object.fromEntries(
          Object.entries(notifications).filter(([k]) => (PARTNER_NOTIFICATION_KEYS as string[]).includes(k)),
        ),
      }
    : undefined;
  if (name) await prisma.user.update({ where: { id: me.affiliate.userId }, data: { name } });
  await prisma.affiliate.update({
    where: { id: me.affiliate.id },
    data: { ...rest, ...(prefs && { notificationPrefs: prefs }) },
  });
  if (rest.country) await refreshCompliance(prisma, me.affiliate.id);
  await logAuditAction({
    request,
    actorId: me.affiliate.userId,
    action: 'PARTNER_PROFILE_UPDATED',
    objectType: 'AFFILIATE',
    objectId: me.affiliate.id,
    payload: {
      fields: Object.keys(rest).concat(name ? ['name'] : [], notifications ? ['notifications'] : []),
      ...(rest.country && { country: rest.country }),
    },
  });
  return NextResponse.json({ ok: true });
}
