import { metrics } from '@/metrics';
import { randomUUID } from 'node:crypto';
import {
  AccountStatus,
  type Prisma,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { deleteStudentVerificationAuditLogs } from '@/modules/admin-users/admin-audit';
import { assertSingleEducation } from '@/modules/students/educations/student-education-access';
import { educationConflict } from '@/modules/students/educations/student-education-change';
import {
  lockStudentProfile,
  unpublishStudentProfile,
} from '@/modules/students/eligibility';
import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';
import {
  deleteStudentDocument,
  isStudentVerificationObjectKey,
  uploadStudentDocument,
  type StudentDocumentType,
} from '@/modules/students/verifications/student-verification-storage';
import {
  certificateCoverage,
  parisDate,
  readCertificateContext,
  studentDocumentReviewCutoff,
  studentDocumentReviewWindowMs,
  studentVerificationValiditySelect,
} from '@/modules/students/verifications/student-verification-validity';
import { prisma } from '@/prisma/client';

const abandonedUploadMs = 15 * 60 * 1000;
const cleanupRetryMs = 5 * 60 * 1000;
const cleanupNoLongerDue = new Error('Document cleanup is no longer due');
export const detectedDocumentReason =
  'Ce fichier ne peut pas être accepté. Choisissez un autre document sans rouvrir celui-ci.';
export const expiredStudentVerificationDecision = {
  status: VerificationStatus.REJECTED,
  rejectionReason:
    'Le justificatif est arrivé à échéance avant la décision. Vous pouvez en déposer un nouveau.',
};
export const studentVerificationSelect = {
  ...studentVerificationValiditySelect,
  id: true,
  scanStatus: true,
  rejectionReason: true,
  educationId: true,
  reviewedAt: true,
};

async function findEducation(
  db: Prisma.TransactionClient,
  studentId: string,
  educationId: string,
) {
  const education = await db.studentEducation.findUnique({
    where: { id: educationId, studentId },
    select: { catalogOfferId: true, state: true, updatedAt: true },
  });
  if (!education) {
    throw new AppError(
      404,
      'STUDENT_EDUCATION_NOT_FOUND',
      'Student education not found',
    );
  }
  if (education.state === 'ARCHIVED') throw educationConflict();
  return education;
}

async function assertCanSubmit(
  db: Prisma.TransactionClient,
  studentId: string,
  educationId: string,
  validUntil: Date,
  now: Date,
) {
  const education = await findEducation(db, studentId, educationId);
  await assertSingleEducation(db, studentId);
  const today = parisDate(now);
  if (validUntil < today) {
    throw new AppError(
      400,
      'STUDENT_DOCUMENT_ALREADY_EXPIRED',
      'Submit a certificate that has not already expired',
    );
  }
  const { newest, approved } = await readCertificateContext(db, studentId, now);
  if (
    newest?.status === VerificationStatus.PENDING &&
    newest.createdAt > studentDocumentReviewCutoff(now)
  ) {
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_ALREADY_PENDING',
      'A verification request is already pending',
    );
  }
  const replacement =
    education.state === 'PROPOSED' || education.state === 'SUBMITTED';
  if (replacement) return { education, replacement, keepVisibility: false };
  const change = await db.studentEducation.findFirst({
    where: { studentId, state: 'SUBMITTED' },
    select: { id: true },
  });
  if (change) throw educationConflict();
  const lastApproval =
    newest?.status === VerificationStatus.APPROVED ? newest : approved;
  const previous =
    lastApproval?.educationId && education.state === 'VERIFIED'
      ? lastApproval
      : null;
  if (previous?.educationId && previous.educationId !== educationId)
    throw educationConflict();
  if (previous?.reminderOn && previous.reminderOn > today) {
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_RENEWAL_TOO_EARLY',
      'Renewal opens one month before the end date',
    );
  }
  if (previous?.validUntil && validUntil <= previous.validUntil) {
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_NOT_EXTENDED',
      'Renewal must extend the approved end date',
    );
  }
  return {
    education,
    replacement,
    keepVisibility:
      Boolean(previous?.validUntil) &&
      certificateCoverage(approved, newest, now).allowsPublicProfile,
  };
}

