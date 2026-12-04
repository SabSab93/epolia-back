import { randomUUID } from 'node:crypto';
import { PricingType } from '@prisma/client';
import { prisma } from '@/prisma/client';

const dayMs = 24 * 60 * 60 * 1000;

// The texts a profile needs to be public: name, city, radius, "about me".
export async function fillPublicationTexts(studentId: string) {
  await prisma.userProfile.upsert({
    where: { userId: studentId },
    create: {
      userId: studentId,
      firstName: 'Camille',
      lastName: 'Laurent',
      city: 'Grenoble',
    },
    update: { firstName: 'Camille', lastName: 'Laurent', city: 'Grenoble' },
  });
  await prisma.studentProfile.update({
    where: { userId: studentId },
    data: { description: 'Profil de test.', travelRadiusKm: 10 },
  });
}

// Everything a profile needs to be public except its status and its school
// certificate: the texts, plus one priced service allowed by a current
// education. Uses the profile's domain. Returns the catalog rows it created,
// for removePublicationCatalog.
export async function meetPublicationRequirements(studentId: string) {
  await fillPublicationTexts(studentId);
  const { domainId } = await prisma.studentProfile.findUniqueOrThrow({
    where: { userId: studentId },
    select: { domainId: true },
  });
  if (!domainId) throw new Error('Choose the profile domain first');

  const specialty = await prisma.specialty.create({
    data: { domainId, label: `Test publication ${randomUUID()}` },
  });
  const studyField = await prisma.studyField.create({
    data: {
      label: `Test publication ${randomUUID()}`,
      specialties: { create: { specialtyId: specialty.id } },
    },
  });
  await prisma.studentEducation.create({
    data: {
      studentId,
      studyFieldId: studyField.id,
      title: 'Formation de test',
      startDate: new Date(Date.now() - 100 * dayMs),
      endDate: new Date(Date.now() + 300 * dayMs),
    },
  });
  await prisma.studentSpecialty.create({
    data: {
      studentId,
      specialtyId: specialty.id,
      pricingType: PricingType.HOURLY,
      priceCents: 1800,
    },
  });
  return { specialtyId: specialty.id, studyFieldId: studyField.id };
}

// Lets a test delete its domain afterwards (specialties restrict it).
export async function removePublicationCatalog(
  studentId: string,
  created: { specialtyId: string; studyFieldId: string },
) {
  await prisma.studentSpecialty.deleteMany({ where: { studentId } });
  await prisma.studentEducation.deleteMany({
    where: { studentId, studyFieldId: created.studyFieldId },
  });
  await prisma.studyFieldSpecialty.deleteMany({
    where: { studyFieldId: created.studyFieldId },
  });
  await prisma.studyField.delete({ where: { id: created.studyFieldId } });
  await prisma.specialty.delete({ where: { id: created.specialtyId } });
}
