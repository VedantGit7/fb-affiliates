/**
 * Duplicate check for the add forms (a warning, not a block): partners of this brand who already
 * have this email, phone (international form) or company name. A partner outside the caller's
 * data scope is reported without their name. `exclude` leaves one partner out.
 */
import { normalisePhone } from '@fb/shared/partners';
import { type NextRequest, NextResponse } from 'next/server';
import { inScope, visibleAffiliateIds } from '@/lib/access';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Field = 'email' | 'phone' | 'company';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const sp = request.nextUrl.searchParams;
  const email = sp.get('email')?.trim().toLowerCase().slice(0, 254) || null;
  const phone = normalisePhone(sp.get('phone')?.slice(0, 32) ?? '');
  const company = sp.get('company')?.trim().slice(0, 200) || null;
  const exclude = sp.get('exclude')?.slice(0, 40) || null;
  const visible = await visibleAffiliateIds(request);
  const checks: [Field, object | null][] = [
    ['email', email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { user: { email } } : null],
    ['phone', phone ? { phone } : null],
    [
      'company',
      company && company.length >= 2 ? { companyName: { equals: company, mode: 'insensitive' } } : null,
    ],
  ];
  const matches: {
    field: Field;
    partner: { id: string; name: string; referralCode: string } | null;
  }[] = [];
  for (const [field, where] of checks) {
    if (!where) continue;
    const rows = await prisma.affiliate.findMany({
      where: { ...where, ...(exclude && { NOT: { id: exclude } }) },
      select: { id: true, referralCode: true, user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 5,
    });
    for (const r of rows)
      matches.push({
        field,
        partner: inScope(visible, r.id)
          ? { id: r.id, name: r.user.name, referralCode: r.referralCode }
          : null,
      });
  }
  // An email that signs in as staff (or an advertiser) cannot become a partner here
  const other =
    email && !matches.some((m) => m.field === 'email')
      ? await prisma.user.findFirst({
          where: { email, role: { not: 'AFFILIATE' } },
          select: { id: true },
        })
      : null;
  return NextResponse.json({ matches, emailTaken: Boolean(other) });
}
