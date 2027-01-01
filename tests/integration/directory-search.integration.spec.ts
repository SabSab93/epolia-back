import request from 'supertest';
import app from '@/app';
import { prisma } from '@/prisma/client';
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
const list = (q: string | string[], cursor?: string) =>
  request(app).get('/api/student-profiles').query({ q, cursor });

async function addService(
  studentId: string,
  offerId: string,
  serviceReference: number,
  priced = true,
) {
  await prisma.offerServiceCandidate.create({
    data: { offerId, serviceReference },
  });
  await prisma.studentServiceChoice.create({
    data: {
      studentId,
      serviceReference,
      ...(priced && { priceCents: 3200, pricingType: 'FIXED' as const }),
    },
  });
}

database('Public directory service search', () => {
  afterEach(removeDirectoryStudents);
  afterAll(() => prisma.$disconnect());

  it('filters before pagination and keeps the full profile available', async () => {
    for (let i = 0; i < 41; i++) await directoryStudent('Amy');
    const { id, offerId } = await directoryStudent('Zoe');
    const education = await prisma.studentEducation.findFirstOrThrow({
      where: { studentId: id },
    });
    await prisma.studentVerification.updateMany({
      where: { studentId: id },
      data: { educationId: education.id, catalogOfferId: offerId },
    });
    await addService(id, offerId, 101);
    await addService(id, offerId, 110);
    const { body } = await list('  DECorAtion   inteRIEURE ').expect(200);
    expect(body).toEqual({
      items: [
        expect.objectContaining({
          userId: id,
          education: education.title,
          services: [
            {
              id: 'hors-cesu-101',
              label: 'Conseil en décoration intérieure',
              priceCents: 3200,
              pricingType: 'FIXED',
            },
          ],
        }),
      ],
      nextCursor: null,
    });
    expect((await list('déc').expect(200)).body).toEqual(body);
    const detail = await request(app)
      .get('/api/users/' + id + '/student-profile')
      .expect(200);
    expect(detail.body.services).toHaveLength(3);
    expect(detail.body).not.toHaveProperty('education');
    await prisma.offerServiceCandidate.deleteMany({
      where: { offerId, serviceReference: 110 },
    });
    await list('décoration').expect(200, { items: [], nextCursor: null });
  }, 30000);

  it('lists each student once and binds the cursor to the normalized label search', async () => {
    const { id, offerId } = await directoryStudent('Alice');
    await addService(id, offerId, 110);
    for (let i = 0; i < 20; i++) await directoryStudent('Bob');
    const { body } = await list('cours').expect(200);
    expect(body.items).toHaveLength(20);
    expect(body.items[0].userId).toBe(id);
    expect(body.items[0].services).toHaveLength(2);
    const last = await list('  COURS ', body.nextCursor).expect(200);
    expect(last.body.items).toHaveLength(1);
    expect(last.body.nextCursor).toBeNull();
    const ids = [...body.items, ...last.body.items].map((row) => row.userId);
    expect(new Set(ids).size).toBe(21);
    await list('photo', body.nextCursor).expect(400);
    await list('', body.nextCursor).expect(400);
  }, 30000);

  it('does not search personal data, unpriced choices, hidden or withdrawn profiles', async () => {
    const { id, offerId } = await directoryStudent('Alice');
    await addService(id, offerId, 101, false);
    await directoryStudent('Ben', false);
    await directoryStudent(null);
    const withdrawn = await directoryStudent('Chloe');
    await prisma.studentProfile.update({
      where: { userId: withdrawn.id },
      data: { status: 'DRAFT' },
    });
    for (const term of [
      'alice',
      'lyon',
      'Profil de test',
      'decoration',
      '%%%',
      'x'.repeat(100),
    ])
      await list(term).expect(200, { items: [], nextCursor: null });
    for (const q of ['', '   ', 'photo']) {
      const result = await list(q).expect(200);
      expect(result.body.items).toEqual([
        expect.objectContaining({ userId: id }),
      ]);
    }
  });

  it.each([
    ['de'],
    [' a '],
    ['x'.repeat(101)],
    ['cou\u0000rs'],
    [['photo', 'cours']],
  ])('rejects invalid q %j', async (q) => {
    const { body } = await list(q).expect(400);
    expect(body.code).toBe('VALIDATION_ERROR');
  });
});
