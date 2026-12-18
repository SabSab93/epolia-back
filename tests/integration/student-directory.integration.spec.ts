import { prisma } from '@/prisma/client';
import { readDirectoryBatch } from '@/modules/students/directory/student-directory';
import { getPublicStudentProfile } from '@/modules/students/publication';
import {
  directoryStudent,
  removeDirectoryStudents,
} from '@root/tests/integration/directory-fixtures';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);
const database = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
const batch = () => readDirectoryBatch(prisma, 0, new Date());

database('Public directory projection', () => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await removeDirectoryStudents();
  });
  afterAll(() => prisma.$disconnect());

  it('keeps the confirmed identity and excludes legacy and unverified profiles', async () => {
    const { id } = await directoryStudent('Alice');
    const { id: legacy } = await directoryStudent(null);
    const { id: missing } = await directoryStudent('Bob', false);
    await prisma.studentVerification.create({
      data: { studentId: id, status: 'PENDING' },
    });
    await prisma.userProfile.update({
      where: { userId: id },
      data: { firstName: 'Private', city: 'Paris' },
    });
    const { label } = await prisma.nonCesuServiceCandidate.findUniqueOrThrow({
      where: { reference: 192 },
    });
    expect(await batch()).toEqual({
      hasMore: false,
      results: [
        {
          userId: id,
          publicIdentity: {
            firstName: 'Alice',
            lastNameInitial: 'S',
            city: 'Lyon',
            travelRadiusKm: 5,
          },
          services: [
            {
              id: 'hors-cesu-192',
              label,
              priceCents: 1800,
              pricingType: 'HOURLY',
            },
          ],
        },
        null,
      ],
    });
    await expect(
      getPublicStudentProfile(prisma, legacy),
    ).resolves.toMatchObject({ userId: legacy });
    await expect(
      getPublicStudentProfile(prisma, missing),
    ).rejects.toMatchObject({ code: 'STUDENT_PROFILE_NOT_FOUND' });
  });

  it('hides withdrawn results and services that lost eligibility, like the individual read', async () => {
    const a = await directoryStudent('Alice');
    const b = await directoryStudent('Bob');
    expect((await batch()).results.filter(Boolean)).toHaveLength(2);
    await prisma.studentProfile.update({
      where: { userId: a.id },
      data: { status: 'DRAFT' },
    });
    await prisma.offerServiceCandidate.deleteMany({
      where: { offerId: b.offerId },
    });
    expect((await batch()).results.filter(Boolean)).toHaveLength(0);
    for (const { id } of [a, b])
      await expect(getPublicStudentProfile(prisma, id)).rejects.toMatchObject({
        code: 'STUDENT_PROFILE_NOT_FOUND',
      });
  });

  it('reads one bounded batch without a per-student certificate or pricing query', async () => {
    for (let i = 0; i < 41; i++) await directoryStudent('Alex');
    const checks = jest.spyOn(prisma.studentVerification, 'findMany');
    const prices = jest.spyOn(prisma.studentServiceChoice, 'findMany');
    const page = await batch();
    expect(page.results.filter(Boolean)).toHaveLength(40);
    expect(page.hasMore).toBe(true);
    expect(checks).toHaveBeenCalledTimes(2);
    expect(prices).toHaveBeenCalledTimes(1);
  }, 30000);
});
