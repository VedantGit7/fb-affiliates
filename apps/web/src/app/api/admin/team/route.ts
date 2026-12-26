/**
 * Staff accounts (SPEC §3 roles, ROL-1/ROL-2/ROL-3, ADM-11). Staff are users with role ADMIN and
 * a staff role, built-in or made in the roles editor. Inviting creates the account and emails a
 * link to set a password; the new member must then turn on two-step sign-in (an authenticator
 * app or a passkey) before using the back office.
 *
 * Each member also has a data scope (all partners, their team's, or only their own; optionally
 * some countries). Nobody can give a role with permissions they do not have themselves, or
 * change their own role, status or scope.
 */
import { logger } from '@fb/telemetry/log';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { staffPermissions, staffRoleExists, staffRolesList } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { auth, STAFF_INVITE_REDIRECT } from '@/lib/auth';
import { withoutBrand } from '@/lib/brand-context';
import { brandList, staffBrands } from '@/lib/brands';
import { countryList } from '@/lib/country-input';
import { callerPermissions, requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { CREDENTIAL_PROVIDER } from '@/lib/users';

const log = logger('team');

const roleKey = z.string().trim().min(1).max(40);

const inviteSchema = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase().trim()),
  name: z.string().trim().min(1).max(120),
  staffRole: roleKey,
});

