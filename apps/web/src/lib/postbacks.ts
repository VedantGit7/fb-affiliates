/**
 * Postbacks in the web app (SPEC API-2, API-3): validation and the shapes the portal and the
 * back office see. Queueing and sending live in @fb/ingest; macros and checks in @fb/shared.
 */
import type { Postback, PostbackDelivery } from '@fb/db';
import {
  checkPostbackTemplate,
  POSTBACK_MACROS,
  POSTBACK_TRIGGER_LABELS,
  POSTBACK_TRIGGERS,
  postbacksAllowPrivateNetworks,
} from '@fb/shared/postbacks';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';

/** Most postbacks one partner can have. */
export const MAX_POSTBACKS = 20;
/** How long debug mode stays on. */
export const DEBUG_HOURS = 24;

export const postbackInput = z
  .object({
    trigger: z.enum(POSTBACK_TRIGGERS),
    method: z.enum(['GET', 'POST']).default('GET'),
    urlTemplate: z.string().trim().min(1).max(2048),
    campaignIds: z.array(z.string().min(1).max(40)).max(50).default([]),
    isActive: z.boolean().default(true),
    debug: z.boolean().optional(),
  })
  .strict();

export const postbackPatch = postbackInput.partial().strict();

/** The URL template's problem, or null. Local servers are allowed only in development. */
export function templateError(template: string): string | null {
  const r = checkPostbackTemplate(template, { allowPrivateNetworks: postbacksAllowPrivateNetworks() });
  return r.ok ? null : r.error;
}

/** Campaign IDs that are not the partner's, or [] when all are. */
export async function foreignCampaigns(affiliateId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const own = await prisma.campaign.findMany({
    where: { affiliateId, id: { in: ids } },
    select: { id: true },
  });
  const known = new Set(own.map((c) => c.id));
  return ids.filter((id) => !known.has(id));
}

export function debugUntil(on: boolean | undefined, now = new Date()): Date | null | undefined {
  if (on === undefined) return undefined;
  return on ? new Date(now.getTime() + DEBUG_HOURS * 3_600_000) : null;
}

export function postbackView(pb: Postback, now = new Date()) {
  return {
    id: pb.id,
    trigger: pb.trigger,
    method: pb.method,
    urlTemplate: pb.urlTemplate,
    campaignIds: pb.campaignIds,
    isActive: pb.isActive,
    debugUntil: pb.debugUntil && pb.debugUntil > now ? pb.debugUntil : null,
    createdAt: pb.createdAt,
    updatedAt: pb.updatedAt,
  };
}

export function deliveryView(d: PostbackDelivery) {
  return {
    id: d.id,
    postbackId: d.postbackId,
    trigger: d.trigger,
    isTest: d.isTest,
    status: d.status,
    method: d.method,
    url: d.url,
    body: d.body,
    attempts: d.attempts,
    nextAttemptAt: d.status === 'PENDING' ? d.nextAttemptAt : null,
    lastAttemptAt: d.lastAttemptAt,
    responseCode: d.responseCode,
    durationMs: d.durationMs,
    error: d.error,
    responseBody: d.responseBody,
    log: d.log,
    createdAt: d.createdAt,
  };
}

/** What the portal's form needs to explain the options. */
export function postbackReference(amountsShared: boolean) {
  return {
    triggers: POSTBACK_TRIGGERS.map((key) => ({ key, ...POSTBACK_TRIGGER_LABELS[key] })),
    macros: Object.entries(POSTBACK_MACROS).map(([name, description]) => ({
      name,
      description,
      hidden: name === 'amount' && !amountsShared,
    })),
  };
}

export const DELIVERY_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED'] as const;
