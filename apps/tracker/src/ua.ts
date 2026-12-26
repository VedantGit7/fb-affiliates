/** A small user-agent reader for click reports: device type, OS family and browser family. */
export interface UaInfo {
  device: 'desktop' | 'mobile' | 'tablet';
  os: string;
  browser: string;
}

const OS: [RegExp, string][] = [
  [/Windows Phone/i, 'Windows Phone'],
  [/Windows/i, 'Windows'],
  [/iPhone|iPad|iPod/i, 'iOS'],
  [/Android/i, 'Android'],
  [/CrOS/i, 'ChromeOS'],
  [/Mac OS X|Macintosh/i, 'macOS'],
  [/Linux/i, 'Linux'],
];

// Order matters: most browsers also say "Chrome" and "Safari"
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser/, 'Samsung Internet'],
  [/YaBrowser/, 'Yandex'],
  [/Firefox|FxiOS/, 'Firefox'],
  [/Chrome|CriOS|Chromium/, 'Chrome'],
  [/Version\/[\d.]+.*Safari/, 'Safari'],
];

export function parseUserAgent(ua: string): UaInfo {
  const os = OS.find(([re]) => re.test(ua))?.[1] ?? 'Other';
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1] ?? 'Other';
  let device: UaInfo['device'] = 'desktop';
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    device = 'tablet';
  } else if (/Mobi|iPhone|iPod|Windows Phone/i.test(ua)) {
    device = 'mobile';
  }
  return { device, os, browser };
}
