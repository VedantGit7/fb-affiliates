/**
 * The partner's first steps (6.68). Only the partner themself (not a team member) has the list;
 * they may mark a step done or not, and hide or show the list.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { FIRST_STEP_KEYS, type FirstStepKey, firstStepsView, readFirstSteps } from '@/lib/first-steps';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  if (me.memberId) return NextResponse.json({ steps: null });
  return NextResponse.json(await firstStepsView(me.affiliate.id, me.affiliate.userId));
}

export async function PUT(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.dashboard.view' });
  if ('response' in me) return me.response;
  if (me.memberId)
    return NextResponse.json({ error: 'Only the partner can change their first steps' }, { status: 403 });
  const parsed = z
    .object({
      hidden: z.boolean().optional(),
      step: z.enum(FIRST_STEP_KEYS as unknown as [FirstStepKey, ...FirstStepKey[]]).optional(),
      done: z.boolean().optional(),
    })
    .strict()
    .refine((b) => b.hidden !== undefined || (b.step !== undefined && b.done !== undefined))
    .safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json(
      {
        error: `Send { hidden: true | false } or { step: ${FIRST_STEP_KEYS.join(' | ')}, done: true | false }`,
      },
      { status: 400 },
    );
  const a = await prisma.affiliate.findUniqueOrThrow({
    where: { id: me.affiliate.id },
    select: { firstSteps: true },
  });
  const state = readFirstSteps(a.firstSteps);
  const { hidden, step, done } = parsed.data;
  if (hidden !== undefined) state.hidden = hidden;
  if (step) state.done = done ? [...new Set([...state.done, step])] : state.done.filter((k) => k !== step);
  await prisma.affiliate.update({ where: { id: me.affiliate.id }, data: { firstSteps: { ...state } } });
  return NextResponse.json(await firstStepsView(me.affiliate.id, me.affiliate.userId));
}
