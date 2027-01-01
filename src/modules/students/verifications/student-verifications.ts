import { type Prisma, VerificationStatus } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { assertTextLimits, maxLength } from '@/validation/input-limits';

export const studentVerificationOrder = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.StudentVerificationOrderByWithRelationInput[];

export function readStudentVerificationReview(body: unknown) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Review body is invalid');
  }

  const { status, rejectionReason } = body as Record<string, unknown>;
  if (status === VerificationStatus.APPROVED && rejectionReason === undefined) {
    return { status, rejectionReason: null };
  }
  if (status !== VerificationStatus.REJECTED) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Review status or reason is invalid',
    );
  }

  const reason =
    typeof rejectionReason === 'string' ? rejectionReason.trim() : '';
  if (!reason) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'A rejection reason is required',
    );
  }
  assertTextLimits(
    rejectionReason,
    'rejectionReason',
    maxLength.studentVerificationRejectionReason,
  );
  return { status, rejectionReason: reason };
}
