import type { Prisma, PrismaClient } from './generated/prisma/client';

/**
 * Which partners a staff member may see (ROL-3), as a filter on partners: null for all of them.
 * Someone who is not staff sees none.
 */
export async function staffScopeWhere(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
): Promise<Prisma.AffiliateWhereInput | null> {
  const me = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, dataScope: true, scopeCountries: true, staffTeam: true, staffUnitIds: true },
  });
  if (!me || me.role !== 'ADMIN') return { id: { in: [] } };
  const countries = me.scopeCountries ?? [];
  const units = await unitsUnder(db, me.staffUnitIds ?? []);
  if (me.dataScope === 'ALL' && countries.length === 0 && !units) return null;
  let managers: string[] | undefined;
  if (me.dataScope === 'ASSIGNED') managers = [userId];
  else if (me.dataScope === 'TEAM') {
    const team = me.staffTeam
      ? await db.user.findMany({ where: { role: 'ADMIN', staffTeam: me.staffTeam }, select: { id: true } })
      : [];
    managers = [...new Set([userId, ...team.map((t) => t.id)])];
  }
  return {
    ...(managers && { managerId: { in: managers } }),
    ...(countries.length > 0 && { country: { in: countries } }),
    ...(units && { businessUnitId: { in: units } }),
  };
}

/**
 * Business units (ROL-4): the units a staff member is limited to and every unit below them, in
 * the brand being worked in (the units query only reaches that brand). Null when they are not
 * limited there: no units listed, or none of theirs in this brand.
 */
async function unitsUnder(
  db: PrismaClient | Prisma.TransactionClient,
  mine: string[],
): Promise<string[] | null> {
  if (!mine.length) return null;
  const all = await db.businessUnit.findMany({ select: { id: true, parentId: true } });
  const start = all.filter((u) => mine.includes(u.id)).map((u) => u.id);
  if (!start.length) return null;
  const seen = new Set(start);
  for (let grew = true; grew; ) {
    grew = false;
    for (const u of all)
      if (u.parentId && seen.has(u.parentId) && !seen.has(u.id)) {
        seen.add(u.id);
        grew = true;
      }
  }
  return [...seen];
}
