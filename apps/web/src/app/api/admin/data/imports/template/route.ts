/** A CSV template for an import kind: the columns and one example row. */
import type { ImportKind } from '@fb/db';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { IMPORT_KINDS, importTemplate } from '@/lib/imports';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'events.view');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const kind = request.nextUrl.searchParams.get('kind') as ImportKind;
  if (!(kind in IMPORT_KINDS)) return NextResponse.json({ error: 'Unknown kind' }, { status: 400 });
  return new NextResponse(importTemplate(kind), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="import-${kind.toLowerCase()}.csv"`,
    },
  });
}
