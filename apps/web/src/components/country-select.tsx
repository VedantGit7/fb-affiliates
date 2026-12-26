'use client';

import { countryNameIn, searchCountries } from '@fb/shared/countries';
import { Check, ChevronsUpDown, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
/**
 * Country pickers used by every country field: click, type a name, a code or a common name
 * ("UK", "Holland"), pick. One list and one search (`@fb/shared/countries`), so a country is
 * always a real ISO code. `CountrySelect` picks one; `CountryMultiSelect` keeps a list as chips.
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

/** "Israel (IL)" */
export const countryLabel = (tr: PageTranslate, code: string) =>
  `${countryNameIn(code, tr.locale)} (${code})`;

function CountryList({
  selected,
  onPick,
  clearLabel,
  onClear,
}: {
  selected: (code: string) => boolean;
  onPick: (code: string) => void;
  clearLabel?: string;
  onClear?: () => void;
}) {
  const tr = useT();
  const [search, setSearch] = useState('');
  const results = useMemo(() => searchCountries(search, tr.locale), [search, tr.locale]);
  return (
    <Command shouldFilter={false} loop>
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={tr('Search countries')}
        aria-label={tr('Search countries')}
      />
      <CommandList className="max-h-72">
        <CommandEmpty>{tr('No country matches “{search}”.', { search })}</CommandEmpty>
        <CommandGroup>
          {clearLabel && onClear && !search.trim() && (
            <CommandItem value="__none" onSelect={onClear} className="text-muted-foreground">
              <span className="size-4" aria-hidden />
              {clearLabel}
            </CommandItem>
          )}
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

/**
 * One country. `clearLabel` (e.g. "Any country") adds a first choice that sets no country.
 * Give it an `id` and a `<Label htmlFor>` like any field.
 */
export function CountrySelect({
  id,
  value,
  onChange,
  placeholder,
  clearLabel,
  disabled,
  className,
  invalid,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (code: string | null) => void;
  placeholder?: string;
  clearLabel?: string;
  disabled?: boolean;
  className?: string;
  invalid?: boolean;
  'aria-describedby'?: string;
  'aria-label'?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const code = value ? value.toUpperCase() : null;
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
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-label={ariaLabel}
          disabled={disabled}
          data-value={code ?? ''}
          className={cn(
            'h-9 w-full justify-between px-3 font-normal shadow-none',
            !code && 'text-muted-foreground',
            className,
          )}
        >
          <span className="truncate">
            {code ? countryLabel(tr, code) : (clearLabel ?? (placeholder || tr('Choose a country')))}
          </span>
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <CountryList
          selected={(c) => c === code}
          onPick={(c) => {
            onChange(c);
            setOpen(false);
          }}
          clearLabel={clearLabel}
          onClear={() => {
            onChange(null);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * A list of countries, shown as chips with a remove button each. The list stays open while
 * picking, so several can be added at once; picking a chosen country again removes it.
 */
export function CountryMultiSelect({
  id,
  value,
  onChange,
  placeholder: given,
  disabled,
  className,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string[];
  onChange: (codes: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  'aria-describedby'?: string;
  'aria-label'?: string;
}) {
  const tr = useT();
  const placeholder = given ?? tr('Add a country');
  const [open, setOpen] = useState(false);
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
            aria-describedby={describedBy}
            aria-label={ariaLabel}
            disabled={disabled}
            className="h-9 w-full justify-between px-3 font-normal text-muted-foreground shadow-none"
          >
            <span className="flex items-center gap-2 truncate">
              <Plus className="size-4 shrink-0" aria-hidden />
              {value.length
                ? tr('{placeholder} ({value} chosen)', { placeholder, value: value.length })
                : placeholder}
            </span>
            <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
          <CountryList selected={(c) => chosen.has(c)} onPick={toggle} />
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={tr('Chosen countries')}>
          {value.map((c) => (
            <li
              key={c}
              className="inline-flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs font-medium"
            >
              {countryNameIn(c, tr.locale)}
              <button
                type="button"
                className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                onClick={() => toggle(c)}
                disabled={disabled}
                aria-label={tr('Remove {c}', { c: countryNameIn(c, tr.locale) })}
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
