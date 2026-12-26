import { nextCookies } from 'better-auth/next-js';

/**
 * Better Auth's cookie writer for Next, except that looking a session up never clears cookies.
 *
 * The proxy looks the session up on every request. When it has ended, Better Auth answers with
 * "clear the session cookie", and a request that was already under way then wipes the cookie of a
 * newer session: staff who went back to the back office from a partner's portal were signed out,
 * because the portal was still loading. A cookie of an ended session opens nothing, so it can
 * stay until the next sign-in replaces it. Signing out clears it as before.
 */
export function sessionCookies() {
  const plugin = nextCookies();
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      after: plugin.hooks.after.map((hook) => ({
        ...hook,
        matcher: (ctx: { path?: string; context?: { returned?: unknown } }) =>
          ctx.path !== '/get-session' || !!ctx.context?.returned,
      })),
    },
  };
}
