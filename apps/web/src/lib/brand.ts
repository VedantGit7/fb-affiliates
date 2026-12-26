/**
 * Brand values for places that cannot read CSS variables (emails, PDFs).
 * Keep in step with packages/ui/src/tokens.css.
 */
export const BRAND = {
  name: 'Funded Beyond Partners',
  company: 'Funded Beyond',
  navy: '#1D3266',
  navyDeep: '#101D42',
  ink: '#0A1F3D',
  muted: '#5B6679',
  surface: '#F3F5F9',
  gradient: 'linear-gradient(135deg, #1D3266 0%, #101D42 100%)',
} as const;

export function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3100').replace(
    /\/$/,
    '',
  );
}

/** Absolute URL of the PNG lockup, for email clients (most do not show SVG). */
export function emailLogoUrl(variant: 'navy' | 'white' = 'navy'): string {
  return `${appUrl()}/brand/fundedbeyond-lockup-${variant}-registered-800w.png`;
}
