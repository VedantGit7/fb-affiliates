import { BASE_URL, testIp } from './env';

/** Minimal HTTP client with a cookie jar, like a browser session. */
export class TestClient {
  private cookies = new Map<string, string>();
  constructor(public ip = testIp()) {}

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(
    path: string,
    init: { method?: string; json?: unknown; form?: FormData; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = {
      origin: BASE_URL,
      'x-forwarded-for': this.ip,
      ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    };
    const cookie = this.cookieHeader();
    if (cookie) headers.cookie = cookie;
    const res = await fetch(new URL(path, BASE_URL), {
      method: init.method ?? (init.json !== undefined || init.form ? 'POST' : 'GET'),
      headers,
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      redirect: 'manual',
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /max-age=0/i.test(a) || /expires=thu, 01 jan 1970/i.test(a));
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body, headers: res.headers };
  }

  signIn(email: string, password: string) {
    return this.request('/api/auth/sign-in/email', { json: { email, password } });
  }
}

/**
 * A signed-in staff member with 2FA turned on (staff cannot use the back office without it).
 * `staffRole: null` makes a staff account that has no role.
 */
export async function signInStaff(staffRole: string | null = 'super_admin') {
  const { createTestUser } = await import('./db');
  const { secretFromOtpauthUri, totp } = await import('./totp');
  const { user, email, password } = await createTestUser({ role: 'ADMIN', staffRole });
  const client = new TestClient();
  const signIn = await client.signIn(email, password);
  if (signIn.status !== 200) throw new Error(`staff sign-in failed: ${signIn.status}`);
  const enable = await client.request('/api/auth/two-factor/enable', { json: { password } });
  if (enable.status !== 200) throw new Error(`2FA enable failed: ${enable.status}`);
  const code = totp(secretFromOtpauthUri(enable.body.totpURI));
  const verify = await client.request('/api/auth/two-factor/verify-totp', { json: { code } });
  if (verify.status !== 200) throw new Error(`2FA verify failed: ${verify.status}`);
  return { client, user, email };
}
