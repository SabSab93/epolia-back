import { randomUUID } from 'node:crypto';
import { prisma } from '@/prisma/client';
import { certificateRenewalDates } from '@/modules/students/verifications/student-verification-validity';
import {
  meetPublicationRequirements,
  confirmedEducation,
  removeOnboardingCatalogs,
} from '@root/tests/integration/publication-requirements';

const ids: string[] = [];
export async function directoryStudent(
  firstName: string | null,
  verified = true,
) {
  const id = randomUUID();
  ids.push(id);
  await prisma.user.create({
    data: {
      id,
      birthDate: new Date('2000-01-01'),
      emailVerifiedAt: new Date(),
      roles: { create: { role: 'STUDENT' } },
      studentProfile: { create: { status: 'VISIBLE' } },
    },
  });
  const { offerId } = await meetPublicationRequirements(id);
  if (firstName)
    await prisma.studentPublicIdentity.create({
      data: {
        studentId: id,
        firstName,
        lastNameInitial: 'S',
        city: 'Lyon',
        travelRadiusKm: 5,
      },
    });
  const validUntil = new Date(Date.now() + 200 * 86400000);
  if (verified)
    await prisma.studentVerification.create({
      data: {
        studentId: id,
        status: 'APPROVED',
        ...(await confirmedEducation(id)),
        validFrom: new Date(Date.now() - 86400000),
        validUntil,
        ...certificateRenewalDates(validUntil),
      },
    });
  return { id, offerId };
}

export async function removeDirectoryStudents() {
  await prisma.user.deleteMany({ where: { id: { in: ids.splice(0) } } });
  await removeOnboardingCatalogs();
}
