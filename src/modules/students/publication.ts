import {
  AccountStatus,
  Prisma,
  ProfileStatus,
  UserRole,
  type StudentProfile,
} from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { isAdult } from '@/modules/auth/age';
import { eligibleSpecialtyWhere } from '@/modules/students/eligibility';
import {
  certificateCoverage,
  readCertificateContext,
} from '@/modules/students/verifications/student-verification-validity';

// What the profile still lacks to be published, as shown on the profile page:
// name, city and radius, "about me", priced services allowed by a current
// education, and a valid school certificate. Empty when it can be public.
export async function findPublicationGaps(
  tx: Prisma.TransactionClient,
  profile: StudentProfile,
): Promise<string[]> {
  const studentId = profile.userId;
  const gaps: string[] = [];

  const userProfile = await tx.userProfile.findUnique({
    where: { userId: studentId },
    select: { firstName: true, lastName: true, city: true },
  });
  if (!userProfile?.firstName.trim()) gaps.push('firstName');
  if (!userProfile?.lastName?.trim()) gaps.push('lastName');
  if (!userProfile?.city?.trim()) gaps.push('city');
  if (profile.travelRadiusKm === null) gaps.push('travelRadiusKm');
  if (!profile.description?.trim()) gaps.push('description');
  if (!profile.domainId) gaps.push('domain');

  const specialties = await tx.studentSpecialty.count({
    where: { studentId },
  });
  if (specialties === 0) {
    gaps.push('specialty');
  } else if (profile.domainId) {
    // A specialty stops being allowed when the education behind it ends.
    const ineligible = await tx.studentSpecialty.count({
      where: {
        studentId,
        specialty: {
          NOT: eligibleSpecialtyWhere(studentId, profile.domainId),
        },
      },
    });
    if (ineligible > 0) gaps.push('specialtyEligibility');
  }

  const now = new Date();
  const { newest, approved } = await readCertificateContext(tx, studentId, now);
  if (!certificateCoverage(approved, newest, now).allowsPublicProfile) {
    gaps.push('verification');
  }

  return gaps;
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
  if ((await findPublicationGaps(tx, profile)).length > 0) throw notFound;

  return profile;
}
