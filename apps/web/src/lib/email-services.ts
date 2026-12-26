/**
 * Admin → Email services (step 5.8): the services that send the brand's email, in order. What staff
 * may enter, and how a service is shown (its sign-in is write-only: never returned).
 */
import type { MailProvider } from '@fb/db';
import { MAIL_PRESETS, type ProviderUsage } from '@fb/mail';
import { z } from 'zod';

const presets = Object.keys(MAIL_PRESETS) as [keyof typeof MAIL_PRESETS, ...(keyof typeof MAIL_PRESETS)[]];
const host = z
  .string()
  .trim()
  .min(1, 'Enter the SMTP server')
  .max(200)
  .regex(/^[a-z0-9.-]+$/i, 'Only the server name, e.g. smtp-relay.brevo.com');
const limit = z.number().int().min(1).max(10_000_000).nullable();
const signIn = z
  .object({ user: z.string().trim().min(1).max(300), password: z.string().min(1).max(1000) })
  .strict();

export const serviceCreate = z
  .object({
    name: z.string().trim().min(2).max(100),
    preset: z.enum(presets),
    host,
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    signIn: signIn.optional(),
    fromEmail: z.email().max(200).nullable().optional(),
    dailyLimit: limit.optional(),
    monthlyLimit: limit.optional(),
  })
  .strict();

export const serviceUpdate = serviceCreate
  .omit({ preset: true })
  .partial()
  .extend({
    enabled: z.boolean().optional(),
    /** Try it again now instead of waiting for its pause to end */
    resume: z.literal(true).optional(),
    /** Remove the sign-in (a server that needs none) */
    clearSignIn: z.literal(true).optional(),
  })
  .strict();

export const serviceOrder = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(50) }).strict();

/** A mail catcher on this machine (tests) needs no sign-in */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** A service can be switched on once it can sign in (a local mail catcher needs none) */
export function enableProblem(p: Pick<MailProvider, 'credentialsEncrypted' | 'host'>): string | null {
  if (p.credentialsEncrypted) return null;
  if (process.env.NODE_ENV !== 'production' || LOCAL_HOSTS.has(p.host)) return null;
  return 'Enter the sign-in (user and password or API key) before switching it on';
}

export function presentService(p: MailProvider, usage: ProviderUsage | undefined, now = new Date()) {
  const paused = !!p.pausedUntil && p.pausedUntil > now;
  return {
    id: p.id,
    name: p.name,
    preset: p.preset,
    host: p.host,
    port: p.port,
    secure: p.secure,
    hasSignIn: !!p.credentialsEncrypted,
    fromEmail: p.fromEmail,
    position: p.position,
    enabled: p.enabled,
    dailyLimit: p.dailyLimit,
    monthlyLimit: p.monthlyLimit,
    pausedUntil: paused ? p.pausedUntil : null,
    pauseReason: paused ? p.pauseReason : null,
    lastError: p.lastError,
    lastErrorAt: p.lastErrorAt,
    lastSentAt: p.lastSentAt,
    sentToday: usage?.today ?? 0,
    sentThisMonth: usage?.month ?? 0,
    failedToday: usage?.failedToday ?? 0,
  };
}

export const presetList = () => Object.entries(MAIL_PRESETS).map(([key, p]) => ({ key, ...p }));
