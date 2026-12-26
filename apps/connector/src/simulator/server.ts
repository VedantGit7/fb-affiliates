/** Runs the Match-Trader simulator (development and tests only). */
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createAiSimulator } from './ai';
import { createAnalyticsSimulator } from './analytics';
import { createSimulator } from './app';
import { createAppsSimulator } from './apps';
import { createChatSimulator, createTelegramSimulator } from './chat';
import { createClamdSimulator } from './clamd';
import { createIdentitySimulator } from './identity';
import { createLeadsSimulator } from './leads';
import { createPayoutSimulator } from './payouts';
import { createS3Simulator } from './s3';
import { createStripeSimulator } from './stripe';
import { createTradeLockerSimulator } from './tradelocker';

if (process.env.NODE_ENV === 'production' && process.env.MT_SIM_ALLOW_PRODUCTION !== '1') {
  throw new Error('The Match-Trader simulator is for development and tests only');
}
const port = Number(process.env.MT_SIM_PORT ?? 4010);
const host = process.env.MT_SIM_HOST ?? '127.0.0.1';
const { app } = createSimulator({
  token: process.env.MT_SIM_TOKEN || 'sim-token',
  webhookUrl: process.env.MT_SIM_WEBHOOK_URL || null,
  webhookSecret: process.env.MT_SIM_WEBHOOK_SECRET || null,
});
// The payout providers' simulator (FIN-9) under /payouts
app.route('/payouts', createPayoutSimulator().app);
// The identity provider's simulator (Sumsub, ONB-5) under /identity
app.route('/identity', createIdentitySimulator().app);
// An S3 bucket (the S3 storage adapter) under /s3
app.route('/s3', createS3Simulator().app);
// Stripe's webhooks (EVT-8) under /stripe, TradeLocker's Brand API (MTR-8) under /tradelocker
app.route('/stripe', createStripeSimulator().app);
app.route('/tradelocker', createTradeLockerSimulator().app);
// Google Analytics, Plausible and Matomo (API-5) under /analytics
app.route('/analytics', createAnalyticsSimulator().app);
// Telegram's Bot API under /telegram, Slack and Discord webhooks under /chat (BEY-16)
app.route('/telegram', createTelegramSimulator().app);
app.route('/chat', createChatSimulator().app);
// Anthropic's Messages API for AI reports (AI-1, AI-2) under /ai
app.route('/ai', createAiSimulator().app);
// The third-party apps (APP-1): chat and tag-manager scripts, HubSpot's contacts API, under /apps
app.route('/apps', createAppsSimulator().app);
// Advertisers' lead systems, for forwarding leads (LEAD-2), under /advertiser
app.route('/advertiser', createLeadsSimulator().app);
// A stand-in for ClamAV's clamd on its own TCP port; /clamd/_sim switches it off and on
const clamd = createClamdSimulator();
const clamdPort = Number(process.env.CLAMD_SIM_PORT ?? 3311);
clamd.server.listen(clamdPort, host, () =>
  console.log(`[mt-simulator] clamd stand-in on ${host}:${clamdPort}`),
);
const clamdControl = new Hono();
clamdControl.get('/_sim/state', (c) => c.json(clamd.state));
clamdControl.post('/_sim/mode', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { down?: boolean };
  clamd.state.down = !!b.down;
  return c.json({ down: clamd.state.down });
});
app.route('/clamd', clamdControl);
serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[mt-simulator] listening on http://${host}:${info.port}`);
});
