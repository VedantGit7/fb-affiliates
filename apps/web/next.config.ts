import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { isHttps, staticSecurityHeaders } from './src/lib/security-headers';

const nextConfig: NextConfig = {
  // Standalone output for Docker images
  output: 'standalone',
  // Pictures are served as they are: Next's resizer (sharp) bundles libvips, LGPL-3.0, which we
  // do not ship (pnpm-workspace.yaml). The only pictures here are the logos and uploads.
  images: { unoptimized: true },
  experimental: {
    // The proxy holds a request's body in memory up to this size, and cuts off the rest. Creatives
    // may be 25 MB (lib/creative-files.ts): at the default 10 MB, larger ones failed (step 5.2).
    // The HTTPS proxy in front keeps other addresses far smaller (RUNBOOK part 2).
    proxyClientMaxBodySize: '26mb',
  },
  // Workspace packages are shipped as TypeScript source
  transpilePackages: [
    '@fb/api-contract',
    '@fb/db',
    '@fb/shared',
    '@fb/platforms',
    '@fb/ingest',
    '@fb/engine',
    '@fb/stats',
    '@fb/mail',
    '@fb/ops',
    '@fb/telemetry',
    '@fb/i18n',
    '@fb/ai',
  ],
  // pg uses Node APIs; keep it out of the bundle
  serverExternalPackages: ['pg', '@prisma/adapter-pg', 'pino'],
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  // The invoice PDF's font is read from disk at run time (lib/pdf-fonts.ts)
  outputFileTracingIncludes: { '/api/**/invoices/**': ['./assets/fonts/*.ttf'] },
  // SEC-4: fixed security headers on every response (the CSP is set per page by src/proxy.ts)
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: staticSecurityHeaders(isHttps()) }];
  },
  // Refferq's Customers (submitted leads) became Traders from the platform in step 1.8
  async redirects() {
    return [
      { source: '/admin/customers', destination: '/admin/traders', permanent: false },
      { source: '/admin/customers/:id', destination: '/admin/traders', permanent: false },
      // The portal's Referrals (hand-submitted leads) became the partner's Traders in step 2.1
      { source: '/affiliate/referrals', destination: '/affiliate/traders', permanent: false },
      // Usage is a tab of the API page since step 3.9
      { source: '/admin/api-analytics', destination: '/admin/api-keys', permanent: false },
      // Resources became creatives in step 2.9
      { source: '/admin/resources', destination: '/admin/creatives', permanent: false },
      { source: '/affiliate/resources', destination: '/affiliate/creatives', permanent: false },
    ];
  },
};

export default nextConfig;
