/**
 * Third-party apps (SPEC APP-1). GET: each app’s settings (never a secret, only whether one is
 * set), whether live apps are allowed on this server, the pages that may be chosen and the list
 * for the privacy notice. PUT { app, value }: saves one app; every change is audited with before
 * and after (secrets only as “changed”).
 */
import {
  APP_KEYS,
  APP_PAGES,
  type AppKey,
  AUDIENCE_LABEL,
  BLOCKED_PAGES,
  CRM_FIELDS,
  privacyList,
} from '@fb/shared/apps';
import { type NextRequest, NextResponse } from 'next/server';
import { apps, appsLive, appsSimulatorUrl, type SecretKey, saveApp } from '@/lib/apps';
import { APP_INPUTS } from '@/lib/apps-input';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { offeredLanguages } from '@/lib/languages';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function view(brandId: string) {
  const settings = await apps(prisma, brandId);
  return {
    settings,
    live: appsLive(),
    simulator: appsLive() ? null : appsSimulatorUrl(),
    pages: APP_PAGES,
    blocked: BLOCKED_PAGES,
    audiences: AUDIENCE_LABEL,
    crmFields: CRM_FIELDS,
    privacy: privacyList(settings),
    languages: ['en', ...(await offeredLanguages())],
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'apps.view');
  if (denied) return denied;
  return NextResponse.json(await view(currentBrandId(request)));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'apps.manage');
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { app?: string; value?: unknown } | null;
  const app = body?.app as AppKey;
  if (!APP_KEYS.includes(app)) return NextResponse.json({ error: 'Choose an app' }, { status: 400 });
  const parsed = APP_INPUTS[app].safeParse(body?.value);
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { secret, token, ...value } = parsed.data as Record<string, unknown> & {
    secret?: string | null;
    token?: string | null;
  };
  const change: { key: SecretKey; value: string | null } | undefined =
    app === 'chat' && secret !== undefined
      ? { key: 'intercomSecret', value: secret }
      : app === 'crm' && token !== undefined
        ? { key: 'hubspotToken', value: token }
        : undefined;
  const brandId = currentBrandId(request);
  const actorId = staffContext(request)?.userId ?? null;
  const { before, after } = await saveApp(prisma, brandId, actorId, app, value, change);
  const same = JSON.stringify(before[app]) === JSON.stringify(after[app]);
  if (!same || change)
    await logAuditAction({
      request,
      actorId: actorId ?? 'unknown',
      action: 'apps.settings',
      objectType: 'brand',
      objectId: brandId,
      payload: {
        app,
        before: before[app],
        after: after[app],
        // The value itself is never logged; only that the stored one was replaced or removed
        ...(change
          ? { storedValue: { name: change.key, change: change.value === null ? 'removed' : 'replaced' } }
          : {}),
      },
    });
  return NextResponse.json(await view(brandId));
}
