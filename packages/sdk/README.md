# Funded Beyond Partners API: TypeScript client

Typed functions for every call of the API, for Node 20 or later. No dependencies.

```ts
import { createClient } from '@fb/sdk';

const fb = createClient({
  baseUrl: 'https://partners.example.com', // your portal's address
  apiKey: process.env.FB_API_KEY!,
});

// A partner key
const { totals } = await fb.ownReport({ query: { period: '7d', measures: 'clicks,signups' } });
for await (const t of fb.all('listOwnTraders')) console.log(t.external_id, t.net_sales_cents);
await fb.createShortLink({ body: { name: 'Newsletter', s1: 'news' } });

// A staff key
const partners = await fb.listPartners({ query: { status: 'PENDING' } });
```

- Make a key under **API** in the portal or the back office. Keep it on a server or in your own
  script's environment, never in a web page or an app.
- Money is in whole cents, times are UTC.
- A call that is refused throws `ApiError` with `status`, `code` (for example `insufficient_scope`) and
  `message`. Reads are tried again after 429 and short outages; changes never are.
- `fb.all(name, input)` goes through every page of a list.

`src/generated/api.ts` is made from the API's OpenAPI document; after a change to the API run
`pnpm --filter @fb/api-contract generate:sdk`.
