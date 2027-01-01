import type { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { assertTextLimits, maxLength } from '@/validation/input-limits';

function searchKey(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function readDirectorySearch(value: unknown) {
  if (value === undefined) return '';
  if (typeof value !== 'string')
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Expected a single search term',
    );
  assertTextLimits(value, 'q', maxLength.directorySearch);
  const query = searchKey(value);
  if (value.trim() && query.length < 3)
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Search requires at least 3 characters',
    );
  return query;
}

// Match the small service catalogue once, before paginating students in PostgreSQL.
export async function matchingServiceReferences(
  tx: Prisma.TransactionClient,
  query: string,
) {
  if (!query) return undefined;
  const services = await tx.nonCesuServiceCandidate.findMany({
    select: { reference: true, label: true },
  });
  return services
    .filter(({ label }) => searchKey(label).includes(query))
    .map(({ reference }) => reference);
}
