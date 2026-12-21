import type { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import {
  activeEducation,
  assertSingleEducation,
  pendingReview,
} from '@/modules/students/educations/student-education-access';
import {
  cleanEducation,
  assertDateOrder,
} from '@/modules/students/educations/student-educations-input';
import { educationChanges } from '@/modules/students/educations/student-education-selection';
import {
  lockStudentProfile,
  unpublishStudentProfile,
} from '@/modules/students/eligibility';

export function educationConflict() {
  return new AppError(
    409,
    'STUDENT_EDUCATION_CHANGED',
    'Reload the education before continuing',
  );
}

export async function educationImpact(
  tx: Prisma.TransactionClient,
  studentId: string,
  offerId: string | null,
  includePrivate = false,
) {
  const choices = await tx.studentServiceChoice.findMany({
    where: { studentId, ...(!includePrivate && { isPrivate: false }) },
    select: {
      isPrivate: true,
      serviceReference: true,
      pricingType: true,
      priceCents: true,
      service: { select: { label: true } },
    },
    orderBy: { serviceReference: 'asc' },
  });
  const links = offerId
    ? await tx.offerServiceCandidate.findMany({
        where: {
          offerId,
          serviceReference: { in: choices.map((c) => c.serviceReference) },
        },
        select: { serviceReference: true },
      })
    : [];
  const allowed = new Set(links.map((link) => link.serviceReference));
  return choices.map(({ service, isPrivate, ...choice }) => ({
    ...choice,
    label: service.label,
    compatible: !isPrivate && allowed.has(choice.serviceReference),
  }));
}

export async function prepareEducationChange(
  tx: Prisma.TransactionClient,
  studentId: string,
  currentId: string,
  body: unknown,
) {
  const input = cleanEducation(body, true);
  assertDateOrder(input.startDate, input.endDate);
  if (!input.startDate || input.catalogOfferId === undefined) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'A dated education declaration is required',
    );
  }
  await lockStudentProfile(tx, studentId);
  const current = await tx.studentEducation.findMany({
    where: { studentId, ...activeEducation },
    select: {
      id: true,
      state: true,
      catalogOfferId: true,
      startDate: true,
      endDate: true,
      title: true,
      school: true,
    },
  });
  const [previous] = current;
  if (
    current.length !== 1 ||
    previous.id !== currentId ||
    previous.state !== 'VERIFIED'
  )
    throw educationConflict();
  const pending = await tx.studentVerification.findFirst({
    where: { studentId, ...pendingReview() },
    select: { id: true },
  });
  if (pending)
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_ALREADY_PENDING',
      'A review is already pending',
    );
  const data = await educationChanges(tx, input);
  if (
    previous.catalogOfferId === data.catalogOfferId &&
    (data.catalogOfferId ||
      (previous.title === data.title && previous.school === data.school)) &&
    previous.startDate?.getTime() === data.startDate?.getTime() &&
    previous.endDate?.getTime() === data.endDate?.getTime()
  ) {
    throw new AppError(
      409,
      'STUDENT_EDUCATION_UNCHANGED',
      'Use renewal for the same education',
    );
  }
  // A new id invalidates older upload forms. Keep any refused request intact until resubmission.
  await tx.studentEducation.deleteMany({
    where: { studentId, state: 'PROPOSED' },
  });
  const proposed = await tx.studentEducation.create({
    data: { ...data, title: data.title!, studentId, state: 'PROPOSED' },
    select: { id: true, title: true, school: true, catalogOfferId: true },
  });
  return {
    ...proposed,
    services: await educationImpact(tx, studentId, proposed.catalogOfferId),
  };
}

export async function approveEducation(
  tx: Prisma.TransactionClient,
  studentId: string,
  educationId: string,
  catalogOfferId: string | null,
  submittedAt: Date,
) {
  await assertSingleEducation(tx, studentId);
  const education = await tx.studentEducation.findFirst({
    where: { id: educationId, studentId, catalogOfferId },
    select: { state: true, updatedAt: true },
  });
  if (
    !education ||
    (education.state === 'DECLARED' && education.updatedAt > submittedAt) ||
    education.state === 'ARCHIVED' ||
    education.state === 'PROPOSED'
  )
    throw educationConflict();
  if (education.state === 'SUBMITTED') {
    await tx.studentEducation.deleteMany({
      where: { studentId, state: 'PROPOSED' },
    });
    await tx.studentEducation.updateMany({
      where: { studentId, ...activeEducation },
      data: { state: 'ARCHIVED' },
    });
    const impact = await educationImpact(tx, studentId, catalogOfferId);
    await tx.studentServiceChoice.updateMany({
      where: {
        studentId,
        serviceReference: {
          in: impact
            .filter((item) => !item.compatible)
            .map((item) => item.serviceReference),
        },
      },
      data: { isPrivate: true },
    });
    await tx.studentProfile.update({
      where: { userId: studentId },
      data: { serviceSelectionRevision: { increment: 1 } },
    });
    await unpublishStudentProfile(tx, studentId);
  }
  await tx.studentEducation.update({
    where: { id: educationId },
    data: { state: 'VERIFIED' },
  });
}
