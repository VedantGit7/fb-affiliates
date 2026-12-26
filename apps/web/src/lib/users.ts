/**
 * Creating users with a password. Passwords live in the Better Auth `accounts`
 * table (providerId "credential"), never on the user row.
 */
import type { Role, UserStatus } from '@fb/db';
import { DEFAULT_STAFF_ROLE, type StaffRoleKey } from '@fb/shared/permissions';
import { hashPassword } from '@/lib/password';
import { prisma } from '@/lib/prisma';

export const CREDENTIAL_PROVIDER = 'credential';

export async function createCredentialUser(input: {
  email: string;
  name: string;
  password: string;
  role: Role;
  status: UserStatus;
  /** Staff role key (@fb/shared/permissions); defaults to super admin for ADMIN users. */
  staffRole?: StaffRoleKey;
  /** Portal and email language; English when left out */
  locale?: string;
}) {
  const passwordHash = await hashPassword(input.password);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email.toLowerCase().trim(),
        name: input.name.trim(),
        role: input.role,
        status: input.status,
        ...(input.locale && { locale: input.locale }),
        staffRole: input.role === 'ADMIN' ? (input.staffRole ?? DEFAULT_STAFF_ROLE) : null,
      },
    });
    await tx.account.create({
      data: { userId: user.id, accountId: user.id, providerId: CREDENTIAL_PROVIDER, password: passwordHash },
    });
    return user;
  });
}

/** Set or replace a user's password (admin reset, seed). Existing sessions are revoked. */
export async function setUserPassword(userId: string, password: string): Promise<void> {
  const passwordHash = await hashPassword(password);
  const existing = await prisma.account.findFirst({ where: { userId, providerId: CREDENTIAL_PROVIDER } });
  if (existing) {
    await prisma.account.update({ where: { id: existing.id }, data: { password: passwordHash } });
  } else {
    await prisma.account.create({
      data: { userId, accountId: userId, providerId: CREDENTIAL_PROVIDER, password: passwordHash },
    });
  }
  await prisma.session.deleteMany({ where: { userId } });
}

export function generateReferralCode(name: string): string {
  const clean =
    name
      .replace(/[^a-zA-Z]/g, '')
      .toUpperCase()
      .slice(0, 6) || 'FB';
  const random = crypto.getRandomValues(new Uint8Array(3));
  return `${clean}-${Array.from(random, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .slice(0, 4)}`;
}
