import {
  directoryCursor,
  readDirectoryCursor,
} from '@/modules/students/directory/directory-cursor';
import type { Prisma } from '@prisma/client';
import { matchingServiceReferences } from '@/modules/students/directory/directory-search';
import {
  readDirectoryServices,
  publicServices,
} from '@/modules/students/directory/directory-services';
import type {
  IStudentPageDto,
  IStudentResultDto,
} from '@/modules/students/models/dtos/studentDirectory.dto';
import {
  assessPublication,
  isPublicStudentOwner,
} from '@/modules/students/publication';
import {
  certificateCoverage,
  currentCertificateWhere,
  parisDate,
  studentVerificationValiditySelect,
} from '@/modules/students/verifications/student-verification-validity';
import { studentVerificationOrder } from '@/modules/students/verifications/student-verifications';
import {
  cityCenter,
  citiesInBounds,
  directoryScope,
  type MapBounds,
} from '@/modules/students/directory/directory-geography';

const batchSize = 40;

async function latestCertificates(
  tx: Prisma.TransactionClient,
  ids: string[],
  approvedOn?: Date,
) {
  const rows = await tx.studentVerification.findMany({
    where: {
      ...(approvedOn && currentCertificateWhere(approvedOn)),
      studentId: { in: ids },
    },
    orderBy: studentVerificationOrder,
    distinct: ['studentId'],
    select: {
      studentId: true,
      ...studentVerificationValiditySelect,
      catalogOfferId: true,
      education: approvedOn
        ? {
            select: {
              studentId: true,
              state: true,
              source: true,
              catalogOfferId: true,
              title: true,
            },
          }
        : false,
    },
  });
  return new Map(rows.map((row) => [row.studentId, row]));
}

// Keep a slot for each examined identity so even an entirely hidden batch can advance.
export async function readDirectoryBatch(
  tx: Prisma.TransactionClient,
  after: ReturnType<typeof readDirectoryCursor>,
  now: Date,
  query = '',
  bounds?: MapBounds,
) {
  const matches = await matchingServiceReferences(tx, query);
  const candidates = await tx.studentPublicIdentity.findMany({
    where: {
      city: bounds ? { in: await citiesInBounds(tx, bounds) } : undefined,
      OR: after
        ? [
            { firstName: { gt: after.firstName } },
            { firstName: after.firstName, studentId: { gt: after.studentId } },
          ]
        : undefined,
      student: {
        status: 'VISIBLE',
        educations: { none: { state: 'SUBMITTED' } },
        serviceChoices: matches
          ? {
              some: {
                serviceReference: { in: matches },
                isPrivate: false,
                priceCents: { not: null },
              },
            }
          : undefined,
        user: { roles: { some: { role: 'STUDENT' } } },
      },
    },
    orderBy: [{ firstName: 'asc' }, { studentId: 'asc' }],
    take: batchSize + 1,
    select: {
      studentId: true,
      firstName: true,
      lastNameInitial: true,
      city: true,
      travelRadiusKm: true,
      student: {
        select: {
          status: true,
          description: true,
          travelRadiusKm: true,
          user: {
            select: {
              status: true,
              birthDate: true,
              profile: {
                select: { firstName: true, lastName: true, city: true },
              },
            },
          },
        },
      },
    },
  });
  const hasMore = candidates.length > batchSize;
  if (hasMore) candidates.pop();
  if (!candidates.length) return { results: [], hasMore, positions: [] };

  const ids = candidates.map((row) => row.studentId);
  const newest = await latestCertificates(tx, ids);
  const approved = await latestCertificates(tx, ids, parisDate(now));
  const services = await readDirectoryServices(tx, ids, now, approved);

  const results = candidates.map(
    ({
      studentId,
      student,
      firstName,
      lastNameInitial,
      city,
      travelRadiusKm,
    }): IStudentResultDto | null => {
      const prices = services.get(studentId);
      if (!prices || !isPublicStudentOwner(student.user, now)) return null;
      const certificate = approved.get(studentId);
      const enrollment = certificate?.education;
      if (
        !enrollment ||
        enrollment.studentId !== studentId ||
        enrollment.state !== 'VERIFIED' ||
        enrollment.catalogOfferId !== certificate?.catalogOfferId
      )
        return null;
      const coverage = certificateCoverage(
        certificate ?? null,
        newest.get(studentId) ?? null,
        now,
      );
      const { missing } = assessPublication(
        student,
        student.user.profile,
        prices.choices,
        prices.allowed,
        coverage.allowsPublicProfile,
      );
      if (missing.length) return null;
      // Check eligibility against every priced choice before narrowing the card.
      const visibleChoices = matches
        ? prices.choices.filter(({ serviceReference }) =>
            matches.includes(serviceReference),
          )
        : prices.choices;
      const education =
        enrollment.source === 'CATALOG' && enrollment.catalogOfferId
          ? enrollment.title.trim()
          : undefined;
      return {
        userId: studentId,
        cityCenter: cityCenter(city),
        publicIdentity: { firstName, lastNameInitial, city, travelRadiusKm },
        ...(education && { education }),
        services: publicServices(visibleChoices),
      };
    },
  );
  return {
    results,
    hasMore,
    positions: candidates.map(({ firstName, studentId }) => ({
      firstName,
      studentId,
    })),
  };
}

export async function readDirectoryPage(
  tx: Prisma.TransactionClient,
  after: ReturnType<typeof readDirectoryCursor>,
  query: string,
  bounds?: MapBounds,
): Promise<IStudentPageDto> {
  const { results, hasMore, positions } = await readDirectoryBatch(
    tx,
    after,
    new Date(),
    query,
    bounds,
  );
  const items: IStudentResultDto[] = [];
  let examined = 0;
  for (const student of results) {
    examined++;
    if (student) items.push(student);
    if (items.length === 20) break;
  }
  const nextCursor =
    hasMore || examined < results.length
      ? directoryCursor(positions[examined - 1], directoryScope(query, bounds))
      : null;
  return { items, nextCursor };
}
