import { type PageTranslate, useT } from '@/components/i18n';
import type { LiveState } from '@/hooks/useLive';

/** "Data as of …": when the report totals were last brought up to date (SPEC REP-7). */

export function since(tr: PageTranslate, iso: string | null | undefined): string {
  if (!iso) return '';
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return tr('just now');
  if (mins < 60) return tr('{n} min ago', { n: mins });
  const h = Math.round(mins / 60);
  return h < 48 ? tr('{n} h ago', { n: h }) : tr('{n} days ago', { n: Math.round(h / 24) });
}

/** "Live", or that the connection is lost and the page refreshes every minute instead. */
export function LiveMark({ state }: { state: LiveState }) {
  const tr = useT();
  if (state === 'connecting') return null;
  return (
    <span data-testid="live" data-state={state} className="ml-2 inline-flex items-center gap-1 text-xs">
      <span
        aria-hidden
        className={`h-2 w-2 rounded-full ${state === 'live' ? 'bg-green-600' : 'bg-muted-foreground/50'}`}
      />
      {state === 'live' ? tr('Live') : tr('Refreshes every minute')}
    </span>
  );
}

/** `live`: the page keeps itself up to date (BEY-2), and says how. */
export function DataAsOf({ asOf, live }: { asOf: string | null | undefined; live?: LiveState }) {
  const tr = useT();
  return (
    <p className="text-xs text-muted-foreground" data-testid="data-as-of">
      {asOf
        ? tr('Data as of {time} ({ago})', {
            time: new Date(asOf).toLocaleString(tr.dates),
            ago: since(tr, asOf),
          })
        : tr('Totals are being built for the first time')}
      {live && <LiveMark state={live} />}
    </p>
  );
}
