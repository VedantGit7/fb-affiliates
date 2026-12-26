import { describe, expect, it } from 'vitest';
import { chunkRange, REBUILD_CHUNK_DAYS } from './refresh';

describe('a rebuild of the daily totals goes a month at a time (step 5.3)', () => {
  it('cuts a year into pieces of at most 31 days that cover it exactly', () => {
    const parts = chunkRange({ from: '2026-01-01', to: '2027-01-01' });
    expect(parts[0]).toEqual({ from: '2026-01-01', to: '2026-02-01' });
    expect(parts.at(-1)?.to).toBe('2027-01-01');
    for (let i = 1; i < parts.length; i++) expect(parts[i]?.from).toBe(parts[i - 1]?.to);
    const days = (p: { from: string; to: string }) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000;
    expect(parts.every((p) => days(p) >= 1 && days(p) <= REBUILD_CHUNK_DAYS)).toBe(true);
    expect(parts.reduce((n, p) => n + days(p), 0)).toBe(365);
  });

  it('leaves a short range whole, and an empty one empty', () => {
    expect(chunkRange({ from: '2026-12-20', to: '2026-12-25' })).toEqual([
      { from: '2026-12-20', to: '2026-12-25' },
    ]);
    expect(chunkRange({ from: '2026-12-20', to: '2026-12-20' })).toEqual([]);
  });
});
