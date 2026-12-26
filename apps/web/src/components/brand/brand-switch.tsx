'use client';

/**
 * The brand switch (ROL-4), in the back office header and the partner portal header. Shown only
 * when there is more than one brand to choose from, so one-brand installations look as before.
 */
import { Check, ChevronsUpDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface Choice {
  id: string;
  name: string;
  note?: string;
}

function Switcher({
  current,
  choices,
  label,
  url,
  extra,
}: {
  current: string;
  choices: Choice[];
  label: string;
  url: string;
  extra?: React.ReactNode;
}) {
  const choose = async (brandId: string) => {
    if (brandId === current) return;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brandId }),
    });
    if (!res.ok) {
      toast.error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not switch');
      return;
    }
    window.location.reload();
  };
  const here = choices.find((c) => c.id === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-[11rem] gap-1 sm:max-w-[16rem]"
          data-testid="brand-switch"
        >
          <span className="truncate">{here?.name ?? current}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        {choices.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => choose(c.id)} data-testid={`brand-choice-${c.id}`}>
            <Check className={`h-4 w-4 ${c.id === current ? '' : 'invisible'}`} />
            <span className="flex-1 truncate">{c.name}</span>
            {c.note && <span className="text-xs text-muted-foreground">{c.note}</span>}
          </DropdownMenuItem>
        ))}
        {extra && (
          <>
            <DropdownMenuSeparator />
            {extra}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Back office: the brands this staff member may work in. */
export function AdminBrandSwitch() {
  const [data, setData] = useState<{ current: string; brands: Choice[] } | null>(null);
  useEffect(() => {
    fetch('/api/admin/brands/switch')
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => {});
  }, []);
  if (!data || data.brands.length < 2) return null;
  return (
    <Switcher
      current={data.current}
      choices={data.brands}
      label="Work in brand"
      url="/api/admin/brands/switch"
    />
  );
}

export interface PortalBrands {
  current: { id: string; name: string };
  accounts: { brandId: string; brandName: string; status: string }[];
  canJoin: 'apply' | 'auto' | null;
  joinable: { id: string; name: string }[];
}

/** Portal: the brands this person is a partner of, and the one being looked at. */
export function PortalBrandSwitch({ brands }: { brands: PortalBrands | null }) {
  const tr = useT();
  if (!brands) return null;
  const choices: Choice[] = brands.accounts.map((a) => ({
    id: a.brandId,
    name: a.brandName,
    note: a.status === 'ACTIVE' ? undefined : a.status === 'PENDING' ? tr('Applied') : tr('Not active'),
  }));
  if (!choices.some((c) => c.id === brands.current.id))
    choices.push({ id: brands.current.id, name: brands.current.name, note: tr('Not joined') });
  for (const b of brands.joinable)
    if (!choices.some((c) => c.id === b.id)) choices.push({ id: b.id, name: b.name, note: tr('Join') });
  if (choices.length < 2) return null;
  return (
    <Switcher
      current={brands.current.id}
      choices={choices}
      label={tr('Your brands')}
      url="/api/brands/switch"
    />
  );
}
