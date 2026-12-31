/**
 * Deleting a partner (6.71, lib/partner-delete): GET shows what would happen (removed for good,
 * closed and erased, or refused and why), POST does it. POST takes the partner code typed as
 * confirmation, a reason, and where their sub-affiliates go ("top" or another partner's ID).
 * Needs affiliates.delete; audited with the partner code, the way and the reason.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { deletePreview, removePartnerFor } from '@/lib/partner-delete';
import { requirePermission } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.delete');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const p = await deletePreview(id);
  if (!p) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  return NextResponse.json(p);
}

const Body = z.object({
  confirm: z.string().trim().max(64),
  reason: z.string().trim().min(3, 'Write why (at least 3 characters)').max(300),
  subsTo: z.string().trim().max(40).default('top'),
});

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.delete');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  return removePartnerFor(request, id, parsed.data);
}
