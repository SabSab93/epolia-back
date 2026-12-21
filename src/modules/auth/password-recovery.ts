import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { sendEmail } from '@/modules/auth/email/email';
import { prisma } from '@/prisma/client';

const minute = 60_000;
const day = 24 * 60 * minute;
export const eligibleAccount = {
  status: AccountStatus.ACTIVE,
  passwordHash: { not: null },
  roles: {
    some: { role: { in: [UserRole.CUSTOMER, UserRole.STUDENT] } },
    none: { role: UserRole.ADMIN },
  },
} satisfies Prisma.UserWhereInput;

export function getRecoveryOrigin() {
  const value = config.passwordResetOrigin;
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !config.resendApiKey ||
    !config.emailFrom ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(config.nodeEnv !== 'production' && url.protocol === 'http:'))
  ) {
    throw new AppError(
      503,
      'EMAIL_SERVICE_UNAVAILABLE',
      'Password recovery is not configured',
    );
  }
  return url.origin;
}

export function recoveryTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

// Keep at most one row per account. A crashed worker's reservation expires
// after a minute. The provider timeout is shorter and runs outside the transaction.
async function reserveDelivery(email: string, now: Date) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const account = await tx.user.findUnique({
          where: { email, ...eligibleAccount },
          select: {
            id: true,
            sessionVersion: true,
            passwordRecovery: { select: { pendingAt: true, sentAt: true } },
          },
        });
        if (!account) return null;
        const previous = account.passwordRecovery;
        const recent = (previous?.sentAt ?? []).filter(
          (date) => now.getTime() - date.getTime() < day,
        );
        if (
          recent.length >= 5 ||
          [previous?.pendingAt, ...recent].some(
            (date) => date && now.getTime() - date.getTime() < minute,
          )
        )
          return null;
        const userId = account.id;
        await tx.passwordRecovery.upsert({
          where: { userId },
          create: { userId, pendingAt: now },
          update: { pendingAt: now, sentAt: recent },
        });
        return { userId, sessionVersion: account.sessionVersion };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    // Another request won the reservation.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2034', 'P2002'].includes(error.code)
    )
      return null;
    throw error;
  }
}

export async function sendRecoveryLink(email: string, origin: string) {
  const pendingAt = new Date();
  const account = await reserveDelivery(email, pendingAt);
  if (!account) return;

  const { userId, sessionVersion } = account;
  const token = randomBytes(32).toString('base64url');
  const link = origin + '/nouveau-mot-de-passe#token=' + token;
  const subject = 'Réinitialisez votre mot de passe Epolia';
  const notice =
    'Ce lien est valable 30 minutes. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.';
  try {
    await sendEmail({
      to: email,
      subject,
      text: subject + '\n\n' + link + '\n\n' + notice,
      html:
        '<p><a href="' +
        link +
        '">Réinitialiser mon mot de passe</a></p><p>' +
        notice +
        '</p>',
    });
  } catch (error) {
    await prisma.passwordRecovery.updateMany({
      where: { userId, pendingAt },
      data: { pendingAt: null },
    });
    throw error;
  }

  // Never replace a working link before the provider accepts the new one.
  const sentAt = new Date();
  await prisma.passwordRecovery.updateMany({
    where: {
      userId,
      pendingAt,
      user: { email, sessionVersion, ...eligibleAccount },
    },
    data: {
      tokenHash: recoveryTokenHash(token),
      expiresAt: new Date(sentAt.getTime() + 30 * minute),
      sessionVersion,
      sentAt: { push: sentAt },
      pendingAt: null,
    },
  });
}
