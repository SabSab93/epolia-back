import { randomUUID } from 'node:crypto';
import { prisma } from '@/prisma/client';
import { readDirectoryServices } from '@/modules/students/directory/directory-services';
import { eligibleCatalogServices } from '@/modules/students/service-choices/student-service-choices';
import { currentCatalogOfferIds } from '@/modules/catalog/education-directory';
import {
  chooseOnboardingService,
  removeOnboardingCatalogs,
} from '@root/tests/integration/publication-requirements';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const database = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

database('Directory services', () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const [first, second, former] = ids;
  let offerId: string;
  const certificates = new Map<string, { educationId: string }>();

  beforeAll(async () => {
    for (const id of ids) {
      await prisma.user.create({
        data: { id, studentProfile: { create: {} } },
      });
    }
    ({ offerId } = await chooseOnboardingService(first));
    await chooseOnboardingService(second, { endDate: null });
    await chooseOnboardingService(former, {
      startDate: new Date('2019-01-01'),
      endDate: new Date('2020-01-01'),
    });
    for (const row of await prisma.studentEducation.findMany({
      where: { studentId: { in: ids } },
    })) {
      certificates.set(row.studentId, { educationId: row.id });
    }
    await prisma.offerServiceCandidate.create({
      data: { offerId, serviceReference: 110 },
    });
    await prisma.studentServiceChoice.createMany({
      data: [
        {
          studentId: first,
          serviceReference: 110,
          pricingType: 'FIXED',
          priceCents: 4000,
        },
        { studentId: second, serviceReference: 110 },
      ],
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await removeOnboardingCatalogs();
    await prisma.$disconnect();
  });

  it('keeps prices and eligibility separate with the same number of reads for three students', async () => {
    const reads = [
      jest.spyOn(prisma.studentServiceChoice, 'findMany'),
      jest.spyOn(prisma.studentEducation, 'findMany'),
      jest.spyOn(prisma.educationDirectoryOffer, 'findMany'),
      jest.spyOn(prisma.offerServiceCandidate, 'findMany'),
    ];
    await readDirectoryServices(prisma, [first], new Date(), certificates);
    for (const read of reads) {
      expect(read).toHaveBeenCalledTimes(1);
      read.mockClear();
    }
    const group = await readDirectoryServices(
      prisma,
      ids,
      new Date(),
      certificates,
    );
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
    expect(group.get(first)?.choices).toMatchObject([
      { serviceReference: 110, pricingType: 'FIXED', priceCents: 4000 },
      { serviceReference: 192, pricingType: 'HOURLY', priceCents: 1800 },
    ]);
    expect(group.get(second)?.choices).toHaveLength(1);
    expect(group.get(second)?.allowed).toEqual(new Set([192]));
    expect(group.get(former)?.choices).toHaveLength(1);
    expect(group.get(former)?.allowed.size).toBe(0);
    for (const id of ids) {
      const services = await eligibleCatalogServices(prisma, id);
      const { choices, allowed } = group.get(id)!;
      for (const { serviceReference } of choices) {
        expect(allowed.has(serviceReference)).toBe(
          services.some((service) => service.reference === serviceReference),
        );
      }
    }
  });

  it('does not silently switch a full-stack enrollment to the general course', async () => {
    const track = 'ENS.23533:AF.133640:full-stack';
    expect(await currentCatalogOfferIds(prisma, [track])).toEqual(
      new Set([track]),
    );
  });

  it('ignores stale links after an offer disappears from the directory', async () => {
    await prisma.educationDirectoryOffer.delete({ where: { id: offerId } });
    const services = await readDirectoryServices(
      prisma,
      [first],
      new Date(),
      certificates,
    );
    expect(services.get(first)?.allowed.size).toBe(0);
    expect(services.get(first)?.choices).toHaveLength(2);
  });
});
