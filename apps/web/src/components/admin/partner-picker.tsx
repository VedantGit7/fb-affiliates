'use client';

/**
 * Picks one partner (e.g. a master): click, type part of a name, email, company or referral code,
 * pick. The search runs on the server (/api/admin/affiliates/lookup), so it works with any number
 * of partners and only shows the ones the staff member may see. Every status is listed, with the
 * status shown when it is not Active. Give it an `id` and a `<Label htmlFor>` like any field.
 */
import { PARTNER_STATUS_LABELS, type StoredStatus } from '@fb/shared/partners';
import { Check, ChevronsUpDown, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface PickedPartner {
  id: string;
  name: string;
  email: string;
  referralCode: string;
  status: string;
}

export const partnerLabel = (p: PickedPartner) => `${p.name || p.email} (${p.referralCode})`;

export function PartnerPicker({
  id,
  value,
  onChange,
  exclude,
  placeholder = 'Choose a partner',
  disabled,
  className,
}: {
  id?: string;
  value: PickedPartner | null;
  onChange: (p: PickedPartner) => void;
  /** A partner left out of the list (e.g. the partner being moved) */
  exclude?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<PickedPartner[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    const t = setTimeout(
      () => {
        const qs = new URLSearchParams({ q: search.trim(), ...(exclude && { exclude }) });
        fetch(`/api/admin/affiliates/lookup?${qs}`)
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
          .then((b) => {
            if (!live) return;
            setFound(b.partners ?? []);
            setFailed(false);
          })
          .catch(() => {
            if (!live) return;
            setFound([]);
            setFailed(true);
          })
          .finally(() => live && setLoading(false));
      },
      search ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, search, exclude]);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setSearch('');
      }}
      modal
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          disabled={disabled}
          data-value={value?.id ?? ''}
          className={cn(
            'h-9 w-full justify-between px-3 font-normal shadow-none',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <span className="truncate">{value ? partnerLabel(value) : placeholder}</span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-80 max-w-[calc(100vw-2rem)] p-0"
        align="start"
      >
        <Command shouldFilter={false} loop>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="Search by name, email or code"
            aria-label="Search partners"
          />
          <CommandList className="max-h-72">
            {loading && found.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Searching…
              </div>
            ) : (
              <CommandEmpty>
                {failed
                  ? 'Partners could not be loaded. Try again.'
                  : search.trim()
                    ? `No partner matches “${search.trim()}”.`
                    : 'No partners yet.'}
              </CommandEmpty>
            )}
            <CommandGroup heading={search.trim() ? undefined : 'Newest partners · type to search all'}>
              {found.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  onSelect={() => {
                    onChange(p);
                    setOpen(false);
                    setSearch('');
                  }}
                >
                  <Check className={cn(value?.id === p.id ? 'opacity-100' : 'opacity-0')} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{p.name || p.email}</span>
                      {p.status !== 'ACTIVE' && (
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          {PARTNER_STATUS_LABELS[p.status as StoredStatus] ?? p.status}
                        </Badge>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{p.email}</div>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{p.referralCode}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