export async function submitStudentVerification(
  studentId: string,
  educationId: string,
  validity: { validFrom: Date; validUntil: Date },
  document: { type: StudentDocumentType; body: Buffer; extension: string },
) {
  const initial = await assertCanSubmit(
    prisma,
    studentId,
    educationId,
    validity.validUntil,
    new Date(),
  );

  const scanStatus = await scanStudentDocument(document.body);
  metrics?.scan(scanStatus);
  if (scanStatus === 'UNAVAILABLE') {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_SCAN_UNAVAILABLE',
      'Le contrôle de sécurité est momentanément indisponible. Réessayez plus tard.',
    );
  }

  const storageKey =
    scanStatus === 'CLEAN'
      ? `proofs/${randomUUID()}.${document.extension}`
      : null;
  const provisionalDeadline = new Date(Date.now() + abandonedUploadMs);
  if (storageKey) {
    await uploadStudentDocument(storageKey, document.type, document.body, () =>
      prisma.studentVerificationObjectCleanup.create({
        data: { storageKey, deleteAfter: provisionalDeadline },
      }),
    );
  }

  try {
    return await prisma.$transaction(async (tx) => {
      // The account row serializes submissions and account anonymization.
      const account = await tx.user.updateMany({
        where: { id: studentId, status: AccountStatus.ACTIVE },
        data: { status: AccountStatus.ACTIVE },
      });
      const role = await tx.userRoleAssignment.findUnique({
        where: { userId_role: { userId: studentId, role: UserRole.STUDENT } },
        select: { userId: true },
      });
      if (!account.count || !role) {
        throw new AppError(403, 'FORBIDDEN', 'Active student account required');
      }
      await lockStudentProfile(tx, studentId);
      const now = new Date();
      // Re-read coverage after serializing expiry with any decision on the old request.
      await tx.studentVerification.updateMany({
        where: {
          studentId,
          status: VerificationStatus.PENDING,
          createdAt: { lte: studentDocumentReviewCutoff(now) },
        },
        data: expiredStudentVerificationDecision,
      });
      const { education, replacement, keepVisibility } = await assertCanSubmit(
        tx,
        studentId,
        educationId,
        validity.validUntil,
        now,
      );
      if (
        initial.education.updatedAt.getTime() !== education.updatedAt.getTime()
      )
        throw educationConflict();
      if (replacement && scanStatus === 'DETECTED') {
        throw new AppError(
          422,
          'STUDENT_DOCUMENT_DETECTED',
          detectedDocumentReason,
        );
      }

      if (storageKey) {
        const reservation =
          await tx.studentVerificationObjectCleanup.updateMany({
            where: {
              storageKey,
              deleteAfter: { equals: provisionalDeadline, gt: now },
              nextAttemptAt: null,
            },
            data: {
              deleteAfter: new Date(
                now.getTime() + studentDocumentReviewWindowMs,
              ),
            },
          });
        if (!reservation.count) {
          throw new AppError(
            503,
            'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
            'Document upload expired',
          );
        }
        if (replacement) {
          await tx.studentEducation.updateMany({
            where: { studentId, state: 'SUBMITTED', id: { not: educationId } },
            data: { state: 'ARCHIVED' },
          });
          await tx.studentEducation.update({
            where: { id: educationId },
            data: { state: 'SUBMITTED' },
          });
        }
        if (!keepVisibility) await unpublishStudentProfile(tx, studentId);
      }
      return tx.studentVerification.create({
        data: {
          studentId,
          educationId,
          ...validity,
          catalogOfferId: education.catalogOfferId,
          schoolDocumentStorageKey: storageKey,
          scanStatus,
          ...(scanStatus === 'DETECTED'
            ? {
                status: VerificationStatus.REJECTED,
                rejectionReason: detectedDocumentReason,
                reviewedAt: now,
              }
            : {}),
        },
        select: studentVerificationSelect,
      });
    });
  } catch (error) {
    if (!storageKey) throw error;
    // If the connection failed after commit, the deadline already changed and
    // the linked document must stay available for review.
    try {
      const now = new Date();
      const abandoned =
        await prisma.studentVerificationObjectCleanup.updateMany({
          where: {
            storageKey,
            deleteAfter: provisionalDeadline,
            nextAttemptAt: null,
          },
          data: { deleteAfter: now },
        });
      if (abandoned.count) await purgeStudentDocument(storageKey, now);
    } catch {
      // The original reservation keeps the object scheduled for deletion.
    }
    throw error;
  }
}

