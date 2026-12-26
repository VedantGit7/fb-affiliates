/** How many partners a segment has now, within what the caller sees (COMM-2). */
import { parseSegment } from '@fb/shared/broadcasts';
import { type NextRequest, NextResponse } from 'next/server';
import { countAudience } from '@/lib/broadcasts';
import { requirePermission, staffContext } from '@/lib/permissions';

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { segment?: unknown } | null;
  const r = parseSegment(body?.segment);
  if ('error' in r) return NextResponse.json(r, { status: 400 });
  return NextResponse.json(await countAudience(r.segment, staffContext(request)?.userId ?? ''));
}
