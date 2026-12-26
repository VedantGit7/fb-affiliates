import { describe, expect, it } from 'vitest';
import {
  connectorHandoff,
  decorateRegistrationUrl,
  EVENT_TYPES,
  extractAttribution,
  fillTemplate,
  getPlatform,
  handoffSchema,
  isEventSource,
  listPlatforms,
  listTraderPlatforms,
  parseAttributionValue,
} from './index';

const CID = 'cmiabc0123456789xyzqwerty';

describe('registry', () => {
  it('knows its platforms, and nothing else by accident', () => {
    expect(listPlatforms().map((p) => p.key)).toEqual([
      'match_trader',
      'tradelocker',
      'stripe',
      'events_api',
    ]);
    expect(listTraderPlatforms().map((p) => p.key)).toEqual(['match_trader', 'tradelocker', 'events_api']);
    expect(getPlatform('match_trader').name).toBe('Match-Trader');
    expect(() => getPlatform('ctrader')).toThrow(/Unknown platform "ctrader"/);
    expect(isEventSource('manual')).toBe(true);
    expect(isEventSource('nope')).toBe(false);
  });

  it('gives every platform a valid default hand-off', () => {
    for (const p of listPlatforms()) expect(() => handoffSchema.parse(p.defaultHandoff), p.key).not.toThrow();
  });

  it('keeps the event types in step with the database enum', () => {
    expect(EVENT_TYPES).toContain('PURCHASE');
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
  });
});

describe('registration hand-off', () => {
  const handoff = {
    hosts: ['register.fundedbeyond.com'],
    params: { cid: '{click_id}', aff: '{ref}', utm_source: 'partners', utm_term: '{s1}' },
  };
  const values = { click_id: CID, ref: 'JANE-1', s1: null };

  it('fills templates (Track360-style macros)', () => {
    expect(fillTemplate('{ref}/{campaign}', { ref: 'A', campaign: 'yt' })).toBe('A/yt');
    expect(fillTemplate('x{s1}', {})).toBe('x');
  });

  it('decorates registration links only, keeps existing parameters, drops empty ones', () => {
    const out = decorateRegistrationUrl(
      new URL('https://register.fundedbeyond.com/sign-up?aff=KEEP'),
      handoff,
      values,
    );
    expect(out?.searchParams.get('cid')).toBe(CID);
    expect(out?.searchParams.get('aff')).toBe('KEEP');
    expect(out?.searchParams.get('utm_source')).toBe('partners');
    expect(out?.searchParams.has('utm_term')).toBe(false);
    expect(
      decorateRegistrationUrl(new URL('https://eu.register.fundedbeyond.com/'), handoff, values),
    ).not.toBeNull();
    expect(decorateRegistrationUrl(new URL('https://fundedbeyond.com/'), handoff, values)).toBeNull();
  });

  it('validates connector settings', () => {
    const mt = getPlatform('match_trader');
    expect(connectorHandoff(mt, {})).toBe(mt.defaultHandoff);
    expect(connectorHandoff(mt, { registration: { hosts: ['Reg.Example.com'], params: {} } }).hosts).toEqual([
      'reg.example.com',
    ]);
    expect(() =>
      connectorHandoff(mt, { registration: { hosts: ['https://x.com/a'], params: {} } }),
    ).toThrow();
    expect(() => connectorHandoff(mt, { registration: { hosts: [], params: { a: '{password}' } } })).toThrow(
      /Unknown macro/,
    );
  });
});

describe('reading attribution back from platform records', () => {
  it('understands bare IDs, query strings and key:value notes', () => {
    expect(parseAttributionValue(CID)).toEqual({ clickId: CID });
    expect(parseAttributionValue(`https://x.test/?fbp_cid=${CID}&fbp_ref=JANE-1`)).toEqual({
      clickId: CID,
      referralCode: 'JANE-1',
    });
    expect(parseAttributionValue(`partners; cid:${CID}; ref:JANE-1`)).toEqual({
      clickId: CID,
      referralCode: 'JANE-1',
    });
    expect(parseAttributionValue('google ads')).toEqual({});
    expect(parseAttributionValue('cid:not-a-click')).toEqual({});
    expect(parseAttributionValue(42)).toEqual({});
  });

  it('checks the Match-Trader fields in order', () => {
    const mt = getPlatform('match_trader');
    const webhook = {
      messageType: 'DEPOSIT',
      body: { accountInfo: { leadDetails: { source: `utm_content=${CID}` } } },
    };
    expect(extractAttribution(webhook, mt.attributionFields)).toEqual({ clickId: CID });
    expect(extractAttribution({ remarks: 'ref:JANE-1' }, mt.attributionFields)).toEqual({
      referralCode: 'JANE-1',
    });
  });
});
