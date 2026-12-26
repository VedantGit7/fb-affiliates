import { describe, expect, it } from 'vitest';
import { parseEcbDaily } from './fx';
import { emailHash, redact } from './redact';

describe('redact', () => {
  it('replaces personal fields at any depth and keeps the rest', () => {
    const out = redact({
      uuid: 'a1',
      email: 'jane@example.com',
      personalDetails: { firstname: 'Jane', lastName: 'Doe', phoneNumber: '+44 1', country: 'GB' },
      addressDetails: { address: '1 High St', zipCode: 'AB1', city: 'London' },
      leadDetails: { source: 'fbp_cid=c123' },
      list: [{ password: 'x', amount: 10 }],
    });
    expect(out).toEqual({
      uuid: 'a1',
      email: '[redacted]',
      personalDetails: {
        firstname: '[redacted]',
        lastName: '[redacted]',
        phoneNumber: '[redacted]',
        country: 'GB',
      },
      addressDetails: { address: '[redacted]', zipCode: '[redacted]', city: 'London' },
      leadDetails: { source: 'fbp_cid=c123' },
      list: [{ password: '[redacted]', amount: 10 }],
    });
  });

  it('hashes emails case- and space-insensitively', () => {
    expect(emailHash(' Jane@Example.com ')).toBe(emailHash('jane@example.com'));
    expect(emailHash('jane@example.com')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('parseEcbDaily', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube><Cube time='2026-12-03'>
    <Cube currency='USD' rate='1.1000'/>
    <Cube currency='GBP' rate='0.8800'/>
    <Cube currency='JPY' rate='165.00'/>
  </Cube></Cube>
</gesmes:Envelope>`;

  it('turns "1 EUR = x" into US dollars per unit', () => {
    const rates = parseEcbDaily(xml);
    const by = Object.fromEntries(rates.map((r) => [r.currency, r.usdPerUnit]));
    expect(rates[0].date.toISOString()).toBe('2026-12-03T00:00:00.000Z');
    expect(by.EUR).toBeCloseTo(1.1, 10);
    expect(by.GBP).toBeCloseTo(1.1 / 0.88, 10);
    expect(by.JPY).toBeCloseTo(1.1 / 165, 10);
    expect(by.USD).toBeUndefined();
  });

  it('rejects a document without a date or USD', () => {
    expect(() => parseEcbDaily('<x/>')).toThrow(/no date/);
    expect(() => parseEcbDaily("<Cube time='2026-12-03'><Cube currency='GBP' rate='0.88'/></Cube>")).toThrow(
      /no USD/,
    );
  });
});
