/**
 * The brand a back-office or portal request is about (ROL-4). The proxy works it out (the staff
 * member's brand switch in the back office; the address, then the partner's choice, elsewhere) and
 * passes it on in BRAND_HEADER, after removing any copy the browser sent.
 */
import { DEFAULT_BRAND_ID } from '@fb/db';
import { enterBrand } from './brand-context';

export const BRAND_HEADER = 'x-fb-brand';

export const currentBrandId = (request: Request): string =>
  request.headers.get(BRAND_HEADER) || DEFAULT_BRAND_ID;

/** Makes the request's brand current, for routes that do not go through a guard. */
export function workInBrand(request: Request): string {
  const id = currentBrandId(request);
  enterBrand(id);
  return id;
}
