/**
 * The wording of one system email per language (COMM-1 editor). GET shows the built-in wording,
 * the {placeholders} it can use and the staff wording saved for each language; PUT saves the
 * wording for one language (empty fields keep the built-in text); DELETE (?locale=) goes back to
 * the built-in wording. Facts, codes and the button's link always come from the code.
 * Changing needs emails.manage; audited.
 */
import { isPortalLanguage } from '@fb/i18n';
import { mailTranslate } from '@fb/i18n/server';
import { appUrl, template, templatePlaceholders, templateVars, unknownPlaceholders } from '@fb/mail';
import { EMAIL_LANGUAGE_KEYS, EMAIL_LANGUAGES, isEmailLanguage } from '@fb/shared/notifications';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ kind: string }> };

const text = (max: number) =>
  z
    .string()
    .max(max, `At most ${max} characters`)
    .transform((v) => v.replace(/\r\n/g, '\n').trim() || null)
    .nullable()
    .optional();

const wording = z
  .object({
    locale: z.string().refine(isEmailLanguage, 'Choose a language'),
    subject: text(300),
    heading: text(200),
    body: text(5000),
    actionLabel: text(60),
    note: text(1000),
  })
  .strict();

const FIELDS = ['subject', 'heading', 'body', 'actionLabel', 'note'] as const;

export async function GET(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'emails.view');
  if (denied) return denied;
  const { kind } = await context.params;
  const t = template(kind);
  if (!t || t.ownWording) return NextResponse.json({ error: 'Unknown email' }, { status: 404 });
  const builtIn = (locale: string) => {
    const c = t.render(t.sample, { appUrl: appUrl(), tr: mailTranslate(locale) });
    return {
      subject: c.subject,
      heading: c.heading,
      body: c.paragraphs.join('\n\n'),
      actionLabel: c.action?.label ?? null,
      note: c.note ?? null,
      hasButton: !!c.action,
    };
  };
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { portalLanguages: true },
  });
  const saved = await prisma.emailTemplate.findMany({
    where: { brandId: brandNow(), kind },
    orderBy: { locale: 'asc' },
    select: {
      locale: true,
      subject: true,
      heading: true,
      body: true,
      actionLabel: true,
      note: true,
      updatedAt: true,
      updatedBy: { select: { name: true } },
    },
  });
  return NextResponse.json({
    kind,
    label: t.label,
    builtIn: builtIn('en'),
    // The text partners get in a language that is switched on, when staff wrote none
    builtInTranslated:
      t.audience === 'staff'
        ? {}
        : Object.fromEntries(brand.portalLanguages.filter(isPortalLanguage).map((l) => [l, builtIn(l)])),
    placeholders: templatePlaceholders(t),
    languages: EMAIL_LANGUAGE_KEYS.map((code) => ({ code, label: EMAIL_LANGUAGES[code] })),
    overrides: saved.map((s) => ({ ...s, updatedBy: s.updatedBy?.name ?? null })),
  });
}

export async function PUT(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'emails.manage');
  if (denied) return denied;
  const { kind } = await context.params;
  const t = template(kind);
  if (!t || t.ownWording) return NextResponse.json({ error: 'Unknown email' }, { status: 404 });
  const parsed = wording.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const { locale, ...fields } = parsed.data;
  const vars = templateVars({ name: 'Alex Morgan', ...t.sample });
  for (const f of FIELDS) {
    const unknown = unknownPlaceholders(fields[f] ?? '', vars);
    if (unknown.length)
      return NextResponse.json(
        { error: `This email has no {${unknown[0]}}. Use one of the placeholders listed.`, field: f },
        { status: 400 },
      );
  }
  const data = Object.fromEntries(FIELDS.map((f) => [f, fields[f] ?? null])) as Record<
    (typeof FIELDS)[number],
    string | null
  >;
  const actorId = staffContext(request)?.userId ?? null;
  if (FIELDS.every((f) => !data[f])) {
    await prisma.emailTemplate.deleteMany({ where: { brandId: brandNow(), kind, locale } });
  } else {
    await prisma.emailTemplate.upsert({
      where: { brandId_kind_locale: { brandId: brandNow(), kind, locale } },
      create: { brandId: brandNow(), kind, locale, ...data, updatedById: actorId },
      update: { ...data, updatedById: actorId },
    });
  }
  await logAuditAction({
    request,
    actorId: actorId ?? 'unknown',
    action: 'email.wording_saved',
    objectType: 'email_template',
    objectId: `${kind}:${locale}`,
    payload: { kind, locale, ...data },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const denied = requirePermission(request, 'emails.manage');
  if (denied) return denied;
  const { kind } = await context.params;
  const locale = request.nextUrl.searchParams.get('locale') ?? '';
  if (!template(kind)) return NextResponse.json({ error: 'Unknown email' }, { status: 404 });
  if (!isEmailLanguage(locale)) return NextResponse.json({ error: 'Choose a language' }, { status: 400 });
  const r = await prisma.emailTemplate.deleteMany({ where: { brandId: brandNow(), kind, locale } });
  if (r.count)
    await logAuditAction({
      request,
      actorId: staffContext(request)?.userId ?? 'unknown',
      action: 'email.wording_reset',
      objectType: 'email_template',
      objectId: `${kind}:${locale}`,
      payload: { kind, locale },
    });
  return NextResponse.json({ ok: true, reset: r.count > 0 });
}
