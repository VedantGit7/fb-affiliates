/**
 * The languages partners can use besides English (SET-6). GET: every language with translation
 * files, whether it is on and how many partners chose it. PUT: which ones are on.
 */

import { isPortalLanguage, PORTAL_LANGUAGE_KEYS, PORTAL_LANGUAGES } from '@fb/i18n';
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { offeredLanguages } from '@/lib/languages';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { refreshTelegramCommands } from '@/lib/telegram-bot';

const log = logger('telegram');

const input = z
  .object({
    languages: z
      .array(
        z
          .string()
          .refine((l) => isPortalLanguage(l) && l !== 'en', 'There is no translation for this language'),
      )
      .max(50),
  })
  .strict();

async function view() {
  const [on, chosen] = await Promise.all([
    offeredLanguages(),
    prisma.user.groupBy({
      by: ['locale'],
      where: { role: 'AFFILIATE', status: 'ACTIVE' },
      _count: { _all: true },
    }),
  ]);
  return {
    languages: PORTAL_LANGUAGE_KEYS.filter((l) => l !== 'en').map((code) => ({
      code,
      label: PORTAL_LANGUAGES[code],
      on: (on as string[]).includes(code),
      people: chosen.find((c) => c.locale === code)?._count._all ?? 0,
    })),
  };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  return NextResponse.json(await view());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const before = await offeredLanguages();
  const after = PORTAL_LANGUAGE_KEYS.filter((l) => (parsed.data.languages as string[]).includes(l));
  await prisma.brand.update({ where: { id: brandNow() }, data: { portalLanguages: after } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'portal_languages.update',
    objectType: 'brand',
    objectId: 'portal_languages',
    payload: { before, after },
  });
  // The bot's menu in Telegram; it answers in the new language either way
  await refreshTelegramCommands().catch((e) =>
    log.error('could not update the menu', e instanceof Error ? e.message : e),
  );
  return NextResponse.json(await view());
}
