import { describe, expect, it } from 'vitest';
import {
  centsToDecimal,
  checkPostbackTemplate,
  isBlockedAddress,
  isInternalHostname,
  POSTBACK_MACROS,
  postbackBody,
  postbacksAllowPrivateNetworks,
  renderPostbackUrl,
  samplePostbackValues,
  signPostback,
  verifyPostbackSignature,
} from './postbacks';

describe('checkPostbackTemplate', () => {
  it('accepts a public URL with known macros in the path and query', () => {
    expect(
      checkPostbackTemplate('https://track.example.com/pb/{event}?cid={click_id}&p={commission}'),
    ).toEqual({
      ok: true,
    });
    expect(checkPostbackTemplate('http://track.example.com:8080/pb?s={s1}').ok).toBe(true);
  });

  it.each([
    ['', 'Enter the URL'],
    ['https://t.example.com/pb?x={nope}', 'Unknown macro: {nope}'],
    ['https://t.example.com/pb?x={click_id', 'A { or } is not part of a macro'],
    ['https://{s1}.example.com/pb', 'Macros can only be used in the path or query, not in the host'],
    ['ftp://t.example.com/pb', 'Use a URL starting with https:// or http://'],
    ['t.example.com/pb', 'Use a full URL starting with https:// or http://'],
    ['https://user:pw@t.example.com/pb', 'The URL cannot contain a user name or password'],
    ['https://t.example.com:22/pb', 'Use port 80, 443, 8080, 8443'],
    ['https://localhost/pb', 'The URL must point to a public server'],
    ['http://127.0.0.1/pb', 'The URL must point to a public server'],
    ['http://169.254.169.254/latest/meta-data', 'The URL must point to a public server'],
    ['http://[::1]/pb', 'The URL must point to a public server'],
    ['http://intranet/pb', 'The URL must point to a public server'],
    ['https://t.example.com/a b', 'The URL cannot contain spaces'],
  ])('rejects %j', (template, error) => {
    expect(checkPostbackTemplate(template)).toEqual({ ok: false, error });
  });

  it('allows local servers on any port only when private networks are allowed (development)', () => {
    expect(checkPostbackTemplate('http://localhost:4010/pb').ok).toBe(false);
    expect(checkPostbackTemplate('http://localhost:4010/pb', { allowPrivateNetworks: true }).ok).toBe(true);
    // The rest of the checks still apply
    expect(
      checkPostbackTemplate('http://localhost:4010/{s1}?x={bad}', { allowPrivateNetworks: true }).ok,
    ).toBe(false);
    expect(postbacksAllowPrivateNetworks({ POSTBACKS_ALLOW_PRIVATE_NETWORKS: 'true' })).toBe(true);
    expect(postbacksAllowPrivateNetworks({ POSTBACKS_ALLOW_PRIVATE_NETWORKS: '1' })).toBe(false);
    expect(postbacksAllowPrivateNetworks({})).toBe(false);
  });
});

describe('renderPostbackUrl', () => {
  it('fills macros in URL-encoded and leaves missing ones empty', () => {
    const url = renderPostbackUrl('https://t.example.com/pb?cid={click_id}&s={s1}&a={amount}&e={event}', {
      click_id: 'abc',
      s1: 'a b&c=d',
      event: 'purchase',
    });
    expect(url).toBe('https://t.example.com/pb?cid=abc&s=a%20b%26c%3Dd&a=&e=purchase');
  });

  it('builds a POST body with every macro', () => {
    const body = JSON.parse(postbackBody({ event: 'refund', commission: '-15.00' }));
    expect(Object.keys(body)).toEqual(Object.keys(POSTBACK_MACROS));
    expect(body.commission).toBe('-15.00');
    expect(body.click_id).toBe('');
  });
});

describe('values', () => {
  it('formats cents', () => {
    expect(centsToDecimal(1500)).toBe('15.00');
    expect(centsToDecimal(-250)).toBe('-2.50');
    expect(centsToDecimal(7)).toBe('0.07');
    expect(centsToDecimal(0)).toBe('0.00');
  });

  it('hides the sample sale amount unless amounts are shared', () => {
    expect(samplePostbackValues('PURCHASE', { currency: 'USD', amounts: false }).amount).toBe('');
    expect(samplePostbackValues('PURCHASE', { currency: 'USD', amounts: true }).amount).toBe('100.00');
    expect(samplePostbackValues('REFUND', { currency: 'USD', amounts: false }).commission).toBe('-15.00');
    expect(samplePostbackValues('SIGNUP', { currency: 'USD', amounts: true }).event).toBe('signup');
  });
});

describe('signature', () => {
  const secret = 'pbs_test';
  const req = { method: 'POST', url: 'https://t.example.com/pb?x=1', body: '{"a":"1"}' };
  const now = new Date('2026-12-05T10:00:00Z');
  const t = Math.floor(now.getTime() / 1000);

  it('verifies a signature it made, within the time tolerance', () => {
    const header = signPostback(secret, req, t);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifyPostbackSignature(secret, header, req, { now })).toBe(true);
    expect(verifyPostbackSignature(secret, header, req, { now: new Date(now.getTime() + 301_000) })).toBe(
      false,
    );
  });

  it('fails for another secret, URL, method or body', () => {
    const header = signPostback(secret, req, t);
    expect(verifyPostbackSignature('pbs_other', header, req, { now })).toBe(false);
    expect(verifyPostbackSignature(secret, header, { ...req, url: `${req.url}2` }, { now })).toBe(false);
    expect(verifyPostbackSignature(secret, header, { ...req, method: 'GET' }, { now })).toBe(false);
    expect(verifyPostbackSignature(secret, header, { ...req, body: '{}' }, { now })).toBe(false);
    expect(verifyPostbackSignature(secret, 'garbage', req, { now })).toBe(false);
  });
});

describe('isBlockedAddress', () => {
  it.each([
    '10.1.2.3',
    '127.0.0.1',
    '169.254.169.254',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows %s',
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );

  it('treats single-label and internal names as internal', () => {
    expect(isInternalHostname('intranet')).toBe(true);
    expect(isInternalHostname('db.internal')).toBe(true);
    expect(isInternalHostname('printer.local')).toBe(true);
    expect(isInternalHostname('track.example.com')).toBe(false);
  });
});
