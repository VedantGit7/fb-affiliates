/**
 * Refferq's payout list (its old `payouts` table), retired in step 2.1.
 */
import type { NextRequest } from 'next/server';
import { legacyGone } from '@/lib/legacy';

export async function GET(_request: NextRequest) {
  return legacyGone('partner-payouts');
}
