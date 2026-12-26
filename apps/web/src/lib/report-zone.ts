/**
 * In the browser: which day it is in the reports' time zone (SET-1), for pages with date fields that
 * start at "the last 30 days". The zone comes with the signed-in user and is kept for the next page
 * load; the server counts in the right zone whatever the browser sends.
 */
import { addDays, isTimeZone, localDay } from '@fb/shared/time-zone';

const KEY = 'fb.report-zone';

export function rememberReportZone(zone: unknown) {
  if (typeof zone !== 'string' || !isTimeZone(zone)) return;
  try {
    localStorage.setItem(KEY, zone);
  } catch {}
}

function reportZone(): string {
  try {
    const z = localStorage.getItem(KEY);
    return z && isTimeZone(z) ? z : 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The last `days` days up to today, as YYYY-MM-DD. */
export function lastDays(days: number): { from: string; to: string } {
  const to = localDay(new Date(), reportZone());
  return { from: addDays(to, 1 - days), to };
}
