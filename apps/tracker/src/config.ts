import { type Cidr, type ClientIpSettings, parseCidrList } from './ip';

export interface TrackerConfig {
  port: number;
  production: boolean;
  /**
   * Serve /_dev/landing, a stand-in for the website that loads the site script: always outside
   * production; in production only for tests run on the production images (TRACKER_DEV_LANDING=1).
   */
  devLanding: boolean;
  /** HMAC key for IP hashes. Changing it breaks duplicate-click detection across the change. */
  ipHashSecret: string;
  /** e.g. ".fundedbeyond.com", so the site can read the tracker's cookies. Unset = host-only. */
  cookieDomain?: string;
  /** Header with the visitor's country code from your edge (Cloudflare: cf-ipcountry). */
  countryHeader: string;
  /** Used when the brand has no landing URL yet. */
  defaultLandingUrl: string;
  clientIp: ClientIpSettings;
  /** How long brand and connector settings are cached, in ms (TRACKER_SETTINGS_CACHE_SECONDS, default 60). */
  settingsCacheMs: number;
  dataCentreRanges: Cidr[];
  /**
   * Clicks recorded per visitor IP per minute (SEC-6); over it, the visitor is still sent on but
   * nothing is recorded. 0 or unset = no limit (TRACKER_RATE_LIMIT_PER_MINUTE, default 120).
   */
  clicksPerMinute?: number;
  /**
   * Banner views counted per visitor IP per minute (TRK-12); over it, views are not counted.
   * 0 = no limit (TRACKER_VIEW_LIMIT_PER_MINUTE, default 300).
   */
  viewsPerMinute?: number;
}

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): TrackerConfig {
  const production = env.NODE_ENV === 'production';
  const devLanding = !production || env.TRACKER_DEV_LANDING === '1';
  const port = Number(env.TRACKER_PORT ?? env.PORT ?? 3200);
  const ipHashSecret = env.IP_HASH_SECRET ?? '';
  if (ipHashSecret.length < 32) {
    throw new Error('IP_HASH_SECRET must be at least 32 characters (see .env.example)');
  }
  return {
    port,
    production,
    devLanding,
    ipHashSecret,
    cookieDomain: env.TRACKER_COOKIE_DOMAIN || undefined,
    countryHeader: (env.TRACKER_COUNTRY_HEADER || 'cf-ipcountry').toLowerCase(),
    defaultLandingUrl:
      env.TRACKER_DEFAULT_LANDING_URL ||
      (devLanding ? `http://localhost:${port}/_dev/landing` : 'https://fundedbeyond.com'),
    clientIp: {
      trustedHeaders: list(env.TRUSTED_IP_HEADERS),
      trustedProxies: parseCidrList(env.TRUSTED_PROXIES),
    },
    dataCentreRanges: parseCidrList(env.TRACKER_DATACENTRE_RANGES),
    settingsCacheMs: Number(env.TRACKER_SETTINGS_CACHE_SECONDS ?? 60) * 1000,
    clicksPerMinute: Math.max(0, Number(env.TRACKER_RATE_LIMIT_PER_MINUTE ?? 120) || 0),
    viewsPerMinute: Math.max(0, Number(env.TRACKER_VIEW_LIMIT_PER_MINUTE ?? 300) || 0),
  };
}
