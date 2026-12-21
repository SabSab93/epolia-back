import {
  AccountStatus,
  Prisma,
  ProfileStatus,
  UserRole,
  type StudentProfile,
  type User,
  type UserProfile,
} from '@prisma/client';
import { AppError } from '@/errors/app-error';
import {
  publicationPreview,
  referenceCity,
} from '@/modules/students/public-identity';
import { isAdult } from '@/modules/auth/age';
import { eligibleCatalogServices } from '@/modules/students/service-choices/student-service-choices';
import {
  certificateCoverage,
  coversEducation,
  readCertificateContext,
} from '@/modules/students/verifications/student-verification-validity';

// What the profile still lacks to be published, as shown on the profile page:
// name, city and radius, "about me", priced services chosen in the onboarding
// and allowed by a current education, and a valid school certificate. Empty
// when it can be public.
export async function readPublication(
  tx: Prisma.TransactionClient,
  profile: StudentProfile,
) {
  const studentId = profile.userId;

  const userProfile = await tx.userProfile.findUnique({
    where: { userId: studentId },
    select: { firstName: true, lastName: true, city: true },
  });
  // Services and prices chosen in the onboarding (catalog "hors Cesu").
  // `student_specialties` belongs to the former catalog and is not read here.
  const pricedChoices = await tx.studentServiceChoice.findMany({
    where: { studentId, isPrivate: false, priceCents: { not: null } },
    select: { serviceReference: true },
  });
  const now = new Date();
  const { newest, approved } = await readCertificateContext(tx, studentId, now);
  const eligible = pricedChoices.length
    ? await eligibleCatalogServices(tx, studentId, approved?.educationId)
    : [];
  return assessPublication(
    profile,
    userProfile,
    pricedChoices,
    new Set(eligible.map((service) => service.reference)),
    coversEducation(approved, studentId) &&
      certificateCoverage(approved, newest, now).allowsPublicProfile,
  );
}

// Both individual reads and the directory evaluate the same requirements.
// Never use the private account fields as a substitute for a published identity.
export function assessPublication(
  profile: Pick<StudentProfile, 'status' | 'travelRadiusKm' | 'description'>,
  userProfile: Pick<UserProfile, 'firstName' | 'lastName' | 'city'> | null,
  pricedChoices: readonly { serviceReference: number }[],
  allowed: ReadonlySet<number>,
  covered: boolean,
) {
  const gaps: string[] = [];
  if (!userProfile?.firstName.trim()) gaps.push('firstName');
  const draft = profile.status === ProfileStatus.DRAFT;
  if (
    !userProfile?.lastName?.trim() ||
    (draft && !/\p{L}/u.test(userProfile.lastName))
  )
    gaps.push('lastName');
  const city = draft ? referenceCity(userProfile?.city) : undefined;
  if (!userProfile?.city?.trim()) gaps.push('city');
  else if (draft && !city) gaps.push('citySelection');
  if (profile.travelRadiusKm === null) gaps.push('travelRadiusKm');
  if (!profile.description?.trim()) gaps.push('description');

  if (!pricedChoices.length) gaps.push('specialty');
  else if (
    pricedChoices.some(({ serviceReference }) => !allowed.has(serviceReference))
  ) {
    gaps.push('specialtyEligibility');
  }
  if (!covered) gaps.push('verification');

  const preview =
    draft && !gaps.length
      ? publicationPreview(userProfile, city, profile.travelRadiusKm)
      : null;
  return { missing: gaps, preview };
}

// Callers select only accounts with the student role.
export function isPublicStudentOwner(
  owner: Pick<User, 'status' | 'birthDate'> | null,
  now = new Date(),
) {
  return (
    owner?.status === AccountStatus.ACTIVE && isAdult(owner.birthDate, now)
  );
}

// Single-profile reads return the same 404 for all hidden profiles.
export async function getPublicStudentProfile(
  tx: Prisma.TransactionClient,
  studentId: string,
): Promise<StudentProfile> {
  const notFound = new AppError(
    404,
    'STUDENT_PROFILE_NOT_FOUND',
    'Student profile not found',
  );

  const profile = await tx.studentProfile.findUnique({
    where: { userId: studentId },
  });
  if (profile?.status !== ProfileStatus.VISIBLE) throw notFound;

  const owner = await tx.user.findUnique({
    where: { id: studentId, roles: { some: { role: UserRole.STUDENT } } },
    select: { status: true, birthDate: true },
  });
  if (!isPublicStudentOwner(owner)) {
    throw notFound;
  }

  // A published profile can lose a requirement later (certificate expired,
  // education ended, text cleared): it is then hidden until it is met again.
  // Its owner sees what is missing with GET /student-profiles/me.
  if ((await readPublication(tx, profile)).missing.length > 0) throw notFound;

  return profile;
}
