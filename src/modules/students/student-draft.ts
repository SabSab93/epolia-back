import { ProfileStatus } from '@prisma/client';
import type { Request } from 'express';
import { AppError } from '@/errors/app-error';

export const draftHeader = 'If-Student-Draft';

export function requiresStudentDraft(request: Request) {
  const value = request.get(draftHeader);
  if (value === undefined) return false;
  if (value !== 'true') {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'If-Student-Draft must be true',
    );
  }
  return true;
}

// The caller holds the same profile row lock as the publication endpoint.
export function assertStudentDraft(status: ProfileStatus) {
  if (status !== ProfileStatus.DRAFT) {
    throw new AppError(
      409,
      'STUDENT_PROFILE_NOT_DRAFT',
      'The student profile is no longer a draft',
    );
  }
}
