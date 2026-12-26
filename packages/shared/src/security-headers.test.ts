import { describe, expect, it } from 'vitest';
import { withSecurityHeaders } from './security-headers';

describe('security headers for the tracker and the Events API', () => {
  it('adds nosniff and refuses framing', () => {
    const r = withSecurityHeaders(new Response('x'));
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
  });

  it('leaves framing to a response that says where it may be framed', () => {
    const csp = "default-src 'none'; frame-ancestors https://partners.example.com";
    const r = withSecurityHeaders(new Response('x', { headers: { 'content-security-policy': csp } }));
    expect(r.headers.get('x-frame-options')).toBeNull();
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('works on responses with fixed headers, such as redirects', () => {
    const r = withSecurityHeaders(Response.redirect('https://example.com/', 302));
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('https://example.com/');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
