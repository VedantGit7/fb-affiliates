/**
 * Staff access (ROL-1 editor, ROL-3): which permissions a staff role grants, built-in or made
 * in the roles editor, and which partners a staff member may see.
 *
 * The proxy resolves the permissions once per request and passes them on in a header that
 * `requirePermission` reads (lib/permissions.ts); route handlers that list or open partner data
 * ask `visibleAffiliateIds` which partners the caller may see.
 */
import { staffScopeWhere } from '@fb/db';
import {
  type CustomStaffRole,
  resolveStaffPermissions,
  STAFF_ROLES,
  type StaffPermission,
} from '@fb/shared/permissions';
import { NextResponse } from 'next/server';
import { USER_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const ROLE_TTL_MS = 30_000;
let cached: { at: number; roles: CustomStaffRole[] } | null = null;
/** Counts the changes, so a read that started before one is not kept after it (6.69) */
let generation = 0;

/** The custom staff roles, cached for 30 seconds (cleared at once when this app changes one). */
export async function customRoles(): Promise<CustomStaffRole[]> {
  if (cached && Date.now() - cached.at < ROLE_TTL_MS) return cached.roles;
  const started = generation;
  const roles = await prisma.staffRole.findMany({
    select: { key: true, label: true, description: true, permissions: true, includes: true, excludes: true },
    orderBy: { label: 'asc' },
  });
  // A role changed while this read ran: answer with it, but do not keep it
  if (started === generation) cached = { at: Date.now(), roles };
  return roles;
}

export function forgetCustomRoles() {
  generation++;
  cached = null;
}

/** Everything a staff role key grants. */
export async function staffPermissions(roleKey: string | null | undefined): Promise<Set<StaffPermission>> {
  if (!roleKey) return new Set();
  if (Object.hasOwn(STAFF_ROLES, roleKey)) return resolveStaffPermissions(roleKey, []);
  return resolveStaffPermissions(roleKey, await customRoles());
}

/** A role's display name, built-in or custom. */
export async function staffRoleLabel(roleKey: string | null | undefined): Promise<string | undefined> {
  if (!roleKey) return undefined;
  if (Object.hasOwn(STAFF_ROLES, roleKey)) return STAFF_ROLES[roleKey as keyof typeof STAFF_ROLES].label;
  return (await customRoles()).find((r) => r.key === roleKey)?.label;
}

/** Whether a role key exists (built-in or custom). */
export async function staffRoleExists(roleKey: string): Promise<boolean> {
  return Object.hasOwn(STAFF_ROLES, roleKey) || (await customRoles()).some((r) => r.key === roleKey);
}

/** Every staff role, built-in and custom, with what it grants. */
export async function staffRolesList() {
  const custom = await customRoles();
  const out = [];
  for (const key of Object.keys(STAFF_ROLES) as (keyof typeof STAFF_ROLES)[])
    out.push({
      key,
      label: STAFF_ROLES[key].label,
      description: STAFF_ROLES[key].description,
      builtIn: true,
      permissions: [...(await staffPermissions(key))],
    });
  for (const r of custom)
    out.push({
      key: r.key,
      label: r.label,
      description: r.description ?? '',
      builtIn: false,
      permissions: [...(await staffPermissions(r.key))],
    });
  return out;
}

// ─── Data scope (ROL-3) ──────────────────────────────────────────────

export interface DataScopeView {
  scope: 'ALL' | 'TEAM' | 'ASSIGNED';
  countries: string[];
  team: string | null;
}

/**
 * The partners a staff member may see: null for all of them, otherwise their ids (an empty
 * list means none). Every staff list, report and export that shows partner data uses this.
 */
export async function visibleAffiliateIds(request: Request): Promise<string[] | null> {
  const userId = request.headers.get(USER_ID_HEADER);
  if (!userId) return [];
  return visibleAffiliateIdsFor(userId);
}

/** `visibleAffiliateIds` for a staff user id. */
export async function visibleAffiliateIdsFor(userId: string): Promise<string[] | null> {
  const where = await staffScopeWhere(prisma, userId);
  if (where === null) return null;
  const rows = await prisma.affiliate.findMany({ where, select: { id: true } });
  return rows.map((r) => r.id);
}

/** A Prisma filter on an affiliate id field: `{}` when the caller sees everyone. */
export function scopedTo<K extends string = 'affiliateId'>(
  ids: string[] | null,
  field: K = 'affiliateId' as K,
): Partial<Record<K, { in: string[] }>> {
  return ids === null ? {} : ({ [field]: { in: ids } } as Record<K, { in: string[] }>);
}

/** Whether one partner is within the caller's data scope. */
export function inScope(ids: string[] | null, affiliateId: string | null | undefined): boolean {
  return ids === null || (!!affiliateId && ids.includes(affiliateId));
}

/** 404 when the partner is outside the caller's data scope (it is not revealed to exist). */
export async function denyOutOfScope(request: Request, affiliateId: string | null | undefined) {
  const ids = await visibleAffiliateIds(request);
  return inScope(ids, affiliateId)
    ? null
    : NextResponse.json({ error: 'Partner not found' }, { status: 404 });
}

/**
 * 403 unless the caller sees every partner. For work on the whole programme rather than on
 * some partners: imports, field mapping, syncs, payment cycles and exports, recalculations.
 */
export async function requireFullScope(request: Request) {
  return (await visibleAffiliateIds(request)) === null
    ? null
    : NextResponse.json(
        {
          error: 'This needs access to every partner. Your data scope covers only some of them.',
          code: 'DATA_SCOPE',
        },
        { status: 403 },
      );
}

/**
 * The partner filter of a staff list: the partner asked for when it is in scope (none when it is
 * not), otherwise every partner in the caller's scope.
 */
export function affiliateFilter(
  ids: string[] | null,
  requested?: string | null,
): { affiliateId?: string | { in: string[] } } {
  if (requested) return inScope(ids, requested) ? { affiliateId: requested } : { affiliateId: { in: [] } };
  return scopedTo(ids);
}

/**
 * Whether the caller may set a plan for this target: a partner or campaign in their scope;
 * programme-wide targets (default, country, group) need every partner.
 */
export async function targetOutOfScope(request: Request, target: string, id: string | null) {
  const ids = await visibleAffiliateIds(request);
  if (ids === null) return null;
  if (target === 'affiliate')
    return inScope(ids, id) ? null : NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  if (target === 'campaign') {
    const c = id ? await prisma.campaign.findUnique({ where: { id }, select: { affiliateId: true } }) : null;
    return inScope(ids, c?.affiliateId)
      ? null
      : NextResponse.json({ error: 'Campaign not found' }, { status: 404 });
  }
  return NextResponse.json(
    {
      error: 'Plans for the whole programme, a region, a country or a group need access to every partner.',
      code: 'DATA_SCOPE',
    },
    { status: 403 },
  );
}
