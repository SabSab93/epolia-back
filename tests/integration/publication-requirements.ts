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

export async function confirmedEducation(studentId: string) {
  const education = await prisma.studentEducation.findFirstOrThrow({
    where: { studentId, source: 'CATALOG' },
  });
  await prisma.studentEducation.update({
    where: { id: education.id },
    data: { state: 'VERIFIED' },
  });
  return {
    educationId: education.id,
    catalogOfferId: education.catalogOfferId,
  };
}

// One "hors Cesu" service seeded by the migrations.
const serviceReference = 192;
// Programs created here, removed by removeOnboardingCatalogs.
const createdOffers: string[] = [];

// The onboarding's service step: a current catalog education whose program
// allows one service, and that service chosen with a price. Returns the
// campus/program it created, for removePublicationCatalog.
export async function chooseOnboardingService(
  studentId: string,
  dates: { startDate?: Date; endDate?: Date | null } = {},
) {
  const offerId = randomUUID();
  await prisma.educationDirectoryCampus.create({
    data: {
      id: offerId,
      label: 'Test publication campus',
      city: 'Grenoble',
      searchKey: `test publication ${offerId}`,
      inGrenobleArea: true,
      offers: { create: { id: offerId, label: 'Formation de test' } },
    },
  });
  await prisma.offerServiceCandidate.create({
    data: { offerId, serviceReference },
  });
  createdOffers.push(offerId);
  await prisma.studentEducation.create({
    data: {
      studentId,
      source: 'CATALOG',
      catalogOfferId: offerId,
      catalogCampusId: offerId,
      title: 'Formation de test',
      school: 'Test School',
      startDate: dates.startDate ?? new Date(Date.now() - 100 * dayMs),
      endDate:
        dates.endDate === undefined
          ? new Date(Date.now() + 300 * dayMs)
          : dates.endDate,
    },
  });
  await prisma.studentServiceChoice.create({
    data: {
      studentId,
      serviceReference,
      pricingType: PricingType.HOURLY,
      priceCents: 1800,
    },
  });
  return { offerId };
}

// Everything a profile needs to be public except its status and its school
// certificate: the texts and one priced service chosen in the onboarding and
// allowed by a current education.
export async function meetPublicationRequirements(studentId: string) {
  await fillPublicationTexts(studentId);
  return chooseOnboardingService(studentId);
}

// Removes every program chooseOnboardingService created in this test file,
// with the educations that point to it. Call it in afterAll.
export async function removeOnboardingCatalogs() {
  const offerIds = createdOffers.splice(0);
  await prisma.studentEducation.deleteMany({
    where: { catalogOfferId: { in: offerIds } },
  });
  await prisma.offerServiceCandidate.deleteMany({
    where: { offerId: { in: offerIds } },
  });
  await prisma.educationDirectoryCampus.deleteMany({
    where: { id: { in: offerIds } },
  });
}

// Removes what chooseOnboardingService created.
export async function removePublicationCatalog(
  studentId: string,
  created: { offerId: string },
) {
  await prisma.studentServiceChoice.deleteMany({ where: { studentId } });
  await prisma.studentEducation.deleteMany({
    where: { studentId, catalogOfferId: created.offerId },
  });
  await prisma.offerServiceCandidate.deleteMany({
    where: { offerId: created.offerId },
  });
  await prisma.educationDirectoryCampus.delete({
    where: { id: created.offerId },
  });
}
