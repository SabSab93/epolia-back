import { Prisma, VerificationStatus } from '@prisma/client';
import { deleteStudentVerificationAuditLogs } from '@/modules/admin-users/admin-audit';
import { isStudentVerificationObjectKey } from '@/modules/students/verifications/student-verification-storage';
import {
  parisDate,
  studentDocumentReviewWindowMs,
} from '@/modules/students/verifications/student-verification-validity';
import { studentVerificationOrder } from '@/modules/students/verifications/student-verifications';
import { prisma } from '@/prisma/client';

const dayMs = 24 * 60 * 60 * 1000;
const historyRetentionDays = 90;
const batchSize = 50;

const retentionSelect = {
  id: true,
  studentId: true,
  educationId: true,
  status: true,
  validFrom: true,
  validUntil: true,
  reminderOn: true,
  renewalDeadline: true,
  replacedOn: true,
  createdAt: true,
  reviewedAt: true,
  schoolDocumentStorageKey: true,
} satisfies Prisma.StudentVerificationSelect;

type Verification = Prisma.StudentVerificationGetPayload<{
  select: typeof retentionSelect;
}>;

function shiftDays(date: Date, days: number) {
  return new Date(date.getTime() + days * dayMs);
}

function reviewExpiresAt(createdAt: Date) {
  return new Date(createdAt.getTime() + studentDocumentReviewWindowMs);
}

async function coverageEndedOn(
  db: Prisma.TransactionClient,
  verification: Verification,
) {
  const { renewalDeadline, replacedOn, createdAt, reviewedAt } = verification;
  if (
    !verification.validFrom ||
    !verification.validUntil ||
    !verification.reminderOn ||
    !renewalDeadline
  ) {
    return parisDate(reviewedAt ?? createdAt);
  }

  const graceEndsOn = shiftDays(renewalDeadline, 1);
  if (replacedOn && replacedOn <= graceEndsOn) return replacedOn;

  // Only requests that could still be awaiting a decision at the end of grace
  // are relevant. The UTC interval is rounded outwards for Paris civil dates.
  const renewals = await db.studentVerification.findMany({
    where: {
      studentId: verification.studentId,
      educationId: verification.educationId,
      OR: [
        { createdAt: { gt: createdAt } },
        { createdAt, id: { gt: verification.id } },
      ],
      createdAt: {
        gte: new Date(
          renewalDeadline.getTime() - studentDocumentReviewWindowMs,
        ),
        lt: graceEndsOn,
      },
    },
    orderBy: studentVerificationOrder,
    select: { createdAt: true, reviewedAt: true },
  });
  const renewal = renewals.find(
    ({ createdAt: submittedAt }) => parisDate(submittedAt) <= renewalDeadline,
  );
  if (!renewal) return graceEndsOn;

  const expiresAt = reviewExpiresAt(renewal.createdAt);
  const decision = renewal.reviewedAt ?? expiresAt;
  const reviewEndsOn = parisDate(decision < expiresAt ? decision : expiresAt);
  const coverageEnd = reviewEndsOn > graceEndsOn ? reviewEndsOn : graceEndsOn;
  return replacedOn && replacedOn < coverageEnd ? replacedOn : coverageEnd;
}

function historyCandidates(cutoff: Date): Prisma.StudentVerificationWhereInput {
  const upperBound = shiftDays(cutoff, 1);
  const oldUpload = {
    lt: new Date(upperBound.getTime() - studentDocumentReviewWindowMs),
  };
  return {
    OR: [
      {
        status: VerificationStatus.APPROVED,
        OR: [
          { renewalDeadline: { lt: cutoff } },
          { replacedOn: { lte: cutoff } },
          {
            AND: [
              {
                OR: [
                  { validFrom: null },
                  { validUntil: null },
                  { reminderOn: null },
                  { renewalDeadline: null },
                ],
              },
              {
                OR: [
                  { reviewedAt: { lt: upperBound } },
                  { reviewedAt: null, createdAt: { lt: upperBound } },
                ],
              },
            ],
          },
        ],
      },
      {
        status: VerificationStatus.REJECTED,
        OR: [
          { reviewedAt: { lt: upperBound } },
          { reviewedAt: null, createdAt: oldUpload },
        ],
      },
      { status: VerificationStatus.PENDING, createdAt: oldUpload },
    ],
  };
}

async function purgeVerification(id: string, cutoff: Date) {
  await prisma.$transaction(
    async (tx) => {
      const row = await tx.studentVerification.findUnique({
        where: { id },
        select: retentionSelect,
      });
      if (!row) return;
      const decisionOn = row.reviewedAt ? parisDate(row.reviewedAt) : null;
      if (decisionOn && decisionOn > cutoff) return;
      const closedOn =
        row.status === VerificationStatus.APPROVED
          ? await coverageEndedOn(tx, row)
          : (decisionOn ?? parisDate(reviewExpiresAt(row.createdAt)));
      if (closedOn > cutoff) return;

      await tx.studentVerification.delete({ where: { id } });
      await deleteStudentVerificationAuditLogs(tx, row.studentId, id);
      const key = row.schoolDocumentStorageKey;
      if (key && isStudentVerificationObjectKey(key)) {
        // Preserve any existing deadline or retry for the object.
        await tx.studentVerificationObjectCleanup.upsert({
          where: { storageKey: key },
          create: {
            storageKey: key,
            deleteAfter: row.reviewedAt ?? reviewExpiresAt(row.createdAt),
          },
          update: {},
        });
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function purgeStudentVerificationHistory(
  now = new Date(),
  afterId?: string,
) {
  const cutoff = shiftDays(parisDate(now), -historyRetentionDays);
  const candidates = await prisma.studentVerification.findMany({
    where: {
      ...historyCandidates(cutoff),
      ...(afterId ? { id: { gt: afterId } } : {}),
    },
    orderBy: { id: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  for (const { id } of candidates) {
    try {
      await purgeVerification(id, cutoff);
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2034'
      ) {
        console.error('Could not purge a student verification history record');
      }
    }
  }
  return candidates.length === batchSize ? candidates.at(-1)?.id : undefined;
}
