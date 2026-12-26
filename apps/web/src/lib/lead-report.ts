/** The days of a lead report, in the brand's time zone: the last 30 days unless given */
import { localDay } from '@fb/shared/time-zone';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const shift = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function reportPeriod(
  from: string | null,
  to: string | null,
  timeZone: string,
  now = new Date(),
): { from: string; to: string; toExclusive: string } | { error: string } {
  const today = localDay(now, timeZone);
  const t = to ?? today;
  const f = from ?? shift(t, -29);
  if (!DAY.test(f) || !DAY.test(t) || Number.isNaN(Date.parse(f)) || Number.isNaN(Date.parse(t)))
    return { error: 'Give the days as YYYY-MM-DD' };
  if (f > t) return { error: 'The first day comes before the last' };
  if (Date.parse(t) - Date.parse(f) > 366 * 86_400_000) return { error: 'At most a year at a time' };
  return { from: f, to: t, toExclusive: shift(t, 1) };
}
