/** The public API (API-1, BEY-17): /api/v1. The routes are in @fb/api-contract, the work in lib/api-v1. */
import { handleApi } from '@/lib/api-v1/app';

const handle = (request: Request) => handleApi(request);

export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
export const dynamic = 'force-dynamic';
