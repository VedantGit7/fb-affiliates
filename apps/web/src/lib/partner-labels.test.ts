/**
 * Labels partners read that come from shared lists, not from a screen's own text: the report
 * columns, the KPIs (levels, bounties, tiers) and the notification choices. The translation check
 * reads the screens, so a label without a translation would show in English unnoticed.
 */
import { NOTIFICATION_CATEGORIES } from '@fb/shared/notifications';
import { PARTNER_NOTIFICATIONS } from '@fb/shared/partners';
import { COMMISSION_KIND_LABELS, MEASURES } from '@fb/shared/reports';
import { describe, expect, it } from 'vitest';
import portal from '../../../../packages/i18n/messages/es/portal.json';
import server from '../../../../packages/i18n/messages/es/server.json';

/** Names the business uses as they are in every language */
const NAMES = ['CPA', 'RevShare', 'CPL', 'CPC', 'EPC'];
const translated = new Set([...NAMES, ...Object.keys(portal), ...Object.keys(server)]);
const missing = (texts: string[]) => [...new Set(texts)].filter((t) => !translated.has(t));

describe('labels from shared lists have a translation', () => {
  it('report columns and KPIs', () => {
    const own = MEASURES.filter((m) => m.partner);
    expect(missing(own.flatMap((m) => [m.label, m.help]))).toEqual([]);
  });
  it('notification and email choices', () => {
    expect(
      missing([
        ...Object.values(PARTNER_NOTIFICATIONS).map((n) => n.label),
        ...Object.values(NOTIFICATION_CATEGORIES)
          .filter((n) => n.audience === 'partner')
          .map((n) => n.label),
      ]),
    ).toEqual([]);
  });
  it('commission types in report rows', () => {
    expect(missing(Object.values(COMMISSION_KIND_LABELS))).toEqual([]);
  });
});
