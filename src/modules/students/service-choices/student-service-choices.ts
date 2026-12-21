import type { PricingType, Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import {
  catalogServiceDomainId,
  currentCatalogOfferIds,
} from '@/modules/catalog/education-directory';
import {
  currentEducationWhere,
  getStudentProfile,
} from '@/modules/students/eligibility';

export const serviceIdentity = {
  reference: true,
  label: true,
  family: true,
  familyKey: true,
};

export function describeService(service: {
  reference: number;
  label: string;
  family: string;
  familyKey: string;
}) {
  return {
    id: 'hors-cesu-' + service.reference,
    label: service.label,
    domainId: catalogServiceDomainId(service.familyKey),
    domainLabel: service.family,
  };
}

export function readServiceReference(value: unknown) {
  const match =
    typeof value === 'string' ? /^hors-cesu-([1-9]\d*)$/.exec(value) : null;
  const reference = match ? Number(match[1]) : 0;
  if (reference < 1 || reference > 2147483647) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid service reference');
  }
  return reference;
}

export async function currentCatalogEducations(
  tx: Prisma.TransactionClient,
  studentIds: string[],
  at: Date,
) {
  const current = currentEducationWhere(studentIds, at);
  const educations = await tx.studentEducation.findMany({
    where: {
      state: current.state,
      studentId: current.studentId,
      startDate: current.startDate,
      OR: [{ endDate: current.endDate }, { endDate: null }],
      source: 'CATALOG',
      catalogOfferId: { not: null },
    },
    select: { id: true, studentId: true, catalogOfferId: true },
  });
  const ids = educations.flatMap((row) =>
    row.catalogOfferId ? [row.catalogOfferId] : [],
  );
  if (!ids.length) return [];
  const active = await currentCatalogOfferIds(tx, ids);
  return educations.flatMap(({ id, studentId, catalogOfferId }) =>
    catalogOfferId && active.has(catalogOfferId)
      ? [{ id, studentId, offerId: catalogOfferId }]
      : [],
  );
}

export async function eligibleCatalogServices(
  tx: Prisma.TransactionClient,
  studentId: string,
  educationId?: string | null,
) {
  const educations = await currentCatalogEducations(
    tx,
    [studentId],
    new Date(),
  );
  const currentIds = educations
    .filter((row) => !educationId || row.id === educationId)
    .map(({ offerId }) => offerId);
  if (!currentIds.length) return [];
  return tx.nonCesuServiceCandidate.findMany({
    where: { offers: { some: { offerId: { in: currentIds } } } },
    select: serviceIdentity,
    orderBy: { reference: 'asc' },
  });
}

export async function lockServiceChoices(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  // Use the same profile row as education updates so eligibility and selection
  // changes cannot race. Pricing edits do not increment the selection revision.
  const [profile] = await tx.studentProfile.updateManyAndReturn({
    where: { userId: studentId },
    data: { serviceSelectionRevision: { increment: 0 } },
  });
  if (!profile) {
    throw new AppError(
      404,
      'STUDENT_PROFILE_NOT_FOUND',
      'Student profile not found',
    );
  }
  return profile;
}

export async function readServiceSelection(
  tx: Prisma.TransactionClient,
  studentId: string,
  profile?: Awaited<ReturnType<typeof getStudentProfile>>,
) {
  const [student, allowed, choices, legacy] = await Promise.all([
    profile ?? getStudentProfile(tx, studentId),
    eligibleCatalogServices(tx, studentId),
    tx.studentServiceChoice.findMany({
      where: { studentId, isPrivate: false },
      select: { service: { select: serviceIdentity } },
      orderBy: { serviceReference: 'asc' },
    }),
    tx.studentSpecialty.findMany({
      where: { studentId },
      select: {
        specialty: { select: { id: true, label: true, domainId: true } },
      },
    }),
  ]);
  const eligible = allowed.map(describeService);
  const domains = new Map(
    eligible.map((item) => [item.domainId, item.domainLabel]),
  );

  return {
    revision: String(student.serviceSelectionRevision),
    domainId: student.domainId,
    domains: [...domains].map(([id, label]) => ({ id, label })),
    eligible,
    selected: [
      ...choices.map(({ service }) => describeService(service)),
      ...legacy.map(({ specialty }) => specialty),
    ],
  };
}

export function priceBounds(guide: {
  baseCents: number;
  ceilingCents: number | null;
}) {
  const { baseCents, ceilingCents } = guide;
  if (ceilingCents !== null) {
    return {
      minCents: Math.round((ceilingCents * 9) / 10),
      maxCents: ceilingCents,
    };
  }

  // Keep the workbook's indicative bounds until Epolia sets a pilot ceiling.
  const maxCents = Math.round((baseCents * 9) / 1000) * 100;
  const minCents = Math.round((maxCents * 9) / 1000) * 100;
  return { minCents, maxCents };
}

export async function readServicePrices(
  tx: Prisma.TransactionClient,
  studentId: string,
) {
  const [allowed, choices] = await Promise.all([
    eligibleCatalogServices(tx, studentId),
    tx.studentServiceChoice.findMany({
      where: { studentId, isPrivate: false },
      select: {
        pricingType: true,
        priceCents: true,
        service: {
          select: {
            ...serviceIdentity,
            priceGuides: {
              select: {
                pricingType: true,
                baseCents: true,
                ceilingCents: true,
                recommended: true,
                area: true,
                qualification: true,
                details: true,
                sampleCount: true,
                sourceUrl: true,
                observedOn: true,
              },
              orderBy: [{ recommended: 'desc' }, { pricingType: 'asc' }],
            },
          },
        },
      },
      orderBy: { serviceReference: 'asc' },
    }),
  ]);
  const eligibleReferences = new Set(allowed.map(({ reference }) => reference));
  return choices.map(({ service, pricingType, priceCents }) => ({
    ...describeService(service),
    eligible: eligibleReferences.has(service.reference),
    pricingType,
    priceCents,
    guides: service.priceGuides.map((guide) => ({
      ...guide,
      ...priceBounds(guide),
    })),
  }));
}

export function requirePriceInBounds(
  id: string,
  guides: Awaited<ReturnType<typeof readServicePrices>>[number]['guides'],
  pricingType: PricingType,
  priceCents: number,
) {
  const guide = guides.find((item) => item.pricingType === pricingType);
  if (!guide) {
    throw new AppError(
      409,
      'PRICE_GUIDE_MISSING',
      'Price guide missing for ' + id,
    );
  }
  if (priceCents < guide.minCents || priceCents > guide.maxCents) {
    throw new AppError(
      400,
      'PRICE_OUT_OF_RANGE',
      'Price is out of range for ' + id,
    );
  }
}
