import { activeEducation } from '@/modules/students/educations/student-education-access';
import { Prisma, ProfileStatus } from '@prisma/client';
import { AppError } from '@/errors/app-error';

function studentProfileNotFound() {
  return new AppError(
    404,
    'STUDENT_PROFILE_NOT_FOUND',
    'Student profile not found',
  );
}

export async function getStudentProfile(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  const profile = await tx.studentProfile.findUnique({
    where: { userId: studentId },
  });

  if (!profile) throw studentProfileNotFound();

  return profile;
}

export async function lockStudentProfile(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  // Serialize education, domain, specialty, availability and portfolio changes
  // for the same student.
  const locked = await tx.$queryRaw<{ user_id: string }[]>`
    SELECT user_id FROM student_profiles
    WHERE user_id = ${studentId}::uuid FOR UPDATE
  `;

  // A concurrent insert between SELECTs would not be covered by this lock.
  if (locked?.length === 0) throw studentProfileNotFound();
  return getStudentProfile(tx, studentId);
}

// PostgreSQL DATE values are civil dates represented at midnight UTC.
// Incomplete declarations remain editable drafts, but grant no eligibility.
export function currentEducationWhere(
  studentId: string | string[],
  at: Date = new Date(),
): Prisma.StudentEducationWhereInput {
  const today = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
  return {
    ...activeEducation,
    studentId: Array.isArray(studentId) ? { in: studentId } : studentId,
    startDate: { lte: today },
    endDate: { gte: today },
  };
}

export function eligibleSpecialtyWhere(
  studentId: string,
  domainId?: string,
): Prisma.SpecialtyWhereInput {
  return {
    domainId,
    studyFields: {
      some: {
        studyField: { educations: { some: currentEducationWhere(studentId) } },
      },
    },
  };
}

export async function assertSpecialtyEligible(
  tx: Prisma.TransactionClient,
  studentId: string,
  specialtyId: string,
) {
  const education = await tx.studentEducation.findFirst({
    where: {
      ...currentEducationWhere(studentId),
      studyField: { specialties: { some: { specialtyId } } },
    },
    select: { id: true },
  });

  if (!education) {
    throw new AppError(
      403,
      'SPECIALTY_NOT_ELIGIBLE',
      'Specialty is not allowed by any of your current educations',
    );
  }
}

export async function removeIneligibleSpecialties(
  tx: Prisma.TransactionClient,
  studentId: string,
  domainId: string | null,
) {
  // A draft without a domain cannot acquire specialties.
  if (domainId === null) return;

  return tx.studentSpecialty.deleteMany({
    where: {
      studentId,
      specialty: { NOT: eligibleSpecialtyWhere(studentId, domainId) },
    },
  });
}

export async function unpublishStudentProfile(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  await tx.studentProfile.updateMany({
    where: { userId: studentId, status: ProfileStatus.VISIBLE },
    data: { status: ProfileStatus.DRAFT },
  });
}
