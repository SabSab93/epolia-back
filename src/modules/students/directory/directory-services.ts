import type { IPublicServiceDto } from '@/modules/students/models/dtos/studentDirectory.dto';
import type { Prisma } from '@prisma/client';
import { currentCatalogEducations } from '@/modules/students/service-choices/student-service-choices';

// Keep all priced choices, including those no longer eligible. Publication
// requires every priced choice to be covered by at least one current course.
export async function readDirectoryServices(
  tx: Prisma.TransactionClient,
  studentIds: string[],
  at: Date,
  certificates: ReadonlyMap<string, { educationId: string | null }>,
) {
  const choices = await pricedServices(tx, studentIds);
  const byStudent = new Map(
    studentIds.map((id) => [
      id,
      { choices: [] as typeof choices, allowed: new Set<number>() },
    ]),
  );
  for (const choice of choices)
    byStudent.get(choice.studentId)?.choices.push(choice);
  if (!choices.length) return byStudent;

  const educations = await currentCatalogEducations(tx, studentIds, at);
  const links = await tx.offerServiceCandidate.findMany({
    where: {
      offerId: { in: educations.map((row) => row.offerId) },
      serviceReference: { in: choices.map((row) => row.serviceReference) },
    },
    select: { offerId: true, serviceReference: true },
  });
  const references = new Map<string, number[]>();
  for (const { offerId, serviceReference } of links) {
    const group = references.get(offerId) ?? [];
    group.push(serviceReference);
    references.set(offerId, group);
  }
  for (const { id, studentId, offerId } of educations) {
    if (certificates.get(studentId)?.educationId !== id) continue;
    const student = byStudent.get(studentId);
    for (const ref of references.get(offerId) ?? []) student?.allowed.add(ref);
  }
  return byStudent;
}

export function pricedServices(
  tx: Prisma.TransactionClient,
  studentIds: string[],
) {
  return tx.studentServiceChoice.findMany({
    where: {
      studentId: { in: studentIds },
      isPrivate: false,
      priceCents: { not: null },
    },
    select: {
      studentId: true,
      serviceReference: true,
      priceCents: true,
      pricingType: true,
      service: { select: { label: true } },
    },
    orderBy: { serviceReference: 'asc' },
  });
}

export function publicServices(
  choices: Awaited<ReturnType<typeof pricedServices>>,
): IPublicServiceDto[] {
  return choices.map(
    ({ serviceReference, service, priceCents, pricingType }) => {
      if (priceCents === null || !pricingType)
        throw new Error('Missing service price');
      return {
        id: 'hors-cesu-' + serviceReference,
        label: service.label,
        priceCents,
        pricingType,
      };
    },
  );
}
