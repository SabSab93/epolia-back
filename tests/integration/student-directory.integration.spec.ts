import { prisma } from '@/prisma/client';
import { readDirectoryBatch } from '@/modules/students/directory/student-directory';
import { certificateRenewalDates } from '@/modules/students/verifications/student-verification-validity';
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
const batch = () => readDirectoryBatch(prisma, undefined, new Date());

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
    expect((await batch()).results).toEqual([
      {
        userId: id,
        cityCenter: { longitude: 4.8351, latitude: 45.758 },
        education: 'Formation de test',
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
    ]);
    await expect(
      getPublicStudentProfile(prisma, legacy),
    ).resolves.toMatchObject({ userId: legacy });
    await expect(
      getPublicStudentProfile(prisma, missing),
    ).rejects.toMatchObject({ code: 'STUDENT_PROFILE_NOT_FOUND' });
  });

  it('hides the card after the renewal month unless a timely renewal is still under review', async () => {
    const { id, offerId } = await directoryStudent('Alice');
    const enrollment = await prisma.studentEducation.findFirstOrThrow({
      where: { studentId: id },
    });
    const day = 86_400_000;
    const validUntil = new Date(Date.now() - 35 * day);
    const dates = certificateRenewalDates(validUntil);
    await prisma.studentVerification.updateMany({
      where: { studentId: id },
      data: {
        educationId: enrollment.id,
        catalogOfferId: offerId,
        validFrom: new Date(Date.now() - 100 * day),
        validUntil,
        ...dates,
        createdAt: new Date(Date.now() - 90 * day),
      },
    });
    const cardAfterDeadline = async (days: number) => {
      const now = new Date(dates.renewalDeadline.getTime() + days * day);
      return (await readDirectoryBatch(prisma, undefined, now)).results[0];
    };
    const student = await cardAfterDeadline(0);
    expect(student?.education).toBe(enrollment.title);
    expect(Object.keys(student!).sort()).toEqual([
      'cityCenter',
      'education',
      'publicIdentity',
      'services',
      'userId',
    ]);
    expect(await cardAfterDeadline(1)).toBeNull();

    await prisma.studentVerification.create({
      data: {
        studentId: id,
        status: 'PENDING',
        educationId: enrollment.id,
        createdAt: dates.renewalDeadline,
      },
    });
    expect(await cardAfterDeadline(1)).toEqual(student);
    expect(await cardAfterDeadline(31)).toBeNull();
  });

  it('hides profiles when the approved course is unrelated, changed or no longer authorizes prices', async () => {
    const alice = await directoryStudent('Alice');
    const bob = await directoryStudent('Bob');
    const other = await prisma.studentEducation.findFirstOrThrow({
      where: { studentId: bob.id },
    });
    const manual = await prisma.studentEducation.create({
      data: { studentId: alice.id, source: 'MANUAL', title: 'Private text' },
    });
    const link = (
      studentId: string,
      educationId: string,
      catalogOfferId: string | null,
    ) =>
      prisma.studentVerification.updateMany({
        where: { studentId },
        data: { educationId, catalogOfferId },
      });
    await link(alice.id, other.id, bob.offerId);
    await link(bob.id, other.id, alice.offerId);
    const before = (await batch()).results;
    expect(before).toEqual([null, null]);
    await expect(
      getPublicStudentProfile(prisma, alice.id),
    ).rejects.toMatchObject({ code: 'STUDENT_PROFILE_NOT_FOUND' });
    await link(alice.id, manual.id, null);
    expect((await batch()).results).toEqual(before);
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
