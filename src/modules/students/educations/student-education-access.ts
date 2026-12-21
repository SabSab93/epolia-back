import { type EducationState, type Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { studentDocumentReviewCutoff } from '@/modules/students/verifications/student-verification-validity';

export const activeEducation = {
  state: { in: ['DECLARED', 'VERIFIED'] },
} satisfies Prisma.StudentEducationWhereInput;

export async function assertSingleEducation(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  const count = await tx.studentEducation.count({
    where: { studentId, ...activeEducation },
  });
  if (count !== 1)
    throw new AppError(
      409,
      'STUDENT_EDUCATION_CHANGED',
      'A single active education is required',
    );
}

export function pendingReview(now = new Date()) {
  return {
    status: 'PENDING',
    createdAt: { gt: studentDocumentReviewCutoff(now) },
  } satisfies Prisma.StudentVerificationWhereInput;
}

export function educationLock(education: {
  state: EducationState;
  verifications: { id: string }[];
}) {
  if (education.verifications.length) return 'PENDING';
  return education.state === 'VERIFIED' ? 'VERIFIED' : null;
}

export async function editableEducation(
  tx: Prisma.TransactionClient,
  studentId: string,
  id: string,
) {
  const education = await tx.studentEducation.findFirst({
    where: { id, studentId, ...activeEducation },
    include: {
      verifications: { where: pendingReview(), select: { id: true }, take: 1 },
    },
  });
  if (!education) {
    throw new AppError(
      404,
      'STUDENT_EDUCATION_NOT_FOUND',
      'Student education not found',
    );
  }
  if (educationLock(education)) {
    throw new AppError(
      409,
      'STUDENT_EDUCATION_LOCKED',
      'This education cannot be edited or deleted',
    );
  }
  return education;
}
