/** The browser's side of the language choice (lib/languages.ts is the server's). */
export const LANGUAGE_COOKIE = 'fb_lang';
const YEAR = 365 * 24 * 3600;

/** For the pages before sign-in, on this device */
export function rememberLanguage(code: string): void {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
  document.cookie = `${LANGUAGE_COOKIE}=${encodeURIComponent(code)}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}`;
}

export function rememberedLanguage(): string | null {
  const m = new RegExp(`(?:^|; )${LANGUAGE_COOKIE}=([^;]*)`).exec(document.cookie);
  return m ? decodeURIComponent(m[1] as string) : null;
}

/** With the account: the portal on every device, emails and the Telegram bot */
export async function saveLanguage(code: string): Promise<boolean> {
  const res = await fetch('/api/notifications/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locale: code }),
  }).catch(() => null);
  return !!res?.ok;
}
