import { COUNTRY_CODES } from '@fb/shared/countries';
import { describe, expect, it } from 'vitest';
import world from '@/components/world-map.json';
import { steps } from './map-steps';

describe('steps of a shaded map', () => {
  it('has none when nothing is above zero', () => {
    expect(steps([])).toEqual([]);
    expect(steps([0, -5])).toEqual([]);
  });

  it('gives small counts a step each', () => {
    expect(steps([1, 3])).toEqual([
      { from: 1, to: 1 },
      { from: 2, to: 2 },
      { from: 3, to: 3 },
    ]);
  });

  it('uses round, growing, gapless steps that cover every value', () => {
    for (const max of [6, 7, 12, 40, 999, 12_345, 5_000_000.25]) {
      const s = steps([1, max]);
      expect(s.length).toBeLessThanOrEqual(5);
      expect(s[0]?.from === 1 || s.length === 1).toBe(true);
      for (let i = 1; i < s.length - 1; i++) {
        expect(s[i]?.from).toBe((s[i - 1]?.to ?? 0) + 1);
        expect(s[i]?.to).toBeGreaterThan(s[i - 1]?.to ?? 0);
      }
      expect(s.at(-1)?.to).toBe(Number.POSITIVE_INFINITY);
      expect(s.at(-1)?.from).toBeLessThan(max);
    }
    expect(steps([600]).map((x) => x.to)).toEqual([5, 20, 50, 200, Number.POSITIVE_INFINITY]);
  });
});

describe('the world map', () => {
  it('has every country of the platform, as a shape or a dot', () => {
    const on = new Set([...Object.keys(world.shapes), ...Object.keys(world.dots)]);
    // Antarctica, uninhabited islands, and the US islands without a place of their own
    expect(COUNTRY_CODES.filter((c) => !on.has(c))).toEqual(['AQ', 'BV', 'UM']);
    for (const [x, y] of Object.values(world.dots)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(world.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(world.height);
    }
  });
});
