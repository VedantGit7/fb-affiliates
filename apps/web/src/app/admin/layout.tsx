'use client';

import {
  BellRing,
  ChevronsUpDown,
  Eye,
  EyeOff,
  LayoutList,
  LogOut,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CommandMenu } from '@/components/admin/command-menu';
import { StaffMenuChoices } from '@/components/admin/staff-menu-card';
import { AppsProvider, HelpButton } from '@/components/apps/portal-apps';
import { AdminBrandSwitch } from '@/components/brand/brand-switch';
import { BrandMark } from '@/components/brand/logo';
import { NotificationBell } from '@/components/notification-bell';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { NAV_GROUPS, STAFF_MENU_EVENT } from '@/lib/admin-nav';

/** The pages hidden from this person's menu: the owner's choice for everyone and their own (6.68, 6.69) */
function useHiddenPages() {
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    fetch('/api/admin/menu', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { hidden: [] }))
      .then((b) => live && setHidden(b.hidden ?? []))
      .catch(() => undefined);
    const onChange = (e: Event) => setHidden((e as CustomEvent<string[]>).detail ?? []);
    window.addEventListener(STAFF_MENU_EVENT, onChange);
    return () => {
      live = false;
      window.removeEventListener(STAFF_MENU_EVENT, onChange);
    };
  }, []);
  return hidden;
}

function useCanOpen() {
  const { user } = useAuth();
  const list = user?.permissions;
  return useCallback(
    (url: string) => {
      const needed = adminPagePermission(url);
      return !needed || !!list?.includes(needed);
    },
    [list],
  );
}

function AdminSidebar({ hidden }: { hidden: readonly string[] }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const canOpen = useCanOpen();
  const [showHidden, setShowHidden] = useState(false);
  const [myMenu, setMyMenu] = useState(false);
  const hiddenHere = hidden.filter((u) => canOpen(u));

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
        {NAV_GROUPS.map((group) => {
          // A hidden page still shows while it is the one open
          const items = group.items.filter(
            (item) => canOpen(item.url) && (showHidden || !hidden.includes(item.url) || isActive(item.url)),
          );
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
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })}
        {hiddenHere.length > 0 && (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={() => setShowHidden((s) => !s)}
                    className="text-muted-foreground"
                    tooltip={showHidden ? 'Hide them again' : 'Show hidden pages'}
                  >
                    {showHidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    <span>
                      {showHidden
                        ? 'Hide them again'
                        : `Show ${hiddenHere.length} hidden page${hiddenHere.length === 1 ? '' : 's'}`}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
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
                <DropdownMenuItem onClick={() => setMyMenu(true)}>
                  <LayoutList className="mr-2 h-4 w-4" />
                  My menu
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
      <Dialog open={myMenu} onOpenChange={setMyMenu}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>My menu</DialogTitle>
            <DialogDescription>
              Untick the pages you do not use; only your own menu changes. They still open from their link and
              from the search (Ctrl+K).
            </DialogDescription>
          </DialogHeader>
          {myMenu && <StaffMenuChoices scope="mine" canOpen={canOpen} onSaved={() => setMyMenu(false)} />}
        </DialogContent>
      </Dialog>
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
  const hidden = useHiddenPages();
  const canOpen = useCanOpen();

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
        <AdminSidebar hidden={hidden} />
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
                <CommandMenu
                  canOpen={canOpen}
                  hidden={hidden}
                  canFindPartners={!!user.permissions?.includes('affiliates.view')}
                />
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
