/** Partner news as an email, before it is saved or sent (COMM-2). */
import { broadcastLinkProblem, parseBroadcastContent } from '@fb/shared/broadcasts';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { previewBroadcast } from '@/lib/broadcasts';
import { requirePermission } from '@/lib/permissions';

const body = z.object({
  content: z.unknown(),
  actionUrl: z.string().max(500).nullable().default(null),
  locale: z.string().max(8).default('en'),
});

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'broadcasts.view');
  if (denied) return denied;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const { actionUrl, locale } = parsed.data;
  const r = parseBroadcastContent(parsed.data.content, actionUrl, true);
  if ('error' in r) return NextResponse.json(r, { status: 400 });
  const link = actionUrl && !broadcastLinkProblem(actionUrl) ? actionUrl : null;
  const { subject, html } = previewBroadcast(r.content, link, locale);
  return NextResponse.json({ subject, html });
}