const updateSchema = z
  .object({
    id: z.string().min(1),
    staffRole: roleKey.optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
    resendInvite: z.boolean().optional(),
    dataScope: z.enum(['ALL', 'TEAM', 'ASSIGNED']).optional(),
    scopeCountries: countryList.optional(),
    staffTeam: z.string().trim().max(60).nullable().optional(),
    // ROL-4: the brands they may work in and the business units they are limited to (none: all)
    staffBrandIds: z.array(z.string().min(1)).max(100).optional(),
    staffUnitIds: z.array(z.string().min(1)).max(200).optional(),
    // ADM-11: end every session and turn off every API key of this member
    signOut: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.staffRole ||
      v.status ||
      v.resendInvite ||
      v.dataScope ||
      v.scopeCountries ||
      v.staffTeam !== undefined ||
      v.staffBrandIds ||
      v.staffUnitIds ||
      v.signOut,
    { message: 'Nothing to change' },
  );

const staffSelect = {
  id: true,
  email: true,
  name: true,
  staffRole: true,
  status: true,
  twoFactorEnabled: true,
  lastLogin: true,
  createdAt: true,
  dataScope: true,
  scopeCountries: true,
  staffTeam: true,
  staffBrandIds: true,
  staffUnitIds: true,
  accounts: { where: { providerId: CREDENTIAL_PROVIDER }, select: { id: true } },
  _count: { select: { passkeys: true, sessions: true } },
} as const;

type StaffRow = {
  id: string;
  email: string;
  name: string;
  staffRole: string | null;
  status: string;
  twoFactorEnabled: boolean;
  lastLogin: Date | null;
  createdAt: Date;
  dataScope: string;
  scopeCountries: string[];
  staffTeam: string | null;
  staffBrandIds: string[];
  staffUnitIds: string[];
  accounts: { id: string }[];
  _count: { passkeys: number; sessions: number };
};

function present({ accounts, _count, ...user }: StaffRow) {
  return {
    ...user,
    invitePending: accounts.length === 0,
    passkeys: _count.passkeys,
    sessions: _count.sessions,
  };
}

async function sendInvite(email: string) {
  await auth.api.requestPasswordReset({ body: { email, redirectTo: STAFF_INVITE_REDIRECT } });
}

/** Keeps at least one active super admin, so nobody can lock the firm out of its back office. */
async function wouldRemoveLastSuperAdmin(userId: string): Promise<boolean> {
  const others = await prisma.user.count({
    where: { role: 'ADMIN', staffRole: 'super_admin', status: 'ACTIVE', id: { not: userId } },
  });
  return others === 0;
}

/** Why the caller may not give this role, or null: it must exist and grant nothing they lack. */
async function roleProblem(request: Request, key: string): Promise<string | null> {
  if (!(await staffRoleExists(key))) return 'Unknown role';
  const mine = callerPermissions(request);
  const extra = [...(await staffPermissions(key))].filter((p) => !mine.has(p));
  return extra.length ? `You cannot give a role with permissions you do not have (${extra[0]})` : null;
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'staff.view');
  if (denied) return denied;

  const members = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: staffSelect,
    orderBy: { createdAt: 'asc' },
  });
  const teams = [...new Set(members.map((m) => m.staffTeam).filter((t): t is string => !!t))].sort();
  // Brands and business units staff can be limited to (ROL-4): those of the brands the viewer
  // works in themselves
  const viewer = await prisma.user.findUnique({
    where: { id: request.headers.get('x-user-id') ?? '' },
    select: { staffBrandIds: true },
  });
  const brands = staffBrands(await brandList(prisma), viewer?.staffBrandIds ?? []).map((b) => ({
    id: b.id,
    name: b.name,
  }));
  const units = await withoutBrand(() =>
    prisma.businessUnit.findMany({
      where: { brandId: { in: brands.map((b) => b.id) } },
      select: { id: true, name: true, brandId: true, parentId: true },
      orderBy: [{ brandId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    }),
  );
  return NextResponse.json({
    success: true,
    members: members.map(present),
    roles: await staffRolesList(),
    teams,
    brands,
    units,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const actor = staffContext(request)!;

  const parsed = inviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid invite', details: parsed.error.issues }, { status: 400 });
  }
  const { email, name, staffRole: role } = parsed.data;
  const problem = await roleProblem(request, role);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    return NextResponse.json({ error: 'An account with this email already exists' }, { status: 409 });
  }

  const user = await prisma.user.create({
    data: { email, name, role: 'ADMIN', staffRole: role, status: 'ACTIVE' },
    select: staffSelect,
  });
  await logAuditAction({
    request,
    actorId: actor.userId,
    action: 'staff.invited',
    objectType: 'user',
    objectId: user.id,
    payload: { email, staffRole: role },
  });

  try {
    await sendInvite(email);
  } catch (error) {
    log.error('Staff invite email failed', error);
    return NextResponse.json(
      {
        success: true,
        member: present(user),
        warning: 'Account created, but the invite email could not be sent',
      },
      { status: 201 },
    );
  }
  return NextResponse.json({ success: true, member: present(user) }, { status: 201 });
}

export async function PATCH(request: NextRequest) {
  const denied = requirePermission(request, 'staff.manage');
  if (denied) return denied;
  const actor = staffContext(request)!;

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid update', details: parsed.error.issues },
      { status: 400 },
    );
  }
  const {
    id,
    staffRole: role,
    status,
    resendInvite,
    dataScope,
    scopeCountries,
    staffTeam,
    staffBrandIds,
    staffUnitIds,
    signOut,
  } = parsed.data;

  const target = await prisma.user.findFirst({ where: { id, role: 'ADMIN' }, select: staffSelect });
  if (!target) return NextResponse.json({ error: 'Staff member not found' }, { status: 404 });

  const changesAccess =
    role || status || dataScope || scopeCountries || staffTeam !== undefined || staffBrandIds || staffUnitIds;
  if (staffBrandIds?.length) {
    const known = await prisma.brand.count({ where: { id: { in: staffBrandIds } } });
    if (known !== new Set(staffBrandIds).size)
      return NextResponse.json({ error: 'Choose brands from the list' }, { status: 400 });
  }
  if (staffUnitIds?.length) {
    // Units of any brand: a member limited in several brands has units in each
    const known = await withoutBrand(() =>
      prisma.businessUnit.count({ where: { id: { in: staffUnitIds } } }),
    );
    if (known !== new Set(staffUnitIds).size)
      return NextResponse.json({ error: 'Choose business units from the list' }, { status: 400 });
  }
  if (id === actor.userId && changesAccess) {
    return NextResponse.json(
      { error: 'You cannot change your own role, status or data scope' },
      { status: 400 },
    );
  }
  if (role) {
    const problem = await roleProblem(request, role);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }
  // Someone with more permissions than you is not yours to change
  if (changesAccess || signOut) {
    const mine = callerPermissions(request);
    if ([...(await staffPermissions(target.staffRole))].some((p) => !mine.has(p)))
      return NextResponse.json(
        { error: 'This member has permissions you do not have, so you cannot change their access' },
        { status: 403 },
      );
  }
  const demotesSuperAdmin =
    target.staffRole === 'super_admin' &&
    target.status === 'ACTIVE' &&
    ((role && role !== 'super_admin') ||
      status === 'SUSPENDED' ||
      (dataScope && dataScope !== 'ALL') ||
      (scopeCountries && scopeCountries.length > 0) ||
      !!staffBrandIds?.length ||
      !!staffUnitIds?.length);
  if (demotesSuperAdmin && (await wouldRemoveLastSuperAdmin(id))) {
    return NextResponse.json(
      { error: 'There must always be at least one active super admin who sees every partner' },
      { status: 400 },
    );
  }

  let updated = target;
  if (changesAccess) {
    updated = await prisma.user.update({
      where: { id },
      data: {
        ...(role && { staffRole: role }),
        ...(status && { status }),
        ...(dataScope && { dataScope }),
        ...(scopeCountries && { scopeCountries }),
        ...(staffTeam !== undefined && { staffTeam: staffTeam || null }),
        ...(staffBrandIds && { staffBrandIds: [...new Set(staffBrandIds)] }),
        ...(staffUnitIds && { staffUnitIds: [...new Set(staffUnitIds)] }),
      },
      select: staffSelect,
    });
    // A suspended member is signed out everywhere at once.
    if (status === 'SUSPENDED') await prisma.session.deleteMany({ where: { userId: id } });
    await logAuditAction({
      request,
      actorId: actor.userId,
      action: 'staff.updated',
      objectType: 'user',
      objectId: id,
      payload: {
        from: {
          staffRole: target.staffRole,
          status: target.status,
          dataScope: target.dataScope,
          scopeCountries: target.scopeCountries,
          staffTeam: target.staffTeam,
          staffBrandIds: target.staffBrandIds,
          staffUnitIds: target.staffUnitIds,
        },
        to: {
          staffRole: updated.staffRole,
          status: updated.status,
          dataScope: updated.dataScope,
          scopeCountries: updated.scopeCountries,
          staffTeam: updated.staffTeam,
          staffBrandIds: updated.staffBrandIds,
          staffUnitIds: updated.staffUnitIds,
        },
      },
    });
  }

  if (signOut) {
    // Their API keys in every brand
    const [sessions, keys] = await withoutBrand(() =>
      prisma.$transaction([
        prisma.session.deleteMany({ where: { userId: id } }),
        prisma.apiKey.updateMany({
          where: { userId: id, revokedAt: null },
          data: { isActive: false, revokedAt: new Date() },
        }),
      ]),
    );
    await logAuditAction({
      request,
      actorId: actor.userId,
      action: 'staff.signed_out',
      objectType: 'user',
      objectId: id,
      payload: { sessions: sessions.count, apiKeys: keys.count },
    });
    updated = (await prisma.user.findUnique({ where: { id }, select: staffSelect })) ?? updated;
  }

  if (resendInvite) {
    if (target.accounts.length > 0) {
      return NextResponse.json({ error: 'This member has already set a password' }, { status: 400 });
    }
    await sendInvite(target.email);
    await logAuditAction({
      request,
      actorId: actor.userId,
      action: 'staff.invite_resent',
      objectType: 'user',
      objectId: id,
    });
  }

  return NextResponse.json({ success: true, member: present(updated) });
}
