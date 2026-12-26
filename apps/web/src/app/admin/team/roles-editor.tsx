'use client';

/**
 * The roles editor (ROL-1): built-in roles to read, custom roles to add and change. A custom role
 * is its own permissions, plus every permission of the roles it includes, minus the ones it
 * leaves out. The server checks that nobody gives a role more than they have themselves.
 */
import { STAFF_PERMISSIONS } from '@fb/shared/permissions';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface Role {
  key: string;
  label: string;
  description: string;
  builtIn: boolean;
  permissions: string[];
  members: number;
  own: { permissions: string[]; includes: string[]; excludes: string[] } | null;
}

interface Draft {
  key: string;
  label: string;
  description: string;
  permissions: string[];
  includes: string[];
  excludes: string[];
}

const EMPTY: Draft = { key: '', label: '', description: '', permissions: [], includes: [], excludes: [] };

const AREA_LABELS: Record<string, string> = {
  account: 'Own account',
  dashboard: 'Dashboard',
  audit: 'Audit log',
  creatives: 'Creatives',
  emails: 'Emails',
  events: 'Events',
  invoices: 'Invoices',
  privacy: 'Privacy',
  promo: 'Promo codes',
  transactions: 'Transactions',
  affiliates: 'Partners',
  commissions: 'Commissions',
  payouts: 'Payments',
  plans: 'Plans',
  reports: 'Reports',
  referrals: 'Traders',
  fraud: 'Fraud',
  compliance: 'Compliance',
  integrations: 'Integrations',
  data: 'Data',
  settings: 'Settings',
  staff: 'Staff',
};

/** The permissions grouped by area (the part before the dot), in catalogue order. */
function groups() {
  const out = new Map<string, [string, string][]>();
  for (const [key, label] of Object.entries(STAFF_PERMISSIONS)) {
    const area = key.split('.')[0];
    out.set(area, [...(out.get(area) ?? []), [key, label]]);
  }
  return [...out.entries()];
}

function toggle(list: string[], value: string, on: boolean) {
  return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
}

