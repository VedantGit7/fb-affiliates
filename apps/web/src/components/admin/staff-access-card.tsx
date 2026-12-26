'use client';

/** Staff & roles: the addresses staff can work from (ROL-6, optional). */
import { MapPinHouse, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface Address {
  cidr: string;
  note: string;
}
interface View {
  enabled: boolean;
  addresses: Address[];
  yours: string | null;
  unreliable: boolean;
  switchedOff: boolean;
}

export function StaffAccessCard({ canManage }: { canManage: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [rows, setRows] = useState<(Address & { id: number })[]>([]);
  const [busy, setBusy] = useState(false);

  const show = useCallback((v: View) => {
    setView(v);
    setEnabled(v.enabled);
    setRows(v.addresses.map((a, id) => ({ ...a, id })));
  }, []);

  useEffect(() => {
    fetch('/api/admin/staff-access')
      .then(async (r) => r.ok && show(await r.json()))
      .catch(() => {});
  }, [show]);

  const add = (a: Address) =>
    setRows((list) => [...list, { ...a, id: Math.max(-1, ...list.map((r) => r.id)) + 1 }]);
  const set = (id: number, change: Partial<Address>) =>
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...change } : r)));

  async function save() {
    setBusy(true);
    const res = await fetch('/api/admin/staff-access', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled,
        addresses: rows.filter((r) => r.cidr.trim()).map(({ cidr, note }) => ({ cidr, note })),
      }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast.error(body?.error ?? 'Could not save');
    show(body);
    toast.success(
      body.enabled ? 'Saved. Staff can only work from these addresses' : 'Saved. The list is off',
    );
  }

  if (!view) return null;
  const mine = view.yours;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <MapPinHouse className="h-5 w-5" />
          Where staff can work from
          <Badge variant={view.enabled && !view.switchedOff ? 'secondary' : 'outline'}>
            {view.enabled && !view.switchedOff ? 'On' : 'Off'}
          </Badge>
        </CardTitle>
        <CardDescription>
          When this is on, staff can only sign in and work from the addresses below: the office, a VPN. A
          stolen password is no use elsewhere. Partners are not affected. Staff API keys follow the list too,
          unless a key has its own.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {view.switchedOff && (
          <Alert>
            <AlertDescription>
              The server setting STAFF_IP_ALLOWLIST=off switches this off, whatever is saved here.
            </AlertDescription>
          </Alert>
        )}
        {view.unreliable && (
          <Alert>
            <AlertDescription>
              The server cannot be sure of visitors’ addresses yet, so this cannot be switched on. Set
              TRUSTED_PROXIES or TRUSTED_IP_HEADERS first (see the README).
            </AlertDescription>
          </Alert>
        )}
        <div className="flex items-center gap-3">
          <Switch id="staff-access-on" checked={enabled} disabled={!canManage} onCheckedChange={setEnabled} />
          <Label htmlFor="staff-access-on">Only let staff in from these addresses</Label>
        </div>
        {rows.length > 0 && (
          <ul className="space-y-2">
            {rows.map((r, i) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label={`Address ${i + 1}`}
                  className="w-full font-mono sm:w-56"
                  placeholder="203.0.113.7 or 203.0.113.0/24"
                  maxLength={64}
                  value={r.cidr}
                  disabled={!canManage}
                  onChange={(e) => set(r.id, { cidr: e.target.value })}
                />
                <Input
                  aria-label={`Note for address ${i + 1}`}
                  className="min-w-0 flex-1"
                  placeholder="What it is, e.g. Office"
                  maxLength={80}
                  value={r.note}
                  disabled={!canManage}
                  onChange={(e) => set(r.id, { note: e.target.value })}
                />
                {canManage && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove address ${i + 1}`}
                    onClick={() => setRows((list) => list.filter((x) => x.id !== r.id))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          {mine ? (
            <>
              You are at <span className="font-mono">{mine}</span> now. To avoid locking yourself out, the
              list must include it.
            </>
          ) : (
            'The server cannot tell your address.'
          )}
        </p>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => add({ cidr: '', note: '' })}>
              <Plus className="mr-1 h-4 w-4" /> Add an address
            </Button>
            {mine && !rows.some((r) => r.cidr.trim() === mine) && (
              <Button variant="outline" onClick={() => add({ cidr: mine, note: '' })}>
                <Plus className="mr-1 h-4 w-4" /> Add mine
              </Button>
            )}
            <Button onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
