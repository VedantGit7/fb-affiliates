/** Refferq's conversion webhook: retired (see @/lib/legacy). */
import { legacyConversionGone } from '@/lib/legacy';

export async function POST() {
  return legacyConversionGone('conversion');
}
