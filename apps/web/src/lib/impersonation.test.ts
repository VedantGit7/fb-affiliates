import { describe, expect, it } from 'vitest';
import { impersonationBlocks } from './impersonation';

describe('signed in as a partner (ADM-6)', () => {
  it('lets staff read everything but the partner’s private account pages', () => {
    expect(impersonationBlocks('GET', '/affiliate', true)).toBeNull();
    expect(impersonationBlocks('GET', '/api/affiliate/dashboard', true)).toBeNull();
    expect(impersonationBlocks('GET', '/account', false)).not.toBeNull();
    expect(impersonationBlocks('GET', '/api/affiliate/privacy', false)).not.toBeNull();
  });
  it('read-only blocks every change', () => {
    expect(impersonationBlocks('POST', '/api/affiliate/links', true)).not.toBeNull();
    expect(impersonationBlocks('PATCH', '/api/affiliate/profile', true)).not.toBeNull();
    expect(impersonationBlocks('DELETE', '/api/affiliate/links/x', true)).not.toBeNull();
  });
  it('full mode allows work but not money, sign-in or the team', () => {
    expect(impersonationBlocks('POST', '/api/affiliate/links', false)).toBeNull();
    expect(impersonationBlocks('PATCH', '/api/affiliate/profile', false)).toBeNull();
    for (const path of [
      '/api/affiliate/payout-accounts',
      '/api/affiliate/payout-accounts/x/confirm',
      '/api/affiliate/payment-request',
      '/api/affiliate/team',
      '/api/affiliate/team/x',
      '/api/affiliate/generate-code',
      '/api/auth/change-password',
      '/api/auth/two-factor/enable',
      '/api/auth/passkey/delete-passkey',
    ])
      expect(impersonationBlocks('POST', path, false), path).not.toBeNull();
  });
  it('always lets staff stop, sign out and see who they are', () => {
    for (const path of ['/api/auth/impersonation/stop', '/api/auth/sign-out'])
      expect(impersonationBlocks('POST', path, true), path).toBeNull();
    expect(impersonationBlocks('GET', '/api/auth/me', true)).toBeNull();
  });
  it('shows the partner’s notifications but never changes them or registers a device (BEY-16)', () => {
    expect(impersonationBlocks('GET', '/api/notifications', false)).toBeNull();
    expect(impersonationBlocks('GET', '/api/notifications/settings', true)).toBeNull();
    expect(impersonationBlocks('POST', '/api/notifications/read', false)).not.toBeNull();
    expect(impersonationBlocks('PUT', '/api/notifications/settings', false)).not.toBeNull();
    expect(impersonationBlocks('POST', '/api/notifications/push', false)).not.toBeNull();
    expect(impersonationBlocks('GET', '/api/notifications/push', false)).not.toBeNull();
  });
});
