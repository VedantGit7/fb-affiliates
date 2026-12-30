'use client';

/**
 * Menu search (6.68): Ctrl+K (⌘K on a Mac), or the Search button, finds any back-office page the
 * staff member may open, hidden from the menu or not, and partners by name, email or code.
 */
import { Search, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import type { PickedPartner } from '@/components/admin/partner-picker';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { NAV_GROUPS, type NavItem } from '@/lib/admin-nav';

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Every word typed appears in the page's title, group or keywords */
export function matchesPage(item: NavItem, group: string, query: string): boolean {
  const hay = words(`${item.title} ${group} ${item.keywords ?? ''}`);
  return words(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export function CommandMenu({
  canOpen,
  hidden,
  canFindPartners,
}: {
  canOpen: (url: string) => boolean;
  hidden: readonly string[];
  canFindPartners: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [partners, setPartners] = useState<PickedPartner[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  // Partners, once two letters are typed
  useEffect(() => {
    const q = query.trim();
    if (!open || !canFindPartners || q.length < 2) {
      setPartners([]);
      return;
    }
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      fetch(`/api/admin/affiliates/lookup?${new URLSearchParams({ q })}`)
        .then((r) => (r.ok ? r.json() : { partners: [] }))
        .then((b) => live && setPartners((b.partners ?? []).slice(0, 8)))
        .catch(() => live && setPartners([]))
        .finally(() => live && setSearching(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, open, canFindPartners]);

  const groups = useMemo(
    () =>
      NAV_GROUPS.map((g) => ({
        label: g.label,
        items: g.items.filter((i) => canOpen(i.url) && matchesPage(i, g.label, query)),
      })).filter((g) => g.items.length > 0),
    [canOpen, query],
  );

  const go = (url: string) => {
    setOpen(false);
    router.push(url);
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-2 text-muted-foreground"
        onClick={() => setOpen(true)}
        aria-label="Find pages and partners (Ctrl+K)"
      >
        <Search className="h-4 w-4" />
        <span className="hidden sm:inline">Search</span>
        <kbd className="pointer-events-none hidden rounded border bg-muted px-1.5 font-mono text-[10px] md:inline">
          Ctrl K
        </kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="overflow-hidden p-0">
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">
            Find a back-office page{canFindPartners ? ' or a partner' : ''}
          </DialogDescription>
          <Command
            shouldFilter={false}
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-2.5"
          >
            <CommandInput
              placeholder={canFindPartners ? 'Search pages and partners…' : 'Search pages…'}
              value={query}
              onValueChange={setQuery}
            />
            <CommandList className="max-h-[60vh]">
              <CommandEmpty>{searching ? 'Searching…' : 'Nothing found.'}</CommandEmpty>
              {groups.map((g) => (
                <CommandGroup key={g.label} heading={g.label}>
                  {g.items.map((i) => (
                    <CommandItem key={i.url} value={i.url} onSelect={() => go(i.url)}>
                      <i.icon className="mr-2 h-4 w-4" />
                      <span>{i.title}</span>
                      {hidden.includes(i.url) && (
                        <span className="ml-auto text-xs text-muted-foreground">Hidden from the menu</span>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
              {partners.length > 0 && (
                <CommandGroup heading="Partners">
                  {partners.map((p) => (
                    <CommandItem
                      key={p.id}
                      value={`partner:${p.id}`}
                      onSelect={() => go(`/admin/partners/${p.id}`)}
                    >
                      <UserRound className="mr-2 h-4 w-4" />
                      <span className="min-w-0 truncate">
                        {p.name || p.email}
                        <span className="ml-2 text-xs text-muted-foreground">{p.email}</span>
                      </span>
                      <span className="ml-auto pl-2 font-mono text-xs text-muted-foreground">
                        {p.referralCode}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
