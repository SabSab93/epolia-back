import { config } from '@/config/env';
import { createPrismaClient } from '@/prisma/create-client';

export const prisma = createPrismaClient(
  config.databaseUrl,
  config.databaseSslCa,
);
