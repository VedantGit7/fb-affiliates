/**
 * One lead for staff: every try to send it and the advertiser's answers, its statuses, and (with
 * the permission to see details, each look audited) the visitor's details. Staff send a failed or
 * unclear lead again, say an unclear one did arrive, or set its status.
 */
import { markLeadArrived, sendLeadAgain } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { leadDetails, leadRowView, leadSettings } from '@/lib/leads';
import { audit, bad, firstIssue } from '@/lib/network-admin';
import { can, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

async function load(id: string) {
  return prisma.lead.findUnique({
    where: { id },
    include: {
      offer: { select: { name: true } },
      affiliate: { select: { referralCode: true } },
      tries: { orderBy: { number: 'asc' } },
      statusChanges: { orderBy: { createdAt: 'asc' } },
      // Steps of one send share its time; ids are made in order within the process
      routings: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
  });
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const lead = await load(id);
  if (!lead) return bad('Lead not found', 404);
  const settings = await leadSettings(prisma, brandNow());
  // Names of the offers a distribution chose or looked at, for its decisions
  const offerIds = new Set<string>();
  if (lead.targetOfferId) offerIds.add(lead.targetOfferId);
  for (const r of lead.routings) {
    if (r.targetOfferId) offerIds.add(r.targetOfferId);
    for (const v of (r.plan as { verdicts?: { targetOfferId: string }[] }).verdicts ?? [])
      offerIds.add(v.targetOfferId);
  }
  for (const t of lead.tries) if (t.targetOfferId) offerIds.add(t.targetOfferId);
  const named = offerIds.size
    ? await prisma.offer.findMany({
        where: { id: { in: [...offerIds] } },
        select: { id: true, name: true, advertiser: { select: { name: true } } },
      })
    : [];
  const offerNames = Object.fromEntries(
    named.map((o) => [o.id, { offer: o.name, advertiser: o.advertiser.name }]),
  );
  const wantDetails = request.nextUrl.searchParams.get('details') === '1';
  let details: ReturnType<typeof leadDetails> | undefined;
  if (wantDetails) {
    if (!can(request, 'leads.details')) return bad('You may not see the details of leads', 403);
    details = leadDetails(lead);
    await audit(request, 'lead.details.view', 'lead', lead.id, null, { erased: !details });
  }
  return NextResponse.json({
    lead: leadRowView(
      {
        ...lead,
        targetOffer: lead.targetOfferId ? { name: offerNames[lead.targetOfferId]?.offer ?? '' } : null,
      },
      settings.statuses,
    ),
    consentAt: lead.consentAt,
    consentVersion: lead.consentVersion,
    language: lead.language,
    subIds: lead.subIds,
    tries: lead.tries.map((t) => ({
      number: t.number,
      outcome: t.outcome,
      code: t.code,
      ms: t.ms,
      error: t.error,
      answer: t.answer,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      targetOfferId: t.targetOfferId,
    })),
    routings: lead.routings.map((r) => ({
      outcome: r.outcome,
      routeId: r.routeId,
      targetOfferId: r.targetOfferId,
      reason: r.reason,
      plan: r.plan,
      createdAt: r.createdAt,
    })),
    offerNames,
    statusChanges: lead.statusChanges,
    statuses: settings.statuses,
    canSeeDetails: can(request, 'leads.details'),
    ...(wantDetails && { details }),
  });
}

const actionInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('send_again') }).strict(),
  z.object({ action: z.literal('arrived'), externalId: z.string().trim().max(120).nullable() }).strict(),
  z
    .object({
      action: z.literal('status'),
      status: z.string().min(1).max(40),
      note: z.string().trim().max(500).nullable(),
    })
    .strict(),
]);

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const lead = await load(id);
  if (!lead) return bad('Lead not found', 404);
  const parsed = actionInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return bad(firstIssue(parsed.error));
  const a = parsed.data;
  const before = { state: lead.state, status: lead.status, externalId: lead.externalId };
  if (a.action === 'send_again') {
    if (!(await sendLeadAgain(prisma, id)))
      return bad(
        lead.erasedAt
          ? 'The lead’s details were erased: it cannot be sent'
          : 'Only a lead that was not sent can be sent again',
        409,
      );
  } else if (a.action === 'arrived') {
    if (!(await markLeadArrived(prisma, id, a.externalId || null)))
      return bad('Only a lead being checked can be marked as arrived', 409);
  } else {
    const settings = await leadSettings(prisma, lead.brandId);
    if (!settings.statuses.some((s) => s.key === a.status)) return bad('Choose one of the statuses');
    if (lead.state === 'REFUSED') return bad('A refused lead has no status', 409);
    await prisma.$transaction([
      prisma.leadStatusChange.create({
        data: {
          brandId: lead.brandId,
          leadId: id,
          status: a.status,
          note: a.note,
          source: 'staff',
          createdById: staffContext(request)?.userId ?? null,
        },
      }),
      prisma.lead.update({ where: { id }, data: { status: a.status, statusAt: new Date() } }),
    ]);
  }
  const after = await prisma.lead.findUniqueOrThrow({
    where: { id },
    select: { state: true, status: true, externalId: true },
  });
  await audit(request, `lead.${a.action}`, 'lead', id, before, after);
  return NextResponse.json({ ok: true, ...after });
}
