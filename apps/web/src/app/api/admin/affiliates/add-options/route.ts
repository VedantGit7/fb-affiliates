/**
 * What the Add partner and Add sub-affiliate forms offer: managers, groups and the tags in use
 * (as on the Details tab), the languages the portal is offered in, the country code phone fields
 * start with and how long the invitation link works (both set on the Partners page).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { languageChoices, offeredLanguages } from '@/lib/languages';
import { managerCandidates } from '@/lib/partners';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const [managers, groups, tags, offered, brand] = await Promise.all([
    managerCandidates(prisma),
    prisma.partnerGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.$queryRaw<{ tag: string }[]>`
      SELECT DISTINCT tag FROM affiliates, unnest(tags) AS tag WHERE brand_id = ${brandNow()} ORDER BY tag`,
    offeredLanguages(),
    prisma.brand.findUnique({
      where: { id: brandNow() },
      select: { defaultPhoneCountry: true, inviteLinkHours: true },
    }),
  ]);
  return NextResponse.json({
    managers: managers.map((m) => ({ id: m.id, name: m.name })),
    groups,
    tags: tags.map((t) => t.tag),
    languages: languageChoices(offered),
    phoneCountry: brand?.defaultPhoneCountry ?? 'AE',
    inviteHours: brand?.inviteLinkHours ?? 72,
  });
}
