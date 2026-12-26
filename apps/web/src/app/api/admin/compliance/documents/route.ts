/**
 * The documents waiting for review (ONB-4, BEY-19): the compliance queue. Also approved and
 * rejected ones, by partner or type, and counts for the tabs. Needs compliance.review.
 */
import type { Prisma } from '@fb/db';
import { ITEM_TYPES, type ItemType } from '@fb/shared/compliance';
import { type NextRequest, NextResponse } from 'next/server';
import { affiliateFilter, visibleAffiliateIds } from '@/lib/access';
import { documentLabel } from '@/lib/compliance';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const PAGE = 50;
const DAY = 86_400_000;
const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRING'] as const;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'compliance.review');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const status = (STATUSES as readonly string[]).includes(q.get('status') ?? '')
    ? (q.get('status') as (typeof STATUSES)[number])
    : 'PENDING';
  const type = ITEM_TYPES.includes(q.get('type') as ItemType) ? (q.get('type') as ItemType) : null;
  const affiliateId = q.get('affiliateId')?.slice(0, 40) || null;
  const page = Math.max(1, Math.min(1000, Number(q.get('page')) || 1));
  const now = new Date();
  const soon = new Date(now.getTime() + 30 * DAY);

  const byStatus = (s: (typeof STATUSES)[number]): Prisma.ComplianceDocumentWhereInput =>
    s === 'EXPIRING' ? { status: 'APPROVED', expiresAt: { gt: now, lte: soon } } : { status: s };
  const scope: Prisma.ComplianceDocumentWhereInput = {
    ...(type && { type }),
    ...affiliateFilter(await visibleAffiliateIds(request), affiliateId),
  };
  const where = { ...scope, ...byStatus(status) };
  const [total, rows, ...counts] = await Promise.all([
    prisma.complianceDocument.count({ where }),
    prisma.complianceDocument.findMany({
      where,
      orderBy:
        status === 'PENDING'
          ? { createdAt: 'asc' }
          : status === 'EXPIRING'
            ? { expiresAt: 'asc' }
            : { reviewedAt: 'desc' },
      skip: (page - 1) * PAGE,
      take: PAGE,
      select: {
        id: true,
        type: true,
        taxForm: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        note: true,
        status: true,
        expiresAt: true,
        reviewNote: true,
        reviewedAt: true,
        createdAt: true,
        requirement: { select: { label: true, validDays: true } },
        reviewedBy: { select: { name: true } },
        affiliate: {
          select: {
            id: true,
            referralCode: true,
            country: true,
            partnerType: true,
            companyName: true,
            verifiedName: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    }),
    ...STATUSES.map((s) => prisma.complianceDocument.count({ where: { ...scope, ...byStatus(s) } })),
  ]);
  return NextResponse.json({
    total,
    pageSize: PAGE,
    counts: Object.fromEntries(STATUSES.map((s, i) => [s, counts[i]])),
    documents: rows.map((d) => ({
      id: d.id,
      label: d.requirement?.label ?? documentLabel(d.type as ItemType, d.taxForm),
      type: d.type,
      taxForm: d.taxForm,
      fileName: d.fileName,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      note: d.note,
      status: d.status,
      expiresAt: d.expiresAt?.toISOString() ?? null,
      validDays: d.requirement?.validDays ?? null,
      reviewNote: d.reviewNote,
      reviewedAt: d.reviewedAt?.toISOString() ?? null,
      reviewedBy: d.reviewedBy?.name ?? null,
      createdAt: d.createdAt.toISOString(),
      partner: {
        id: d.affiliate.id,
        name: d.affiliate.user.name,
        email: d.affiliate.user.email,
        referralCode: d.affiliate.referralCode,
        country: d.affiliate.country,
        partnerType: d.affiliate.partnerType,
        companyName: d.affiliate.companyName,
        verifiedName: d.affiliate.verifiedName,
      },
    })),
  });
}
