'use client';

import {
  type CurrencyOption,
  currencyNameIn,
  currencyOptions,
  searchCurrencies,
} from '@fb/shared/currencies';
import { Check, ChevronsUpDown, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
/**
 * Currency pickers (P2 step 2.7), like the country pickers: click, type a code or a name
 * ("euro", "dirham"), pick. One list and one search (`@fb/shared/currencies`), so a currency is
 * always a real ISO 4217 code or a supported coin. `among` limits the choice (a method's list).
 */
import { type PageTranslate, useT } from '@/components/i18n';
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

/** "Euro (EUR)" */
export const currencyLabel = (tr: PageTranslate, code: string) =>
  `${currencyNameIn(code, tr.locale)} (${code})`;

function optionsFor(locale: string, among?: readonly string[], fiatOnly?: boolean): CurrencyOption[] {
  const all = currencyOptions()
    .filter((o) => !fiatOnly || !o.coin)
    .map((o) => (locale === 'en' ? o : { ...o, name: currencyNameIn(o.code, locale) }));
  if (!among) return all;
  const set = new Set(among);
  return all.filter((o) => set.has(o.code));
}

function CurrencyList({
  options,
  selected,
  onPick,
}: {
  options: CurrencyOption[];
  selected: (code: string) => boolean;
  onPick: (code: string) => void;
}) {
  const tr = useT();
  const [search, setSearch] = useState('');
  const results = useMemo(() => searchCurrencies(search, options), [search, options]);
  return (
    <Command shouldFilter={false} loop>
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={tr('Search currencies')}
        aria-label={tr('Search currencies')}
      />
      <CommandList className="max-h-72">
        <CommandEmpty>{tr('No currency matches “{search}”.', { search })}</CommandEmpty>
        <CommandGroup>
          {results.map((c) => (
            <CommandItem key={c.code} value={c.code} onSelect={() => onPick(c.code)}>
              <Check className={cn(selected(c.code) ? 'opacity-100' : 'opacity-0')} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{c.code}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** One currency, from `among` when given. Give it an `id` and a `<Label htmlFor>` like any field. */
export function CurrencySelect({
  id,
  value,
  onChange,
  among,
  fiatOnly,
  placeholder,
  disabled,
  className,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (code: string) => void;
  among?: readonly string[];
  fiatOnly?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const options = useMemo(() => optionsFor(tr.locale, among, fiatOnly), [tr.locale, among, fiatOnly]);
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={ariaLabel}
          disabled={disabled}
          data-value={value ?? ''}
          className={cn(
            'h-9 w-full justify-between px-3 font-normal shadow-none',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <span className="truncate">
            {value ? currencyLabel(tr, value) : placeholder || tr('Choose a currency')}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <CurrencyList
          options={options}
          selected={(c) => c === value}
          onPick={(c) => {
            onChange(c);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A list of currencies as chips (a payout method's currencies); picking a chosen one removes it. */
export function CurrencyMultiSelect({
  id,
  value,
  onChange,
  fiatOnly = true,
  placeholder: given,
  disabled,
  className,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string[];
  onChange: (codes: string[]) => void;
  fiatOnly?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const tr = useT();
  const placeholder = given ?? tr('Add a currency');
  const [open, setOpen] = useState(false);
  const options = useMemo(() => optionsFor(tr.locale, undefined, fiatOnly), [tr.locale, fiatOnly]);
  const chosen = new Set(value);
  const toggle = (c: string) => onChange(chosen.has(c) ? value.filter((v) => v !== c) : [...value, c]);
  return (
    <div className={cn('space-y-2', className)}>
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-label={ariaLabel}
            disabled={disabled}
            className="h-9 w-full justify-between px-3 font-normal text-muted-foreground shadow-none"
          >
            <span className="flex items-center gap-2 truncate">
              <Plus className="size-4 shrink-0" aria-hidden />
              {value.length
                ? tr('{placeholder} ({value} chosen)', { placeholder, value: value.length })
                : placeholder || tr('Choose a currency')}
            </span>
            <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
          <CurrencyList options={options} selected={(c) => chosen.has(c)} onPick={toggle} />
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={tr('Chosen currencies')}>
          {value.map((c) => (
            <li
              key={c}
              className="inline-flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs font-medium"
            >
              {c}
              <button
                type="button"
                className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                onClick={() => toggle(c)}
                disabled={disabled}
                aria-label={tr('Remove {c}', { c: currencyNameIn(c, tr.locale) })}
              >
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
