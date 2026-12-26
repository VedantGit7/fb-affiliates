/**
 * A system email rendered with sample data, for the preview on Admin → Emails. GET shows it with
 * the wording saved for a language (?locale=, default English); POST shows a draft wording
 * before it is saved.
 */
import { emailWording, offeredLanguage, renderTemplate, template } from '@fb/mail';
import { isEmailLanguage } from '@fb/shared/notifications';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'emails.view');
  if (denied) return denied;
  const kind = request.nextUrl.searchParams.get('kind') ?? '';
  const locale = request.nextUrl.searchParams.get('locale') ?? 'en';
  if (!template(kind)) return NextResponse.json({ error: 'Unknown email' }, { status: 404 });
  const wording = await emailWording(prisma, kind, isEmailLanguage(locale) ? locale : 'en');
  return NextResponse.json(renderTemplate(kind, undefined, wording));
}

const draft = z.object({
  kind: z.string().max(60),
  locale: z.string().refine(isEmailLanguage).optional(),
  subject: z.string().max(300).nullable().optional(),
  heading: z.string().max(200).nullable().optional(),
  body: z.string().max(5000).nullable().optional(),
  actionLabel: z.string().max(60).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
});

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'emails.view');
  if (denied) return denied;
  const parsed = draft.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !template(parsed.data.kind))
    return NextResponse.json({ error: 'Unknown email' }, { status: 404 });
  const { kind, locale = 'en', ...override } = parsed.data;
  // Fields left empty show the text partners would get in that language
  const builtIn = await offeredLanguage(prisma, locale);
  return NextResponse.json(
    renderTemplate(kind, undefined, { override: { ...override, locale }, locale: builtIn }),
  );
}
