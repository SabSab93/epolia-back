import {
  AccountStatus,
  Prisma,
  ProfileStatus,
  UserRole,
  type StudentProfile,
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
  const gaps: string[] = [];

  const userProfile = await tx.userProfile.findUnique({
    where: { userId: studentId },
    select: { firstName: true, lastName: true, city: true },
  });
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

  // Services and prices chosen in the onboarding (catalog "hors Cesu").
  // `student_specialties` belongs to the former catalog and is not read here.
  const pricedChoices = await tx.studentServiceChoice.findMany({
    where: { studentId, priceCents: { not: null } },
    select: { serviceReference: true },
  });
  if (pricedChoices.length === 0) {
    gaps.push('specialty');
  } else {
    // A service stops being allowed when the education behind it ends.
    const allowed = new Set(
      (await eligibleCatalogServices(tx, studentId)).map(
        (service) => service.reference,
      ),
    );
    if (
      pricedChoices.some(
        ({ serviceReference }) => !allowed.has(serviceReference),
      )
    ) {
      gaps.push('specialtyEligibility');
    }
  }

  const now = new Date();
  const { newest, approved } = await readCertificateContext(tx, studentId, now);
  if (!certificateCoverage(approved, newest, now).allowsPublicProfile) {
    gaps.push('verification');
  }

  const preview =
    draft && !gaps.length
      ? publicationPreview(userProfile, city, profile.travelRadiusKm)
      : null;
  return { missing: gaps, preview };
}

// The one rule for showing a student to others: every public route about a
// student (profile, portfolio, and later educations or availabilities) calls
// it. Anything not public answers the same 404, whatever the reason.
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
  if (owner?.status !== AccountStatus.ACTIVE || !isAdult(owner.birthDate)) {
    throw notFound;
  }

  // A published profile can lose a requirement later (certificate expired,
  // education ended, text cleared): it is then hidden until it is met again.
  // Its owner sees what is missing with GET /student-profiles/me.
  if ((await readPublication(tx, profile)).missing.length > 0) throw notFound;

  return profile;
}
