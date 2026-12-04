import { createPrismaClient } from '@/prisma/create-client';

export const prisma = createPrismaClient(process.env.CATALOG_TEST_DATABASE_URL);
