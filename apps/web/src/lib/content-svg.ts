import { NextResponse } from 'next/server';

/**
 * Sends a banner we drew (content kit). Our SVG holds no script, and the headers make sure none
 * could run: no sniffing, a sandbox, nothing loaded from elsewhere (the logo is inside it).
 */
export function svgResponse(svg: string, o: { cache: boolean; download?: string | null }) {
  return new NextResponse(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Disposition': o.download ? `attachment; filename="${o.download}"` : 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': o.cache ? 'public, max-age=300' : 'no-store',
    },
  });
}

/** Marks a banner that may not be used yet, so a saved preview is no use. */
export function previewMark(svg: string, w: number, h: number, label: string): string {
  const size = Math.max(10, Math.round(Math.min(w, h) * 0.09));
  const mark = `<g opacity="0.55" pointer-events="none"><rect x="0" y="${(h / 2 - size).toFixed(1)}" width="${w}" height="${size * 2}" fill="#B42318"/><text x="${w / 2}" y="${(h / 2 + size * 0.35).toFixed(1)}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="700" fill="#FFFFFF" text-anchor="middle">${label.replace(/[&<>"']/g, '')}</text></g>`;
  return svg.replace(/<\/svg>$/, `${mark}</svg>`);
}
