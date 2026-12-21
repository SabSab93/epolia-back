import { AppError } from '@/errors/app-error';
import { sendEmail } from '@/modules/auth/email/email';
import {
  hashPassword,
  hasPasswordLength,
  minPasswordLength,
  verifyPassword,
} from '@/modules/auth/password';
import {
  eligibleAccount,
  recoveryTokenHash,
} from '@/modules/auth/password-recovery';
import { prisma } from '@/prisma/client';

function invalidLink() {
  return new AppError(
    400,
    'INVALID_RESET_LINK',
    'Invalid or expired reset link',
  );
}

async function readLink(token: unknown) {
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token))
    throw invalidLink();
  const tokenHash = recoveryTokenHash(token);
  const record = await prisma.passwordRecovery.findUnique({
    where: { tokenHash, expiresAt: { gt: new Date() }, user: eligibleAccount },
    select: {
      sessionVersion: true,
      user: {
        select: {
          id: true,
          email: true,
          sessionVersion: true,
          passwordHash: true,
        },
      },
    },
  });
  const user = record?.user;
  if (
    !user?.email ||
    !user.passwordHash ||
    user.sessionVersion !== record?.sessionVersion
  )
    throw invalidLink();
  return {
    tokenHash,
    userId: user.id,
    email: user.email,
    sessionVersion: user.sessionVersion,
    passwordHash: user.passwordHash,
  };
}

export async function inspectResetLink(token: unknown) {
  const { email } = await readLink(token);
  return { email };
}

export async function resetPassword(token: unknown, newPassword: unknown) {
  if (!hasPasswordLength(newPassword, minPasswordLength)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid password length');
  }
  const { tokenHash, userId, email, sessionVersion, passwordHash } =
    await readLink(token);
  if (await verifyPassword(newPassword, passwordHash)) {
    throw new AppError(
      400,
      'PASSWORD_UNCHANGED',
      'Choose a different password',
    );
  }

  // Compute outside the transaction, then recheck both the account and link.
  const replacement = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    const changed = await tx.user.updateMany({
      where: { id: userId, email, sessionVersion, ...eligibleAccount },
      data: {
        passwordHash: replacement,
        sessionVersion: { increment: 1 },
        passwordChangeFailures: [],
      },
    });
    if (!changed.count) throw invalidLink();
    const consumed = await tx.passwordRecovery.updateMany({
      where: {
        userId,
        tokenHash,
        sessionVersion,
        expiresAt: { gt: new Date() },
      },
      data: {
        tokenHash: null,
        expiresAt: null,
        sessionVersion: null,
        pendingAt: null,
      },
    });
    if (!consumed.count) throw invalidLink();
  });

  // Delivery failure must not undo the password change or invite a retry.
  const text =
    'Votre mot de passe Epolia a été réinitialisé. Toutes vos sessions ont été fermées. Si vous n’êtes pas à l’origine de ce changement, réinitialisez votre mot de passe depuis Epolia.';
  void sendEmail({
    to: email,
    subject: 'Votre mot de passe Epolia a été réinitialisé',
    text,
    html: '<p>' + text + '</p>',
  }).catch(() => console.error('Password reset notification failed'));
}
