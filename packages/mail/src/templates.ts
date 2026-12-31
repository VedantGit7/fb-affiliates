/**
 * The system emails (SPEC COMM-1, core set). Each has a key, who gets it, whether the partner can
 * turn it off (a PRT-9 email choice) and sample data for previews. Wording is plain and short.
 *
 * Categories:
 * - security: sign-in codes, password and invite links, payout account changes. Always sent at
 *   once; the data (codes, links) is never stored.
 * - account: application, status and payment emails. Always sent.
 * - a partner email choice (new_trader, new_commission, commission_reversed): sent unless the
 *   partner turned it off.
 *
 * The texts here are English; tr() puts them in the recipient's language when that language is
 * switched on and has a translation (@fb/i18n mail.json).
 *
 * Staff can change the wording per language (COMM-1 editor, email_templates): the subject,
 * heading, paragraphs, button label and note, with {placeholders} from the email's data (see
 * templateVars). Facts, codes and the button's link always come from here.
 *
 * Most emails also make an in-app notification (COMM-3, PRT-16): see NOTICES.
 */

import type { Translate } from '@fb/i18n';
import { mailTranslate } from '@fb/i18n/server';
import { formatMoney, isCurrency } from '@fb/shared/currencies';
import type { NotificationCategory } from '@fb/shared/notifications';
import type { PartnerNotification } from '@fb/shared/partners';
import type { EmailContent } from './layout';

export type EmailCategory = 'security' | 'account' | PartnerNotification;

interface Ctx {
  appUrl: string;
  /** Into the language the email is written in; staff emails are in English */
  tr: Translate;
}

export interface TemplateDef<D = Record<string, unknown>> {
  key: string;
  label: string;
  description: string;
  audience: 'partner' | 'staff' | 'anyone';
  category: EmailCategory;
  sample: D;
  /** The wording is written for each message (Partner news), not in the wording editor */
  ownWording?: boolean;
  render(d: D, ctx: Ctx): EmailContent;
}

/** An amount in minor units of its currency (cents, satoshi…): "$1,250.00", "0.002 BTC", "¥1,250". */
const usd = (cents: unknown, currency: unknown = 'USD') => {
  const code = String(currency || 'USD').toUpperCase();
  return formatMoney(Math.trunc(Number(cents ?? 0)), isCurrency(code) ? code : 'USD');
};
const day = (iso: unknown, locale = 'en') => {
  const d = new Date(String(iso ?? ''));
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString(locale === 'en' ? 'en-GB' : locale, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      });
};
const str = (v: unknown) => (v == null ? '' : String(v));
const first = (name: unknown, tr: Translate = mailTranslate('en')) =>
  str(name).trim().split(/\s+/)[0] || tr('there');

function def<D extends Record<string, unknown>>(t: TemplateDef<D>): TemplateDef {
  return t as unknown as TemplateDef;
}

