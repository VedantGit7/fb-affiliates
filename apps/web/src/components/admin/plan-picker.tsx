'use client';

/**
 * Picks a commission plan from a searchable list (name or description). Used by the add-partner
 * form (where the first choice is "the programme's usual plan") and the partner page's Change plan.
 */
import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useState } from 'react';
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

export interface PickablePlan {
  id: string;
  name: string;
  description: string | null;
}

const NONE = '__none';

export function PlanPicker({
  id,
  plans,
  value,
  onChange,
  noneLabel = 'The programme’s usual plan',
}: {
  id: string;
  plans: PickablePlan[] | null;
  value: string | null;
  onChange: (id: string | null) => void;
  /** The first choice, for no plan of their own; null leaves it out (a plan must be chosen) */
  noneLabel?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);
  const q = search.trim().toLowerCase();
  const shown = (plans ?? []).filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q),
  );
  const chosen = value ? plans?.find((p) => p.id === value) : null;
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
          disabled={!plans}
          className="h-9 w-full min-w-0 justify-between px-3 font-normal shadow-none"
        >
          <span className="truncate">
            {!plans ? 'Loading plans…' : (chosen?.name ?? noneLabel ?? 'Choose a plan')}
          </span>
          <ChevronsUpDown className="ml-1 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-72 max-w-[calc(100vw-2rem)] p-0"
        align="start"
      >
        <Command shouldFilter={false} loop label="Search plans">
          <CommandInput value={search} onValueChange={setSearch} placeholder="Search plans" />
          <CommandList className="max-h-72">
            <CommandEmpty>No plan matches “{search}”.</CommandEmpty>
            <CommandGroup>
              {!q && noneLabel && (
                <CommandItem
                  value={NONE}
                  onSelect={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                >
                  <Check className={cn(value ? 'opacity-0' : 'opacity-100')} aria-hidden />
                  {noneLabel}
                </CommandItem>
              )}
              {shown.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  onSelect={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                >
                  <Check className={cn(p.id === value ? 'opacity-100' : 'opacity-0')} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    {p.description && (
                      <span className="block truncate text-xs text-muted-foreground">{p.description}</span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
