import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

export function createPrismaClient(
  connectionString?: string,
  databaseSslCa?: string,
) {
  const url = connectionString ? new URL(connectionString) : undefined;
  const startupOptions =
    url?.searchParams.get('options') ?? process.env.PGOPTIONS;
  // pg gives URL options precedence over the pool configuration.
  url?.searchParams.delete('options');
  const options = [startupOptions, '-c TimeZone=UTC'].filter(Boolean).join(' ');

  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url?.toString(),
      options,
      ssl: databaseSslCa ? { ca: databaseSslCa } : undefined,
    }),
  });
}