export const TEMPLATES: readonly TemplateDef[] = [
  // ── Security ──
  def({
    key: 'sign_in_code',
    label: 'Sign-in code',
    description: 'The 6-digit code for signing in by email (partners without two-step sign-in).',
    audience: 'partner',
    category: 'security',
    sample: { code: '123456' },
    render: (d, { tr }) => ({
      subject: tr('{code} is your Funded Beyond Partners code', { code: str(d.code) }),
      heading: tr('Your sign-in code'),
      paragraphs: [tr('Enter this code to continue. It expires in 10 minutes.')],
      code: str(d.code),
      note: tr('If you did not ask for it, you can ignore this email.'),
    }),
  }),
  def({
    key: 'password_reset',
    label: 'Password reset',
    description: 'A link to choose a new password, valid for 1 hour.',
    audience: 'anyone',
    category: 'security',
    sample: { url: 'https://partners.example/reset-password?token=sample' },
    render: (d, { tr }) => ({
      subject: tr('Reset your Funded Beyond Partners password'),
      heading: tr('Reset your password'),
      paragraphs: [
        tr(
          'Someone asked to reset the password for your account. If it was you, use the button below. The link expires in 1 hour.',
        ),
      ],
      action: { label: tr('Reset password'), url: str(d.url) },
      note: tr('If you did not ask for this, ignore this email: your password stays as it is.'),
    }),
  }),
  def({
    key: 'staff_invite',
    label: 'Staff invitation',
    description:
      'Sent to new staff to choose a password; then they set up two-step sign-in. {hours}: how long the link works, the same setting as partner invitations (Partners → Invited).',
    audience: 'staff',
    category: 'security',
    sample: { url: 'https://partners.example/reset-password?token=sample&invite=1', hours: 72 },
    render: (d) => {
      const hours = Math.max(1, Math.trunc(Number(d.hours)) || 1);
      return {
        subject: "You're invited to the Funded Beyond Partners back office",
        heading: 'Set up your staff account',
        paragraphs: [
          `You have been given a staff account for Funded Beyond Partners. Use the button below to choose your password; the link works for ${hours} ${hours === 1 ? 'hour' : 'hours'} (ask for a new invite if it has run out).`,
          'After signing in you will be asked to turn on two-step sign-in.',
        ],
        action: { label: 'Choose a password', url: str(d.url) },
      };
    },
  }),
  def({
    key: 'advertiser_invite',
    label: 'Advertiser login invitation',
    description:
      'Sent to an advertiser’s contact when staff give them a login to the advertiser portal, to choose a password. {hours}: how long the link works, the same setting as partner invitations (Partners → Invited).',
    audience: 'anyone',
    category: 'security',
    sample: {
      url: 'https://partners.example/reset-password?token=sample&invite=advertiser',
      advertiser: 'Acme Trading',
      hours: 72,
    },
    render: (d, { tr }) => ({
      subject: tr('Your advertiser login for Funded Beyond Partners'),
      heading: tr('Set up your advertiser login'),
      paragraphs: [
        tr('You have been given a login to see the results and invoices of {advertiser}.', {
          advertiser: str(d.advertiser) || tr('your company'),
        }),
        tr(
          'Use the button below to choose your password. The link works for {hours, plural, one {# hour} other {# hours}}; ask your contact for a new one if it has run out.',
          { hours: Math.max(1, Math.trunc(Number(d.hours)) || 1) },
        ),
      ],
      action: { label: tr('Choose a password'), url: str(d.url) },
    }),
  }),
  def({
    key: 'system_alert',
    label: 'System alert',
    description:
      'Sent to staff who can see System health when a part stops, falls behind or works again, and when the nightly check finds a difference.',
    audience: 'staff',
    category: 'account',
    sample: {
      name: 'Alex Staff',
      title: 'Worker: Stopped answering 4 minutes ago',
      detail: 'Open System health to see what it means for partners.',
      resolved: false,
    },
    render: (d, { appUrl }) => ({
      subject: `${d.resolved ? 'Solved' : 'Attention'}: ${str(d.title)}`,
      heading: d.resolved ? 'A problem is solved' : 'Something needs attention',
      paragraphs: [`Hi ${first(d.name)},`, str(d.title), str(d.detail)],
      action: { label: 'Open System health', url: `${appUrl}/admin/system` },
    }),
  }),
  def({
    key: 'staff_digest',
    label: 'Daily summary for staff',
    description:
      'Once a day, at the hour each staff member chose on their Notifications page: what waits for them (applications, documents, payments to approve and to send, held sales, plan changes, tasks due), only what their role and data scope cover. Not sent on a day when nothing waits.',
    audience: 'staff',
    category: 'account',
    sample: {
      name: 'Alex Staff',
      date: '2026-12-31',
      sections: [
        {
          brand: null,
          items: [
            { label: 'Applications to decide', count: 3 },
            { label: 'Documents to review', count: 2 },
            { label: 'Payments to approve', count: 5 },
          ],
        },
      ],
    },
    render: (d, { appUrl }) => {
      const sections = (Array.isArray(d.sections) ? d.sections : []) as {
        brand?: string | null;
        items?: { label?: unknown; count?: unknown }[];
      }[];
      const several = sections.length > 1;
      const facts = sections.flatMap((s) =>
        (s.items ?? []).map(
          (i) =>
            [several && s.brand ? `${s.brand}: ${str(i.label)}` : str(i.label), str(i.count)] as [
              string,
              string,
            ],
        ),
      );
      const total = facts.reduce((n, f) => n + (Number(f[1]) || 0), 0);
      return {
        subject: `${total} ${total === 1 ? 'thing waits' : 'things wait'} for you in the back office`,
        heading: 'Your daily summary',
        paragraphs: [
          `Hi ${first(d.name)}, this is what waits for you today${d.date ? ` (${day(d.date)})` : ''}.`,
          'You get this email because you turned it on under Notifications; turn it off there, or choose another hour.',
        ],
        facts,
        action: { label: 'Open the back office', url: `${appUrl}/admin` },
      };
    },
  }),
  def({
    key: 'task_reminder',
    label: 'Task reminder',
    description: 'Sent to the staff member a partner task is assigned to, at its reminder time (once).',
    audience: 'staff',
    category: 'account',
    sample: {
      name: 'Alex Staff',
      title: 'Call about the May campaign',
      partner: 'Jane Partner (JANE10)',
      dueAt: '2026-12-12T09:00:00Z',
      affiliateId: 'sample',
    },
    render: (d, { appUrl }) => ({
      subject: `Reminder: ${str(d.title)}`,
      heading: 'A task is due',
      paragraphs: [`Hi ${first(d.name)}, this is the reminder you asked for.`],
      facts: [
        ['Task', str(d.title)],
        ['Partner', str(d.partner)],
        ...(d.dueAt ? ([['Due', day(d.dueAt)]] as [string, string][]) : []),
      ],
      action: {
        label: 'Open the partner',
        url: `${appUrl}/admin/partners/${encodeURIComponent(str(d.affiliateId))}?tab=notes`,
      },
    }),
  }),
  def({
    key: 'scheduled_report',
    label: 'Scheduled report',
    description:
      'Sent to a staff member on the schedule they set in Reports, with the report attached (CSV, XLSX or PDF).',
    audience: 'staff',
    category: 'account',
    sample: {
      name: 'Alex Staff',
      reportName: 'Monday partner results',
      title: 'Partner performance',
      period: 'Last week (2026-12-07 to 2026-12-13, UTC)',
      rows: 42,
      format: 'XLSX',
      fileName: 'monday-partner-results-2026-12-14.xlsx',
      url: '/admin/reports?report=affiliates&period=lastWeek',
    },
    render: (d, { appUrl }) => {
      const path = str(d.url);
      return {
        subject: `Your report: ${str(d.reportName)}`,
        heading: str(d.reportName),
        paragraphs: [
          `Hi ${first(d.name)}, here is the report you scheduled${d.fileName ? `, attached as ${str(d.fileName)}` : ''}.`,
        ],
        facts: [
          ['Report', str(d.title)],
          ['Period', str(d.period)],
          ['Rows', str(d.rows)],
          ['File', str(d.format)],
        ],
        action: {
          label: 'Open in Reports',
          url: `${appUrl}${path.startsWith('/admin/reports') ? path : '/admin/reports'}`,
        },
        note: 'Built with your access when it was sent. You can download it again from Reports → Scheduled for 30 days, or change the schedule there.',
      };
    },
  }),
  def({
    key: 'ai_summary',
    label: 'AI summary',
    description:
      'A scheduled AI summary of a report (AI reports → Summaries), sent to the staff chosen for it. Only sent when every number in it matched the report.',
    audience: 'staff',
    category: 'account',
    sample: {
      name: 'Alex Staff',
      summaryName: 'Monday countries',
      title: 'Countries',
      period: 'Last week (2026-12-07 to 2026-12-13)',
      text: 'In Last week (2026-12-07 to 2026-12-13), first purchases came to 70 (-30.0% against the period before). The largest part came from ES [R1], with 40 first purchases.',
      figures: [
        ['First purchases', '70 (-30.0%)'],
        ['Net sales', '$1,234.56 (-17.7%)'],
      ],
      url: '/admin/ai?tab=summaries',
    },
    render: (d, { appUrl }) => {
      const path = str(d.url);
      const figures = Array.isArray(d.figures)
        ? (d.figures as unknown[])
            .filter((f): f is [unknown, unknown] => Array.isArray(f) && f.length === 2)
            .map(([a, b]) => [str(a), str(b)] as [string, string])
        : [];
      return {
        subject: `AI summary: ${str(d.summaryName)}`,
        heading: str(d.summaryName),
        paragraphs: [
          `Hi ${first(d.name)}, here is the summary of ${str(d.title)} for ${str(d.period)}.`,
          str(d.text),
        ],
        facts: figures,
        action: {
          label: 'See the figures and the rows',
          url: `${appUrl}${path.startsWith('/admin/ai') ? path : '/admin/ai'}`,
        },
        note: 'Written by AI from the report’s totals; every number in it was checked against the report. Rows are cited as [R1], [R2]: open the link to see them.',
      };
    },
  }),
  def({
    key: 'partner_invite',
    label: 'Partner invitation',
    description:
      'Sent when staff add a partner by hand (or send the invitation again), so the partner chooses their own password. {hours}: how long the link works, set on the Partners page.',
    audience: 'partner',
    category: 'security',
    sample: { url: 'https://partners.example/reset-password?token=sample&invite=partner', hours: 72 },
    render: (d, { tr }) => ({
      subject: tr('Your Funded Beyond partner account is ready'),
      heading: tr('Welcome to Funded Beyond Partners'),
      paragraphs: [
        tr(
          'Our team has opened a partner account for you. Use the button below to choose your password; the link works for {hours, plural, one {# hour} other {# hours}}.',
          { hours: Math.max(1, Math.trunc(Number(d.hours)) || 1) },
        ),
        tr('If it has expired, use “Forgot password” on the sign-in page to get a new one.'),
      ],
      action: { label: tr('Choose a password'), url: str(d.url) },
    }),
  }),
  def({
    key: 'password_link_by_staff',
    label: 'New password link sent by staff',
    description:
      'Sent when staff use “Send a new password link” on a partner’s sign-in check (6.71), for someone who has a password but cannot get in. {hours}: how long the link works, the same setting as invitations (Partners → Invited).',
    audience: 'partner',
    category: 'security',
    sample: { url: 'https://partners.example/reset-password?token=sample&invite=staff_reset', hours: 72 },
    render: (d, { tr }) => ({
      subject: tr('Choose a new password for Funded Beyond Partners'),
      heading: tr('Choose a new password'),
      paragraphs: [
        tr(
          'Our team sent you this link so you can choose a new password and sign in again. The link works for {hours, plural, one {# hour} other {# hours}}, and only the newest link works.',
          { hours: Math.max(1, Math.trunc(Number(d.hours)) || 1) },
        ),
        tr('Then sign in with the email address this message was sent to, typed exactly as it is here.'),
      ],
      action: { label: tr('Choose a new password'), url: str(d.url) },
      note: tr('If you did not ask for this, you can ignore this email: your password stays as it is.'),
    }),
  }),
  def({
    key: 'partner_invite_reminder',
    label: 'Partner invitation reminder',
    description:
      'Sent once to a partner who has not chosen a password yet, shortly before the link in their invitation stops working (Partners → Invited sets when, or turns it off). {hours}: about how many hours the link still works. It is the same link as in the invitation.',
    audience: 'partner',
    // Carries the password link, so it is sent at once and its link is not stored
    category: 'security',
    sample: {
      name: 'Alex Morgan',
      url: 'https://partners.example/reset-password?token=sample&invite=partner',
      hours: 24,
    },
    render: (d, { tr }) => ({
      subject: tr('Reminder: choose your Funded Beyond partner password'),
      heading: tr('Your partner account is waiting'),
      paragraphs: [
        tr('Hi {name},', { name: first(d.name, tr) }),
        tr(
          'You have not chosen a password for your Funded Beyond partner account yet. The link in your invitation works for about {hours, plural, one {# more hour} other {# more hours}}; use the button below before then.',
          { hours: Math.max(1, Math.trunc(Number(d.hours)) || 1) },
        ),
        tr('If it has expired, use “Forgot password” on the sign-in page to get a new one.'),
      ],
      action: { label: tr('Choose a password'), url: str(d.url) },
    }),
  }),
  def({
    key: 'team_invite',
    label: 'Team member invitation',
    description:
      'Sent when a partner adds a team member to their account, so the member chooses their own password. {hours}: how long the link works, the same setting as partner invitations (Partners → Invited).',
    audience: 'partner',
    category: 'security',
    sample: {
      url: 'https://partners.example/reset-password?token=sample&invite=team',
      account: 'Acme Media',
      hours: 72,
    },
    render: (d, { tr }) => ({
      subject: d.account
        ? tr("You're invited to {account} on Funded Beyond Partners", { account: str(d.account) })
        : tr("You're invited to a partner account on Funded Beyond Partners"),
      heading: tr('Join your team’s partner account'),
      paragraphs: [
        tr(
          '{account} added you as a team member on Funded Beyond Partners. Use the button below to choose your password; the link works for {hours, plural, one {# hour} other {# hours}}.',
          {
            account: str(d.account) || tr('A partner'),
            hours: Math.max(1, Math.trunc(Number(d.hours)) || 1),
          },
        ),
        tr(
          'You will see what the account owner lets you use. If the link has expired, use “Forgot password” on the sign-in page.',
        ),
      ],
      action: { label: tr('Choose a password'), url: str(d.url) },
    }),
  }),
  def({
    key: 'telegram_connected',
    label: 'Telegram connected',
    description:
      'Sent when a Telegram chat is connected to a partner account, so one the partner did not connect is noticed.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', username: 'alexmorgan', at: '2026-12-12T09:00:00Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Telegram was connected to your partner account'),
      heading: tr('Telegram connected'),
      paragraphs: [
        d.username
          ? tr(
              'Hi {name}, the Telegram account @{username} now gets your notifications and can ask the bot for your balance and results.',
              { name: first(d.name, tr), username: str(d.username) },
            )
          : tr(
              'Hi {name}, a Telegram account now gets your notifications and can ask the bot for your balance and results.',
              { name: first(d.name, tr) },
            ),
        tr(
          'If this was not you, disconnect it in your settings, sign out your other devices and change your password.',
        ),
      ],
      action: { label: tr('Open my settings'), url: `${appUrl}/affiliate/settings#notifications` },
    }),
  }),
  def({
    key: 'payout_account_added',
    label: 'Payout method added',
    description:
      'Sent whenever a payout method is added, so a change the partner did not make is noticed. A method added after the first has a link to confirm it: payments to it wait until it is confirmed.',
    audience: 'partner',
    category: 'security',
    sample: {
      preview: 'USDT (TRC-20) ····9Xk2',
      heldUntil: '2026-12-09T10:00:00Z',
      confirmUrl: 'https://partners.example/affiliate/payouts?confirm=sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject: d.confirmUrl
        ? tr('Confirm the payout method added to your partner account')
        : tr('A payout method was added to your partner account'),
      heading: d.confirmUrl ? tr('Confirm your new payout method') : tr('New payout method added'),
      paragraphs: [
        tr('{preview} was added to your Funded Beyond partner account.', { preview: str(d.preview) }),
        ...(d.confirmUrl
          ? [
              tr(
                'If it was you, confirm it with the button below. Payments to it wait until you do. The link works for 7 days.',
              ),
            ]
          : []),
        ...(d.heldUntil
          ? [
              tr('For your security, payments to it are held until {heldUntil}.', {
                heldUntil: day(d.heldUntil, tr.locale),
              }),
            ]
          : []),
        tr('If you did not add it, do not confirm it: contact us straight away and change your password.'),
      ],
      action: d.confirmUrl
        ? { label: tr('Confirm payout method'), url: str(d.confirmUrl) }
        : { label: tr('See your payout methods'), url: `${appUrl}/affiliate/payouts` },
    }),
  }),

  // ── Account ──
  def({
    key: 'application_received',
    label: 'Application received',
    description: 'Sent when someone applies to the partner program (not when approval is automatic).',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan' },
    render: (d, { tr }) => ({
      subject: tr('We received your Funded Beyond partner application'),
      heading: tr('Thanks for applying, {name}', { name: first(d.name, tr) }),
      paragraphs: [
        tr(
          'We have your application to the Funded Beyond partner program. Our team reviews every application, usually within two working days.',
        ),
        tr('We will email you as soon as it is decided.'),
      ],
    }),
  }),
  def({
    key: 'partner_approved',
    label: 'Application approved',
    description: 'Sent when a partner account becomes active for the first time.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', referralCode: 'ALEX2026' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Welcome to the Funded Beyond partner program'),
      heading: tr("You're in, {name}", { name: first(d.name, tr) }),
      paragraphs: [
        tr(
          'Your partner account is active. Sign in to get your tracking links, promo codes and banners, and to add a payout method.',
        ),
      ],
      facts: d.referralCode ? [[tr('Your partner code'), str(d.referralCode)]] : undefined,
      action: { label: tr('Sign in'), url: `${appUrl}/login` },
    }),
  }),
  def({
    key: 'partner_rejected',
    label: 'Application declined',
    description: 'Sent when an application is rejected. The reason staff entered is not included.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan' },
    render: (d, { tr }) => ({
      subject: tr('Your Funded Beyond partner application'),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        tr(
          'Thank you for applying to the Funded Beyond partner program. We are not able to approve your application at this time.',
        ),
      ],
    }),
  }),
  def({
    key: 'sub_application',
    label: 'Sub-affiliate applied',
    description:
      'Sent to a partner when someone applies through their sub or invite link and partners may approve their own sub-affiliates.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', subName: 'Sam Rivera', appliedAt: '2026-12-01T09:30:00Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Someone applied to join under you'),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        tr(
          '{sub} applied to join the partner program through your link. You can approve or decline the application on your Sub-affiliates page.',
          { sub: str(d.subName) },
        ),
      ],
      facts: [[tr('Applied'), day(d.appliedAt, tr.locale)]],
      action: { label: tr('Review the application'), url: `${appUrl}/affiliate/subs` },
    }),
  }),
  def({
    key: 'split_changed',
    label: 'Share with master changed',
    description:
      'Sent to a sub-affiliate when the partner who brought them in changes the share of their commission that goes to that partner.',
    audience: 'partner',
    category: 'account',
    sample: {
      name: 'Sam Rivera',
      masterName: 'Alex Morgan',
      masterCode: 'ALEX-1A2B',
      before: '5',
      after: '10',
      at: '2026-12-01T09:30:00Z',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your commission share with {master} changed', { master: str(d.masterName) }),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        d.after
          ? tr(
              'From now on, {percent}% of every commission you earn goes to {master}, who brought you into the program. You keep the rest, and Funded Beyond pays the same in total.',
              { percent: str(d.after), master: str(d.masterName) },
            )
          : tr('From now on, {master} takes no share of your commission: you keep all of it.', {
              master: str(d.masterName),
            }),
        tr('Commissions you earned before this change are not affected.'),
      ],
      facts: [
        [tr('Before'), d.before ? `${str(d.before)}%` : tr('No share')],
        [tr('Now'), d.after ? `${str(d.after)}%` : tr('No share')],
        [tr('From'), day(d.at, tr.locale)],
      ],
      action: { label: tr('See your sub-affiliate details'), url: `${appUrl}/affiliate/subs` },
    }),
  }),
  def({
    key: 'promo_code_approved',
    label: 'Promo code approved',
    description:
      'Sent to the partner who asked for a promo code when staff approve it (6.70). {forName}: the sub-affiliate it is for, when a master asked for one of them.',
    audience: 'partner',
    category: 'account',
    sample: {
      name: 'Alex Morgan',
      code: 'ALEX20',
      discount: '20%',
      forName: null,
      startsAt: null,
      expiresAt: '2027-03-31T00:00:00Z',
      maxUses: null,
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your promo code {code} is approved', { code: str(d.code) }),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        d.forName
          ? tr('The promo code {code} you asked for {sub} is approved and live.', {
              code: str(d.code),
              sub: str(d.forName),
            })
          : tr(
              'The promo code {code} you asked for is approved and live. Traders who use it are credited to you.',
              { code: str(d.code) },
            ),
        tr('Staff may have changed the discount or dates: the details below are the ones that apply.'),
      ],
      facts: [
        [tr('Code'), str(d.code)],
        [tr('Discount'), str(d.discount)],
        ...(d.startsAt ? [[tr('Starts'), day(d.startsAt, tr.locale)] as [string, string]] : []),
        [tr('Ends'), d.expiresAt ? day(d.expiresAt, tr.locale) : tr('No end date')],
        [tr('Uses'), d.maxUses ? str(d.maxUses) : tr('No limit')],
      ],
      action: { label: tr('See your promo codes'), url: `${appUrl}/affiliate/promo-codes` },
    }),
  }),
  def({
    key: 'promo_code_declined',
    label: 'Promo code declined',
    description:
      'Sent to the partner who asked for a promo code when staff decline it (6.70). {reason}: what staff wrote for the partner.',
    audience: 'partner',
    category: 'account',
    sample: {
      name: 'Alex Morgan',
      code: 'FREEMONEY',
      reason: 'Please choose a code without promises of profit.',
      forName: null,
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your promo code {code} was declined', { code: str(d.code) }),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        d.forName
          ? tr('The promo code {code} you asked for {sub} was not approved.', {
              code: str(d.code),
              sub: str(d.forName),
            })
          : tr('The promo code {code} you asked for was not approved.', { code: str(d.code) }),
        ...(d.reason ? [tr('Reason: {reason}', { reason: str(d.reason) })] : []),
        tr('You can ask for another code at any time.'),
      ],
      action: { label: tr('Ask for another code'), url: `${appUrl}/affiliate/promo-codes` },
    }),
  }),
  def({
    key: 'promo_code_given',
    label: 'Promo code from your master',
    description:
      'Sent to a sub-affiliate when the partner who brought them in makes a promo code for them and it goes live (6.70).',
    audience: 'partner',
    category: 'account',
    sample: {
      name: 'Sam Rivera',
      byName: 'Alex Morgan',
      code: 'SAM-10',
      discount: '10%',
      startsAt: null,
      expiresAt: '2027-03-31T00:00:00Z',
      maxUses: 100,
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('You have a new promo code: {code}', { code: str(d.code) }),
      heading: tr('Hello {name}', { name: first(d.name, tr) }),
      paragraphs: [
        tr('{master} made the promo code {code} for you. Traders who use it are credited to you.', {
          master: str(d.byName),
          code: str(d.code),
        }),
      ],
      facts: [
        [tr('Code'), str(d.code)],
        [tr('Discount'), str(d.discount)],
        ...(d.startsAt ? [[tr('Starts'), day(d.startsAt, tr.locale)] as [string, string]] : []),
        [tr('Ends'), d.expiresAt ? day(d.expiresAt, tr.locale) : tr('No end date')],
        [tr('Uses'), d.maxUses ? str(d.maxUses) : tr('No limit')],
      ],
      action: { label: tr('See your promo codes'), url: `${appUrl}/affiliate/promo-codes` },
    }),
  }),
  def({
    key: 'partner_suspended',
    label: 'Account suspended',
    description: 'Sent when a partner account is suspended.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan' },
    render: (_d, { tr }) => ({
      subject: tr('Your Funded Beyond partner account is suspended'),
      heading: tr('Your account is suspended'),
      paragraphs: [
        tr(
          'Your partner account has been suspended, and your links have stopped tracking. Contact your affiliate manager or our support team for details.',
        ),
      ],
    }),
  }),
  def({
    key: 'partner_reactivated',
    label: 'Account reactivated',
    description: 'Sent when a suspended partner account is active again.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan' },
    render: (_d, { appUrl, tr }) => ({
      subject: tr('Your Funded Beyond partner account is active again'),
      heading: tr('Your account is active again'),
      paragraphs: [tr('Your partner account is active again, and your links are tracking.')],
      action: { label: tr('Sign in'), url: `${appUrl}/login` },
    }),
  }),
  def({
    key: 'partner_terminated',
    label: 'Account closed',
    description: 'Sent when a partner account is closed for good.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan' },
    render: (_d, { tr }) => ({
      subject: tr('Your Funded Beyond partner account is closed'),
      heading: tr('Your account is closed'),
      paragraphs: [
        tr(
          'Your partner account has been closed, and your links have stopped tracking. Contact our support team if you have questions about earnings already made.',
        ),
      ],
    }),
  }),
  def({
    key: 'document_approved',
    label: 'Document approved',
    description: 'Sent when staff approve a document the partner uploaded.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', document: 'Tax form (W-8BEN)', expiresAt: '2029-12-31T23:59:59Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('We approved your {document}', { document: tr(str(d.document)) }),
      heading: tr('Document approved'),
      paragraphs: [
        d.expiresAt
          ? tr('Your {document} is approved. It is valid until {date}.', {
              document: tr(str(d.document)),
              date: day(d.expiresAt, tr.locale),
            })
          : tr('Your {document} is approved.', { document: tr(str(d.document)) }),
        tr('You can see what else is needed, if anything, on your Compliance page.'),
      ],
      action: { label: tr('Open Compliance'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'document_rejected',
    label: 'Document rejected',
    description: 'Sent when staff reject a document, with the reason.',
    audience: 'partner',
    category: 'account',
    sample: {
      name: 'Alex Morgan',
      document: 'Proof of address',
      reason: 'The document is older than three months.',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Please upload your {document} again', { document: tr(str(d.document)) }),
      heading: tr('We could not accept a document'),
      paragraphs: [
        tr('We could not accept your {document}.', { document: tr(str(d.document)) }),
        tr('Reason: {reason}', { reason: tr(str(d.reason)) }),
        tr(
          'Please upload a new one on your Compliance page. Payments wait until everything required is in order.',
        ),
      ],
      action: { label: tr('Upload again'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'identity_verified',
    label: 'Identity verified',
    description: 'Sent when the identity provider verifies the partner.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', verifiedName: 'Alex Morgan' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your identity is verified'),
      heading: tr('Identity verified'),
      paragraphs: [
        tr('Thank you: your identity check is complete.'),
        d.verifiedName
          ? tr('Payouts go to accounts in your verified name, {verifiedName}.', {
              verifiedName: str(d.verifiedName),
            })
          : tr('Payouts go to accounts in your verified name.'),
      ],
      action: { label: tr('Open Compliance'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'identity_retry',
    label: 'Identity check: send again',
    description: 'Sent when the identity provider asks the partner to send their documents again, with why.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', reason: 'The photo of your ID is not clear.' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Please send your identity documents again'),
      heading: tr('We need your documents again'),
      paragraphs: [
        tr('Your identity check could not be completed with what you sent.'),
        ...(d.reason ? [tr('Reason: {reason}', { reason: tr(str(d.reason)) })] : []),
        tr('Please start the check again on your Compliance page. Payments wait until it is done.'),
      ],
      action: { label: tr('Verify my identity'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'identity_rejected',
    label: 'Identity check not accepted',
    description: 'Sent when the identity provider refuses the check for good.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', reason: null },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your identity check was not accepted'),
      heading: tr('Identity check not accepted'),
      paragraphs: [
        tr('We could not verify your identity.'),
        ...(d.reason ? [tr('Reason: {reason}', { reason: tr(str(d.reason)) })] : []),
        tr(
          'Please contact our partner team if you think this is a mistake. Payments wait until your identity is verified.',
        ),
      ],
      action: { label: tr('Open Compliance'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'document_expiring',
    label: 'Document expiring',
    description: 'Sent once, 30 days before an approved document expires.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Alex Morgan', document: 'Identity document', expiresAt: '2027-01-31T00:00:00Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your {document} expires on {expiresAt}', {
        document: tr(str(d.document)),
        expiresAt: day(d.expiresAt, tr.locale),
      }),
      heading: tr('A document expires soon'),
      paragraphs: [
        tr('Your {document} expires on {expiresAt}.', {
          document: tr(str(d.document)),
          expiresAt: day(d.expiresAt, tr.locale),
        }),
        tr('Please upload a new one before then, or your payments will be held until it is approved.'),
      ],
      action: { label: tr('Upload a new one'), url: `${appUrl}/affiliate/compliance` },
    }),
  }),
  def({
    key: 'payment_sent',
    label: 'Payment sent',
    description: 'Sent when finance marks a payment paid.',
    audience: 'partner',
    category: 'account',
    sample: {
      amountCents: 125_000,
      currency: 'USD',
      method: 'USDT (TRC-20)',
      reference: 'TX-8812',
      paidAt: '2026-12-01T12:00:00Z',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('We sent you {amount}', { amount: usd(d.amountCents, d.currency) }),
      heading: tr('Your payment is on its way'),
      paragraphs: [tr('We have sent your partner earnings.')],
      facts: [
        [tr('Amount'), usd(d.amountCents, d.currency)],
        [tr('Paid to'), str(d.method)],
        ...(d.reference ? ([[tr('Reference'), str(d.reference)]] as [string, string][]) : []),
        [tr('Date'), day(d.paidAt, tr.locale)],
      ],
      action: { label: tr('See your payments'), url: `${appUrl}/affiliate/payouts` },
      note: tr('Depending on the method, it can take a few days to arrive.'),
    }),
  }),
  def({
    key: 'payment_on_hold',
    label: 'Payment on hold',
    description: 'Sent when an approved payment is held (for example a payout method added recently).',
    audience: 'partner',
    category: 'account',
    sample: {
      amountCents: 125_000,
      currency: 'USD',
      reason: 'Your payout method was added recently, so payments to it are held for your security.',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your Funded Beyond payment is on hold'),
      heading: tr('Your payment is on hold'),
      paragraphs: [
        tr('Your payment of {amount} is on hold for now.', { amount: usd(d.amountCents, d.currency) }),
        ...(d.reason ? [tr(str(d.reason))] : []),
        tr(
          'Nothing is lost: it is paid once the hold is lifted. Contact your affiliate manager if you have questions.',
        ),
      ],
      action: { label: tr('See your payments'), url: `${appUrl}/affiliate/payouts` },
    }),
  }),
  def({
    key: 'payment_failed',
    label: 'Payment failed',
    description: 'Sent when a payment could not be delivered; the amount goes back to the balance.',
    audience: 'partner',
    category: 'account',
    sample: { amountCents: 125_000, currency: 'USD', reason: 'The wallet address was rejected.' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('We could not send your Funded Beyond payment'),
      heading: tr('Your payment did not go through'),
      paragraphs: [
        tr(
          'We could not send your payment of {amount}. The amount is back in your balance and goes out with the next payment.',
          { amount: usd(d.amountCents, d.currency) },
        ),
        ...(d.reason ? [tr('Reason: {reason}', { reason: tr(str(d.reason)) })] : []),
        tr('Please check your payout method.'),
      ],
      action: { label: tr('Check your payout method'), url: `${appUrl}/affiliate/payouts` },
    }),
  }),
  def({
    key: 'postback_failing',
    label: 'Postback failing',
    description: 'Sent at most once a day per postback when calls to the partner’s server keep failing.',
    audience: 'partner',
    category: 'account',
    sample: { trigger: 'FIRST_PURCHASE', host: 'tracker.example.com', code: 503, error: 'HTTP 503' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your postback is failing'),
      heading: tr('Your postback is failing'),
      paragraphs: [
        tr('We could not reach {host} after several tries, so a {trigger} postback was not delivered.', {
          host: str(d.host) || tr('your server'),
          trigger: tr(str(d.trigger).toLowerCase().replace(/_/g, ' ')),
        }),
        tr(
          'Check that the URL is right and the server is up, then resend failed calls from the delivery log.',
        ),
      ],
      facts: [
        ...(d.code ? ([[tr('Answer'), `HTTP ${str(d.code)}`]] as [string, string][]) : []),
        ...(d.error && !d.code ? ([[tr('Error'), str(d.error)]] as [string, string][]) : []),
      ],
      action: { label: tr('Open the delivery log'), url: `${appUrl}/affiliate/postbacks` },
    }),
  }),

  def({
    key: 'domain_active',
    label: 'Own domain active',
    description:
      'A partner’s own tracking domain was found and turned on by itself (checked every half hour).',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Jane Partner', domain: 'go.example.com' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your domain is active: {domain}', { domain: str(d.domain) }),
      heading: tr('Your domain is active'),
      paragraphs: [
        tr('We found the DNS record of {domain}. Your tracking links use it from now on.', {
          domain: str(d.domain),
        }),
        tr('Links you shared before keep working.'),
      ],
      action: { label: tr('Open my links'), url: `${appUrl}/affiliate/links` },
    }),
  }),
  def({
    key: 'domain_failing',
    label: 'Own domain not working',
    description:
      'Sent once when a partner’s own tracking domain has not led to the tracker for a day. The domain stays on.',
    audience: 'partner',
    category: 'account',
    sample: { name: 'Jane Partner', domain: 'go.example.com' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Your links on {domain} do not open', { domain: str(d.domain) }),
      heading: tr('Your domain does not work'),
      paragraphs: [
        tr(
          '{domain} has not led to your tracking links for a day, so people who click them may see an error.',
          {
            domain: str(d.domain),
          },
        ),
        tr(
          'Check that the domain is still paid for and that its CNAME record is in place. If you do not use it any more, remove it: your links then use our address.',
        ),
      ],
      action: { label: tr('Open my links'), url: `${appUrl}/affiliate/links` },
    }),
  }),

  // ── Partner email choices ──
  def({
    key: 'new_trader',
    label: 'New trader',
    description: 'A trader signed up through the partner’s link.',
    audience: 'partner',
    category: 'new_trader',
    sample: { campaign: 'youtube', s1: 'video-12', signedUpAt: '2026-12-01T09:30:00Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('A new trader signed up through your link'),
      heading: tr('New trader'),
      paragraphs: [tr('A trader signed up through your link.')],
      facts: [
        [tr('Date'), day(d.signedUpAt, tr.locale)],
        ...(d.campaign ? ([[tr('Campaign'), str(d.campaign)]] as [string, string][]) : []),
        ...(d.s1 ? ([[tr('Sub-ID'), str(d.s1)]] as [string, string][]) : []),
      ],
      action: { label: tr('See your reports'), url: `${appUrl}/affiliate/reports` },
    }),
  }),
  def({
    key: 'new_commission',
    label: 'New commission',
    description: 'The partner earned a commission on a challenge purchase.',
    audience: 'partner',
    category: 'new_commission',
    sample: {
      amountCents: 2_985,
      currency: 'USD',
      product: '50K challenge',
      saleCents: 19_900,
      holdUntil: '2026-12-15T00:00:00Z',
      at: '2026-12-01T09:30:00Z',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('You earned {amount}', { amount: usd(d.amountCents, d.currency) }),
      heading: tr('You earned a commission'),
      paragraphs: [tr('A trader you referred made a purchase.')],
      facts: [
        [tr('Commission'), usd(d.amountCents, d.currency)],
        ...(d.product ? ([[tr('Product'), str(d.product)]] as [string, string][]) : []),
        ...(d.saleCents ? ([[tr('Sale'), usd(d.saleCents, d.currency)]] as [string, string][]) : []),
        [tr('Date'), day(d.at, tr.locale)],
        ...(d.holdUntil
          ? ([[tr('Ready to pay from'), day(d.holdUntil, tr.locale)]] as [string, string][])
          : []),
      ],
      action: { label: tr('See your earnings'), url: `${appUrl}/affiliate` },
    }),
  }),
  def({
    key: 'commission_reversed',
    label: 'Commission reversed',
    description: 'A commission was taken back because the purchase was refunded or charged back.',
    audience: 'partner',
    category: 'commission_reversed',
    sample: { amountCents: 2_985, currency: 'USD', reason: 'REFUND', at: '2026-12-03T09:30:00Z' },
    render: (d, { appUrl, tr }) => ({
      subject: tr('A commission of {amount} was reversed', { amount: usd(d.amountCents, d.currency) }),
      heading: tr('A commission was reversed'),
      paragraphs: [
        d.reason === 'CHARGEBACK'
          ? tr('A purchase was charged back, so its commission was taken back.')
          : tr('A purchase was refunded, so its commission was taken back.'),
      ],
      facts: [
        [tr('Amount'), usd(d.amountCents, d.currency)],
        [tr('Date'), day(d.at, tr.locale)],
      ],
      action: { label: tr('See your earnings'), url: `${appUrl}/affiliate` },
    }),
  }),
  def({
    key: 'sale_in_review',
    label: 'Sale held for review',
    description:
      'A sale (or reset) of the partner is held while staff check the customer; it earns nothing until it passes. {reason}: why, as the partner sees it on the Traders page.',
    audience: 'partner',
    category: 'sale_reviews',
    sample: {
      trader: 'jane.trader',
      type: 'PURCHASE',
      reason: 'The customer’s country is not one this programme pays for.',
      at: '2026-12-01T09:30:00Z',
    },
    render: (d, { appUrl, tr }) => {
      const reset = d.type === 'RESET';
      return {
        subject: reset ? tr('A reset of yours is in review') : tr('A sale of yours is in review'),
        heading: reset ? tr('A reset is in review') : tr('A sale is in review'),
        paragraphs: [
          d.trader
            ? reset
              ? tr('A reset of trader {trader} is held while we check it.', { trader: str(d.trader) })
              : tr('A sale of trader {trader} is held while we check it.', { trader: str(d.trader) })
            : reset
              ? tr('A reset is held while we check it.')
              : tr('A sale is held while we check it.'),
          ...(d.reason ? [tr(str(d.reason))] : []),
          tr('It earns a commission only if it passes. We will tell you when it is decided.'),
        ],
        facts: [[tr('Date'), day(d.at, tr.locale)]],
        action: { label: tr('See your held sales'), url: `${appUrl}/affiliate/traders#held-sales` },
      };
    },
  }),
  def({
    key: 'sale_rejected',
    label: 'Sale rejected',
    description:
      'Staff (or a rule) rejected a held sale or reset of the partner, so it earns no commission. {reason}: the note staff wrote for the partner.',
    audience: 'partner',
    category: 'sale_reviews',
    sample: {
      trader: 'jane.trader',
      type: 'PURCHASE',
      reason: 'This sale did not pass our checks, so it earns no commission.',
      at: '2026-12-02T09:30:00Z',
    },
    render: (d, { appUrl, tr }) => {
      const reset = d.type === 'RESET';
      return {
        subject: reset ? tr('A reset of yours was rejected') : tr('A sale of yours was rejected'),
        heading: reset ? tr('A reset was rejected') : tr('A sale was rejected'),
        paragraphs: [
          d.trader
            ? reset
              ? tr('A reset of trader {trader} was rejected, so it earns no commission.', {
                  trader: str(d.trader),
                })
              : tr('A sale of trader {trader} was rejected, so it earns no commission.', {
                  trader: str(d.trader),
                })
            : reset
              ? tr('A reset was rejected, so it earns no commission.')
              : tr('A sale was rejected, so it earns no commission.'),
          ...(d.reason ? [tr(str(d.reason))] : []),
          tr('If you think this is wrong, reply to your partner manager.'),
        ],
        facts: [[tr('Date'), day(d.at, tr.locale)]],
        action: { label: tr('See your sales'), url: `${appUrl}/affiliate/traders#held-sales` },
      };
    },
  }),
  def({
    key: 'loyalty_level_up',
    label: 'Loyalty: level reached',
    description:
      'Sent when a partner reaches a higher loyalty level at the end of a period, when a plan starts, or when staff give it.',
    audience: 'partner',
    category: 'loyalty',
    sample: {
      name: 'Jane Partner',
      plan: 'Partner Club',
      level: 'Silver',
      previousLevel: 'Bronze',
      description: 'Priority support and the monthly call with our team.',
      bonusCents: 10_000,
      currency: 'USD',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('You reached {level}', { level: str(d.level) }),
      heading: tr('You reached {level}', { level: str(d.level) }),
      paragraphs: [
        d.previousLevel
          ? tr('Well done: in {plan} you moved up from {previousLevel} to {level}.', {
              plan: str(d.plan),
              previousLevel: str(d.previousLevel),
              level: str(d.level),
            })
          : tr('Well done: in {plan} you are now {level}.', { plan: str(d.plan), level: str(d.level) }),
        ...(d.description ? [str(d.description)] : []),
        tr('What the level gives you counts from now.'),
      ],
      facts: d.bonusCents ? [[tr('Bonus'), usd(d.bonusCents, d.currency)]] : [],
      action: { label: tr('See my level'), url: `${appUrl}/affiliate/loyalty` },
    }),
  }),
  def({
    key: 'loyalty_level_down',
    label: 'Loyalty: level lost',
    description: 'Sent when a partner moves down a loyalty level, after the grace periods.',
    audience: 'partner',
    category: 'loyalty',
    sample: { name: 'Jane Partner', plan: 'Partner Club', level: 'Silver', previousLevel: 'Gold' },
    render: (d, { appUrl, tr }) => ({
      subject: d.level
        ? tr('Your level is now {level}', { level: str(d.level) })
        : tr('You no longer have the level {previousLevel}', { previousLevel: str(d.previousLevel) }),
      heading: tr('Your level has changed'),
      paragraphs: [
        d.level
          ? tr(
              'In {plan} you moved from {previousLevel} to {level}: your results were below what {previousLevel} asks for.',
              {
                plan: str(d.plan),
                previousLevel: str(d.previousLevel),
                level: str(d.level),
              },
            )
          : tr('In {plan} your results were below what {previousLevel} asks for.', {
              plan: str(d.plan),
              previousLevel: str(d.previousLevel),
            }),
        tr('Nothing you earned changes. You can reach the level again with your next results.'),
      ],
      action: { label: tr('See what is needed'), url: `${appUrl}/affiliate/loyalty` },
    }),
  }),
  def({
    key: 'loyalty_at_risk',
    label: 'Loyalty: level at risk',
    description:
      'Sent when a period’s results were below what the level asks for, and the partner keeps it for a grace period.',
    audience: 'partner',
    category: 'loyalty',
    sample: {
      name: 'Jane Partner',
      plan: 'Partner Club',
      level: 'Gold',
      previousLevel: 'Gold',
      periodsLeft: 1,
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('Keep your level {level}', { level: str(d.level) }),
      heading: tr('Your level is at risk'),
      paragraphs: [
        tr('In {plan} your last results were below what {level} asks for. You keep the level for now.', {
          plan: str(d.plan),
          level: str(d.level),
        }),
        tr(
          '{n, plural, one {If the next results are below it again, you move down.} other {You move down if this happens # more times in a row.}}',
          { n: Number(d.periodsLeft ?? 1) },
        ),
      ],
      action: { label: tr('See what is needed'), url: `${appUrl}/affiliate/loyalty` },
    }),
  }),
  def({
    key: 'competition_open',
    label: 'Competition: open',
    description: 'Sent once to every partner a competition is for (or who is invited) when it is published.',
    audience: 'partner',
    category: 'competitions',
    sample: {
      name: 'Jane Partner',
      competition: 'December cup',
      description: 'The most net sales this month wins.',
      starts: '1 December 2026',
      ends: '31 December 2026',
      firstPrize: '$500.00',
      join: 'SELF',
      competitionId: 'sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject:
        d.join === 'INVITE'
          ? tr('You are invited: {competition}', { competition: str(d.competition) })
          : tr('New competition: {competition}', { competition: str(d.competition) }),
      heading: str(d.competition),
      paragraphs: [
        ...(d.description ? [str(d.description)] : []),
        d.join === 'AUTO'
          ? tr('You take part automatically: your results count from the start.')
          : d.join === 'INVITE'
            ? tr('Accept the invitation in your portal to take part.')
            : tr('Join in your portal to take part.'),
      ],
      facts: [
        [tr('From'), str(d.starts)],
        [tr('Until'), str(d.ends)],
        ...(d.firstPrize ? ([[tr('First prize'), str(d.firstPrize)]] as [string, string][]) : []),
      ],
      action: {
        label: tr('See the competition'),
        url: `${appUrl}/affiliate/competitions/${encodeURIComponent(str(d.competitionId))}`,
      },
    }),
  }),
  def({
    key: 'competition_changed',
    label: 'Competition: rules changed',
    description:
      'Sent to those taking part when staff change the scoring, prizes, ties or last day, with the reason.',
    audience: 'partner',
    category: 'competitions',
    sample: {
      name: 'Jane Partner',
      competition: 'December cup',
      reason: 'We added a prize for fourth place.',
      competitionId: 'sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('{competition}: the rules have changed', { competition: str(d.competition) }),
      heading: tr('The rules have changed'),
      paragraphs: [
        tr('We changed the rules of {competition}.', { competition: str(d.competition) }),
        str(d.reason),
        tr(
          'The new rules count for the whole competition. You can compare them with the old ones in your portal.',
        ),
      ],
      action: {
        label: tr('See what changed'),
        url: `${appUrl}/affiliate/competitions/${encodeURIComponent(str(d.competitionId))}`,
      },
    }),
  }),
  def({
    key: 'competition_prize',
    label: 'Competition: prize won',
    description: 'Sent to each winner once staff approved the final ranking.',
    audience: 'partner',
    category: 'competitions',
    sample: {
      name: 'Jane Partner',
      competition: 'December cup',
      place: 1,
      prizeCents: 50_000,
      prize: 'A MacBook Air',
      currency: 'USD',
      competitionId: 'sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('You won a prize in {competition}', { competition: str(d.competition) }),
      heading: tr('Congratulations: place {place}', { place: str(d.place) }),
      paragraphs: [
        tr('The final ranking of {competition} is in, and you won a prize.', {
          competition: str(d.competition),
        }),
        ...(d.prizeCents
          ? [tr('The money is added to your earnings and paid like your other commission.')]
          : []),
        ...(d.prize ? [tr('We will contact you about: {prize}.', { prize: str(d.prize) })] : []),
      ],
      facts: [
        ...(d.prizeCents ? ([[tr('Prize'), usd(d.prizeCents, d.currency)]] as [string, string][]) : []),
        ...(d.prize ? ([[tr('Prize'), str(d.prize)]] as [string, string][]) : []),
      ],
      action: {
        label: tr('See the ranking'),
        url: `${appUrl}/affiliate/competitions/${encodeURIComponent(str(d.competitionId))}`,
      },
    }),
  }),
  def({
    key: 'competition_disqualified',
    label: 'Competition: disqualified',
    description: 'Sent when staff take a partner out of a competition, with the reason.',
    audience: 'partner',
    category: 'competitions',
    sample: {
      name: 'Jane Partner',
      competition: 'December cup',
      reason: 'Sales to your own account do not count.',
      competitionId: 'sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('You no longer take part in {competition}', { competition: str(d.competition) }),
      heading: tr('You no longer take part in {competition}', { competition: str(d.competition) }),
      paragraphs: [
        str(d.reason),
        tr('Your commission does not change. Contact us if you think this is a mistake.'),
      ],
      action: {
        label: tr('See the competition'),
        url: `${appUrl}/affiliate/competitions/${encodeURIComponent(str(d.competitionId))}`,
      },
    }),
  }),
  def({
    key: 'competition_cancelled',
    label: 'Competition: cancelled',
    description: 'Sent to those taking part when staff cancel a competition, with the reason.',
    audience: 'partner',
    category: 'competitions',
    sample: {
      name: 'Jane Partner',
      competition: 'December cup',
      reason: 'We will start again in January with better prizes.',
      competitionId: 'sample',
    },
    render: (d, { appUrl, tr }) => ({
      subject: tr('{competition} is cancelled', { competition: str(d.competition) }),
      heading: tr('{competition} is cancelled', { competition: str(d.competition) }),
      paragraphs: [str(d.reason), tr('No prizes are given. Your commission does not change.')],
      action: { label: tr('See the competitions'), url: `${appUrl}/affiliate/competitions` },
    }),
  }),
  def({
    key: 'program_news',
    label: 'Partner news',
    description: 'News and offers staff write under Partner news and send to a segment of partners.',
    audience: 'partner',
    category: 'program_news',
    ownWording: true,
    sample: {
      name: 'Alex Morgan',
      referralCode: 'ALEX2026',
      text: {
        subject: 'A new banner set for December',
        body: 'Hi {firstName},\n\nThe December banners are ready. Use them with your code {referralCode}.',
        actionLabel: 'See the banners',
        actionUrl: '/affiliate/creatives',
      },
    },
    render: (d, { appUrl }) => {
      const t = d.text;
      const vars = templateVars({ name: d.name, referralCode: d.referralCode });
      const fill = (s: string) => fillPlaceholders(s, vars);
      const subject = fill(str(t.subject));
      return {
        subject,
        heading: subject,
        paragraphs: str(t.body)
          .split(/\n\s*\n/)
          .map((p) => fill(p.trim()))
          .filter(Boolean),
        ...(t.actionUrl &&
          t.actionLabel && {
            action: {
              label: fill(str(t.actionLabel)),
              url: str(t.actionUrl).startsWith('/') ? `${appUrl}${str(t.actionUrl)}` : str(t.actionUrl),
            },
          }),
      };
    },
  }),
];

