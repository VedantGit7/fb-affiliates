/**
 * Many promo codes at once (6.70). POST with preview: true shows what would be made and what is
 * wrong per partner; without it, makes the codes that are fine. Two ways:
 *
 *   pattern: one code per partner from a pattern ({CODE}, {NAME}, {FIRST}, e.g. "{FIRST}20"),
 *            for partners picked by ID, a partner group or a tag, with one discount and dates;
 *   rows:    lines from a CSV file, each with the partner (referral code or email) and its code,
 *            the discount and dates of the line or else the ones given for all.
 *
 * Only active partners in the caller's data scope; at most 1000 lines. Needs promo.manage; audited.
 */
import { cleanCode, codeFromPattern, codeProblem, patternHasToken } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { codeTaken } from '@/lib/coupons';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const MAX = 1000;

const date = z
  .string()
  .nullable()
  .optional()
  .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), 'Use a valid date')
  .transform((v) => (v ? new Date(v) : null));

const discount = {
  discountType: z.enum(['PERCENTAGE', 'FIXED']),
  discountValue: z.coerce.number().positive('The discount must be above 0').max(100_000),
  maxUses: z.coerce.number().int().min(1).max(10_000_000).nullable().optional(),
  startsAt: date,
  expiresAt: date,
  description: z.string().trim().max(500).nullable().optional(),
};

const schema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('pattern'),
      preview: z.boolean().default(true),
      pattern: z.string().trim().min(1, 'Type a pattern').max(60),
      partnerIds: z.array(z.string().max(40)).max(MAX).optional(),
      groupId: z.string().max(40).optional(),
      tag: z.string().max(60).optional(),
      ...discount,
    })
    .strict(),
  z
    .object({
      mode: z.literal('rows'),
      preview: z.boolean().default(true),
      rows: z
        .array(
          z
            .object({
              partner: z.string().trim().min(1).max(200),
              code: z.string().trim().min(1).max(40),
              discountType: z.enum(['PERCENTAGE', 'FIXED']).optional(),
              discountValue: z.coerce.number().positive().max(100_000).optional(),
              maxUses: z.coerce.number().int().min(1).max(10_000_000).nullable().optional(),
              expiresAt: date,
            })
            .strict(),
        )
        .min(1, 'The file has no lines')
        .max(MAX, `At most ${MAX} lines at once`),
      ...discount,
    })
    .strict(),
]);

interface Line {
  affiliateId: string | null;
  partner: string;
  name: string | null;
  code: string;
  discountType: 'PERCENTAGE' | 'FIXED';
  discountValue: number;
  maxUses: number | null;
  expiresAt: Date | null;
  problem: string | null;
}

const partnerSelect = {
  id: true,
  status: true,
  referralCode: true,
  user: { select: { name: true, email: true } },
} as const;

