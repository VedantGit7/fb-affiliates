/**
 * A staff member's own saved views of a list (SPEC ADM-1 "saved views"): filters, sort and
 * columns under a name. Each person sees only their own.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { currentBrandId } from '@/lib/current-brand';
import { SAVED_VIEW_SCOPES, savedViewInput } from '@/lib/partners';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const MAX_VIEWS = 30;

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const scope = request.nextUrl.searchParams.get('scope') ?? '';
  if (!(SAVED_VIEW_SCOPES as readonly string[]).includes(scope))
    return NextResponse.json({ error: 'Unknown list' }, { status: 400 });
  const views = await prisma.savedView.findMany({
    where: { userId: request.headers.get('x-user-id')!, scope },
    select: { id: true, name: true, config: true, updatedAt: true },
    orderBy: { name: 'asc' },
  });
  return NextResponse.json({ views });
}

/** Saves a view; saving under an existing name replaces it. */
export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const parsed = savedViewInput.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const userId = request.headers.get('x-user-id')!;
  const { scope, name, config } = parsed.data;
  const count = await prisma.savedView.count({ where: { userId, scope, NOT: { name } } });
  if (count >= MAX_VIEWS)
    return NextResponse.json({ error: `At most ${MAX_VIEWS} saved views per list` }, { status: 409 });
  const view = await prisma.savedView.upsert({
    where: { userId_brandId_scope_name: { userId, brandId: currentBrandId(request), scope, name } },
    create: { userId, scope, name, config: config as object },
    update: { config: config as object },
    select: { id: true, name: true, config: true, updatedAt: true },
  });
  return NextResponse.json({ view });
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const id = request.nextUrl.searchParams.get('id') ?? '';
  const { count } = await prisma.savedView.deleteMany({
    where: { id, userId: request.headers.get('x-user-id')! },
  });
  if (!count) return NextResponse.json({ error: 'View not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
