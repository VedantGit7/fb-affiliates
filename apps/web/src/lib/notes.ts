/**
 * Staff notes and tasks on partners (SPEC ADM-8). Staff only: partners never see them, and the
 * partner APIs never read these tables. Reading needs affiliates.view, writing affiliates.notes,
 * and the partner must be in the staff member's data scope.
 *
 * - A note can be pinned to the top. Only its author edits it; its author or someone with
 *   affiliates.manage deletes it.
 * - A task has a title, details, a due date, an assignee (staff who can see that partner) and an
 *   optional reminder time; the worker emails the assignee once at that time (TASK_REMINDERS).
 *   Changing the reminder time sends it again. Anyone who can write notes completes or reopens it.
 */
import type { Prisma } from '@fb/db';
import { z } from 'zod';
import { inScope, visibleAffiliateIdsFor } from '@/lib/access';
import { managerCandidates } from '@/lib/partners';
import { prisma } from '@/lib/prisma';

export const noteInput = z
  .object({
    body: z.string().trim().min(1, 'Write the note').max(5000, 'At most 5,000 characters'),
    pinned: z.boolean().optional(),
  })
  .strict();

export const noteUpdate = z
  .object({
    body: z.string().trim().min(1, 'Write the note').max(5000, 'At most 5,000 characters').optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.body !== undefined || v.pinned !== undefined, 'Nothing to change');

const when = z.coerce.date().nullable().optional();

export const taskInput = z
  .object({
    title: z.string().trim().min(1, 'Give the task a title').max(200),
    details: z.string().trim().max(2000).nullable().optional(),
    dueAt: when,
    remindAt: when,
    assigneeId: z.string().max(40).nullable().optional(),
  })
  .strict();

export const taskUpdate = z
  .object({
    title: z.string().trim().min(1, 'Give the task a title').max(200).optional(),
    details: z.string().trim().max(2000).nullable().optional(),
    dueAt: when,
    remindAt: when,
    assigneeId: z.string().max(40).nullable().optional(),
    status: z.enum(['OPEN', 'DONE']).optional(),
  })
  .strict();

/** Staff a task can be given to: active staff who can see partners, and this partner in scope. */
export async function assignableStaff(affiliateId: string) {
  const out: { id: string; name: string; email: string }[] = [];
  for (const s of await managerCandidates(prisma))
    if (inScope(await visibleAffiliateIdsFor(s.id), affiliateId)) out.push(s);
  return out;
}

/** Why this person cannot be given a task on this partner, or null if they can. */
export async function assigneeProblem(affiliateId: string, assigneeId: string | null | undefined) {
  if (!assigneeId) return null;
  const ok = (await assignableStaff(affiliateId)).some((s) => s.id === assigneeId);
  return ok ? null : 'Choose a staff member who can see this partner';
}

/** A reminder must be at or before the due time (when both are set). */
export function reminderProblem(dueAt: Date | null | undefined, remindAt: Date | null | undefined) {
  if (dueAt && remindAt && remindAt > dueAt) return 'The reminder must be before the due date';
  return null;
}

export const noteSelect = {
  id: true,
  body: true,
  pinned: true,
  createdAt: true,
  editedAt: true,
  author: { select: { id: true, name: true } },
} satisfies Prisma.PartnerNoteSelect;

export const taskSelect = {
  id: true,
  affiliateId: true,
  title: true,
  details: true,
  status: true,
  dueAt: true,
  remindAt: true,
  remindedAt: true,
  createdAt: true,
  completedAt: true,
  assignee: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  completedBy: { select: { id: true, name: true } },
  affiliate: { select: { referralCode: true, user: { select: { name: true } } } },
} satisfies Prisma.PartnerTaskSelect;

type TaskRow = Prisma.PartnerTaskGetPayload<{ select: typeof taskSelect }>;

export function presentTask(t: TaskRow, now = new Date()) {
  const { affiliate, ...rest } = t;
  return {
    ...rest,
    partner: { id: t.affiliateId, name: affiliate.user.name, code: affiliate.referralCode },
    overdue: t.status === 'OPEN' && !!t.dueAt && t.dueAt < now,
  };
}
