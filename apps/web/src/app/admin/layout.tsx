'use client';

import {
  Activity,
  BarChart3,
  BellRing,
  Blocks,
  Building2,
  Cable,
  CandlestickChart,
  ChevronsUpDown,
  DatabaseZap,
  Earth,
  FileCheck,
  FileText,
  Gauge,
  Globe,
  HandHeart,
  Images,
  KeyRound,
  LayoutDashboard,
  LineChart,
  ListTodo,
  LogOut,
  Mail,
  MailCheck,
  Medal,
  Network,
  Newspaper,
  Percent,
  RefreshCcw,
  Rocket,
  ScrollText,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Store,
  Ticket,
  Trophy,
  UserCheck,
  Users,
  UsersRound,
  Wallet,
  WandSparkles,
  Webhook,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import type React from 'react';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { AppsProvider, HelpButton } from '@/components/apps/portal-apps';
import { AdminBrandSwitch } from '@/components/brand/brand-switch';
import { BrandMark } from '@/components/brand/logo';
import { NotificationBell } from '@/components/notification-bell';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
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
import { adminPagePermission } from '@/lib/admin-access';

type NavItem = { title: string; url: string; icon: typeof LayoutDashboard; badge?: string };

const navGroups: { label: string; items: NavItem[] }[] = [
  {
    label: 'Main Menu',
    items: [
      { title: 'Dashboard', url: '/admin', icon: LayoutDashboard },
      { title: 'Partners', url: '/admin/partners', icon: Users },
      { title: 'Tasks', url: '/admin/tasks', icon: ListTodo },
      { title: 'Traders', url: '/admin/traders', icon: UserCheck },
      { title: 'Sale review', url: '/admin/fraud', icon: ShieldAlert },
      { title: 'Compliance', url: '/admin/compliance', icon: FileCheck },
      { title: 'Payouts', url: '/admin/payouts', icon: Wallet },
      { title: 'Invoices', url: '/admin/invoices', icon: FileText },
      { title: 'Emails', url: '/admin/emails', icon: Mail },
      { title: 'Partner news', url: '/admin/broadcasts', icon: Newspaper },
    ],
  },
  {
    label: 'Marketing',
    items: [
      { title: 'Coupons', url: '/admin/coupons', icon: Ticket },
      { title: 'Creatives', url: '/admin/creatives', icon: Images },
      { title: 'Content kit', url: '/admin/content-kit', icon: WandSparkles },
      { title: 'Links & domains', url: '/admin/links', icon: Globe },
      { title: 'Commission plans', url: '/admin/plans', icon: Percent },
      { title: 'IB plans', url: '/admin/ib-plans', icon: CandlestickChart },
      { title: 'KPI dictionary', url: '/admin/kpis', icon: Gauge },
      { title: 'Boosts & bounties', url: '/admin/promotions', icon: Rocket },
      { title: 'Loyalty', url: '/admin/loyalty', icon: Medal },
      { title: 'Competitions', url: '/admin/competitions', icon: Trophy },
      { title: 'Refer a friend', url: '/admin/friends', icon: HandHeart },
      { title: 'Recalculation', url: '/admin/recalculations', icon: RefreshCcw },
      { title: 'Network', url: '/admin/network', icon: Network },
      { title: 'Marketplace', url: '/admin/marketplace', icon: Store },
    ],
  },
  {
    label: 'Configure',
    items: [
      { title: 'Program Settings', url: '/admin/program-settings', icon: Sliders },
      { title: 'Staff & roles', url: '/admin/team', icon: UsersRound },
      { title: 'Audit log', url: '/admin/audit', icon: ScrollText },
      { title: 'System health', url: '/admin/system', icon: Activity },
      { title: 'Settings', url: '/admin/settings', icon: Settings },
      { title: 'Email services', url: '/admin/email-services', icon: MailCheck },
      { title: 'Countries', url: '/admin/countries', icon: Earth },
      { title: 'Brands', url: '/admin/brands', icon: Building2 },
      { title: 'Reports', url: '/admin/reports', icon: BarChart3 },
      { title: 'AI reports', url: '/admin/ai', icon: Sparkles },
      { title: 'Trading report', url: '/admin/trading', icon: LineChart },
      { title: 'Integrations', url: '/admin/integrations', icon: Cable },
      { title: 'Apps', url: '/admin/apps', icon: Blocks },
      { title: 'Data operations', url: '/admin/data', icon: DatabaseZap },
      { title: 'Postbacks', url: '/admin/postbacks', icon: Send },
      { title: 'Webhooks', url: '/admin/webhooks', icon: Webhook },
      { title: 'API', url: '/admin/api-keys', icon: KeyRound },
    ],
  },
];

function AdminSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();

  const permissions = new Set(user?.permissions ?? []);
  const canOpen = (url: string) => {
    const needed = adminPagePermission(url);
    return !needed || permissions.has(needed);
  };

  const isActive = (url: string) => {
    if (url === '/admin') return pathname === '/admin';
    return pathname.startsWith(url);
  };

  return (
    <Sidebar variant="inset">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <div className="flex items-center gap-3 px-2 py-1.5">
              <BrandMark size={40} />
              <div className="flex flex-col">
                <span className="text-sm font-bold">Funded Beyond</span>
                <span className="text-xs text-muted-foreground">Partner admin</span>
              </div>
            </div>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {navGroups.map((group) => {
          const items = group.items.filter((item) => canOpen(item.url));
          if (items.length === 0) return null;
          return (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map((item) => (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        isActive={isActive(item.url)}
                        data-tour={item.url}
                        onClick={() => router.push(item.url)}
                        tooltip={item.title}
                      >
                        <item.icon className="h-4 w-4" />
                        <span>{item.title}</span>
                        {item.badge && (
                          <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                            {item.badge}
                          </span>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
                  <Avatar className="h-8 w-8 rounded-lg">
                    <AvatarImage src={user?.profilePicture} alt={user?.name} />
                    <AvatarFallback className="rounded-lg bg-primary text-primary-foreground text-xs">
                      {user?.name?.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{user?.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {user?.staffRoleLabel ?? user?.email}
                    </span>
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
                {canOpen('/admin/settings') && (
                  <DropdownMenuItem onClick={() => router.push('/admin/settings')}>
                    <Settings className="mr-2 h-4 w-4" />
                    Settings
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => router.push('/account/security')}>
                  <ShieldCheck className="mr-2 h-4 w-4" />
                  Security &amp; 2FA
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => router.push('/admin/notifications')}>
                  <BellRing className="mr-2 h-4 w-4" />
                  Notifications
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => logout()} className="text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  Log out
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

/** The proxy sends staff back to the dashboard with ?denied=<path> when their role cannot open a page. */
function useDeniedNotice() {
  useEffect(() => {
    const denied = new URLSearchParams(window.location.search).get('denied');
    if (!denied) return;
    toast.error('Your role does not have access to that page.');
    window.history.replaceState(null, '', window.location.pathname);
  }, []);
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  useDeniedNotice();

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="text-center">
          <div className="relative mx-auto h-12 w-12">
            <div className="absolute inset-0 rounded-full border-4 border-muted" />
            <div className="absolute inset-0 animate-spin rounded-full border-4 border-transparent border-t-primary" />
          </div>
          <p className="mt-4 text-sm text-muted-foreground">Loading your dashboard...</p>
        </div>
      </div>
    );
  }

  if (user?.role !== 'ADMIN') {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="text-center space-y-4">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-destructive/10">
            <span className="text-3xl">🔒</span>
          </div>
          <h1 className="text-xl font-bold">Access Denied</h1>
          <p className="text-sm text-muted-foreground">You need admin privileges to access this page</p>
          <Button asChild>
            <a href="/login">Go to Login</a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <AppsProvider base="/api/admin/apps/me">
      <SidebarProvider>
        <AdminSidebar />
        <SidebarInset>
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 h-4" />
            <div className="flex flex-1 items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">
                  Good{' '}
                  {new Date().getHours() < 12
                    ? 'morning'
                    : new Date().getHours() < 18
                      ? 'afternoon'
                      : 'evening'}
                  , {user.name?.split(' ')[0]}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <AdminBrandSwitch />
                <HelpButton />
                <NotificationBell settingsHref="/admin/notifications" />
              </div>
            </div>
          </header>
          <main className="flex-1 overflow-auto p-6">{children}</main>
        </SidebarInset>
      </SidebarProvider>
    </AppsProvider>
  );
}
