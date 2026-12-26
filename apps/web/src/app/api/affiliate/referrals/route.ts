/**
 * Refferq's hand-submitted leads, retired in step 2.1 with the `referrals` table.
 */
import type { NextRequest } from 'next/server';
import { legacyGone } from '@/lib/legacy';

export async function GET(_request: NextRequest) {
  return legacyGone('partner-referrals');
}

export async function POST(_request: NextRequest) {
  return legacyGone('partner-referrals');
}
