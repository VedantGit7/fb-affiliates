/**
 * The web app manifest (BEY-16): the portal and back office can be installed as an app, which
 * opens at /start (the signed-in person's home). Icons are the registered square mark.
 */
import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/start',
    name: 'Funded Beyond Partners',
    short_name: 'FB Partners',
    description: 'The Funded Beyond partner portal and back office.',
    start_url: '/start',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#1d3266',
    icons: [
      { src: '/apple-icon.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
}
