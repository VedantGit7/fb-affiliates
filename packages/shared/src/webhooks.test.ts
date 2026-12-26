import { describe, expect, it } from 'vitest';
import {
  isWebhookEventType,
  sampleWebhookData,
  WEBHOOK_EVENT_TYPES,
  webhookBody,
  webhookSecretContext,
} from './webhooks';

describe('webhook events', () => {
  it('has a sample for every type, with an ISO time', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    for (const t of WEBHOOK_EVENT_TYPES) {
      const d = sampleWebhookData(t, now);
      expect(d.at, t).toBe(now.toISOString());
    }
    expect(sampleWebhookData('payment.on_hold').status).toBe('ON_HOLD');
    expect(sampleWebhookData('partner.reactivated').previous_status).toBe('SUSPENDED');
  });

  it('recognises only known types', () => {
    expect(isWebhookEventType('commission.created')).toBe(true);
    expect(isWebhookEventType('commission.deleted')).toBe(false);
    expect(isWebhookEventType('constructor')).toBe(false);
  });

  it('builds the body and the secret context', () => {
    const body = JSON.parse(webhookBody('evt_1', 'payment.sent', { a: 1 }, new Date('2026-12-01T10:00:00Z')));
    expect(body).toEqual({
      id: 'evt_1',
      type: 'payment.sent',
      created_at: '2026-12-01T10:00:00.000Z',
      data: { a: 1 },
    });
    expect(webhookSecretContext('x')).toBe('webhook:x');
  });
});
