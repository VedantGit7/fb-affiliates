'use client';

/**
 * A phone number with its country code, for staff forms and the partner's own settings: a
 * searchable country-code list (country name, ISO code or "+971") beside the number, with an
 * example number for the country. `phoneFromParts` (@fb/shared/countries) turns the two into the
 * international number that is saved, `splitPhone` a saved number back into the two; a number
 * typed with its own + wins. Texts go through the portal's translations.
 */
import { callingCode, phoneExample, phoneFromParts, searchPhoneCountries } from '@fb/shared/countries';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useT } from '@/components/i18n';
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

/** What the two parts make: the number to save, or that it is not a number yet */
export function phoneState(country: string | null, number: string) {
  const typed = !!number.trim();
  const phone = typed ? phoneFromParts(country, number) : null;
  return { typed, phone, bad: typed && !phone };
}

/** The country-code button and its searchable list */
export function PhoneCountryPicker({
  country,
  onChange,
  disabled,
  label,
  className,
}: {
  country: string | null;
  onChange: (code: string) => void;
  disabled?: boolean;
  /** The button's accessible name (default "Country code") */
  label?: string;
  className?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const results = useMemo(() => searchPhoneCountries(search, tr.locale), [search, tr.locale]);
  const dial = callingCode(country);
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={label ?? tr('Country code')}
          data-value={country ?? ''}
          disabled={disabled}
          className={cn(
            'h-9 w-28 shrink-0 justify-between px-3 font-normal shadow-none',
            !dial && 'text-muted-foreground',
            className,
          )}
        >
          <span className="truncate">{dial ? `${country} +${dial}` : tr('Code')}</span>
          <ChevronsUpDown className="ml-1 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false} loop label={tr('Search country codes')}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={tr('Search a country or code')}
          />
          <CommandList className="max-h-72">
            <CommandEmpty>{tr('No country matches “{search}”.', { search })}</CommandEmpty>
            <CommandGroup>
              {results.map((c) => (
                <CommandItem
                  key={c.code}
                  value={c.code}
                  onSelect={() => {
                    onChange(c.code);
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
  );
}

export function PhoneField({
  id,
  country,
  onCountryChange,
  number,
  onNumberChange,
  invalid,
  disabled,
  'aria-describedby': describedBy,
}: {
  id: string;
  country: string | null;
  onCountryChange: (code: string | null) => void;
  number: string;
  onNumberChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  'aria-describedby'?: string;
}) {
  return (
    <div className="flex min-w-0 gap-2">
      <PhoneCountryPicker country={country} onChange={onCountryChange} disabled={disabled} />
      <Input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        maxLength={32}
        value={number}
        placeholder={phoneExample(country) || undefined}
        disabled={disabled}
        onChange={(e) => onNumberChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className="min-w-0 flex-1"
      />
    </div>
  );
}

/** The line under a phone field: the number that will be saved, what is wrong, or how to type it */
export function PhoneHint({ id, country, number }: { id: string; country: string | null; number: string }) {
  const tr = useT();
  const { phone, bad } = phoneState(country, number);
  return (
    <p
      id={id}
      className={bad ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
      aria-live="polite"
    >
      {phone
        ? tr('Saved as {phone}', { phone })
        : bad
          ? tr('Choose the country code and enter the number (7 to 15 digits with the code).')
          : tr('Choose the country code, then the number as it is dialled in that country.')}
    </p>
  );
}
