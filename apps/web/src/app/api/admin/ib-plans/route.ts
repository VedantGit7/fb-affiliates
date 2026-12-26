/**
 * IB plans (SPEC IB-1): what partners earn on their traders' closed trades. GET lists them with
 * the version in force; POST creates one with its first version (plans.manage, audited).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { badRequest, checkGroups, createIbPlanSchema, ibPlanInclude, presentIbPlan } from '@/lib/ib-plans';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'plans.view');
  if (denied) return denied;
  const all = request.nextUrl.searchParams.get('status') === 'all';
  const [plans, groups] = await Promise.all([
    prisma.ibPlan.findMany({
      where: { brandId: brandNow(), ...(!all && { status: 'ACTIVE' }) },
      include: ibPlanInclude,
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    }),
    prisma.instrumentGroup.findMany({
      where: { brandId: brandNow() },
      select: { id: true, name: true, symbols: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  const now = new Date();
  return NextResponse.json({ plans: plans.map((p) => presentIbPlan(p, now)), instrumentGroups: groups });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'plans.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = createIbPlanSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(badRequest(parsed.error), { status: 400 });
  const p = parsed.data;
  const groups = await checkGroups(p.version.records);
  if (groups) return NextResponse.json({ error: groups }, { status: 400 });
  const taken = await prisma.ibPlan.findFirst({
    where: { brandId: brandNow(), name: { equals: p.name, mode: 'insensitive' } },
    select: { id: true },
  });
  if (taken) return NextResponse.json({ error: 'An IB plan with that name already exists' }, { status: 409 });
  const plan = await prisma.ibPlan.create({
    data: {
      brandId: brandNow(),
      name: p.name,
      description: p.description ?? null,
      holdDays: p.holdDays ?? null,
      versions: {
        create: {
          version: 1,
          effectiveFrom: p.version.effectiveFrom,
          note: p.version.note ?? null,
          records: p.version.records,
          createdById: staff?.userId ?? null,
        },
      },
    },
    include: ibPlanInclude,
  });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'ib_plan.create',
    objectType: 'ib_plan',
    objectId: plan.id,
    payload: { name: plan.name, version: p.version },
  });
  return NextResponse.json({ plan: presentIbPlan(plan) }, { status: 201 });
}
