import type { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { getPublicStudentProfile } from '@/modules/students/publication';

// Opening a conversation does not grant permanent permission to send its first message.
export async function assertFirstContact(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  await getPublicStudentProfile(tx, studentId);
  const identity = await tx.studentPublicIdentity.findUnique({
    where: { studentId, student: { user: { emailVerifiedAt: { not: null } } } },
    select: { studentId: true },
  });
  if (!identity)
    throw new AppError(
      404,
      'STUDENT_PROFILE_NOT_FOUND',
      'Student profile not found',
    );
}
