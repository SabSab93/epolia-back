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
const list = () => request(app).get('/api/student-profiles');

database('GET /api/student-profiles', () => {
  afterEach(removeDirectoryStudents);
  afterAll(() => prisma.$disconnect());

  it('can be browsed anonymously, without granting private access', async () => {
    await list().expect(200, { items: [], nextCursor: null });
    await request(app).get('/api/student-profiles/me').expect(401);
    const { id, offerId } = await directoryStudent('Lena');
    await directoryStudent(null);
    await prisma.offerServiceCandidate.create({
      data: { offerId, serviceReference: 110 },
    });
    await prisma.studentServiceChoice.create({
      data: {
        studentId: id,
        serviceReference: 110,
        priceCents: 2700,
        pricingType: 'FIXED',
      },
    });
    const result = await list().expect('Cache-Control', 'no-store').expect(200);
    expect(result.body).toEqual({
      items: [
        {
          userId: id,
          education: 'Formation de test',
          cityCenter: { longitude: 4.8351, latitude: 45.758 },
          publicIdentity: {
            firstName: 'Lena',
            lastNameInitial: 'S',
            city: 'Lyon',
            travelRadiusKm: 5,
          },
          services: [
            {
              id: 'hors-cesu-110',
              label: expect.any(String),
              priceCents: 2700,
              pricingType: 'FIXED',
            },
            {
              id: 'hors-cesu-192',
              label: expect.any(String),
              priceCents: 1800,
              pricingType: 'HOURLY',
            },
          ],
        },
      ],
      nextCursor: null,
    });
    await prisma.offerServiceCandidate.deleteMany({
      where: { offerId, serviceReference: 110 },
    });
    await list().expect(200, { items: [], nextCursor: null });
  });

  it('breaks first name ties and resumes even after the last result is withdrawn', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) ids.push((await directoryStudent('Ben')).id);
    ids.sort();
    const first = await directoryStudent('Amy');
    const page = (await list().expect(200)).body;
    expect(page.items.map(({ userId }: { userId: string }) => userId)).toEqual([
      first.id,
      ...ids.slice(0, 19),
    ]);
    await prisma.studentProfile.update({
      where: { userId: ids[18] },
      data: { status: 'DRAFT' },
    });
    const last = await list().query({ cursor: page.nextCursor }).expect(200);
    expect(
      last.body.items.map(({ userId }: { userId: string }) => userId),
    ).toEqual(ids.slice(19));
    expect(last.body.nextCursor).toBeNull();
    await list()
      .query({ cursor: 'x' + page.nextCursor })
      .expect(400);
  }, 30000);

  it('advances past an entirely hidden group without exposing names or ids', async () => {
    for (let i = 0; i < 40; i++) await directoryStudent('Hidden', false);
    const { id } = await directoryStudent('Visible');
    const { body } = await list().expect(200);
    expect(body).toEqual({ items: [], nextCursor: expect.any(String) });
    expect(Buffer.from(body.nextCursor, 'base64url').toString()).not.toContain(
      'Hidden',
    );
    const last = await list().query({ cursor: body.nextCursor }).expect(200);
    expect(last.body).toEqual({
      items: [expect.objectContaining({ userId: id })],
      nextCursor: null,
    });
  }, 30000);

  it.each(['', 'abc', ['duplicate', 'duplicate']])(
    'rejects invalid continuation %o',
    async (cursor) => {
      await list().query({ cursor }).expect(400);
    },
  );
});
