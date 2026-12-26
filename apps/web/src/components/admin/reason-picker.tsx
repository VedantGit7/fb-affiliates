'use client';

/** The programme's reasons for refusing (SET-7) as buttons that fill a reason field. */
import { useEffect, useState } from 'react';

type Lists = Record<string, string[]>;
let loaded: Promise<Lists> | null = null;

/** The lists staff edit in Program Settings, read once per page load. */
function readLists(): Promise<Lists> {
  if (!loaded)
    loaded = fetch('/api/admin/lists')
      .then(async (r) =>
        r.ok
          ? Object.fromEntries(
              ((await r.json()).lists as { key: string; entries: string[] }[]).map((l) => [l.key, l.entries]),
            )
          : {},
      )
      .catch(() => {
        loaded = null;
        return {};
      });
  return loaded;
}
export const forgetLists = () => {
  loaded = null;
};

export function useList(key: 'rejectionReasons' | 'partnerTags'): string[] {
  const [entries, setEntries] = useState<string[]>([]);
  useEffect(() => {
    let here = true;
    readLists().then((l) => here && setEntries(l[key] ?? []));
    return () => {
      here = false;
    };
  }, [key]);
  return entries;
}

export function ReasonPicker({ value, onPick }: { value: string; onPick: (reason: string) => void }) {
  const reasons = useList('rejectionReasons');
  if (!reasons.length) return null;
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">Common reasons</legend>
      {reasons.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value.trim() === r}
          className="rounded-full border px-2.5 py-1 text-left text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/10"
          onClick={() => onPick(r)}
        >
          {r}
        </button>
      ))}
    </fieldset>
  );
}
