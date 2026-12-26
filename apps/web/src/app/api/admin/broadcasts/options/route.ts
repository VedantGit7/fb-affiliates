/** What a segment of partners can be chosen from (COMM-2), within what the caller sees. */
import { type NextRequest, NextResponse } from 'next/server';
import { segmentOptions } from '@/lib/broadcasts';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'broadcasts.send');
  if (denied) return denied;
  return NextResponse.json(await segmentOptions(request));
}
