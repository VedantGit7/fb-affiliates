/** Only allow same-site relative redirect targets (blocks open redirects such as //evil.com or /\evil.com). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next?.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  return next;
}

export function homeFor(role: string | undefined): string {
  return role === 'ADMIN' ? '/admin' : role === 'ADVERTISER' ? '/advertiser' : '/affiliate';
}

/**
 * Where a signed-in person lands from the sign-in page: the asked-for page when it is in their own
 * area (another area would send them back to sign-in, a loop), otherwise their home.
 */
export function landingFor(role: string | undefined, next: string | null | undefined): string {
  const home = homeFor(role);
  const asked = safeNextPath(next);
  if (!asked) return home;
  const path = asked.split(/[?#]/)[0];
  const own = [home, '/account', ...(role === 'AFFILIATE' ? ['/partners'] : [])];
  return own.some((p) => path === p || path.startsWith(`${p}/`)) ? asked : home;
}
