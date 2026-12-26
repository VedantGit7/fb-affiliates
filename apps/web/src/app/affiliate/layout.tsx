'use client';

import { msg } from '@fb/i18n';
import {
  BarChart3,
  ChevronsUpDown,
  Coins,
  Eye,
  FileCheck,
  Images,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Link2,
  LogOut,
  Medal,
  Megaphone,
  Network,
  Newspaper,
  Send,
  Settings,
  ShieldCheck,
  Store,
  Ticket,
  Trophy,
  UserCog,
  Users,
  Wallet,
  WandSparkles,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AgreementGate } from '@/components/agreement-gate';
import { AppsGate, AppsProvider, HelpButton } from '@/components/apps/portal-apps';
import { BrandJoin } from '@/components/brand/brand-join';
import { PortalBrandSwitch, type PortalBrands } from '@/components/brand/brand-switch';
import { BrandMark } from '@/components/brand/logo';
import type { AgreementView, ComplianceItemView } from '@/components/compliance-types';
import { useT } from '@/components/i18n';
import { NotificationBell } from '@/components/notification-bell';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { useAuth } from '@/hooks/useAuth';

interface BrandSettings {
  companyName?: string;
  companyLogo?: string;
  /** A brand other than the first, without a logo: its initial instead of the installation's mark */
  initial?: string;
  brandBackgroundColor?: string;
  brandButtonColor?: string;
  brandTextColor?: string;
}

// Each page with the permission it needs, so team members see only what they may use (PRT-13)
const mainNavItems = [
  { title: msg('Dashboard'), url: '/affiliate', icon: LayoutDashboard, perm: 'portal.dashboard.view' },
  { title: msg('Links'), url: '/affiliate/links', icon: Link2, perm: 'portal.links.manage' },
  { title: msg('Campaigns'), url: '/affiliate/campaigns', icon: Megaphone, perm: 'portal.links.manage' },
  { title: msg('Offers'), url: '/affiliate/offers', icon: Store, perm: 'portal.links.manage' },
  { title: msg('Leads'), url: '/affiliate/leads', icon: Inbox, perm: 'portal.leads.send' },
  { title: msg('Creatives'), url: '/affiliate/creatives', icon: Images, perm: 'portal.creatives.view' },
  {
    title: msg('Content kit'),
    url: '/affiliate/content-kit',
    icon: WandSparkles,
    perm: 'portal.content.use',
  },
  { title: msg('Promo codes'), url: '/affiliate/promo-codes', icon: Ticket, perm: 'portal.promo.view' },
  { title: msg('Traders'), url: '/affiliate/traders', icon: Users, perm: 'portal.traders.view' },
  { title: msg('Sub-affiliates'), url: '/affiliate/subs', icon: Network, perm: 'portal.subs.manage' },
  { title: msg('Earnings'), url: '/affiliate/earnings', icon: Coins, perm: 'portal.dashboard.view' },
  { title: msg('My level'), url: '/affiliate/loyalty', icon: Medal, perm: 'portal.dashboard.view' },
  {
    title: msg('Competitions'),
    url: '/affiliate/competitions',
    icon: Trophy,
    perm: 'portal.dashboard.view',
  },
  { title: msg('Payouts'), url: '/affiliate/payouts', icon: Wallet, perm: 'portal.payouts.view' },
  { title: msg('Reports'), url: '/affiliate/reports', icon: BarChart3, perm: 'portal.reports.view' },
  { title: msg('Postbacks'), url: '/affiliate/postbacks', icon: Send, perm: 'portal.postbacks.manage' },
  { title: msg('News'), url: '/affiliate/news', icon: Newspaper, perm: 'portal.dashboard.view' },
];

const accountNavItems = [
  { title: msg('Team'), url: '/affiliate/team', icon: UserCog, perm: 'portal.users.manage' },
  { title: 'API', url: '/affiliate/api-keys', icon: KeyRound, perm: 'portal.api.manage' },
  {
    title: msg('Compliance'),
    url: '/affiliate/compliance',
    icon: FileCheck,
    perm: 'portal.compliance.manage',
  },
  { title: msg('Settings'), url: '/affiliate/settings', icon: Settings, perm: 'portal.profile.manage' },
];

