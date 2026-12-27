import { describe, expect, it } from 'vitest';
import { csvCell, csvRecords, parseCsv, toCsv } from './csv';

describe('csv', () => {
  it('quotes and neutralises formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-500)).toBe('-500'); // numbers we write are not partner input
    expect(csvCell('-100.00')).toBe('-100.00'); // a negative amount as text stays a number
    expect(csvCell('-1+2')).toBe("'-1+2");
    expect(csvCell('-A1')).toBe("'-A1");
    expect(csvCell(null)).toBe('');
    expect(csvCell(new Date('2026-12-05T00:00:00Z'))).toBe('2026-12-05T00:00:00.000Z');
  });

  it('round-trips through the parser', () => {
    const text = toCsv(
      ['id', 'note'],
      [
        ['p1', 'line\nbreak'],
        ['p2', 'comma, "quote"'],
      ],
    );
    expect(parseCsv(text)).toEqual([
      ['id', 'note'],
      ['p1', 'line\nbreak'],
      ['p2', 'comma, "quote"'],
    ]);
  });

  it('reads records by header, skipping blank lines and a BOM', () => {
    expect(csvRecords('﻿Payment_ID, Status ,reference\n\np1,paid,TX-1\r\np2,failed,\n')).toEqual([
      { payment_id: 'p1', status: 'paid', reference: 'TX-1' },
      { payment_id: 'p2', status: 'failed', reference: '' },
    ]);
    expect(csvRecords('')).toEqual([]);
  });
});
