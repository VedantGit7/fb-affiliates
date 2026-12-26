/**
 * The Events API request and response shapes (SPEC EVT-1..3). snake_case, money in whole cents.
 * The OpenAPI document at /openapi.json is generated from these.
 */
import { EVENT_TYPES } from '@fb/platforms';
import { z } from '@hono/zod-openapi';

const Id = z.string().trim().min(1).max(128);
const Cents = z.number().int().min(0).max(100_000_000_000);

export const EventSchema = z
  .object({
    type: z.enum(EVENT_TYPES).openapi({ example: 'PURCHASE' }),
    id: Id.openapi({
      description: 'Your ID for this event; sending it again is safe (idempotent).',
      example: 'ord_1001',
    }),
    occurred_at: z.iso.datetime({ offset: true }).openapi({ example: '2026-12-04T10:15:00Z' }),
    trader: z.object({
      id: Id.openapi({ description: 'The trader’s ID on the trading platform.', example: 'mt_acc_42' }),
      email: z.email().max(254).optional().openapi({ description: 'Stored only as a hash.' }),
      country: z
        .string()
        .regex(/^[A-Za-z]{2}$/)
        .optional()
        .openapi({ example: 'GB' }),
      name: z
        .string()
        .max(200)
        .optional()
        .openapi({ description: 'Only compared, as a hash, with the partner’s name (self-referral).' }),
    }),
    client: z
      .object({
        ip: z.union([z.ipv4(), z.ipv6()]).optional().openapi({ description: 'The buyer’s IP.' }),
        user_agent: z.string().max(1000).optional(),
        device_id: z
          .string()
          .max(256)
          .optional()
          .openapi({ description: 'A device ID from your site, e.g. a browser fingerprint.' }),
        country: z
          .string()
          .regex(/^[A-Za-z]{2}$/)
          .optional()
          .openapi({ description: 'Country of the payment (card issuer or billing).' }),
        payment_fingerprint: z
          .string()
          .max(256)
          .optional()
          .openapi({ description: 'Card fingerprint, wallet address or payer email.' }),
        proxy: z.boolean().optional().openapi({ description: 'You found a VPN or proxy.' }),
      })
      .optional()
      .openapi({
        description: 'What you saw of the buyer, for fraud checks. Kept only as keyed hashes, never as sent.',
      }),
    click_id: z.string().max(64).optional().openapi({ description: 'From the site script (fbp_cid).' }),
    referral_code: z.string().max(64).optional().openapi({ description: 'Partner code (fbp_ref).' }),
    promo_code: z.string().max(64).optional(),
    friend_token: z.string().max(80).optional().openapi({
      description: 'Refer a friend: the signed value from the site script (fbp_friend), as it is.',
    }),
    friend_code: z.string().max(64).optional().openapi({
      description: 'A trader’s refer-a-friend code the buyer typed, if not sent as promo_code.',
    }),
    attribution_key: z
      .string()
      .max(2048)
      .optional()
      .openapi({ description: 'A raw value that holds the click, e.g. "fbp_cid=…&fbp_ref=…".' }),
    product: z.object({ id: Id.optional(), name: z.string().max(200).optional() }).optional(),
    offer: z
      .object({
        id: z.string().max(40).optional().openapi({
          description:
            'The offer the result is for, as shown in the advertiser’s offer list. Optional when the trader came by an offer link (the click names it).',
        }),
        goal: z.string().max(40).optional().openapi({
          description:
            'The goal reached, by its key (e.g. "ftd"). Without it, the offer’s first goal for this event type.',
        }),
      })
      .optional()
      .openapi({ description: 'Advertisers only (network mode): the offer and goal this result is for.' }),
    trading_account: z
      .object({
        id: Id,
        stage: z.enum(['PHASE_1', 'PHASE_2', 'FUNDED']).optional(),
        status: z.enum(['ACTIVE', 'PASSED', 'FAILED', 'CLOSED']).optional(),
        product_id: Id.optional(),
        opened_at: z.iso.datetime({ offset: true }).optional(),
      })
      .optional(),
    order_id: Id.optional().openapi({ description: 'For REFUND and CHARGEBACK: the purchase’s id.' }),
    amount_cents: Cents.optional().openapi({ description: 'Amount paid, tax included.', example: 49900 }),
    discount_cents: Cents.optional(),
    tax_cents: Cents.optional(),
    fee_cents: Cents.optional().openapi({
      description:
        'For PURCHASE and RESET: the payment processing fee, if known. A commission plan can take it off the RevShare base.',
      example: 1450,
    }),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional()
      .openapi({ example: 'USD' }),
    payment_method: z.string().max(64).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((e, ctx) => {
    if (e.amount_cents != null && !e.currency) {
      ctx.addIssue({ code: 'custom', path: ['currency'], message: 'required with amount_cents' });
    }
    if ((e.type === 'REFUND' || e.type === 'CHARGEBACK') && !e.order_id) {
      ctx.addIssue({ code: 'custom', path: ['order_id'], message: `required for ${e.type}` });
    }
    if ((e.tax_cents ?? 0) > (e.amount_cents ?? 0) && e.tax_cents) {
      ctx.addIssue({ code: 'custom', path: ['tax_cents'], message: 'cannot be more than amount_cents' });
    }
    if (e.fee_cents != null && (e.amount_cents == null || e.fee_cents > e.amount_cents)) {
      ctx.addIssue({
        code: 'custom',
        path: ['fee_cents'],
        message: 'needs amount_cents and cannot be more than it',
      });
    }
  })
  .openapi('Event');

export type EventIn = z.infer<typeof EventSchema>;

export const EventsRequestSchema = z
  .object({ events: z.array(EventSchema).min(1).max(100) })
  .openapi('EventsRequest');

export const EventResultSchema = z
  .object({
    id: z.string(),
    event_id: z.string().openapi({ description: 'Our ID for the stored event.' }),
    duplicate: z.boolean(),
    status: z.enum(['RECEIVED', 'PROCESSED', 'UNATTRIBUTED', 'IGNORED', 'FAILED']),
    affiliate_id: z.string().nullable(),
    message: z.string().nullable(),
  })
  .openapi('EventResult');

export const EventsResponseSchema = z
  .object({ results: z.array(EventResultSchema) })
  .openapi('EventsResponse');

export const ErrorSchema = z
  .object({
    error: z.string(),
    message: z.string(),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .openapi('Error');
