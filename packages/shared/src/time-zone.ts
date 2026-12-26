/**
 * Calendar days in a brand's time zone (SET-1). Times are stored in UTC; reports, dashboards and
 * the statement by month count days in the brand's zone. Pure code: works in the browser too.
 *
 * Two kinds of value, never mixed:
 * - a calendar day: "2026-12-17", or (in period code) a Date at 00:00 UTC of that day
 * - an instant: the moment something happened
 */

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string) {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(zone, f);
  }
  return f;
}

/** A zone by its IANA name ("Europe/London", "UTC"); offsets such as "+01:00" are refused. */
export function isTimeZone(zone: string): boolean {
  if (zone === 'UTC') return true;
  if (!/^[A-Za-z]+(?:[/_+-][A-Za-z0-9_+-]+)+$/.test(zone)) return false;
  try {
    format(zone);
    return true;
  } catch {
    return false;
  }
}

/** Every zone to choose from, UTC first. */
export function timeZones(): string[] {
  return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC' && z.includes('/'))];
}

/**
 * What the clocks in `zone` show at `at`, as a Date whose UTC fields are the local ones. Use it to
 * ask "which day, month or weekday is it there", never as an instant.
 */
export function zonedNow(at: Date, zone: string): Date {
  if (zone === 'UTC') return at;
  const p: Record<string, number> = {};
  for (const x of format(zone).formatToParts(at)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return new Date(
    Date.UTC(
      p.year as number,
      (p.month as number) - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
      at.getUTCMilliseconds(),
    ),
  );
}

/** The calendar day in `zone` at that moment: "2026-12-17". */
export const localDay = (at: Date, zone: string): string => zonedNow(at, zone).toISOString().slice(0, 10);

/** The first moment of a calendar day in `zone` (01:00 where the clocks skip midnight). */
export function dayStart(day: string, zone: string): Date {
  const wanted = Date.parse(`${day}T00:00:00Z`);
  if (zone === 'UTC' || Number.isNaN(wanted)) return new Date(wanted);
  // The zone's offset is at most 14 hours, so the answer is in this window; it is the first moment
  // whose local clock is on (or after) the day. Offsets change by whole minutes.
  let lo = wanted - 15 * 3_600_000;
  let hi = wanted + 15 * 3_600_000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (localDay(new Date(mid), zone) >= day) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The instants [from, to) of the calendar days `from` up to but not including `to`. */
export const dayBounds = (from: string, to: string, zone: string) => ({
  from: dayStart(from, zone),
  to: dayStart(to, zone),
});

/** "UTC", or "London time", for English texts. */
export const zoneLabel = (zone: string): string => (zone === 'UTC' ? 'UTC' : `${zoneName(zone)} time`);

/** "UTC", or "London" for "Europe/London": short, for chart captions. */
export const zoneName = (zone: string): string =>
  zone === 'UTC' ? 'UTC' : (zone.split('/').at(-1) as string).replace(/_/g, ' ');
