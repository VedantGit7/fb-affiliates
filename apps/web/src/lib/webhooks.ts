/**
 * Outgoing webhooks to Funded Beyond's own systems (SPEC API-4), managed in Admin → Webhooks.
 * Queued and sent by @fb/ingest (an outbox, signed like postbacks); this is the admin side:
 * input checks and what the screens show. Replaces Refferq's webhooks.
 */

import { randomBytes } from 'node:crypto';
import type { WebhookDelivery, WebhookEndpoint } from '@fb/db';
import { checkPostbackTemplate, postbacksAllowPrivateNetworks } from '@fb/shared/postbacks';
import { isWebhookEventType, WEBHOOK_EVENT_TYPES, WEBHOOK_EVENTS } from '@fb/shared/webhooks';
import { z } from 'zod';

export const MAX_WEBHOOKS = 20;
export const DELIVERY_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED'] as const;

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

const url = z
  .string()
  .trim()
  .superRefine((v, ctx) => {
    if (/[{}]/.test(v)) {
      ctx.addIssue({ code: 'custom', message: 'The URL cannot contain { or }' });
      return;
    }
    const r = checkPostbackTemplate(v, { allowPrivateNetworks: postbacksAllowPrivateNetworks() });
    if (!r.ok) ctx.addIssue({ code: 'custom', message: r.error });
  });

const events = z
  .array(z.string())
  .min(1, 'Choose at least one event')
  .max(WEBHOOK_EVENT_TYPES.length)
  .refine((v) => v.every(isWebhookEventType), 'Unknown event type')
  .transform((v) => [...new Set(v)].sort());

export const webhookInput = z
  .object({
    name: z.string().trim().min(1, 'Name the webhook').max(80),
    url,
    events,
    isActive: z.boolean().optional(),
  })
  .strict();

export const webhookPatch = webhookInput
  .partial()
  .extend({ rotateSecret: z.literal(true).optional() })
  .strict();

export function webhookView(
  w: WebhookEndpoint & { createdBy?: { name: string } | null },
  stats?: { sent: number; failed: number; pending: number; lastAt: Date | null },
) {
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    events: w.events,
    isActive: w.isActive,
    createdBy: w.createdBy?.name ?? null,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
    stats: stats ?? { sent: 0, failed: 0, pending: 0, lastAt: null },
  };
}

export function webhookDeliveryView(d: WebhookDelivery & { endpoint?: { name: string } | null }) {
  return {
    id: d.id,
    endpointId: d.endpointId,
    endpointName: d.endpoint?.name ?? null,
    eventType: d.eventType,
    isTest: d.isTest,
    status: d.status,
    body: d.body,
    attempts: d.attempts,
    nextAttemptAt: d.status === 'PENDING' ? d.nextAttemptAt : null,
    lastAttemptAt: d.lastAttemptAt,
    responseCode: d.responseCode,
    durationMs: d.durationMs,
    error: d.error,
    log: d.log,
    createdAt: d.createdAt,
  };
}

/** The event list for the form. */
export const webhookEventOptions = () =>
  WEBHOOK_EVENT_TYPES.map((key) => ({ key, description: WEBHOOK_EVENTS[key] }));