const ALL_NAV = [...mainNavItems, ...accountNavItems];

/** The page a path belongs to: the longest matching menu entry. */
function navItemFor(pathname: string) {
  return ALL_NAV.filter((i) =>
    i.url === '/affiliate' ? pathname === '/affiliate' : pathname.startsWith(i.url),
  ).sort((a, b) => b.url.length - a.url.length)[0];
}

/** Staff signed in as the partner (ADM-6): who, in which mode, and the way back. */
function ImpersonationBanner({ staffName, readOnly }: { staffName: string; readOnly: boolean }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  async function stop() {
    setBusy(true);
    const res = await fetch('/api/auth/impersonation/stop', { method: 'POST' }).catch(() => null);
    const body = await res?.json().catch(() => ({}));
    if (!res?.ok) {
      setBusy(false);
      return toast.error(tr(body?.message) || tr('Could not stop. Sign out instead.'));
    }
    window.location.href = body?.backTo ?? '/admin/partners';
  }
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/15 px-4 py-2 text-sm"
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <Eye className="h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">
          {tr(
            '{staffName} is signed in as this partner{readOnly}. Everything is recorded in the audit log.',
            { staffName, readOnly: readOnly ? tr(', read-only') : tr(', with full access') },
          )}
        </span>
      </span>
      <Button size="sm" variant="outline" onClick={stop} disabled={busy}>
        {tr('Back to the back office')}
      </Button>
    </div>
  );
}

