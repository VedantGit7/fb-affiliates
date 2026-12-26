/**
 * Report files (SPEC REP-2): the XLSX writer makes a ZIP that unpacks to the workbook parts with
 * the right values and styles; CSV and PDF keep every row; plus the hidden-column rules (REP-5)
 * and when scheduled reports run.
 */
import { inflateRawSync } from 'node:zlib';
import { hiddenClosure, PARTNER_NEVER } from '@fb/shared/reports';
import { describe, expect, it } from 'vitest';
import { type ExportTable, exportBytes, fileStem, tableCsv, tableXlsx } from './report-export';
import { nextRun, scheduleQuery } from './report-schedules';
import { columnName, excelDate, xmlText, zip } from './xlsx';

/** The files in a ZIP, read from the local headers. */
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const crc = buf.readUInt32LE(at + 14);
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const start = at + 30 + nameLen + extra;
    const data = buf.subarray(start, start + size);
    const plain = method === 8 ? inflateRawSync(data) : data;
    expect(crcOf(plain), `${name} checksum`).toBe(crc);
    out.set(name, plain.toString('utf8'));
    at = start + size;
  }
  // Then the central directory
  expect(buf.readUInt32LE(at)).toBe(0x02014b50);
  return out;
}
const crcOf = (b: Buffer) => {
  let c = ~0;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};

const table: ExportTable = {
  title: 'Partner performance',
  subtitle: 'Last month (2026-11-01 to 2026-11-30, UTC)',
  notes: ['Opening balance 0.00'],
  asOf: '2026-12-01T00:00:00.000Z',
  columns: [
    { label: 'Partner', kind: 'text' },
    { label: 'Clicks', kind: 'count' },
    { label: 'Net sales', kind: 'money' },
    { label: 'Conversion', kind: 'rate' },
    { label: 'Joined', kind: 'date' },
  ],
  rows: [
    ['Jane <J&ne> "10"', 1200, 12_345, 0.125, '2026-11-02T09:30:00.000Z'],
    ['Zoë\u0001', 0, -500, null, null],
  ],
  footer: ['Total', 1200, 11_845, 0.1, ''],
};

describe('XLSX', () => {
  it('unpacks to a workbook with the values, styles and a frozen header', () => {
    const files = unzip(tableXlsx(table));
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    const sheet = files.get('xl/worksheets/sheet1.xml') ?? '';
    expect(files.get('xl/workbook.xml')).toContain('name="Partner performance"');
    // Escaped text, without the control character
    expect(sheet).toContain('Jane &lt;J&amp;ne&gt; &quot;10&quot;');
    expect(sheet).toContain('Zoë</t>');
    expect(sheet).not.toContain('\u0001');
    // Money in units, rates as fractions, dates as serial numbers
    expect(sheet).toContain('<v>123.45</v>');
    expect(sheet).toContain('<v>-5</v>');
    expect(sheet).toContain('<v>0.125</v>');
    expect(sheet).toContain(`<v>${excelDate(new Date('2026-11-02T09:30:00.000Z'))}</v>`);
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<v>118.45</v>');
  });

  it('names columns and dates the way Excel does', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
    expect(excelDate(new Date('1900-03-01T00:00:00Z'))).toBe(61);
    expect(excelDate(new Date('2026-01-01T12:00:00Z'))).toBe(46023.5);
    expect(xmlText('a\u0000b\u000bc\td')).toBe('abc\td');
  });

  it('zips any file and keeps UTF-8 names', () => {
    const files = unzip(zip([['ü.txt', Buffer.from('hello hello hello')]]));
    expect(files.get('ü.txt')).toBe('hello hello hello');
  });
});

describe('CSV and PDF', () => {
  it('keeps every row and the totals, with plain numbers', () => {
    const lines = tableCsv(table).trim().split(/\r?\n/);
    expect(lines[0]).toBe('Partner,Clicks,Net sales,Conversion %,Joined');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain(',1200,123.45,12.50,2026-11-02T09:30:00.000Z');
    expect(lines[3]).toBe('Total,1200,118.45,10.00,');
  });

  it('makes a PDF', async () => {
    const pdf = Buffer.from(await exportBytes(table, 'pdf'));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(2_000);
  });

  it('gives files safe names', () => {
    expect(fileStem('Partner performance / Nov 2026')).toMatch(/^[\w.-]+$/);
  });
});

describe('hidden columns (REP-5)', () => {
  it('hides what is worked out from a hidden measure', () => {
    const h = hiddenClosure(['earnedCents']);
    expect([...h].sort()).toEqual(['commissionCents', 'earnedCents', 'epcCents']);
    expect(hiddenClosure(['refundCents']).has('netRevenueCents')).toBe(true);
    expect(hiddenClosure(['lots']).has('lotsHundredths')).toBe(true);
    expect(hiddenClosure([]).size).toBe(0);
  });

  it('never shows partners the staff-only measures', () => {
    expect(PARTNER_NEVER).toContain('botClicks');
    expect(PARTNER_NEVER).toContain('traderPayoutCents');
    expect(PARTNER_NEVER).not.toContain('clicks');
  });
});

describe('scheduled reports (REP-2)', () => {
  const at = (s: string) => new Date(s);
  it('runs daily, weekly and monthly at the hour asked (UTC)', () => {
    // Friday 11 December 2026, 10:00 UTC
    const now = at('2026-12-11T10:00:00Z');
    expect(nextRun({ frequency: 'DAILY', dayOfPeriod: null, hourUtc: 6 }, now).toISOString()).toBe(
      '2026-12-12T06:00:00.000Z',
    );
    expect(nextRun({ frequency: 'DAILY', dayOfPeriod: null, hourUtc: 11 }, now).toISOString()).toBe(
      '2026-12-11T11:00:00.000Z',
    );
    // Monday
    expect(nextRun({ frequency: 'WEEKLY', dayOfPeriod: 1, hourUtc: 6 }, now).toISOString()).toBe(
      '2026-12-14T06:00:00.000Z',
    );
    // Friday at 10:00 has just passed: a week later
    expect(nextRun({ frequency: 'WEEKLY', dayOfPeriod: 5, hourUtc: 10 }, now).toISOString()).toBe(
      '2026-12-18T10:00:00.000Z',
    );
    expect(nextRun({ frequency: 'MONTHLY', dayOfPeriod: 1, hourUtc: 6 }, now).toISOString()).toBe(
      '2027-01-01T06:00:00.000Z',
    );
    expect(nextRun({ frequency: 'MONTHLY', dayOfPeriod: 28, hourUtc: 0 }, now).toISOString()).toBe(
      '2026-12-28T00:00:00.000Z',
    );
  });

  it('keeps only report parameters and needs a period that moves', () => {
    expect(scheduleQuery('report=affiliates&page=3&format=pdf', 'WEEKLY')).toEqual({
      query: 'period=lastWeek&report=affiliates',
    });
    expect(scheduleQuery('?report=daily&period=mtd', 'DAILY')).toEqual({ query: 'period=mtd&report=daily' });
    expect(
      scheduleQuery('report=daily&period=custom&from=2026-01-01&to=2026-01-31', 'MONTHLY'),
    ).toHaveProperty('error');
    expect(scheduleQuery('groupBy=bogus', 'MONTHLY')).toHaveProperty('error');
  });
});