export type EmailKind = (typeof TEMPLATES)[number]['key'];

export function template(key: string): TemplateDef | undefined {
  return TEMPLATES.find((t) => t.key === key);
}

// ─── In-app notifications made with the email (COMM-3, PRT-16) ────────

export interface Notice {
  category: NotificationCategory;
  /** A path in this app, opened from the notification */
  url: (d: Record<string, unknown>) => string;
  /** A short line under the title (the email's subject) */
  body?: (d: Record<string, unknown>, tr: Translate) => string;
}

const partnerPage = (path: string) => () => `/affiliate${path}`;
const competitionPage = (d: Record<string, unknown>) =>
  `/affiliate/competitions/${encodeURIComponent(str(d.competitionId))}`;

export const NOTICES: Record<string, Notice> = {
  partner_approved: {
    category: 'account',
    url: partnerPage(''),
    body: (d, tr) =>
      d.referralCode ? tr('Your partner code is {code}.', { code: str(d.referralCode) }) : '',
  },
  partner_reactivated: { category: 'account', url: partnerPage('') },
  sub_application: {
    category: 'account',
    url: partnerPage('/subs'),
    body: (d, tr) => tr('{sub} is waiting for your decision.', { sub: str(d.subName) }),
  },
  promo_code_approved: {
    category: 'account',
    url: partnerPage('/promo-codes'),
    body: (d, tr) => tr('{code}: {discount} off', { code: str(d.code), discount: str(d.discount) }),
  },
  promo_code_declined: {
    category: 'account',
    url: partnerPage('/promo-codes'),
    body: (d, tr) => (d.reason ? tr(str(d.reason)) : ''),
  },
  promo_code_given: {
    category: 'account',
    url: partnerPage('/promo-codes'),
    body: (d, tr) => tr('{code}: {discount} off', { code: str(d.code), discount: str(d.discount) }),
  },
  split_changed: {
    category: 'account',
    url: partnerPage('/subs'),
    body: (d, tr) =>
      d.after
        ? tr('{master} now receives {percent}% of your commission.', {
            master: str(d.masterName),
            percent: str(d.after),
          })
        : tr('{master} no longer receives a share of your commission.', { master: str(d.masterName) }),
  },
  document_approved: { category: 'account', url: partnerPage('/compliance') },
  document_rejected: {
    category: 'account',
    url: partnerPage('/compliance'),
    body: (d, tr) => tr(str(d.reason)),
  },
  document_expiring: { category: 'account', url: partnerPage('/compliance') },
  identity_verified: { category: 'account', url: partnerPage('/compliance') },
  identity_retry: {
    category: 'account',
    url: partnerPage('/compliance'),
    body: (d, tr) => tr(str(d.reason)),
  },
  identity_rejected: {
    category: 'account',
    url: partnerPage('/compliance'),
    body: (d, tr) => tr(str(d.reason)),
  },
  payment_sent: {
    category: 'account',
    url: partnerPage('/payouts'),
    body: (d, tr) => (d.method ? tr('To {method}', { method: str(d.method) }) : ''),
  },
  payment_on_hold: { category: 'account', url: partnerPage('/payouts'), body: (d, tr) => tr(str(d.reason)) },
  payment_failed: { category: 'account', url: partnerPage('/payouts'), body: (d, tr) => tr(str(d.reason)) },
  postback_failing: {
    category: 'integrations',
    url: partnerPage('/postbacks'),
    body: (d) => `${str(d.host)}: ${str(d.error)}`,
  },
  domain_active: { category: 'account', url: partnerPage('/links') },
  domain_failing: { category: 'account', url: partnerPage('/links') },
  new_trader: {
    category: 'new_trader',
    url: partnerPage('/traders'),
    body: (d, tr) => (d.campaign ? tr('Campaign {key}', { key: str(d.campaign) }) : ''),
  },
  new_commission: {
    category: 'new_commission',
    url: partnerPage('/reports'),
    body: (d) => (d.product ? str(d.product) : ''),
  },
  commission_reversed: { category: 'commission_reversed', url: partnerPage('/reports') },
  loyalty_level_up: {
    category: 'loyalty',
    url: partnerPage('/loyalty'),
    body: (d, tr) =>
      d.bonusCents ? tr('With a bonus of {bonus}.', { bonus: usd(d.bonusCents, d.currency) }) : str(d.plan),
  },
  loyalty_level_down: { category: 'loyalty', url: partnerPage('/loyalty'), body: (d) => str(d.plan) },
  loyalty_at_risk: { category: 'loyalty', url: partnerPage('/loyalty'), body: (d) => str(d.plan) },
  competition_open: {
    category: 'competitions',
    url: competitionPage,
    body: (d, tr) => tr('{starts} to {ends}', { starts: str(d.starts), ends: str(d.ends) }),
  },
  competition_changed: { category: 'competitions', url: competitionPage, body: (d) => str(d.reason) },
  competition_prize: {
    category: 'competitions',
    url: competitionPage,
    body: (d, tr) =>
      [
        tr('Place {place}', { place: str(d.place) }),
        d.prizeCents ? usd(d.prizeCents, d.currency) : '',
        str(d.prize),
      ]
        .filter(Boolean)
        .join(' · '),
  },
  competition_disqualified: { category: 'competitions', url: competitionPage, body: (d) => str(d.reason) },
  competition_cancelled: {
    category: 'competitions',
    url: partnerPage('/competitions'),
    body: (d) => str(d.reason),
  },
  program_news: {
    category: 'program_news',
    url: partnerPage('/news'),
    body: (d) => {
      const body = str((d.text as { body?: unknown } | undefined)?.body);
      return fillPlaceholders(body, templateVars({ name: d.name, referralCode: d.referralCode })).replace(
        /\s+/g,
        ' ',
      );
    },
  },
  task_reminder: {
    category: 'tasks',
    url: (d) => `/admin/partners/${encodeURIComponent(str(d.affiliateId))}?tab=notes`,
    body: (d) => str(d.partner),
  },
};

