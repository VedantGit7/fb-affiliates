/** The name other partners see on a leaderboard (GAM-2): one per partner, unique in the brand. */
import { Prisma } from '@fb/db';
import { prisma } from '@/lib/prisma';

/** Saves a cleaned nickname, or none. False when another partner has it, whatever the case. */
export async function setNickname(
  affiliateId: string,
  brandId: string,
  name: string | null,
): Promise<boolean> {
  try {
    await prisma.affiliate.update({ where: { id: affiliateId, brandId }, data: { nickname: name } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false;
    throw e;
  }
}
