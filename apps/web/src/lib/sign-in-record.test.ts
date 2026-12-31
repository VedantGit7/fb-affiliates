import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));
const { cleanRef, deliveredAs, deviceOf, isInAppBrowser, maskEmail, newRef } = await import(
  './sign-in-record'
);

describe('the sign-in record’s helpers (6.71)', () => {
  it('shows an address only partly', () => {
    expect(maskEmail('Jane.Doe@Example.com ')).toBe('ja•••oe@example.com');
    expect(maskEmail('abcd@example.com')).toBe('ab•••@example.com');
    expect(maskEmail('a@example.com')).toBe('a•••@example.com');
    expect(maskEmail('')).toBe('');
  });

  it('knows which addresses reach the same inbox', () => {
    expect(deliveredAs('first.last+promo@gmail.com')).toBe('firstlast@gmail.com');
    expect(deliveredAs('First.Last@googlemail.com')).toBe('firstlast@gmail.com');
    // Other providers keep their dots
    expect(deliveredAs('first.last+x@example.com')).toBe('first.last@example.com');
  });

  it('names the browser and device, and spots an app’s built-in browser', () => {
    const iphoneSafari =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    expect(deviceOf(iphoneSafari)).toBe('Safari on iPhone');
    const instagram = `${iphoneSafari} Instagram 350.0.0`;
    expect(deviceOf(instagram)).toBe('Instagram app’s browser on iPhone');
    expect(isInAppBrowser(deviceOf(instagram))).toBe(true);
    const webview =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36';
    expect(deviceOf(webview)).toBe('an app’s built-in browser on Android');
    expect(
      deviceOf(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      ),
    ).toBe('Edge on Windows');
    expect(isInAppBrowser('Chrome on Windows')).toBe(false);
    expect(deviceOf(null)).toBeNull();
  });

  it('makes references easy to read off a screen, and reads them back however they are typed', () => {
    for (let i = 0; i < 200; i++) expect(newRef()).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    expect(cleanRef(' ref: k7q-2mx ')).toBe('K7Q2MX');
    expect(cleanRef('Ref K7Q2MX')).toBe('K7Q2MX');
  });
});
