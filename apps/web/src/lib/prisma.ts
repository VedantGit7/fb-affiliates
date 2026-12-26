import { brandScoped, createPrismaClient, type PrismaClient } from '@fb/db';
import { brandInContext } from './brand-context';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Lazy initialization — avoids crashing at import time when DATABASE_URL
// is unavailable (e.g. during Docker build prerendering)
function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.prisma) {
    // Brands kept apart (ROL-4): queries only reach the brand being worked in
    globalForPrisma.prisma = brandScoped(createPrismaClient(), brandInContext);
  }
  return globalForPrisma.prisma;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    return Reflect.get(getPrismaClient(), prop);
  },
});
