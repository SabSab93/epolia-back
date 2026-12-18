import { isDeepStrictEqual } from 'node:util';
import type { UserProfile } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import citiesByDepartment from '@/modules/students/french-cities.json';
import type { IPublicIdentityDto } from '@/modules/students/models/dtos/publicIdentity.dto';

const cityNames = new Map<string, string>();
for (const [department, names] of Object.entries(citiesByDepartment)) {
  for (const name of names) {
    // Older accounts may contain just the name. Never publish arbitrary text.
    cityNames.set(name, name);
    cityNames.set(name + ' (' + department + ')', name);
  }
}

export function referenceCity(value: string | null | undefined) {
  return value ? cityNames.get(value.trim().normalize('NFC')) : undefined;
}

export function publicationPreview(
  owner: Pick<UserProfile, 'firstName' | 'lastName'> | null,
  city: string | undefined,
  travelRadiusKm: number | null,
): IPublicIdentityDto | null {
  const firstName = owner?.firstName.trim();
  const surname = owner?.lastName?.trim().normalize('NFC');
  const lastNameInitial = surname?.toUpperCase().match(/\p{L}/u)?.[0];
  if (!firstName || !lastNameInitial || !city || !travelRadiusKm) return null;
  return { firstName, lastNameInitial, city, travelRadiusKm };
}

// Compare the four values, then store the server projection, never the request.
export function assertIdentityConfirmation(
  input: unknown,
  preview: IPublicIdentityDto | null,
): asserts preview is IPublicIdentityDto {
  if (!preview || !isDeepStrictEqual(input, preview)) {
    throw new AppError(
      409,
      'PUBLIC_IDENTITY_CHANGED',
      'Review the current public identity before publishing',
    );
  }
}
