/**
 * The headers every response of the tracker and the Events API carries (step 5.2): no guessing of
 * content types, and no framing by other sites unless the response says where it may be framed
 * (the refer-a-friend widget sets its own frame-ancestors). No Cross-Origin-Resource-Policy: the
 * site script and the banner pixel are loaded by other sites on purpose. HSTS is set by the HTTPS
 * proxy in front (RUNBOOK part 2).
 */
export function withSecurityHeaders(res: Response): Response {
  let out = res;
  const set = (name: string, value: string) => {
    try {
      out.headers.set(name, value);
    } catch {
      // A response with fixed headers (Response.redirect): copy it once, then set
      out = new Response(out.body, out);
      out.headers.set(name, value);
    }
  };
  set('X-Content-Type-Options', 'nosniff');
  if (!/frame-ancestors/i.test(out.headers.get('content-security-policy') ?? ''))
    set('X-Frame-Options', 'DENY');
  return out;
}
