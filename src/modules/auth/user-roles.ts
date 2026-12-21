import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { assertAdult } from '@/modules/auth/age';
import { sessionUserSelect } from '@/modules/auth/session';
import { prisma } from '@/prisma/client';

export async function activateUserRole(
  userId: string,
  role: typeof UserRole.STUDENT | typeof UserRole.CUSTOMER,
  sessionVersion: number,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const current = await tx.user.findUnique({
            // A concurrent password change must not let an old request renew its access.
            where: { id: userId, sessionVersion },
            select: {
              status: true,
              birthDate: true,
              roles: { select: { role: true } },
            },
          });
          if (!current) {
            throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
          }
          if (current.status !== AccountStatus.ACTIVE) {
            throw new AppError(
              403,
              'ACCOUNT_NOT_ACTIVE',
              'Account is not active',
            );
          }
          // An admin account is admin only: no student or customer role.
          if (current.roles.some(({ role }) => role === UserRole.ADMIN)) {
            throw new AppError(
              409,
              'ADMIN_ROLE_EXCLUSIVE',
              'An admin account cannot have another role',
            );
          }
          assertAdult(current.birthDate);
          await tx.userRoleAssignment.createMany({
            data: { userId, role },
            skipDuplicates: true,
          });
          return tx.user.findUniqueOrThrow({
            where: { id: userId },
            select: sessionUserSelect,
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      const isTransactionConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034';

      if (!isTransactionConflict) {
        throw error;
      }
    }
  }

  throw new AppError(
    409,
    'ROLE_ACTIVATION_CONFLICT',
    'Please retry role activation',
  );
}