export function RolesEditor({ canManage, onChanged }: { canManage: boolean; onChanged: () => void }) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null); // '' = new
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const all = useMemo(groups, []);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/team/roles');
    const data = await res.json().catch(() => ({}));
    if (res.ok) setRoles(data.roles ?? []);
    else toast.error(data.error ?? 'Could not load roles');
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  // What the role being edited will grant, worked out the way the server does
  const effective = useMemo(() => {
    const set = new Set(draft.permissions);
    for (const k of draft.includes)
      for (const p of roles.find((r) => r.key === k)?.permissions ?? []) set.add(p);
    for (const p of draft.excludes) set.delete(p);
    return set;
  }, [draft, roles]);

  function open(role: Role | null) {
    setEditing(role ? role.key : '');
    setDraft(
      role?.own
        ? {
            key: role.key,
            label: role.label,
            description: role.description,
            permissions: role.own.permissions,
            includes: role.own.includes,
            excludes: role.own.excludes,
          }
        : EMPTY,
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await fetch(editing ? `/api/admin/team/roles/${editing}` : '/api/admin/team/roles', {
      method: editing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
    const data = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return toast.error(data.error ?? 'Could not save the role');
    toast.success(editing ? 'Role saved' : 'Role added');
    setEditing(null);
    await load();
    onChanged();
  }

  async function remove(role: Role) {
    if (!window.confirm(`Delete the role “${role.label}”?`)) return;
    const res = await fetch(`/api/admin/team/roles/${role.key}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(data.error ?? 'Could not delete the role');
    toast.success('Role deleted');
    await load();
    onChanged();
  }

  const others = roles.filter((r) => r.key !== editing);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0">
          <CardTitle>Roles</CardTitle>
          <CardDescription>
            Built-in roles cannot change. A custom role can include other roles and leave out single
            permissions. Every action is checked on the server, whatever the screen shows.
          </CardDescription>
        </div>
        {canManage && (
          <Button size="sm" onClick={() => open(null)}>
            <Plus className="mr-1 h-4 w-4" /> Add role
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        {loading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        {roles.map((r) => (
          <div key={r.key} className="min-w-0 rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.label}</span>
              <Badge variant={r.builtIn ? 'secondary' : 'outline'}>{r.builtIn ? 'Built-in' : 'Custom'}</Badge>
              <span className="text-xs text-muted-foreground">
                {r.members} {r.members === 1 ? 'member' : 'members'} · {r.permissions.length} permissions
              </span>
            </div>
            {r.description && <p className="mt-1 text-sm text-muted-foreground">{r.description}</p>}
            {r.own && (r.own.includes.length > 0 || r.own.excludes.length > 0) && (
              <p className="mt-1 text-xs text-muted-foreground">
                {r.own.includes.length > 0 &&
                  `Includes ${r.own.includes.map((k) => roles.find((x) => x.key === k)?.label ?? k).join(', ')}. `}
                {r.own.excludes.length > 0 && `Leaves out ${r.own.excludes.join(', ')}.`}
              </p>
            )}
            {canManage && !r.builtIn && (
              <div className="mt-2 flex gap-2">
                <Button variant="outline" size="sm" onClick={() => open(r)}>
                  <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                </Button>
                <Button variant="outline" size="sm" onClick={() => remove(r)} disabled={r.members > 0}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                </Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <form onSubmit={save}>
            <DialogHeader>
              <DialogTitle>{editing ? `Edit ${draft.label || 'role'}` : 'Add a role'}</DialogTitle>
              <DialogDescription>
                The role grants {effective.size} permissions. You can only give permissions you have.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="role-label">Name</Label>
                  <Input
                    id="role-label"
                    required
                    maxLength={80}
                    value={draft.label}
                    onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  />
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="role-key">Key</Label>
                  <Input
                    id="role-key"
                    required
                    disabled={!!editing}
                    maxLength={40}
                    placeholder="e.g. payments_clerk"
                    value={draft.key}
                    onChange={(e) => setDraft({ ...draft, key: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="role-description">Description</Label>
                <Input
                  id="role-description"
                  maxLength={300}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Includes the roles</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {others.map((r) => (
                    <label key={r.key} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={draft.includes.includes(r.key)}
                        onChange={(e) =>
                          setDraft({ ...draft, includes: toggle(draft.includes, r.key, e.target.checked) })
                        }
                      />
                      {r.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="space-y-3">
                <legend className="text-sm font-medium">Permissions</legend>
                <p className="text-xs text-muted-foreground">
                  Tick to give a permission; “Leave out” removes one an included role would give.
                </p>
                {all.map(([area, perms]) => (
                  <div key={area} className="rounded-md border p-3">
                    <div className="mb-2 text-sm font-medium">{AREA_LABELS[area] ?? area}</div>
                    <div className="grid gap-2">
                      {perms.map(([key, label]) => {
                        const inherited = draft.includes.some((k) =>
                          roles.find((r) => r.key === k)?.permissions.includes(key),
                        );
                        return (
                          <div key={key} className="flex flex-wrap items-start justify-between gap-2 text-sm">
                            <label className="flex min-w-0 flex-1 items-start gap-2">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={effective.has(key)}
                                disabled={inherited}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    permissions: toggle(draft.permissions, key, e.target.checked),
                                  })
                                }
                              />
                              <span className="min-w-0 break-words">
                                <code className="text-xs">{key}</code>{' '}
                                <span className="text-muted-foreground">{label}</span>
                              </span>
                            </label>
                            {inherited && (
                              <label className="flex items-center gap-1 text-xs text-muted-foreground">
                                <input
                                  type="checkbox"
                                  checked={draft.excludes.includes(key)}
                                  onChange={(e) =>
                                    setDraft({
                                      ...draft,
                                      excludes: toggle(draft.excludes, key, e.target.checked),
                                    })
                                  }
                                />
                                Leave out
                              </label>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </fieldset>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Save role
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
