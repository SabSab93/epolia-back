import { randomUUID } from 'node:crypto';
import { UserRole } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { prisma } from '@/prisma/client';
import { createPrismaClient } from '@/prisma/create-client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

const ownPath = '/api/student-availabilities/me';

describeDatabase('Student availabilities with PostgreSQL', () => {
  const accounts: string[] = [];

  async function createAccount(role: UserRole) {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        emailVerifiedAt: new Date(),
        birthDate: new Date('2000-01-01'),
        roles: { create: { role } },
        ...(role === UserRole.STUDENT
          ? { studentProfile: { create: {} } }
          : {}),
      },
    });
    accounts.push(id);
    return {
      id,
      authorization:
        'Bearer ' + jwt.sign({ sub: id, roles: [role] }, config.jwtSecret),
    };
  }

  afterAll(async () => {
    await prisma.mission.deleteMany({
      where: { customerUserId: { in: accounts } },
    });
    await prisma.user.deleteMany({ where: { id: { in: accounts } } });
    await prisma.$disconnect();
  });

  it('round-trips an instant in UTC while preserving other connection options', async () => {
    const url = new URL(process.env.CATALOG_TEST_DATABASE_URL!);
    url.searchParams.set(
      'options',
      '-c TimeZone=Europe/Paris -c application_name=epolia-test-timezone',
    );
    const client = createPrismaClient(url.toString());
    const instant = new Date('2026-10-25T00:30:00.000Z');
    try {
      const session = await client.$queryRaw`
        SELECT current_setting('TimeZone') AS timezone,
               current_setting('application_name') AS application_name,
               ${instant}::timestamptz AS instant
      `;
      expect(session).toEqual([
        { timezone: 'UTC', application_name: 'epolia-test-timezone', instant },
      ]);
    } finally {
      await client.$disconnect();
    }
  });

  it('keeps owned slots across time zones and day bounds without changing a mission', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const otherStudent = await createAccount(UserRole.STUDENT);
    const customer = await createAccount(UserRole.CUSTOMER);
    const mission = await prisma.mission.create({
      data: {
        customerUserId: customer.id,
        studentId: student.id,
        description: 'Scheduled mission',
        startsAt: new Date('2030-03-31T00:00:00Z'),
        endsAt: new Date('2030-03-31T01:00:00Z'),
      },
    });

    // Crosses midnight and the switch to summer time in Paris.
    const created = await request(app)
      .post(ownPath)
      .set('Authorization', student.authorization)
      .send({
        startsAt: '2030-03-30T23:30:00+01:00',
        endsAt: '2030-03-31T03:30:00+02:00',
      });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String),
      startsAt: '2030-03-30T22:30:00.000Z',
      endsAt: '2030-03-31T01:30:00.000Z',
    });

    const list = (from: string, to: string) =>
      request(app)
        .get(ownPath)
        .set('Authorization', student.authorization)
        .query({ from, to });
    // A slot crossing the lower bound is returned; one ending on it is not.
    expect(
      (await list('2030-03-31T00:00:00Z', '2030-04-01T00:00:00Z')).body,
    ).toEqual([created.body]);
    expect(
      (await list('2030-03-31T01:30:00Z', '2030-04-01T00:00:00Z')).body,
    ).toEqual([]);

    const url = `/api/student-availabilities/${created.body.id}`;
    expect(
      (
        await request(app)
          .patch(url)
          .set('Authorization', otherStudent.authorization)
          .send({ endsAt: '2030-03-31T02:00:00Z' })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(url)
          .set('Authorization', otherStudent.authorization)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(ownPath)
          .set('Authorization', customer.authorization)
      ).status,
    ).toBe(403);

    const updated = await request(app)
      .patch(url)
      .set('Authorization', student.authorization)
      .send({ endsAt: '2030-03-31T02:00:00Z' });
    expect(updated.status).toBe(200);
    expect(updated.body.endsAt).toBe('2030-03-31T02:00:00.000Z');
    expect(
      (
        await request(app)
          .delete(url)
          .set('Authorization', student.authorization)
      ).status,
    ).toBe(204);
    expect(
      await prisma.mission.findUnique({ where: { id: mission.id } }),
    ).toEqual(mission);
  });

  it('keeps one slot out of two simultaneous overlapping writes and allows adjacent slots', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const add = (startsAt: string, endsAt: string) =>
      request(app)
        .post(ownPath)
        .set('Authorization', student.authorization)
        .send({ startsAt, endsAt });

    const responses = await Promise.all([
      add('2030-04-01T10:00:00Z', '2030-04-01T12:00:00Z'),
      add('2030-04-01T10:00:00Z', '2030-04-01T12:00:00Z'),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(responses.find(({ status }) => status === 409)?.body.code).toBe(
      'AVAILABILITY_OVERLAP',
    );

    const adjacent = await add('2030-04-01T12:00:00Z', '2030-04-01T13:00:00Z');
    expect(adjacent.status).toBe(201);
    const changed = await request(app)
      .patch(`/api/student-availabilities/${adjacent.body.id}`)
      .set('Authorization', student.authorization)
      .send({ startsAt: '2030-04-01T11:00:00Z' });
    expect(changed.status).toBe(409);
    expect(
      await prisma.studentAvailability.count({
        where: { studentId: student.id },
      }),
    ).toBe(2);
  });
});
