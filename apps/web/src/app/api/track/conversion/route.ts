/** Refferq's conversion tracking call: retired (see @/lib/legacy). */
import { legacyConversionGone } from '@/lib/legacy';

export async function POST() {
  return legacyConversionGone('conversion');
}
