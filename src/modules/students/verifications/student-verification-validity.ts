import { type Prisma, VerificationStatus } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import { studentVerificationOrder } from '@/modules/students/verifications/student-verifications';

export const studentDocumentReviewWindowMs = 30 * 24 * 60 * 60 * 1000;

export function studentDocumentReviewCutoff(now: Date) {
  return new Date(now.getTime() - studentDocumentReviewWindowMs);
}

const parisDateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function parisDate(at: Date) {
  return new Date(parisDateFormat.format(at) + 'T00:00:00.000Z');
}

export function dateOnly(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function readCertificateDate(value: unknown, field: string) {
  if (typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)) {
    const parsed = new Date(value + 'T00:00:00.000Z');
    if (!Number.isNaN(parsed.getTime()) && dateOnly(parsed) === value) {
      return parsed;
    }
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    field + ' must be a valid YYYY-MM-DD date',
  );
}

function shiftMonth(date: Date, months: number) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

export function certificateRenewalDates(validUntil: Date) {
  return {
    reminderOn: shiftMonth(validUntil, -1),
    renewalDeadline: shiftMonth(validUntil, 1),
  };
}

export const studentVerificationValiditySelect = {
  educationId: true,
  status: true,
  validFrom: true,
  validUntil: true,
  reminderOn: true,
  renewalDeadline: true,
  replacedOn: true,
  createdAt: true,
};

type Verification = Prisma.StudentVerificationGetPayload<{
  select: typeof studentVerificationValiditySelect;
}>;

export function currentCertificateWhere(today: Date) {
  return {
    status: VerificationStatus.APPROVED,
    validFrom: { lte: today },
    OR: [{ replacedOn: null }, { replacedOn: { gt: today } }],
  } satisfies Prisma.StudentVerificationWhereInput;
}

export function renewalDueWhere(today: Date) {
  return {
    status: VerificationStatus.APPROVED,
    reminderOn: { lte: today },
    replacedOn: null,
  } satisfies Prisma.StudentVerificationWhereInput;
}

export function certificateValidityStatus(
  certificate: Pick<
    Verification,
    'validFrom' | 'validUntil' | 'reminderOn' | 'renewalDeadline'
  > | null,
  today: Date,
) {
  if (
    !certificate?.validFrom ||
    !certificate.validUntil ||
    !certificate.reminderOn ||
    !certificate.renewalDeadline
  )
    return null;
  if (today < certificate.validFrom) return 'NOT_YET_VALID';
  if (today > certificate.renewalDeadline) return 'EXPIRED';
  if (today > certificate.validUntil) return 'GRACE_PERIOD';
  if (today >= certificate.reminderOn) return 'EXPIRING_SOON';
  return 'VALID';
}

export function certificateCoverage(
  approved: Verification | null,
  newest: Verification | null,
  now: Date,
) {
  const today = parisDate(now);
  const certificate =
    approved ??
    (newest?.status === VerificationStatus.APPROVED ? newest : null);
  const validityStatus = certificateValidityStatus(certificate, today);
  const deadline = certificate?.renewalDeadline;
  const renewalPendingInTime =
    deadline != null &&
    newest?.status === VerificationStatus.PENDING &&
    !!certificate?.educationId &&
    newest.educationId === certificate.educationId &&
    parisDate(newest.createdAt) <= deadline &&
    newest.createdAt > studentDocumentReviewCutoff(now);

  return {
    validityStatus,
    validFrom: certificate?.validFrom ? dateOnly(certificate.validFrom) : null,
    validUntil: certificate?.validUntil
      ? dateOnly(certificate.validUntil)
      : null,
    reminderOn: certificate?.reminderOn
      ? dateOnly(certificate.reminderOn)
      : null,
    renewalDeadline: deadline ? dateOnly(deadline) : null,
    allowsPublicProfile:
      validityStatus === 'VALID' ||
      validityStatus === 'EXPIRING_SOON' ||
      validityStatus === 'GRACE_PERIOD' ||
      (validityStatus === 'EXPIRED' && renewalPendingInTime),
  };
}

const certificateContextSelect = {
  ...studentVerificationValiditySelect,
  catalogOfferId: true,
  education: { select: { studentId: true, catalogOfferId: true, state: true } },
  student: {
    select: {
      _count: { select: { educations: { where: { state: 'SUBMITTED' } } } },
    },
  },
} satisfies Prisma.StudentVerificationSelect;

export function coversEducation(
  certificate: Prisma.StudentVerificationGetPayload<{
    select: typeof certificateContextSelect;
  }> | null,
  studentId: string,
) {
  return (
    !!certificate?.educationId &&
    certificate.education?.studentId === studentId &&
    certificate.education.state === 'VERIFIED' &&
    certificate.catalogOfferId === certificate.education.catalogOfferId &&
    !certificate.student._count.educations
  );
}

export async function readCertificateContext(
  db: Prisma.TransactionClient,
  studentId: string,
  now: Date,
) {
  const newest = await db.studentVerification.findFirst({
    where: { studentId },
    orderBy: studentVerificationOrder,
    select: certificateContextSelect,
  });
  if (!newest) return { newest, approved: null };
  const today = parisDate(now);
  if (
    newest.status === VerificationStatus.APPROVED &&
    newest.validFrom &&
    newest.validFrom <= today &&
    (!newest.replacedOn || newest.replacedOn > today)
  ) {
    return { newest, approved: newest };
  }
  const approved = await db.studentVerification.findFirst({
    where: { studentId, ...currentCertificateWhere(today) },
    orderBy: studentVerificationOrder,
    select: certificateContextSelect,
  });
  return { newest, approved };
}

export function serializeCertificateDates<
  T extends Pick<
    Verification,
    'validFrom' | 'validUntil' | 'reminderOn' | 'renewalDeadline' | 'replacedOn'
  >,
>(verification: T) {
  const { validFrom, validUntil, reminderOn, renewalDeadline, replacedOn } =
    verification;
  return {
    ...verification,
    validFrom: validFrom ? dateOnly(validFrom) : null,
    validUntil: validUntil ? dateOnly(validUntil) : null,
    reminderOn: reminderOn ? dateOnly(reminderOn) : null,
    renewalDeadline: renewalDeadline ? dateOnly(renewalDeadline) : null,
    replacedOn: replacedOn ? dateOnly(replacedOn) : null,
  };
}
