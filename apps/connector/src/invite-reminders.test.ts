import { describe, expect, it } from 'vitest';
import { inviteUrl, reminderDue } from './invite-reminders';

const H = 3_600_000;
const at = (h: number) => new Date(Date.UTC(2027, 0, 1) + h * H);

describe('when an invited partner is reminded', () => {
  it('is the set hours before the link stops working', () => {
    expect(reminderDue({ createdAt: at(0), expiresAt: at(72) }, 24)).toEqual(at(48));
  });
  it('is halfway through a link shorter than that', () => {
    expect(reminderDue({ createdAt: at(0), expiresAt: at(12) }, 24)).toEqual(at(6));
    expect(reminderDue({ createdAt: at(0), expiresAt: at(24) }, 24)).toEqual(at(12));
  });
  it('is never for a password-reset link (an hour) or with reminders off', () => {
    expect(reminderDue({ createdAt: at(0), expiresAt: at(1) }, 24)).toBeNull();
    expect(reminderDue({ createdAt: at(0), expiresAt: at(72) }, 0)).toBeNull();
  });
});

describe('the reminder link', () => {
  it('is the invitation link Better Auth made, landing on the partner page', () => {
    expect(inviteUrl('tok123', 'https://p.example')).toBe(
      'https://p.example/api/auth/reset-password/tok123?callbackURL=%2Freset-password%3Finvite%3Dpartner',
    );
  });
});