// ─── Staff wording per language (COMM-1 editor) ──────────────────────

export interface TemplateOverride {
  subject?: string | null;
  heading?: string | null;
  /** Paragraphs separated by a blank line */
  body?: string | null;
  actionLabel?: string | null;
  note?: string | null;
  /** The language staff wrote it in: dates in it follow */
  locale?: string;
}

/**
 * The {placeholders} an email's wording can use: every field of its data, with amounts
 * (…Cents) as money and dates (…At, …Until) written out, plus {firstName}.
 */
export function templateVars(data: Record<string, unknown>, locale = 'en'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v == null || typeof v === 'object') continue;
    if (/Cents$/.test(k)) out[k.replace(/Cents$/, '')] = usd(v, data.currency);
    else if (/(At|Until)$/.test(k) && day(v)) out[k] = day(v, locale);
    else out[k] = str(v);
  }
  if (data.name != null) out.firstName = first(data.name, mailTranslate(locale));
  return out;
}

/** {name} → its value; unknown placeholders are left as written, so staff see the mistake. */
export function fillPlaceholders(text: string, vars: Record<string, string>): string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (m, k: string) =>
    Object.hasOwn(vars, k) ? vars[k] : m,
  );
}

/** Placeholders a text uses that the email does not have. */
export function unknownPlaceholders(text: string, vars: Record<string, string>): string[] {
  return [...new Set([...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((m) => m[1] as string))].filter(
    (k) => !Object.hasOwn(vars, k),
  );
}

/** The built-in content with staff wording laid over it; empty fields keep the built-in text. */
export function applyOverride(
  c: EmailContent,
  o: TemplateOverride | null | undefined,
  data: Record<string, unknown>,
): EmailContent {
  if (!o) return c;
  const vars = templateVars(data, o.locale);
  const fill = (t: string | null | undefined) => (t?.trim() ? fillPlaceholders(t.trim(), vars) : null);
  const paragraphs = o.body?.trim()
    ? o.body
        .split(/\n\s*\n/)
        .map((p) => fillPlaceholders(p.trim(), vars))
        .filter(Boolean)
    : null;
  return {
    ...c,
    subject: fill(o.subject)?.replace(/\s+/g, ' ') ?? c.subject,
    heading: fill(o.heading) ?? c.heading,
    paragraphs: paragraphs ?? c.paragraphs,
    action:
      c.action && fill(o.actionLabel) ? { ...c.action, label: fill(o.actionLabel) as string } : c.action,
    note: fill(o.note) ?? c.note,
  };
}

/** The placeholders staff can use in one email's wording (its sample data, plus the recipient's name). */
export function templatePlaceholders(t: TemplateDef): string[] {
  return Object.keys(templateVars({ name: 'Alex Morgan', ...t.sample })).sort();
}