/** What partners can be picked by: the partner groups and the tags in use. */
export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const [groups, tags] = await Promise.all([
    prisma.partnerGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.$queryRaw<{ tag: string }[]>`
      SELECT DISTINCT tag FROM affiliates, unnest(tags) AS tag WHERE brand_id = ${brandNow()} ORDER BY tag`,
  ]);
  return NextResponse.json({ groups, tags: tags.map((t) => t.tag) });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'promo.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  if (!staff) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const d = parsed.data;
  if (d.discountType === 'PERCENTAGE' && d.discountValue > 100)
    return NextResponse.json({ error: 'A percentage discount can be at most 100%' }, { status: 400 });
  if (d.startsAt && d.expiresAt && d.expiresAt <= d.startsAt)
    return NextResponse.json({ error: 'The end date must be after the start' }, { status: 400 });
  const visible = await visibleAffiliateIds(request);
  const lines: Line[] = [];

  if (d.mode === 'pattern') {
    if (!patternHasToken(d.pattern))
      return NextResponse.json(
        { error: 'Use {CODE}, {NAME} or {FIRST} in the pattern, so each partner gets their own code' },
        { status: 400 },
      );
    if (!d.partnerIds?.length && !d.groupId && !d.tag)
      return NextResponse.json({ error: 'Choose partners, a group or a tag' }, { status: 400 });
    const partners = await prisma.affiliate.findMany({
      where: {
        ...(visible && { id: { in: visible } }),
        OR: [
          ...(d.partnerIds?.length ? [{ id: { in: d.partnerIds } }] : []),
          ...(d.groupId ? [{ partnerGroupId: d.groupId }] : []),
          ...(d.tag ? [{ tags: { has: d.tag } }] : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: MAX + 1,
      select: partnerSelect,
    });
    if (partners.length > MAX)
      return NextResponse.json({ error: `At most ${MAX} partners at once` }, { status: 400 });
    for (const p of partners)
      lines.push({
        affiliateId: p.id,
        partner: p.referralCode,
        name: p.user.name || p.user.email,
        code: codeFromPattern(d.pattern, { referralCode: p.referralCode, name: p.user.name }),
        discountType: d.discountType,
        discountValue: d.discountValue,
        maxUses: d.maxUses ?? null,
        expiresAt: d.expiresAt ?? null,
        problem: p.status === 'ACTIVE' ? null : 'The partner is not active',
      });
  } else {
    const keys = [...new Set(d.rows.map((r) => r.partner.toLowerCase()))];
    const found = await prisma.affiliate.findMany({
      where: {
        OR: [
          { referralCode: { in: keys.map((k) => k.toUpperCase()) } },
          { user: { email: { in: keys, mode: 'insensitive' } } },
        ],
      },
      select: partnerSelect,
    });
    const byKey = new Map<string, (typeof found)[number]>();
    for (const p of found) {
      byKey.set(p.referralCode.toLowerCase(), p);
      byKey.set(p.user.email.toLowerCase(), p);
    }
    for (const r of d.rows) {
      const p = byKey.get(r.partner.toLowerCase());
      const seen = p && inScope(visible, p.id) ? p : null;
      const type = r.discountType ?? d.discountType;
      const value = r.discountValue ?? d.discountValue;
      lines.push({
        affiliateId: seen?.id ?? null,
        partner: r.partner,
        name: seen ? seen.user.name || seen.user.email : null,
        code: cleanCode(r.code),
        discountType: type,
        discountValue: value,
        maxUses: r.maxUses !== undefined ? r.maxUses : (d.maxUses ?? null),
        expiresAt: r.expiresAt ?? d.expiresAt ?? null,
        problem: !seen
          ? 'No partner with this referral code or email'
          : seen.status !== 'ACTIVE'
            ? 'The partner is not active'
            : type === 'PERCENTAGE' && value > 100
              ? 'A percentage discount can be at most 100%'
              : null,
      });
    }
  }

  // Each code must be well formed, free, and once in the batch
  const counts = new Map<string, number>();
  for (const l of lines) counts.set(l.code, (counts.get(l.code) ?? 0) + 1);
  for (const l of lines) {
    if (l.problem) continue;
    l.problem =
      codeProblem(l.code, { minLength: 3, maxLength: 40, blockedWords: [] }, { staff: true }) ??
      ((counts.get(l.code) ?? 0) > 1 ? 'The same code twice in this batch' : null) ??
      (l.expiresAt && l.expiresAt <= (d.startsAt ?? new Date()) ? 'The end date has passed' : null) ??
      (await codeTaken(prisma, l.code));
  }
  const good = lines.filter((l) => !l.problem && l.affiliateId);
  const view = lines.map(({ maxUses, expiresAt, ...l }) => ({
    ...l,
    maxUses,
    expiresAt: expiresAt?.toISOString() ?? null,
  }));
  if (d.preview) return NextResponse.json({ lines: view, ready: good.length });

  const made = await prisma.coupon.createMany({
    data: good.map((l) => ({
      code: l.code,
      description: d.description || null,
      discountType: l.discountType,
      discountValue: l.discountValue,
      currency: 'USD',
      maxUses: l.maxUses,
      affiliateId: l.affiliateId,
      startsAt: d.startsAt ?? null,
      expiresAt: l.expiresAt,
      createdBy: staff.userId,
      createdVia: d.mode === 'rows' ? 'IMPORT' : 'BULK',
    })),
    skipDuplicates: true,
  });
  await logAuditAction({
    request,
    actorId: staff.userId,
    action: 'coupon.bulk_create',
    objectType: 'coupon',
    objectId: d.mode,
    payload: {
      made: made.count,
      codes: good.map((l) => l.code).slice(0, 200),
      skipped: lines.length - good.length,
    },
  });
  return NextResponse.json({ lines: view, ready: good.length, made: made.count });
}
