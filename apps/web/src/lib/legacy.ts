/**
 * Refferq's conversion paths, retired in step 1.8. Sales, resets, refunds and chargebacks now come
 * from the trading platform as events (the connector, its webhook and sync, or staff entering one
 * by hand on the trader's page); the engine makes and reverses commissions and the connector
 * worker matures them. These answers tell old integrations where to go instead.
 */
import { NextResponse } from 'next/server';

const WHERE: Record<string, string> = {
  conversion:
    'Sales are received from the trading platform as events (connector webhook or sync). To add a missed sale, use Admin → Traders → Enter an event.',
  refund:
    'Refunds and chargebacks are received from the trading platform as events. To add a missed refund, use Admin → Traders → Enter an event.',
  mature:
    'Commissions mature automatically: the connector worker moves them from pending to ready when the hold ends.',
};

export function legacyConversionGone(kind: keyof typeof WHERE) {
  return NextResponse.json({ error: 'This endpoint was retired', instead: WHERE[kind] }, { status: 410 });
}

const REPORTS: Record<string, string> = {
  'saved-reports': 'Save report views on the Reports page (Saved views). Each staff member keeps their own.',
  'report-email':
    'Schedule a report on the Reports page (Schedule): it is emailed to you daily, weekly or monthly as CSV, XLSX or PDF (POST /api/admin/scheduled-reports).',
};

/** Refferq's report endpoints, retired in step 1.9 (they read Refferq's old referral tables). */
export function legacyReportGone(kind: keyof typeof REPORTS) {
  return NextResponse.json({ error: 'This endpoint was retired', instead: REPORTS[kind] }, { status: 410 });
}

const RETIRED = {
  referrals:
    'Hand-submitted leads were retired. Traders come from the trading platform and are listed in Admin → Traders.',
  'partner-referrals':
    'Hand-submitted leads were retired. Your traders and their purchases are on the Traders page (/api/affiliate/traders).',
  analytics:
    'Use the reports: Admin → Reports (/api/admin/reports) and the dashboard (/api/admin/dashboard).',
  'payouts-read':
    'Payments are listed in Admin → Payouts (/api/admin/payments and /api/admin/payment-cycles).',
  'partner-payouts':
    'Your payments and statement are at /api/affiliate/balance and /api/affiliate/statement.',
  transactions:
    'Purchases, refunds and chargebacks are platform events: see Admin → Traders, or Reports for totals.',
  programs:
    'Commission is set in Admin → Commission plans, payout rules in Admin → Payouts → Settings, and the attribution window per brand.',
  integration:
    'Use Admin → Integrations: platform connectors (Events API keys and webhook secrets) and API keys.',
  docs: 'The Events API is described by the API service at /openapi.json.',
  resources:
    'Resources became creatives (step 2.9): Admin → Creatives, at /api/admin/creatives (files are uploaded there).',
  'partner-resources':
    'Resources became creatives (step 2.9): the Creatives page, at /api/affiliate/creatives, with your link built in.',
} as const;

/** Refferq endpoints retired in step 2.1, with their old tables. Tells old callers where to go. */
export function legacyGone(kind: keyof typeof RETIRED) {
  return NextResponse.json(
    { error: 'This endpoint was retired', code: 'GONE', instead: RETIRED[kind] },
    { status: 410 },
  );
}
