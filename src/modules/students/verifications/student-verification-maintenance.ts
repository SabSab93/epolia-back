import {
  AccountStatus,
  type Prisma,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import { config } from '@/config/env';
import { sendEmail } from '@/modules/auth/email/email';
import { purgeDueStudentDocuments } from '@/modules/students/verifications/student-verification-documents';
import { purgeStudentVerificationHistory } from '@/modules/students/verifications/student-verification-retention';
import { verificationStorageConfigured } from '@/modules/students/verifications/student-verification-storage';
import {
  parisDate,
  renewalDueWhere,
} from '@/modules/students/verifications/student-verification-validity';
import { prisma } from '@/prisma/client';

const frenchDate = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'UTC',
  dateStyle: 'long',
});

export async function sendVerificationEmails(
  kind: 'approval' | 'renewal',
  now = new Date(),
) {
  if (!config.resendApiKey || !config.emailFrom) return;
  const isRenewal = kind === 'renewal';
  const sentField = isRenewal ? 'renewalEmailSentAt' : 'approvalEmailSentAt';
  const today = parisDate(now);
  const matchingVerification: Prisma.StudentVerificationWhereInput = isRenewal
    ? {
        ...renewalDueWhere(today),
        renewalDeadline: { gte: today },
        student: {
          educations: { none: { state: 'SUBMITTED' } },
          verifications: { none: { status: VerificationStatus.PENDING } },
        },
      }
    : { status: VerificationStatus.APPROVED, validFrom: { not: null } };
  const sendable: Prisma.StudentVerificationWhereInput = {
    ...matchingVerification,
    [sentField]: null,
  };
  const verifications = await prisma.studentVerification.findMany({
    where: {
      AND: [
        sendable,
        {
          student: {
            user: {
              status: AccountStatus.ACTIVE,
              email: { not: null },
              emailVerifiedAt: { not: null },
              roles: { some: { role: UserRole.STUDENT } },
            },
          },
        },
      ],
    },
    orderBy: isRenewal ? { renewalDeadline: 'asc' } : { reviewedAt: 'asc' },
    select: { id: true, studentId: true },
    take: 10,
  });

  for (const { id, studentId } of verifications) {
    try {
      await prisma.$transaction(
        async (tx) => {
          const [recipient] = await tx.user.updateManyAndReturn({
            where: {
              id: studentId,
              status: AccountStatus.ACTIVE,
              emailVerifiedAt: { not: null },
              roles: { some: { role: UserRole.STUDENT } },
            },
            data: { status: AccountStatus.ACTIVE },
            select: { email: true },
          });
          if (!recipient?.email) return;
          const verification = await tx.studentVerification.findUnique({
            where: { ...sendable, id },
            select: { validUntil: true, renewalDeadline: true },
          });
          if (!verification) return;

          const { validUntil, renewalDeadline } = verification;
          const text =
            isRenewal && validUntil && renewalDeadline
              ? 'Votre justificatif étudiant est valable jusqu’au ' +
                frenchDate.format(validUntil) +
                '. Déposez un nouveau justificatif dans votre espace Epolia au plus tard le ' +
                frenchDate.format(renewalDeadline) +
                ' pour éviter le retrait de votre profil public.'
              : 'Votre justificatif étudiant a été approuvé. Retrouvez votre demande dans votre espace Epolia.';
          await sendEmail(
            {
              to: recipient.email,
              subject: isRenewal
                ? 'Renouvelez votre justificatif étudiant Epolia'
                : 'Votre justificatif étudiant Epolia a été approuvé',
              text,
              html: '<p>' + text + '</p>',
            },
            'student-verification-' + kind + '/' + id,
          );
          await tx.studentVerification.update({
            where: { id },
            data: { [sentField]: new Date() },
          });
        },
        { timeout: 15_000 },
      );
    } catch {
      console.error('Could not send a student verification e-mail');
    }
  }
}

export function startStudentVerificationMaintenance() {
  const hasStorage = verificationStorageConfigured();
  let historyCursor: string | undefined;
  const run = async () => {
    await Promise.allSettled([
      purgeStudentVerificationHistory(new Date(), historyCursor).then(
        (cursor) => {
          historyCursor = cursor;
        },
      ),
      hasStorage ? purgeDueStudentDocuments() : undefined,
      sendVerificationEmails('approval'),
      sendVerificationEmails('renewal'),
    ]).then((results) => {
      if (results.some(({ status }) => status === 'rejected')) {
        console.error('Student verification maintenance failed');
      }
    });
    setTimeout(() => void run(), 60_000).unref();
  };
  void run();
}