export async function scheduleStudentDocumentDeletion(
  db: Prisma.TransactionClient,
  storageKey: string | null,
  deleteAfter: Date,
) {
  if (!storageKey || !isStudentVerificationObjectKey(storageKey)) return;
  await db.studentVerificationObjectCleanup.upsert({
    where: { storageKey },
    create: { storageKey, deleteAfter },
    update: { deleteAfter, nextAttemptAt: null },
  });
}

export async function deleteAnonymizedStudentVerifications(
  tx: Prisma.TransactionClient,
  studentId: string,
  deleteAfter: Date,
) {
  const documents = await tx.studentVerification.findMany({
    where: { studentId, schoolDocumentStorageKey: { not: null } },
    select: { schoolDocumentStorageKey: true },
  });
  await tx.studentVerification.deleteMany({ where: { studentId } });
  await deleteStudentVerificationAuditLogs(tx, studentId);
  for (const { schoolDocumentStorageKey } of documents) {
    await scheduleStudentDocumentDeletion(
      tx,
      schoolDocumentStorageKey,
      deleteAfter,
    );
  }
}

function cleanupReadyAt(now: Date) {
  return {
    deleteAfter: { lte: now },
    OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
  } satisfies Prisma.StudentVerificationObjectCleanupWhereInput;
}

export async function purgeStudentDocument(storageKey: string, now: Date) {
  const retryAt = new Date(Date.now() + cleanupRetryMs);
  try {
    await prisma.$transaction(async (tx) => {
      // The review updates the verification before the cleanup row as well.
      await tx.studentVerification.updateMany({
        where: {
          schoolDocumentStorageKey: storageKey,
          status: VerificationStatus.PENDING,
        },
        data: expiredStudentVerificationDecision,
      });
      await tx.studentVerification.updateMany({
        where: { schoolDocumentStorageKey: storageKey },
        data: { schoolDocumentStorageKey: null },
      });
      const claimed = await tx.studentVerificationObjectCleanup.updateMany({
        where: { storageKey, ...cleanupReadyAt(now) },
        data: { nextAttemptAt: retryAt },
      });
      if (claimed.count === 0) throw cleanupNoLongerDue;
    });
  } catch (error) {
    if (error === cleanupNoLongerDue) return;
    throw error;
  }

  await deleteStudentDocument(storageKey);
  await prisma.studentVerificationObjectCleanup.deleteMany({
    where: { storageKey, nextAttemptAt: retryAt },
  });
}

export async function purgeDueStudentDocuments() {
  const now = new Date();
  const tasks = await prisma.studentVerificationObjectCleanup.findMany({
    where: cleanupReadyAt(now),
    orderBy: { deleteAfter: 'asc' },
    select: { storageKey: true },
    take: 20,
  });
  let failedAttempts = 0;
  for (const { storageKey } of tasks) {
    try {
      await purgeStudentDocument(storageKey, now);
    } catch {
      failedAttempts += 1;
    }
  }
  const overdue = await prisma.studentVerificationObjectCleanup.aggregate({
    where: { deleteAfter: { lte: now } },
    _count: true,
    _min: { deleteAfter: true },
  });
  metrics?.cleanup(overdue._count);
  if (overdue._count > 0 || failedAttempts > 0) {
    const oldest = overdue._min.deleteAfter;
    console.error(
      JSON.stringify({
        event: 'student_document_cleanup_overdue',
        overdueCount: overdue._count,
        oldestDelaySeconds: oldest
          ? Math.floor((now.getTime() - oldest.getTime()) / 1000)
          : 0,
        failedAttempts,
      }),
    );
  }
}
