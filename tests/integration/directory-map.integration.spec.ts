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
const box = '5.69,45.16,5.74,45.21';
async function publishIn(name: string, city: string, verified = true) {
  const { id } = await directoryStudent(name, verified);
  await prisma.studentPublicIdentity.update({
    where: { studentId: id },
    data: { city },
  });
  return id;
}

database('Public directory map', () => {
  afterEach(removeDirectoryStudents);
  afterAll(() => prisma.$disconnect());

  it('uses the confirmed city only and retains ambiguous names in the general list', async () => {
    const owner = await publishIn('Alice', 'Grenoble');
    await publishIn('Bob', 'Grenoble');
    await publishIn('Chris', 'Fontaine');
    await publishIn('Deb', 'Grenoble', false);
    await prisma.userProfile.update({
      where: { userId: owner },
      data: { city: 'Paris' },
    });
    const { body } = await list().expect(200);
    const center = { longitude: 5.7155, latitude: 45.1842 };
    expect(body.items.map((row) => row.cityCenter)).toEqual([
      center,
      center,
      null,
    ]);
    const region = await list().query({ bbox: box, q: 'photo' }).expect(200);
    expect(region.body.items).toEqual(body.items.slice(0, 2));
    await list()
      .query({ bbox: box, q: 'pizza' })
      .expect(200, { items: [], nextCursor: null });
    await list()
      .query({ bbox: '2,48,3,49' })
      .expect(200, { items: [], nextCursor: null });
  });
  it('finds students beyond the general first page and binds pagination to the area', async () => {
    for (let i = 0; i < 20; i++) await directoryStudent('Arthur');
    const last = await publishIn('Zoe', 'Grenoble');
    const result = await list().query({ bbox: box }).expect(200);
    expect(result.body.items.map((row) => row.userId)).toEqual([last]);
    const bbox = '4,44,6,47';
    const { body } = await list().query({ bbox }).expect(200);
    expect(body.items).toHaveLength(20);
    const cursor = body.nextCursor;
    await list().query({ cursor }).expect(400);
    await list().query({ bbox: box, cursor }).expect(400);
    const end = await list().query({ bbox: '4.0,44,6,47', cursor }).expect(200);
    expect(end.body.items).toEqual(result.body.items);
    expect(end.body.nextCursor).toBeNull();
  }, 30000);
});
it.each([
  '',
  '-181,-20,3,10',
  '1,2,3,91',
  '3,1,1,4',
  '1,1,4,1',
  'a,3,1,7',
  '0,,1,2',
  '1,2,3',
  '0,0,1,1,2',
  '0,0,1,Infinity',
])('rejects invalid bounds %s', async (bbox) => {
  await list().query({ bbox }).expect(400);
});
