import { describe, expect, it } from 'vitest';
import {
  categoriesFor,
  EMAIL_LANGUAGE_KEYS,
  isEmailLanguage,
  isPushEndpoint,
  NOTIFICATION_CATEGORIES,
  notificationSettings,
} from './notifications';

describe('notification choices', () => {
  it('starts from the defaults and drops unknown keys', () => {
    const s = notificationSettings({ inApp: { nope: false }, push: { evil: true } });
    expect(s.inApp.new_commission).toBe(true);
    expect(s.push.new_trader).toBe(false);
    expect('nope' in s.inApp).toBe(false);
    expect('evil' in s.push).toBe(false);
  });

  it('keeps what was chosen', () => {
    const s = notificationSettings({
      inApp: { new_trader: false },
      push: { new_commission: false, fraud: false },
    });
    expect(s.inApp.new_trader).toBe(false);
    expect(s.push.new_commission).toBe(false);
    expect(s.push.fraud).toBe(false);
  });

  it('never turns off a required category in the app, and never pushes what is not shown', () => {
    const s = notificationSettings({
      inApp: { account: false, tasks: false, new_commission: false },
      push: { new_commission: true },
    });
    expect(s.inApp.account).toBe(true);
    expect(s.inApp.tasks).toBe(true);
    expect(s.push.new_commission).toBe(false);
  });

  it('ignores junk', () => {
    expect(notificationSettings(null).inApp.account).toBe(true);
    expect(notificationSettings('x').push.account).toBe(true);
    expect(notificationSettings({ inApp: { new_trader: 'no' } }).inApp.new_trader).toBe(true);
  });

  it('splits the categories by audience', () => {
    const partner = categoriesFor('partner');
    const staff = categoriesFor('staff');
    expect(partner).toContain('new_commission');
    expect(staff).toContain('applications');
    expect(partner.some((k) => staff.includes(k))).toBe(false);
    expect(partner.length + staff.length).toBe(Object.keys(NOTIFICATION_CATEGORIES).length);
  });
});

describe('email languages', () => {
  it('has English first and only two-letter codes', () => {
    expect(EMAIL_LANGUAGE_KEYS[0]).toBe('en');
    for (const k of EMAIL_LANGUAGE_KEYS) expect(k).toMatch(/^[a-z]{2}$/);
    expect(isEmailLanguage('es')).toBe(true);
    expect(isEmailLanguage('xx')).toBe(false);
    expect(isEmailLanguage('toString')).toBe(false);
  });
});

describe('push endpoints', () => {
  it.each([
    ['https://fcm.googleapis.com/fcm/send/abc', true],
    ['https://updates.push.services.mozilla.com/wpush/v2/abc', true],
    ['https://web.push.apple.com/abc', true],
    ['https://wns2-par02p.notify.windows.com/w/?token=abc', true],
    ['http://fcm.googleapis.com/fcm/send/abc', false],
    ['https://fcm.googleapis.com:8443/fcm/send/abc', false],
    ['https://fcm.googleapis.com.evil.test/x', false],
    ['https://evil.test/fcm.googleapis.com', false],
    ['https://127.0.0.1/x', false],
    ['not a url', false],
  ])('%s → %s', (url, ok) => expect(isPushEndpoint(url, {})).toBe(ok));

  it('allows extra hosts for tests only when set', () => {
    expect(isPushEndpoint('http://127.0.0.1:4555/push/1', {})).toBe(false);
    expect(isPushEndpoint('http://127.0.0.1:4555/push/1', { PUSH_EXTRA_HOSTS: '127.0.0.1:4555' })).toBe(true);
  });
});
