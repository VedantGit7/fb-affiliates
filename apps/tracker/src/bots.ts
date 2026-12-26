/** Bot and non-human click detection (SPEC TRK-8). Bot clicks are stored but never attribute. */
import { botUserAgent } from '@fb/shared/fraud';
import { type Cidr, inAnyCidr } from './ip';

export function botReason(input: {
  userAgent: string;
  ip: string | null;
  dataCentreRanges: readonly Cidr[];
}): string | null {
  const ua = botUserAgent(input.userAgent);
  if (ua) return ua;
  if (input.ip && input.dataCentreRanges.length && inAnyCidr(input.ip, input.dataCentreRanges)) {
    return 'data-centre IP';
  }
  return null;
}

/** Browser prefetches and link checks are not visits: they are redirected but not recorded. */
export function isPrefetch(
  method: string,
  headers: { get(name: string): string | null | undefined },
): boolean {
  if (method === 'HEAD') return true;
  const purpose = `${headers.get('sec-purpose') ?? ''} ${headers.get('purpose') ?? ''} ${headers.get('x-moz') ?? ''}`;
  return /prefetch|prerender/i.test(purpose);
}
