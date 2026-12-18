import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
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
const detail = (id: string) =>
  request(app).get('/api/users/' + id + '/student-profile');

database('Public services on a student profile', () => {
  afterEach(removeDirectoryStudents);
  afterAll(() => prisma.$disconnect());

  it('returns the same services directly as on the list, with and without a token', async () => {
    const { id, offerId } = await directoryStudent('Lena');
    const visitor = await directoryStudent(null);
    const token = jwt.sign(
      { sub: visitor.id, roles: ['STUDENT'] },
      config.jwtSecret,
    );
    await prisma.offerServiceCandidate.create({
      data: { offerId, serviceReference: 110 },
    });
    await prisma.studentServiceChoice.create({
      data: {
        studentId: id,
        serviceReference: 110,
        pricingType: 'FIXED',
        priceCents: 4400,
      },
    });
    const guest = await detail(id)
      .expect('Cache-Control', 'no-store')
      .expect(200);
    const member = await detail(id)
      .set('Authorization', 'Bearer ' + token)
      .expect(200);
    expect(guest.body).toEqual(member.body);
    const list = await request(app).get('/api/student-profiles').expect(200);
    expect(guest.body.services).toHaveLength(2);
    expect(guest.body.services).toEqual(list.body.items[0].services);
    expect(guest.body.publicIdentity).toEqual(
      list.body.items[0].publicIdentity,
    );
    expect(guest.body.description).toBe('Profil de test.');
    await prisma.offerServiceCandidate.deleteMany({
      where: { offerId, serviceReference: 110 },
    });
    await detail(id).expect(404);
  });

  it('never enriches a legacy profile or a withdrawn publication', async () => {
    const legacy = await directoryStudent(null);
    const { body } = await detail(legacy.id).expect(200);
    expect(body).not.toHaveProperty('publicIdentity');
    expect(body).not.toHaveProperty('services');
    const { id } = await directoryStudent('Lena');
    await detail(id).expect(200);
    await prisma.studentProfile.update({
      where: { userId: id },
      data: { status: 'DRAFT' },
    });
    await detail(id).expect(404);
  });
});
