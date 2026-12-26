/**
 * Refferq's OpenAPI file, retired in step 2.1: it described its JWT login and endpoints that no
 * longer exist. The Events API (apps/api) serves its own OpenAPI 3.1 file at /openapi.json.
 */
import { legacyGone } from '@/lib/legacy';

export function GET() {
  return legacyGone('docs');
}
