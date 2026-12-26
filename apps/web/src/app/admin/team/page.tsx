'use client';

import {
  Globe,
  Loader2,
  LogOut,
  Mail,
  MoreHorizontal,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserPlus,
  UserX,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { StaffAccessCard } from '@/components/admin/staff-access-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { RolesEditor } from './roles-editor';

interface StaffMember {
  id: string;
  email: string;
  name: string;
  staffRole: string | null;
  status: string;
  twoFactorEnabled: boolean;
  invitePending: boolean;
  lastLogin: string | null;
  createdAt: string;
  dataScope: 'ALL' | 'TEAM' | 'ASSIGNED';
  scopeCountries: string[];
  staffTeam: string | null;
  staffBrandIds: string[];
  staffUnitIds: string[];
  passkeys: number;
  sessions: number;
}

const SCOPE_LABELS = {
  ALL: 'All partners',
  TEAM: 'Their team’s partners',
  ASSIGNED: 'Partners they manage',
} as const;

interface ScopeDraft {
  id: string;
  name: string;
  dataScope: StaffMember['dataScope'];
  staffTeam: string;
  countries: string;
  brandIds: string[];
  unitIds: string[];
}

interface RoleOption {
  key: string;
  label: string;
  description: string;
}

const EMPTY_INVITE = { email: '', name: '', staffRole: 'affiliate_manager' };

export default function StaffPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('staff.manage') ?? false;
  const [members, setMembers] = useState<StaffMember[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState(EMPTY_INVITE);
  const [inviting, setInviting] = useState(false);
  const [teams, setTeams] = useState<string[]>([]);
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([]);
  const [units, setUnits] = useState<{ id: string; name: string; brandId: string }[]>([]);
  const [scope, setScope] = useState<ScopeDraft | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/team');
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      setMembers(data.members ?? []);
      setRoles(data.roles ?? []);
      setTeams(data.teams ?? []);
      setBrands(data.brands ?? []);
      setUnits(data.units ?? []);
    } else {
      toast.error(data.error ?? 'Could not load staff');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const roleLabel = (key: string | null) => roles.find((r) => r.key === key)?.label ?? 'No role';

  async function update(
    id: string,
    change: {
      staffRole?: string;
      status?: string;
      resendInvite?: boolean;
      dataScope?: string;
      staffTeam?: string | null;
      scopeCountries?: string[];
      staffBrandIds?: string[];
      staffUnitIds?: string[];
      signOut?: boolean;
    },
  ) {
    setBusyId(id);
    const res = await fetch('/api/admin/team', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...change }),
    });
    const data = await res.json().catch(() => ({}));
    setBusyId(null);
    if (!res.ok) {
      toast.error(data.error ?? 'Could not update');
      return false;
    }
    toast.success(
      change.resendInvite ? 'Invite sent again' : change.signOut ? 'Signed out everywhere' : 'Saved',
    );
    await load();
    return true;
  }

  async function saveScope(e: React.FormEvent) {
    e.preventDefault();
    if (!scope) return;
    const ok = await update(scope.id, {
      dataScope: scope.dataScope,
      staffTeam: scope.staffTeam.trim() || null,
      scopeCountries: scope.countries
        .split(/[\s,]+/)
        .map((c) => c.trim())
        .filter(Boolean),
      ...(brands.length > 1 && { staffBrandIds: scope.brandIds }),
      ...(units.length > 0 && { staffUnitIds: scope.unitIds }),
    });
    if (ok === true) setScope(null);
  }

  async function signOut(m: StaffMember) {
    if (!window.confirm(`Sign ${m.name} out on every device and turn off their API keys?`)) return;
    await update(m.id, { signOut: true });
  }

  async function onInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviting(true);
    const res = await fetch('/api/admin/team', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(invite),
    });
    const data = await res.json().catch(() => ({}));
    setInviting(false);
    if (!res.ok) return toast.error(data.error ?? 'Could not invite');
    if (data.warning) toast.warning(data.warning);
    else toast.success(`Invite sent to ${invite.email}`);
    setInviteOpen(false);
    setInvite(EMPTY_INVITE);
    await load();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Staff &amp; roles</h1>
          <p className="text-sm text-muted-foreground">
            Who can use the back office, what each role allows and which partners each person sees. Every
            staff member must turn on two-step sign-in: an authenticator app or a passkey.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setInviteOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" />
            Invite staff member
          </Button>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Staff</CardTitle>
          <CardDescription>{members.length} accounts</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  <TableHead>Role and partners seen</TableHead>
                  {canManage && (
                    <TableHead className="w-12">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => {
                  const self = m.id === user?.id;
                  const busy = busyId === m.id;
                  return (
                    <TableRow key={m.id}>
                      <TableCell>
                        <div className="font-medium">
                          {m.name}
                          {self && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}
                        </div>
                        <div className="break-all text-xs text-muted-foreground">{m.email}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                          {m.invitePending ? (
                            <Badge variant="outline">Invited</Badge>
                          ) : m.status === 'ACTIVE' ? (
                            <Badge variant="secondary">Active</Badge>
                          ) : (
                            <Badge variant="destructive">Suspended</Badge>
                          )}
                          {m.twoFactorEnabled || m.passkeys > 0 ? (
                            <span className="inline-flex flex-wrap items-center gap-1 text-sm">
                              <ShieldCheck className="h-4 w-4 text-success" />
                              {[
                                m.twoFactorEnabled && 'App',
                                m.passkeys > 0 && `${m.passkeys} passkey${m.passkeys === 1 ? '' : 's'}`,
                              ]
                                .filter(Boolean)
                                .join(' + ')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                              <ShieldOff className="h-4 w-4" /> Off
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          Last sign-in {m.lastLogin ? new Date(m.lastLogin).toLocaleString() : 'never'}
                        </div>
                      </TableCell>
                      <TableCell>
                        {canManage && !self ? (
                          <Select
                            value={m.staffRole ?? undefined}
                            onValueChange={(value) => update(m.id, { staffRole: value })}
                            disabled={busy}
                          >
                            <SelectTrigger className="w-44" aria-label={`Role for ${m.name}`}>
                              <SelectValue placeholder="No role" />
                            </SelectTrigger>
                            <SelectContent>
                              {roles.map((r) => (
                                <SelectItem key={r.key} value={r.key}>
                                  {r.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          roleLabel(m.staffRole)
                        )}
                        <div className="mt-1 text-sm">
                          <div>{SCOPE_LABELS[m.dataScope]}</div>
                          {(m.staffTeam ||
                            m.scopeCountries.length > 0 ||
                            m.staffBrandIds.length > 0 ||
                            m.staffUnitIds.length > 0) && (
                            <div className="text-xs text-muted-foreground">
                              {[
                                m.staffTeam && `Team ${m.staffTeam}`,
                                m.scopeCountries.length > 0 && m.scopeCountries.join(', '),
                                m.staffBrandIds.length > 0 &&
                                  m.staffBrandIds
                                    .map((b) => brands.find((x) => x.id === b)?.name ?? b)
                                    .join(', '),
                                m.staffUnitIds.length > 0 &&
                                  m.staffUnitIds
                                    .map((u) => units.find((x) => x.id === u)?.name ?? u)
                                    .join(', '),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      {canManage && (
                        <TableCell className="text-right">
                          {(!self || m.invitePending) && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  disabled={busy}
                                  aria-label={`Actions for ${m.name}`}
                                >
                                  {busy ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <MoreHorizontal className="h-4 w-4" />
                                  )}
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {!self && (
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      setScope({
                                        id: m.id,
                                        name: m.name,
                                        dataScope: m.dataScope,
                                        staffTeam: m.staffTeam ?? '',
                                        countries: m.scopeCountries.join(', '),
                                        brandIds: m.staffBrandIds,
                                        unitIds: m.staffUnitIds,
                                      })
                                    }
                                  >
                                    <Globe className="mr-2 h-4 w-4" /> Data scope
                                  </DropdownMenuItem>
                                )}
                                {m.invitePending && (
                                  <DropdownMenuItem onSelect={() => update(m.id, { resendInvite: true })}>
                                    <Mail className="mr-2 h-4 w-4" /> Resend invite
                                  </DropdownMenuItem>
                                )}
                                {!self && m.sessions > 0 && (
                                  <DropdownMenuItem onSelect={() => signOut(m)}>
                                    <LogOut className="mr-2 h-4 w-4" /> Sign out everywhere
                                  </DropdownMenuItem>
                                )}
                                {!self && (
                                  <>
                                    <DropdownMenuSeparator />
                                    {m.status === 'ACTIVE' ? (
                                      <DropdownMenuItem
                                        className="text-destructive focus:text-destructive"
                                        onSelect={() => update(m.id, { status: 'SUSPENDED' })}
                                      >
                                        <UserX className="mr-2 h-4 w-4" /> Suspend
                                      </DropdownMenuItem>
                                    ) : (
                                      <DropdownMenuItem onSelect={() => update(m.id, { status: 'ACTIVE' })}>
                                        <UserCheck className="mr-2 h-4 w-4" /> Reactivate
                                      </DropdownMenuItem>
                                    )}
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <RolesEditor canManage={canManage} onChanged={load} />

      <StaffAccessCard canManage={canManage} />

      <Dialog open={scope !== null} onOpenChange={(o) => !o && setScope(null)}>
        <DialogContent>
          {scope && (
            <form onSubmit={saveScope}>
              <DialogHeader>
                <DialogTitle>Which partners {scope.name} sees</DialogTitle>
                <DialogDescription>
                  Applies to every list, report and export. Partners with no manager are seen only with “All
                  partners”.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="scope-kind">Partners</Label>
                  <Select
                    value={scope.dataScope}
                    onValueChange={(v) => setScope({ ...scope, dataScope: v as ScopeDraft['dataScope'] })}
                  >
                    <SelectTrigger id="scope-kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(SCOPE_LABELS).map(([k, label]) => (
                        <SelectItem key={k} value={k}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="scope-team">Team</Label>
                  <Input
                    id="scope-team"
                    list="staff-teams"
                    maxLength={60}
                    placeholder="e.g. LATAM desk"
                    value={scope.staffTeam}
                    onChange={(e) => setScope({ ...scope, staffTeam: e.target.value })}
                  />
                  <datalist id="staff-teams">
                    {teams.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                  <p className="text-xs text-muted-foreground">
                    With “Their team’s partners”, they see the partners managed by anyone in the same team.
                  </p>
                </div>
                {brands.length > 1 && (
                  <fieldset className="space-y-2" data-testid="scope-brands">
                    <legend className="text-sm font-medium">Brands they work in</legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {brands.map((b) => (
                        <label key={b.id} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={scope.brandIds.includes(b.id)}
                            onCheckedChange={(v) =>
                              setScope({
                                ...scope,
                                brandIds: v
                                  ? [...scope.brandIds, b.id]
                                  : scope.brandIds.filter((x) => x !== b.id),
                              })
                            }
                          />
                          {b.name}
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">None ticked: every brand.</p>
                  </fieldset>
                )}
                {units.length > 0 && (
                  <fieldset className="space-y-2" data-testid="scope-units">
                    <legend className="text-sm font-medium">Only these business units</legend>
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
                      {units.map((u) => (
                        <label key={u.id} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={scope.unitIds.includes(u.id)}
                            onCheckedChange={(v) =>
                              setScope({
                                ...scope,
                                unitIds: v
                                  ? [...scope.unitIds, u.id]
                                  : scope.unitIds.filter((x) => x !== u.id),
                              })
                            }
                          />
                          {u.name}
                          {brands.length > 1 && (
                            <span className="text-xs text-muted-foreground">
                              {brands.find((b) => b.id === u.brandId)?.name}
                            </span>
                          )}
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      They see the partners in these units and the units below them. None ticked: every unit.
                    </p>
                  </fieldset>
                )}
                <div className="space-y-2">
                  <Label htmlFor="scope-countries">Only these countries</Label>
                  <Input
                    id="scope-countries"
                    placeholder="e.g. BR, MX (empty: every country)"
                    value={scope.countries}
                    onChange={(e) => setScope({ ...scope, countries: e.target.value })}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setScope(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busyId === scope.id}>
                  {busyId === scope.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <form onSubmit={onInvite}>
            <DialogHeader>
              <DialogTitle>Invite a staff member</DialogTitle>
              <DialogDescription>
                They get an email with a link to choose a password, then set up two-factor authentication.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="invite-name">Name</Label>
                <Input
                  id="invite-name"
                  required
                  maxLength={120}
                  value={invite.name}
                  onChange={(e) => setInvite({ ...invite, name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-email">Work email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  value={invite.email}
                  onChange={(e) => setInvite({ ...invite, email: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-role">Role</Label>
                <Select
                  value={invite.staffRole}
                  onValueChange={(value) => setInvite({ ...invite, staffRole: value })}
                >
                  <SelectTrigger id="invite-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((r) => (
                      <SelectItem key={r.key} value={r.key}>
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {roles.find((r) => r.key === invite.staffRole)?.description}
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={inviting}>
                {inviting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Send invite
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
