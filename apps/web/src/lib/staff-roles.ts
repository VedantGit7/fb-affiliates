/**
 * The roles editor (ROL-1): custom staff roles stored in `staff_roles`. A role grants its own
 * permissions, plus included roles (built-in or custom), minus excluded permissions.
 *
 * Nobody can save a role that grants a permission they do not have, change or delete a role
 * held by someone with more permissions than they have, or delete a role still in use.
 */
import {
  type CustomStaffRole,
  customRoleProblem,
  resolveStaffPermissions,
  STAFF_ROLES,
} from '@fb/shared/permissions';
import { z } from 'zod';
import { customRoles, staffPermissions } from '@/lib/access';
import { prisma } from '@/lib/prisma';

const list = z.array(z.string().trim().min(1).max(60)).max(200).default([]);

export const roleInput = z.object({
  key: z.string().trim().toLowerCase().min(2).max(40),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional().nullable(),
  permissions: list,
  includes: list,
  excludes: list,
});

export class RoleError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Checks a role and that it grants nothing the caller lacks. Throws RoleError. */
export async function checkRole(role: CustomStaffRole, callerPermissions: Set<string>, replacing?: string) {
  const others = (await customRoles()).filter((r) => r.key !== (replacing ?? role.key) && r.key !== role.key);
  const problem = customRoleProblem(role, others);
  if (problem) throw new RoleError(problem);
  const granted = resolveStaffPermissions(role.key, [...others, role]);
  const extra = [...granted].filter((p) => !callerPermissions.has(p));
  if (extra.length)
    throw new RoleError(`You cannot make a role with permissions you do not have (${extra[0]})`, 403);
  return granted;
}

/** Roles that include this one, directly or not (they change when it changes). */
export async function rolesIncluding(key: string): Promise<string[]> {
  const custom = await customRoles();
  const out = new Set<string>();
  let frontier = [key];
  while (frontier.length) {
    const next = custom.filter((r) => r.includes.some((k) => frontier.includes(k)) && !out.has(r.key));
    for (const r of next) out.add(r.key);
    frontier = next.map((r) => r.key);
  }
  return [...out];
}

/** The staff who hold a role. */
export async function holders(key: string) {
  return prisma.user.findMany({
    where: { role: 'ADMIN', staffRole: key },
    select: { id: true, name: true, status: true },
  });
}

export async function assertCanTouch(key: string, callerPermissions: Set<string>) {
  if (Object.hasOwn(STAFF_ROLES, key))
    throw new RoleError('Built-in roles cannot be changed. Copy one instead.');
  const before = await staffPermissions(key);
  if ([...before].some((p) => !callerPermissions.has(p)))
    throw new RoleError('This role has permissions you do not have, so you cannot change it', 403);
}
