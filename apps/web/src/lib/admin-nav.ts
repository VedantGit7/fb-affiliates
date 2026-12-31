/**
 * The back-office menu (6.68): one list for the sidebar, the owner's "Staff menu" choices on
 * Program settings and the menu search (Ctrl+K). The owner can hide pages the programme does not
 * use; a hidden page still opens by its address and through the search. The pages in
 * ALWAYS_IN_MENU cannot be hidden, so the menu choices themselves stay reachable.
 */
import {
  Activity,
  BarChart3,
  Blocks,
  Building2,
  Cable,
  CandlestickChart,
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
  LifeBuoy,
  LineChart,
  ListTodo,
  type LucideIcon,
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

export type NavItem = {
  title: string;
  url: string;
  icon: LucideIcon;
  /** Other words the search finds the page by */
  keywords?: string;
};

export const NAV_GROUPS: readonly { label: string; items: readonly NavItem[] }[] = [
  {
    label: 'Main Menu',
    items: [
      { title: 'Dashboard', url: '/admin', icon: LayoutDashboard, keywords: 'home overview' },
      { title: 'Partners', url: '/admin/partners', icon: Users, keywords: 'affiliates invited applications' },
      { title: 'Tasks', url: '/admin/tasks', icon: ListTodo, keywords: 'to do follow up' },
      { title: 'Traders', url: '/admin/traders', icon: UserCheck, keywords: 'referrals customers clients' },
      { title: 'Sale review', url: '/admin/fraud', icon: ShieldAlert, keywords: 'fraud risk' },
      {
        title: 'Compliance',
        url: '/admin/compliance',
        icon: FileCheck,
        keywords: 'documents kyc agreements',
      },
      { title: 'Payouts', url: '/admin/payouts', icon: Wallet, keywords: 'payments pay methods' },
      { title: 'Invoices', url: '/admin/invoices', icon: FileText, keywords: 'self-billing company details' },
      { title: 'Emails', url: '/admin/emails', icon: Mail, keywords: 'templates messages' },
      {
        title: 'Partner news',
        url: '/admin/broadcasts',
        icon: Newspaper,
        keywords: 'broadcasts announcements',
      },
    ],
  },
  {
    label: 'Marketing',
    items: [
      { title: 'Coupons', url: '/admin/coupons', icon: Ticket, keywords: 'promo codes discount' },
      { title: 'Creatives', url: '/admin/creatives', icon: Images, keywords: 'banners media' },
      { title: 'Content kit', url: '/admin/content-kit', icon: WandSparkles, keywords: 'posts texts' },
      { title: 'Links & domains', url: '/admin/links', icon: Globe, keywords: 'tracking landing pages' },
      { title: 'Commission plans', url: '/admin/plans', icon: Percent, keywords: 'cpa revenue share rates' },
      {
        title: 'IB plans',
        url: '/admin/ib-plans',
        icon: CandlestickChart,
        keywords: 'introducing broker rebates lots',
      },
      { title: 'KPI dictionary', url: '/admin/kpis', icon: Gauge, keywords: 'measures conditions' },
      { title: 'Boosts & bounties', url: '/admin/promotions', icon: Rocket, keywords: 'promotions bonus' },
      { title: 'Loyalty', url: '/admin/loyalty', icon: Medal, keywords: 'levels tiers bronze silver gold' },
      { title: 'Competitions', url: '/admin/competitions', icon: Trophy, keywords: 'contests leaderboard' },
      { title: 'Refer a friend', url: '/admin/friends', icon: HandHeart, keywords: 'friends referral' },
      {
        title: 'Recalculation',
        url: '/admin/recalculations',
        icon: RefreshCcw,
        keywords: 'recalculate commissions',
      },
      { title: 'Network', url: '/admin/network', icon: Network, keywords: 'advertisers offers' },
      { title: 'Marketplace', url: '/admin/marketplace', icon: Store, keywords: 'offers programmes' },
    ],
  },
  {
    label: 'Configure',
    items: [
      {
        title: 'Program Settings',
        url: '/admin/program-settings',
        icon: Sliders,
        keywords: 'programme rules menu',
      },
      {
        title: 'Staff & roles',
        url: '/admin/team',
        icon: UsersRound,
        keywords: 'team permissions invite staff',
      },
      { title: 'Audit log', url: '/admin/audit', icon: ScrollText, keywords: 'history changes' },
      { title: 'System health', url: '/admin/system', icon: Activity, keywords: 'status version worker' },
      {
        title: 'Troubleshoot',
        url: '/admin/troubleshoot',
        icon: LifeBuoy,
        keywords: 'sign in login help problem cannot why reference error support',
      },
      { title: 'Settings', url: '/admin/settings', icon: Settings, keywords: 'profile account' },
      {
        title: 'Email services',
        url: '/admin/email-services',
        icon: MailCheck,
        keywords: 'smtp providers sending',
      },
      { title: 'Countries', url: '/admin/countries', icon: Earth, keywords: 'regions blocked' },
      { title: 'Brands', url: '/admin/brands', icon: Building2, keywords: 'white label' },
      { title: 'Reports', url: '/admin/reports', icon: BarChart3, keywords: 'statistics export' },
      { title: 'AI reports', url: '/admin/ai', icon: Sparkles, keywords: 'questions insights' },
      { title: 'Trading report', url: '/admin/trading', icon: LineChart, keywords: 'volume lots' },
      {
        title: 'Integrations',
        url: '/admin/integrations',
        icon: Cable,
        keywords: 'match-trader platform connectors',
      },
      { title: 'Apps', url: '/admin/apps', icon: Blocks, keywords: 'chat tours analytics' },
      { title: 'Data operations', url: '/admin/data', icon: DatabaseZap, keywords: 'events import' },
      { title: 'Postbacks', url: '/admin/postbacks', icon: Send, keywords: 'pixels s2s' },
      { title: 'Webhooks', url: '/admin/webhooks', icon: Webhook, keywords: 'events callbacks' },
      { title: 'API', url: '/admin/api-keys', icon: KeyRound, keywords: 'api keys tokens' },
    ],
  },
];

/** Pages that stay in the menu whatever the owner chooses */
export const ALWAYS_IN_MENU: readonly string[] = ['/admin', '/admin/program-settings', '/admin/settings'];

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Sent by the Staff menu card when the owner saves (detail: the hidden pages), so the open menu follows */
export const STAFF_MENU_EVENT = 'fb:staff-menu';

/** The pages that can be hidden from the menu */
export const HIDEABLE_PAGES: readonly string[] = NAV_ITEMS.map((i) => i.url).filter(
  (u) => !ALWAYS_IN_MENU.includes(u),
);
