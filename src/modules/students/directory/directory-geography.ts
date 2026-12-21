import type { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import rows from '@/modules/students/directory/city-centers.json';
import type { ICityCenterDto } from '@/modules/students/models/dtos/studentDirectory.dto';

export type MapBounds = {
  west: number;
  south: number;
  east: number;
  north: number;
};

const centers = new Map<string, ICityCenterDto>();
for (const [name, longitude, latitude] of rows as [string, number, number][]) {
  centers.set(name, { longitude, latitude });
}

export function cityCenter(publicCity: string) {
  return centers.get(publicCity) ?? null;
}

export function readMapBounds(value: unknown): MapBounds | undefined {
  if (value === undefined) return;
  const invalid = new AppError(400, 'VALIDATION_ERROR', 'Invalid map bounds');
  if (typeof value !== 'string' || value.length > 128) throw invalid;
  const parts = value.split(',');
  if (
    parts.length !== 4 ||
    !parts.every((part) => /^-?\d+(?:\.\d+)?$/.test(part))
  )
    throw invalid;
  const [west, south, east, north] = parts.map(Number);
  if (
    west < -180 ||
    east > 180 ||
    south < -90 ||
    north > 90 ||
    west >= east ||
    south >= north
  )
    throw invalid;
  return { west, south, east, north };
}

export function directoryScope(query: string, bounds?: MapBounds) {
  return bounds ? JSON.stringify({ query, mapBounds: bounds }) : query;
}

export async function citiesInBounds(
  tx: Prisma.TransactionClient,
  { west, south, east, north }: MapBounds,
) {
  // Avoid sending the entire national directory to the database for a wide view.
  const cities = await tx.studentPublicIdentity.groupBy({ by: ['city'] });
  return cities.flatMap(({ city }) => {
    const point = cityCenter(city);
    return point &&
      point.longitude >= west &&
      point.longitude <= east &&
      point.latitude >= south &&
      point.latitude <= north
      ? [city]
      : [];
  });
}
