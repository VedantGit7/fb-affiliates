import { describe, expect, it } from 'vitest';
import { imageSize, safeFileName, sniffType } from './creative-files';

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16le = (n: number) => [n & 255, (n >>> 8) & 255];

const png = (w: number, h: number) =>
  bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32(13), 'IHDR', u32(w), u32(h), [8, 6, 0, 0, 0]);
const gif = (w: number, h: number) => bytes('GIF89a', u16le(w), u16le(h), [0, 0, 0]);
const jpeg = (w: number, h: number) =>
  bytes(
    [0xff, 0xd8],
    [0xff, 0xe0, 0, 16],
    'JFIF',
    new Array(10).fill(0),
    [0xff, 0xc0, 0, 17, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 3],
    new Array(12).fill(0),
  );
const webpX = (w: number, h: number) =>
  bytes(
    'RIFF',
    [0, 0, 0, 0],
    'WEBP',
    'VP8X',
    [10, 0, 0, 0],
    [0, 0, 0, 0],
    [
      (w - 1) & 255,
      ((w - 1) >> 8) & 255,
      ((w - 1) >> 16) & 255,
      (h - 1) & 255,
      ((h - 1) >> 8) & 255,
      ((h - 1) >> 16) & 255,
    ],
  );

describe('creative files', () => {
  it('knows the type from the bytes, not the name', () => {
    expect(sniffType(png(1, 1))).toBe('image/png');
    expect(sniffType(gif(1, 1))).toBe('image/gif');
    expect(sniffType(jpeg(1, 1))).toBe('image/jpeg');
    expect(sniffType(webpX(1, 1))).toBe('image/webp');
    expect(sniffType(bytes([0, 0, 0, 0x18], 'ftypmp42'))).toBe('video/mp4');
    expect(sniffType(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe('video/webm');
    expect(sniffType(bytes('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffType(bytes([0x50, 0x4b, 0x03, 0x04]))).toBe('application/zip');
  });

  it('keeps no SVG, HTML or unknown files', () => {
    expect(sniffType(bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffType(bytes('<!doctype html><script>alert(1)</script>'))).toBeNull();
    expect(sniffType(bytes('hello'))).toBeNull();
  });

  it('reads image sizes from the header', () => {
    expect(imageSize(png(728, 90), 'image/png')).toEqual({ width: 728, height: 90 });
    expect(imageSize(gif(300, 250), 'image/gif')).toEqual({ width: 300, height: 250 });
    expect(imageSize(jpeg(1200, 628), 'image/jpeg')).toEqual({ width: 1200, height: 628 });
    expect(imageSize(webpX(160, 600), 'image/webp')).toEqual({ width: 160, height: 600 });
    expect(imageSize(png(0, 90), 'image/png')).toBeNull();
    expect(imageSize(bytes([0xff, 0xd8, 0x00]), 'image/jpeg')).toBeNull();
  });

  it('makes safe download names', () => {
    expect(safeFileName('Summer banner (728x90).PNG', 'image/png')).toBe('Summer-banner-728x90.png');
    expect(safeFileName('../../etc/passwd', 'image/jpeg')).toBe('..-..-etc-passwd.jpg');
    expect(safeFileName('', 'application/pdf')).toBe('creative.pdf');
  });
});
