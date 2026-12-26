import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayBounds,
  dayStart,
  isTimeZone,
  localDay,
  timeZones,
  zonedNow,
  zoneName,
} from './time-zone';

describe('calendar days in a time zone (SET-1)', () => {
  it('accepts zones by name only', () => {
    for (const z of ['UTC', 'Europe/London', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata'])
      expect(isTimeZone(z), z).toBe(true);
    for (const z of ['', '+01:00', 'GMT+1', 'Europe/Nowhere', "UTC'; --", 'London'])
      expect(isTimeZone(z), z).toBe(false);
    expect(timeZones()[0]).toBe('UTC');
    expect(timeZones().length).toBeGreaterThan(300);
    expect(timeZones().every(isTimeZone)).toBe(true);
  });

  it('says which day it is there', () => {
    const at = new Date('2026-12-31T23:30:00Z');
    expect(localDay(at, 'UTC')).toBe('2026-12-31');
    expect(localDay(at, 'Europe/Berlin')).toBe('2027-01-01');
    expect(localDay(at, 'America/New_York')).toBe('2026-12-31');
    expect(zonedNow(at, 'Asia/Kolkata').toISOString()).toBe('2027-01-01T05:00:00.000Z');
  });

  it('finds the first moment of a day, in summer and winter', () => {
    expect(dayStart('2026-12-17', 'UTC').toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(dayStart('2026-12-17', 'Europe/London').toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(dayStart('2026-07-01', 'Europe/London').toISOString()).toBe('2026-06-30T23:00:00.000Z');
    expect(dayStart('2026-12-17', 'Asia/Kolkata').toISOString()).toBe('2026-12-16T18:30:00.000Z');
    expect(dayStart('2026-12-17', 'Pacific/Kiritimati').toISOString()).toBe('2026-12-16T10:00:00.000Z');
    expect(dayStart('2026-12-17', 'America/Los_Angeles').toISOString()).toBe('2026-12-17T08:00:00.000Z');
  });

  it('a day with a clock change is 23 or 25 hours long', () => {
    const hours = (day: string, zone: string) => {
      const b = dayBounds(day, addDays(day, 1), zone);
      return (b.to.getTime() - b.from.getTime()) / 3_600_000;
    };
    expect(hours('2026-03-29', 'Europe/Berlin')).toBe(23);
    expect(hours('2026-10-25', 'Europe/Berlin')).toBe(25);
    expect(hours('2026-12-17', 'Europe/Berlin')).toBe(24);
    // Chile's clocks skip midnight: the day starts at 01:00
    expect(localDay(dayStart('2026-09-06', 'America/Santiago'), 'America/Santiago')).toBe('2026-09-06');
    expect(hours('2026-09-06', 'America/Santiago')).toBe(23);
  });

  it('names a zone shortly', () => {
    expect(zoneName('UTC')).toBe('UTC');
    expect(zoneName('America/New_York')).toBe('New York');
  });
});
