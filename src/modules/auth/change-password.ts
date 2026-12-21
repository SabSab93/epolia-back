import { AccountStatus } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import type { AuthUser } from '@/modules/auth/auth-user';
import {
  hashPassword,
  hasPasswordLength,
  minPasswordLength,
  verifyPassword,
} from '@/modules/auth/password';
import { createSession, sessionUserSelect } from '@/modules/auth/session';
import { prisma } from '@/prisma/client';

const failureWindowMs = 15 * 60 * 1000;
const failureLimit = 10;

export async function changePassword(
  { id, sessionVersion }: AuthUser,
  currentPassword: unknown,
  newPassword: unknown,
) {
  if (
    !hasPasswordLength(currentPassword) ||
    !hasPasswordLength(newPassword, minPasswordLength)
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid password length');
  }

  const session = await prisma.$transaction(async (tx) => {
    // Reserve an attempt atomically. Only an incorrect current password commits it.
    const [user] = await tx.user.updateManyAndReturn({
      where: {
        id,
        sessionVersion,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: { not: null },
      },
      data: { passwordChangeFailures: { push: new Date() } },
      select: { passwordHash: true, passwordChangeFailures: true },
    });
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    const now = Date.now();
    const failures = user.passwordChangeFailures.filter(
      (date) => date.getTime() > now - failureWindowMs,
    );
    if (failures.length > failureLimit) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many attempts, try again later',
      );
    }

    if (
      !user.passwordHash ||
      !(await verifyPassword(currentPassword, user.passwordHash))
    ) {
      if (failures.length < user.passwordChangeFailures.length) {
        await tx.user.update({
          where: { id },
          data: { passwordChangeFailures: failures },
          select: { id: true },
        });
      }
      // Commit the failed attempt before reporting the error.
      return null;
    }
    if (currentPassword === newPassword) {
      throw new AppError(
        400,
        'PASSWORD_UNCHANGED',
        'Choose a different password',
      );
    }

    const updated = await tx.user.update({
      where: { id },
      data: {
        passwordHash: await hashPassword(newPassword),
        sessionVersion: { increment: 1 },
        passwordChangeFailures: [],
      },
      select: sessionUserSelect,
    });
    return createSession(updated);
  });

  if (!session) {
    throw new AppError(
      400,
      'CURRENT_PASSWORD_INCORRECT',
      'Incorrect current password',
    );
  }
  return session;
}
