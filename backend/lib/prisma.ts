import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __storyflowPrisma: PrismaClient | undefined;
}

export const prisma = globalThis.__storyflowPrisma ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalThis.__storyflowPrisma = prisma;
}