function AffiliateSidebar({ brand }: { brand: BrandSettings }) {
  const tr = useT();
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();

  const isActive = (url: string) => {
    if (url === '/affiliate') return pathname === '/affiliate';
    return pathname.startsWith(url);
  };

  const brandName = brand.companyName || tr('Funded Beyond Partners');
  const allowed = new Set(user?.portalPermissions ?? []);
  // Only for partners in a loyalty plan (GAM-1), and while there are competitions for them (GAM-2)
  const [inPlan, setInPlan] = useState(false);
  const [competitions, setCompetitions] = useState(false);
  // While the brand has offers for the partner (NET-3)
  const [offers, setOffers] = useState(false);
  const [leads, setLeads] = useState(false);
  const mayLink = allowed.has('portal.links.manage');
  const maySendLeads = allowed.has('portal.leads.send');
  // While staff have the content kit switched on (BEY-18)
  const [contentKit, setContentKit] = useState(false);
  const mayMakeContent = allowed.has('portal.content.use');
  useEffect(() => {
    if (!user?.hasAffiliate) return;
    fetch('/api/affiliate/loyalty?brief=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setInPlan(!!d?.inPlan))
      .catch(() => {});
    if (mayMakeContent)
      fetch('/api/affiliate/content-kit?brief=1')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setContentKit(!!d?.open))
        .catch(() => {});
    if (mayLink)
      fetch('/api/affiliate/network-offers?brief=1')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setOffers(!!d?.any))
        .catch(() => {});
    if (maySendLeads)
      fetch('/api/affiliate/lead-products?brief=1')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setLeads(!!d?.any))
        .catch(() => {});
    fetch('/api/affiliate/competitions?brief=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCompetitions(!!d?.any))
      .catch(() => {});
  }, [user?.hasAffiliate, mayMakeContent, mayLink, maySendLeads]);
  const main = mainNavItems.filter(
    (i) =>
      allowed.has(i.perm) &&
      (i.url !== '/affiliate/loyalty' || inPlan) &&
      (i.url !== '/affiliate/competitions' || competitions) &&
      (i.url !== '/affiliate/offers' || offers) &&
      (i.url !== '/affiliate/leads' || leads) &&
      (i.url !== '/affiliate/content-kit' || contentKit),
  );
  const account = accountNavItems.filter((i) => allowed.has(i.perm));

  return (
    <Sidebar variant="inset">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex items-center gap-3 px-2 py-1.5">
              {brand.companyLogo ? (
                <img
                  src={brand.companyLogo}
                  alt={brandName}
                  className="h-10 w-10 rounded-xl object-contain"
                />
              ) : brand.initial ? (
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">
                  {brand.initial}
                </span>
              ) : (
                <BrandMark size={40} />
              )}
              <div className="flex flex-col">
                <span className="text-sm font-bold">{brandName}</span>
                <span className="text-xs text-muted-foreground">
                  {user?.teamMemberOf
                    ? tr('Team of {teamMemberOf}', { teamMemberOf: user.teamMemberOf })
                    : tr('Affiliate Portal')}
                </span>
              </div>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>{tr('Main Menu')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {main.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    isActive={isActive(item.url)}
                    data-tour={item.url}
                    onClick={() => router.push(item.url)}
                    tooltip={tr(item.title)}
                  >
                    <item.icon className="h-4 w-4" />
                    <span>{tr(item.title)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {account.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>{tr('Account')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {account.map((item) => (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton
                      isActive={isActive(item.url)}
                      data-tour={item.url}
                      onClick={() => router.push(item.url)}
                      tooltip={tr(item.title)}
                    >
                      <item.icon className="h-4 w-4" />
                      <span>{tr(item.title)}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
                  <Avatar className="h-8 w-8 rounded-lg">
                    <AvatarFallback className="rounded-lg bg-primary text-xs text-primary-foreground">
                      {user?.name?.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{user?.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{user?.email}</span>
                  </div>
                  <ChevronsUpDown className="ml-auto h-4 w-4" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
                side="bottom"
                align="end"
                sideOffset={4}
              >
                {allowed.has('portal.profile.manage') && (
                  <DropdownMenuItem onClick={() => router.push('/affiliate/settings')}>
                    <Settings className="mr-2 h-4 w-4" />
                    {tr('Settings')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => router.push('/account/security')}>
                  <ShieldCheck className="mr-2 h-4 w-4" />
                  {tr('Security, 2FA & passkeys')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => logout()} className="text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  {tr('Log out')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}

interface Gate {
  due: AgreementView[];
  renewal: boolean;
}

export default function AffiliateLayout({ children }: { children: React.ReactNode }) {
  const tr = useT();
  const { user, loading, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  // A page this person may not use (a team member, PRT-13): send them to the first one they may
  const perms = user?.portalPermissions;
  const here = navItemFor(pathname);
  const blocked = !!user?.hasAffiliate && !!here && !(perms ?? []).includes(here.perm);
  const firstAllowed = ALL_NAV.find((i) => (perms ?? []).includes(i.perm));
  useEffect(() => {
    if (blocked && firstAllowed) router.replace(firstAllowed.url);
  }, [blocked, firstAllowed, router]);
  const [programme, setBrand] = useState<BrandSettings>({});
  // Brands (ROL-4): the brand's own name, colour and logo, except the first brand, which keeps the
  // installation's look; and the person's other brands
  const shown = user?.brand;
  const brand: BrandSettings =
    shown && !shown.first
      ? {
          ...programme,
          companyName: shown.name,
          companyLogo: shown.theme.logoUrl,
          initial: shown.name.slice(0, 1).toUpperCase(),
          brandButtonColor: shown.theme.primaryColor ?? programme.brandButtonColor,
        }
      : shown?.theme.primaryColor
        ? { ...programme, brandButtonColor: shown.theme.primaryColor }
        : programme;
  const themeStyle = shown?.theme.primaryColor
    ? ({
        '--primary': shown.theme.primaryColor,
        '--sidebar-primary': shown.theme.primaryColor,
      } as React.CSSProperties)
    : undefined;
  const [brands, setBrands] = useState<(PortalBrands & { joinRefused: string | null }) | null>(null);
  const loadBrands = useCallback(() => {
    fetch('/api/brands')
      .then((r) => (r.ok ? r.json() : null))
      .then(setBrands)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (user?.isPartner) loadBrands();
  }, [user?.isPartner, loadBrands]);
  // Agreements to accept before anything else (ONB-2, ONB-7); null while checking
  const [gate, setGate] = useState<Gate | null>(null);

  const checkGate = useCallback(async () => {
    const res = await fetch('/api/affiliate/compliance').catch(() => null);
    if (!res?.ok) return setGate({ due: [], renewal: false });
    const d = (await res.json()) as {
      agreementsDue: string[];
      agreements: AgreementView[];
      items: ComplianceItemView[];
    };
    setGate({
      due: d.agreements.filter((a) => d.agreementsDue.includes(a.versionId)),
      renewal: d.items.some(
        (i) => d.agreementsDue.includes(i.agreement?.versionId ?? '') && i.acceptedVersion != null,
      ),
    });
  }, []);

  useEffect(() => {
    if (user?.hasAffiliate) checkGate();
  }, [user?.hasAffiliate, checkGate]);

  useEffect(() => {
    fetch('/api/affiliate/branding')
      .then((res) => res.json())
      .then((data) => {
        if (data.success && data.settings) setBrand(data.settings);
      })
      .catch(() => {});
  }, []);

  if (loading || (user?.hasAffiliate && !gate)) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="text-center">
          <div className="relative mx-auto h-12 w-12">
            <div className="absolute inset-0 rounded-full border-4 border-muted" />
            <div
              className="absolute inset-0 animate-spin rounded-full border-4 border-transparent"
              style={{ borderTopColor: brand.brandButtonColor || 'var(--primary)' }}
            />
          </div>
          <p className="mt-4 text-sm text-muted-foreground">{tr('Loading your dashboard...')}</p>
        </div>
      </div>
    );
  }

  // A partner of another brand, looking at one they have no active account in (ROL-4)
  if (user && !user.hasAffiliate && user.isPartner && !user.impersonation)
    return (
      <div style={themeStyle}>
        <BrandJoin
          brands={brands}
          status={user.brandStatus ?? null}
          onJoined={() => window.location.reload()}
          onLogout={() => logout()}
        />
      </div>
    );

  if (!user?.hasAffiliate) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="text-center space-y-4">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-destructive/10">
            <span className="text-3xl">🔒</span>
          </div>
          <h1 className="text-xl font-bold">{tr('Access Denied')}</h1>
          <p className="text-sm text-muted-foreground">
            {tr('Affiliate account required to access this page')}
          </p>
          <Button asChild>
            <a href="/login">{tr('Go to Login')}</a>
          </Button>
        </div>
      </div>
    );
  }

  // A team member waits for the owner to accept new agreements; they cannot accept for the firm
  if (gate?.due.length && user.teamMemberOf)
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <div className="max-w-md space-y-4 text-center">
          <h1 className="text-xl font-bold">{tr('Waiting for the account owner')}</h1>
          <p className="text-sm text-muted-foreground">
            {tr(
              '{teamMemberOf} needs to accept updated partner terms before the team can use the portal again. Ask the account owner to sign in and accept them.',
              { teamMemberOf: user.teamMemberOf },
            )}
          </p>
          <Button variant="outline" onClick={() => logout()}>
            {tr('Log out')}
          </Button>
        </div>
      </div>
    );

  if (gate?.due.length)
    return (
      <AgreementGate
        agreements={gate.due}
        renewal={gate.renewal}
        onAccepted={checkGate}
        onLogout={() => logout()}
      />
    );

  if (blocked) {
    if (!firstAllowed)
      return (
        <div className="flex h-screen items-center justify-center p-6 text-center text-sm text-muted-foreground">
          {tr('The account owner has not given you access to anything yet.')}
        </div>
      );
    return null;
  }

  return (
    <AppsProvider base="/api/affiliate/apps">
      <SidebarProvider style={themeStyle}>
        <AffiliateSidebar brand={brand} />
        <SidebarInset>
          {user.impersonation && (
            <ImpersonationBanner
              staffName={user.impersonation.staffName}
              readOnly={user.impersonation.readOnly}
            />
          )}
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 h-4" />
            <div className="flex flex-1 items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">
                  {tr('Welcome back, {split}', { split: user.name?.split(' ')[0] })}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <PortalBrandSwitch brands={brands} />
                <HelpButton />
                <NotificationBell settingsHref="/affiliate/settings#notifications" />
              </div>
            </div>
          </header>
          <main className="flex-1 overflow-auto p-6">
            <AppsGate>{children}</AppsGate>
          </main>
        </SidebarInset>
      </SidebarProvider>
    </AppsProvider>
  );
}
