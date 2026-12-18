import type { Prisma } from '@prisma/client';
import {
  readDirectoryServices,
  publicServices,
} from '@/modules/students/directory/directory-services';
import type { IStudentResultDto } from '@/modules/students/models/dtos/studentDirectory.dto';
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

const batchSize = 40;

async function latestCertificates(
  tx: Prisma.TransactionClient,
  ids: string[],
  filter: Prisma.StudentVerificationWhereInput = {},
) {
  const rows = await tx.studentVerification.findMany({
    where: { ...filter, studentId: { in: ids } },
    orderBy: studentVerificationOrder,
    distinct: ['studentId'],
    select: { studentId: true, ...studentVerificationValiditySelect },
  });
  return new Map(rows.map((row) => [row.studentId, row]));
}

// Keep a slot for each examined identity so even an entirely hidden batch can advance.
export async function readDirectoryBatch(
  tx: Prisma.TransactionClient,
  offset: number,
  now: Date,
) {
  const candidates = await tx.studentPublicIdentity.findMany({
    where: {
      student: {
        status: 'VISIBLE',
        user: { roles: { some: { role: 'STUDENT' } } },
      },
    },
    orderBy: [{ firstName: 'asc' }, { studentId: 'asc' }],
    skip: offset,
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
  if (!candidates.length) return { results: [], hasMore };

  const ids = candidates.map((row) => row.studentId);
  const services = await readDirectoryServices(tx, ids, now);
  const newest = await latestCertificates(tx, ids);
  const approved = await latestCertificates(
    tx,
    ids,
    currentCertificateWhere(parisDate(now)),
  );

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
      const coverage = certificateCoverage(
        approved.get(studentId) ?? null,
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
      return {
        userId: studentId,
        publicIdentity: { firstName, lastNameInitial, city, travelRadiusKm },
        services: publicServices(prices.choices),
      };
    },
  );
  return { results, hasMore };
}
