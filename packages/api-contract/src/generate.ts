/** Writes packages/sdk/src/generated/api.ts (`pnpm --filter @fb/api-contract generate:sdk`). */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { API_BASE, openApiDocument } from './index';
import { type OpenApi, sdkTypes } from './sdk-types';

const file = fileURLToPath(new URL('../../sdk/src/generated/api.ts', import.meta.url));
writeFileSync(file, sdkTypes(openApiDocument() as unknown as OpenApi, API_BASE));
console.log(`Wrote ${file}`);
