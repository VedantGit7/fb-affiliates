/**
 * Website analytics settings (API-5). GET: the settings (never the secret) and the providers.
 * PUT: save. POST: send one test page view with the saved settings.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { analyticsInput, analyticsView, saveAnalytics, testAnalytics } from '@/lib/page-analytics';
import { requirePermission, staffContext } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  return NextResponse.json(await analyticsView());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  const parsed = analyticsInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const r = await saveAnalytics(parsed.data);
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 });
  const view = await analyticsView();
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'analytics_tag.update',
    objectType: 'brand',
    objectId: 'analytics_tag',
    payload: { before: r.before, after: view.settings, secretChanged: !!parsed.data.secret },
  });
  return NextResponse.json(view);
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  return NextResponse.json(await testAnalytics(request.headers));
}
