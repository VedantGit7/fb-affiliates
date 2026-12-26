/** Calls made with API keys (API-1): per day and route, errors and the latest calls. One's own keys, or everyone's for staff who see every partner. */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { visibleAffiliateIds } from '@/lib/access';
import { usage } from '@/lib/api-keys';
import { requirePermission } from '@/lib/permissions';

const query = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
  keyId: z.string().max(40).optional(),
});

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  const q = query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!q.success) return NextResponse.json({ error: 'Choose 1 to 90 days' }, { status: 400 });
  const everyone = (await visibleAffiliateIds(request)) === null;
  return NextResponse.json(
    await usage(
      {
        keyId: q.data.keyId,
        ...(!everyone && { userId: request.headers.get('x-user-id') as string }),
      },
      q.data.days,
    ),
  );
}
