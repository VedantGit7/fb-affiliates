'use client';

/**
 * A phone number with its country code, for staff forms: a searchable country-code list (country
 * name, ISO code or "+91") beside the number. `phoneFromParts` (@fb/shared/countries) turns the
 * two into the international number that is saved; a number typed with its own + wins.
 */
import { callingCode, countryFromLocales, searchPhoneCountries } from '@fb/shared/countries';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** The country this browser is set to, as a first guess for the code */
export function browserCountry(): string | null {
  if (typeof navigator === 'undefined') return null;
  const c = countryFromLocales(navigator.languages);
  return callingCode(c) ? c : null;
}

export function PhoneField({
  id,
  country,
  onCountryChange,
  number,
  onNumberChange,
  invalid,
  'aria-describedby': describedBy,
}: {
  id: string;
  country: string | null;
  onCountryChange: (code: string | null) => void;
  number: string;
  onNumberChange: (value: string) => void;
  invalid?: boolean;
  'aria-describedby'?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const results = useMemo(() => searchPhoneCountries(search), [search]);
  const dial = callingCode(country);
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  return (
    <div className="flex min-w-0 gap-2">
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-label="Country code"
            data-value={country ?? ''}
            className={cn(
              'h-9 w-28 shrink-0 justify-between px-3 font-normal shadow-none',
              !dial && 'text-muted-foreground',
            )}
          >
            <span className="truncate">{dial ? `${country} +${dial}` : 'Code'}</span>
            <ChevronsUpDown className="ml-1 size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 max-w-[calc(100vw-2rem)] p-0" align="start">
          <Command shouldFilter={false} loop>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder="Search a country or code"
              aria-label="Search country codes"
            />
            <CommandList className="max-h-72">
              <CommandEmpty>No country matches “{search}”.</CommandEmpty>
              <CommandGroup>
                {results.map((c) => (
                  <CommandItem
                    key={c.code}
                    value={c.code}
                    onSelect={() => {
                      onCountryChange(c.code);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn(c.code === country ? 'opacity-100' : 'opacity-0')} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">+{c.dial}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <Input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        maxLength={32}
        value={number}
        onChange={(e) => onNumberChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className="min-w-0 flex-1"
      />
    </div>
  );
}
