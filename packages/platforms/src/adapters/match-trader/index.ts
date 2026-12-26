/**
 * Match-Trader (Match-Trade Technologies): the platform Funded Beyond sells challenges on.
 *
 * What the public documentation says (checked 2026-12-04; see docs/PROJECT.md, MTR-1):
 * - Broker API v2 has no webhooks; it pushes over gRPC streams. The legacy Broker API and the
 *   CRM-API send "CRM events" webhooks (envelope: messageType, eventType, body, id, timestamp).
 * - The only marketing-source field seen in payloads is `leadDetails.source` (account updates)
 *   and `accountInfo.leadDetails.source` (deposits). A v2 trading account has free-text `remarks`.
 * - Registration-page query parameters are not documented.
 * So the hand-off below is a best guess until a sandbox confirms it: the click goes in our own
 * parameters and in standard UTM parameters (most likely to land in the lead source). Each
 * connector can override it in its settings without a code change.
 *
 * Record shapes, REST paths and the webhook signature are in ./records.ts (partly assumed).
 */
import { connectorAttributionFields } from '../../attribution';
import type { PlatformAdapter } from '../../types';
import { createMatchTraderPromoCodes, createMatchTraderSync, verifyMatchTraderWebhook } from './client';
import { MT_ATTRIBUTION_FIELDS, mapWebhook } from './map';

export const matchTrader: PlatformAdapter = {
  key: 'match_trader',
  name: 'Match-Trader',
  description: 'Match-Trader prop platform and CRM (challenge purchases, accounts, payouts)',
  kind: 'trading_platform',
  ingestion: ['webhook', 'poll'],
  defaultHandoff: {
    hosts: [], // the brand's Match-Trader client-office domain, set on the connector
    params: {
      fbp_cid: '{click_id}',
      fbp_ref: '{ref}',
      utm_source: 'partners',
      utm_medium: 'affiliate',
      utm_campaign: '{ref}',
      utm_content: '{click_id}',
    },
  },
  attributionFields: MT_ATTRIBUTION_FIELDS,
  verified: false,
  credentialFields: ['apiToken', 'webhookSecret'],
  normalize: (payload, ctx) =>
    mapWebhook(payload, connectorAttributionFields(ctx?.settings, MT_ATTRIBUTION_FIELDS)),
  verifyWebhook: verifyMatchTraderWebhook,
  createSync: createMatchTraderSync,
  createPromoCodes: createMatchTraderPromoCodes,
};

export { MatchTraderClient, MatchTraderError, signMatchTraderWebhook } from './client';
export * from './map';
export type * from './records';
