/** Refferq's refund webhook (it reversed commissions on Refferq conversions): retired (see @/lib/legacy). */
import { legacyConversionGone } from '@/lib/legacy';

export async function POST() {
  return legacyConversionGone('refund');
}
