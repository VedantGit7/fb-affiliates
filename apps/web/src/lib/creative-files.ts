/**
 * The creative store (MKT-1): banner images, videos, logos and documents partners download or
 * embed on their sites. Unlike partners' documents these are public (served at /cr/<id>), so they
 * are not encrypted. Kept in a local directory (CREATIVE_STORAGE_DIR, default `.data/creatives`)
 * or, with FILE_STORAGE=s3, in the S3 bucket every web server shares (./object-store).
 *
 * The file's type is read from its first bytes, never from its name or the browser's claim, and
 * only the types below are kept (no SVG or HTML, which could run script on our domain).
 */
import { randomBytes } from 'node:crypto';
import type { CreativeKindKey } from '@fb/shared/marketing';
import { objectStore } from './object-store';

export const MAX_CREATIVE_BYTES = 25 * 1024 * 1024;

export type CreativeMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp'
  | 'video/mp4'
  | 'video/webm'
  | 'application/pdf'
  | 'application/zip';

const IMAGES: CreativeMime[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** What each kind of creative may hold. */
export const KIND_TYPES: Record<CreativeKindKey, CreativeMime[]> = {
  BANNER: IMAGES,
  SOCIAL: IMAGES,
  MAILER: IMAGES,
  VIDEO: ['video/mp4', 'video/webm'],
  LOGO: [...IMAGES, 'application/pdf', 'application/zip'],
  DOCUMENT: [...IMAGES, 'application/pdf', 'application/zip'],
};
export const TYPE_LABEL: Record<CreativeMime, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
  'video/webm': 'WebM',
  'application/pdf': 'PDF',
  'application/zip': 'ZIP',
};

const startsWith = (b: Uint8Array, bytes: number[], at = 0) => bytes.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len));

/** The file's type from its bytes, or null for anything we do not keep. */
export function sniffType(b: Uint8Array): CreativeMime | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp';
  if (ascii(b, 4, 4) === 'ftyp') return 'video/mp4';
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  return null;
}

const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => u16le(b, i) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number) => ((u16be(b, i) << 16) >>> 0) + u16be(b, i + 2);

/** An image's pixel size from its header, or null if it cannot be read. */
export function imageSize(b: Uint8Array, type: CreativeMime): { width: number; height: number } | null {
  const ok = (width: number, height: number) =>
    width > 0 && height > 0 && width <= 20_000 && height <= 20_000 ? { width, height } : null;
  switch (type) {
    case 'image/png':
      return ascii(b, 12, 4) === 'IHDR' ? ok(u32be(b, 16), u32be(b, 20)) : null;
    case 'image/gif':
      return ok(u16le(b, 6), u16le(b, 8));
    case 'image/webp': {
      const chunk = ascii(b, 12, 4);
      if (chunk === 'VP8X') return ok(u24le(b, 24) + 1, u24le(b, 27) + 1);
      if (chunk === 'VP8 ') return ok(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
      if (chunk === 'VP8L') {
        const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
        return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
      return null;
    }
    case 'image/jpeg': {
      // Walk the segments to the first start-of-frame marker
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1] as number;
        const len = u16be(b, i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return ok(u16be(b, i + 7), u16be(b, i + 5));
        i += 2 + len;
      }
      return null;
    }
    default:
      return null;
  }
}

// ─── Storage ─────────────────────────────────────────────────────

export async function saveCreativeFile(data: Uint8Array): Promise<string> {
  const id = randomBytes(21).toString('hex').slice(0, 42);
  const key = `${id.slice(0, 2)}/${id.slice(2)}`;
  await objectStore('creatives').put(key, data);
  return key;
}

export const readCreativeFile = (key: string) => objectStore('creatives').get(key);

export async function deleteCreativeFile(key: string): Promise<void> {
  await objectStore('creatives').delete(key);
}

/** A safe download name: letters, digits, dots, dashes and underscores. */
export function safeFileName(name: string, type: CreativeMime): string {
  const ext = { 'image/jpeg': 'jpg', 'application/zip': 'zip' }[type as string] ?? type.split('/')[1];
  const base =
    name
      .replace(/\.[A-Za-z0-9]{1,5}$/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'creative';
  return `${base}.${ext}`;
}
