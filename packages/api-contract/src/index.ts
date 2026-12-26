import { OpenAPIHono } from '@hono/zod-openapi';
import { routes } from './routes';

export * from './routes';
export * as schemas from './schemas';

const INFO = {
  openapi: '3.1.0',
  info: {
    title: 'Funded Beyond Partners API',
    version: '1.0.0',
    description: [
      'Read your results and manage links, campaigns and promo codes from your own systems.',
      'Send your key on every call: `Authorization: Bearer fbk_…`. Keep it on a server, never in a web page or an app. Make and turn off keys under API in the portal or the back office.',
      'A key acts as the person who made it, within the scopes it was given. Money is in whole cents, times are UTC.',
      'Each answer carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (seconds). Over the limit you get 429 with `Retry-After`.',
      'New fields may be added at any time, so ignore fields you do not know.',
    ].join('\n\n'),
  },
};

/** The OpenAPI 3.1 document, from the route definitions (BEY-17). */
export function openApiDocument() {
  const app = new OpenAPIHono();
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'http',
    scheme: 'bearer',
    description: 'An API key, fbk_…',
  });
  for (const r of Object.values(routes)) app.openAPIRegistry.registerPath(r.route);
  return app.getOpenAPI31Document(INFO);
}
