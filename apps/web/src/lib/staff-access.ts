/**
 * Where staff may work from (SPEC ROL-6, optional): a list of addresses and ranges. When it is on,
 * staff can neither sign in nor do anything from elsewhere: the sign-in hook (lib/auth.ts) refuses
 * new sessions and the proxy checks every request, so a stolen session or password is no use
 * outside the office or VPN. Partners are not affected. Staff API keys follow the list unless the
 * key has its own.
 *
 * Safeguards against locking everybody out: it can only be saved from an address that is on the
 * list, only when the app knows callers' real addresses, and STAFF_IP_ALLOWLIST=off on the server
 * switches it off without signing in.
 */

import type { PrismaClient } from '@fb/db';
import { inAnyCidr, ipPrefix, parseCidr } from '@fb/shared/ip';
import { logger } from '@fb/telemetry/log';
import { z } from 'zod';
import { brandNow } from '@/lib/brand-context';
import { logAuditAction } from './audit';
import { clientIpWarning, requestIp } from './client-ip';
import { prisma } from './prisma';
import { STAFF_ACCESS_MESSAGE } from './staff-access-message';

const log = logger('staff-access');

export { STAFF_ACCESS_MESSAGE };

export const STAFF_ACCESS_CODE = 'STAFF_ADDRESS';
const MAX_ADDRESSES = 50;

export const staffAccessInput = z
  .object({
    enabled: z.boolean(),
    addresses: z
      .array(
        z
          .object({ cidr: z.string().trim().min(1).max(64), note: z.string().trim().max(80).default('') })
          .strict(),
      )
      .max(MAX_ADDRESSES, `At most ${MAX_ADDRESSES} addresses`)
      .superRefine((list, ctx) => {
        for (const { cidr } of list) {
          const c = parseCidr(cidr);
          if (!c) ctx.addIssue({ code: 'custom', message: `Not an IP address or range: ${cidr}` });
          // /8 of IPv4 and /16 of IPv6 are already millions of addresses: surely a typing mistake
          else if (c.bits < (c.bytes.length === 4 ? 8 : 16))
            ctx.addIssue({ code: 'custom', message: `${cidr} is too wide to protect anything` });
        }
        if (new Set(list.map((a) => a.cidr)).size !== list.length)
          ctx.addIssue({ code: 'custom', message: 'An address is on the list twice' });
      }),
  })
  .strict();
export type StaffAccess = z.infer<typeof staffAccessInput>;

const switchedOff = (env: NodeJS.ProcessEnv = process.env) => env.STAFF_IP_ALLOWLIST === 'off';

export async function readStaffAccess(db: Pick<PrismaClient, 'brand'> = prisma): Promise<StaffAccess> {
  const b = await db.brand.findUnique({ where: { id: brandNow() }, select: { staffAccess: true } });
  const parsed = staffAccessInput.safeParse(b?.staffAccess);
  if (parsed.success) return parsed.data;
  // A list that cannot be read must not quietly open the door: nobody fits an empty list, and
  // STAFF_IP_ALLOWLIST=off is the way back in
  const enabled = (b?.staffAccess as { enabled?: unknown } | null)?.enabled === true;
  if (enabled) log.error('The saved address list cannot be read: staff are refused');
  return { enabled, addresses: [] };
}

const covers = (a: StaffAccess, ip: string | null) =>
  !!ip &&
  inAnyCidr(
    ip,
    a.addresses.flatMap((x) => parseCidr(x.cidr) ?? []),
  );

/** Whether staff may work from where this request comes from. An address we cannot tell may not. */
export async function staffMayUse(headers: Headers, db?: Pick<PrismaClient, 'brand'>): Promise<boolean> {
  if (switchedOff()) return true;
  const a = await readStaffAccess(db);
  return !a.enabled || covers(a, requestIp(headers));
}

export async function staffAccessView(headers: Headers) {
  return {
    ...(await readStaffAccess()),
    /** The address this person comes from now; null when the app cannot tell */
    yours: requestIp(headers),
    /** Addresses can be forged until the server knows its proxies (README, client IP) */
    unreliable: !!clientIpWarning(),
    switchedOff: switchedOff(),
  };
}

export async function saveStaffAccess(
  input: StaffAccess,
  headers: Headers,
): Promise<{ error: string } | { before: StaffAccess }> {
  if (input.enabled) {
    if (clientIpWarning())
      return {
        error:
          'The server cannot be sure of visitors’ addresses yet. Set TRUSTED_PROXIES or TRUSTED_IP_HEADERS first.',
      };
    const ip = requestIp(headers);
    if (!ip) return { error: 'The server cannot tell your address, so this would lock you out' };
    if (!covers(input, ip))
      return { error: `Add your own address, ${ip}, or a range with it: this would lock you out` };
  }
  const before = await readStaffAccess();
  await prisma.brand.update({ where: { id: brandNow() }, data: { staffAccess: input } });
  return { before };
}

/** Somebody had a staff password (or key) and was refused because of where they were. */
export async function logStaffRefused(userId: string, headers: Headers) {
  const ip = requestIp(headers);
  await logAuditAction({
    actorId: userId,
    action: 'auth.sign_in_refused_address',
    objectType: 'user',
    objectId: userId,
    ipPrefix: ip ? ipPrefix(ip) : null,
    userAgent: headers.get('user-agent')?.slice(0, 512) ?? null,
  });
}
