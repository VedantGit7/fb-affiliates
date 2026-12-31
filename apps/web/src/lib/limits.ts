/**
 * Rate limits for the app's own routes (SPEC SEC-6), on the shared database limiter. Sign-in,
 * email codes and two-step checks are limited by Better Auth through the same limiter
 * (lib/auth.ts). IPs are hashed before they are counted (SEC-7).
 */
import { hitRateLimit, type RateLimitRule } from '@fb/db';
import { ipRateKey } from '@fb/shared/ip';
import { NextResponse } from 'next/server';
import { requestIp } from '@/lib/client-ip';
import { prisma } from '@/lib/prisma';

export const LIMITS = {
  /** Applications per IP */
  register: { max: 5, windowSeconds: 3600 },
  /** Join-link checks on the application form, per IP */
  joinCheck: { max: 60, windowSeconds: 600 },
  /** Postback test sends per partner */
  postbackTest: { max: 10, windowSeconds: 60 },
  /** Postback resends per partner */
  postbackResend: { max: 20, windowSeconds: 60 },
  /** Staff test emails per staff member */
  testEmail: { max: 5, windowSeconds: 600 },
  /** Personal data exports per staff member */
  dataExport: { max: 20, windowSeconds: 3600 },
  /** Compliance document uploads per partner (or per staff member uploading for partners) */
  documentUpload: { max: 30, windowSeconds: 3600 },
  /** Own tracking domain DNS checks per partner */
  domainCheck: { max: 20, windowSeconds: 3600 },
  // Team member invitations and invite emails sent again, per partner account (PRT-13)
  teamInvite: { max: 20, windowSeconds: 3600 },
  /** Identity check links per partner (ONB-5) */
  identityStart: { max: 10, windowSeconds: 3600 },
  /** Identity provider webhooks per IP */
  identityWebhook: { max: 600, windowSeconds: 600 },
  /** Calls to the Telegram webhook without its key, per IP */
  telegramRefused: { max: 60, windowSeconds: 600 },
  /** Links to connect Telegram per person */
  telegramConnect: { max: 10, windowSeconds: 3600 },
  /** Unsubscribe links opened per IP */
  unsubscribe: { max: 60, windowSeconds: 600 },
  /** A creative's download counted once an hour per address (step 5.2: the counter was open) */
  creativeDownload: { max: 1, windowSeconds: 3600 },
  /** Alert channel tests per staff member */
  alertTest: { max: 10, windowSeconds: 600 },
  /** Training the learned fraud score, per brand */
  learnedTrain: { max: 10, windowSeconds: 3600 },
  // Asking for help from the sign-in page, and the browser check after signing in (6.71)
  signInHelp: { max: 5, windowSeconds: 3600 },
  browserCheck: { max: 20, windowSeconds: 600 },
} satisfies Record<string, RateLimitRule>;

function tooMany(retryAfter: number, message: string) {
  return NextResponse.json(
    { error: message, message, success: false },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } },
  );
}

/** Counts the request against the caller's IP; returns a 429 response when over the limit. */
export async function limitByIp(
  request: Request,
  bucket: keyof typeof LIMITS,
  message = 'Too many attempts. Please try again later.',
): Promise<NextResponse | null> {
  const r = await hitRateLimit(prisma, bucket, ipRateKey(requestIp(request.headers)), LIMITS[bucket]);
  return r.allowed ? null : tooMany(r.retryAfter, message);
}

/** Counts the request against a key (a partner or staff ID); returns a 429 response when over. */
export async function limitByKey(
  key: string,
  bucket: keyof typeof LIMITS,
  message = 'Too many tries in a short time. Wait a minute and try again.',
): Promise<NextResponse | null> {
  const r = await hitRateLimit(prisma, bucket, key, LIMITS[bucket]);
  return r.allowed ? null : tooMany(r.retryAfter, message);
}
