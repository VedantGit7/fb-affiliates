/** Only allow same-site relative redirect targets (blocks open redirects such as //evil.com or /\evil.com). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next?.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  return next;
}

export function homeFor(role: string | undefined): string {
  return role === 'ADMIN' ? '/admin' : role === 'ADVERTISER' ? '/advertiser' : '/affiliate';
}
