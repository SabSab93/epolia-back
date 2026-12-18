import { AccountStatus, UserRole } from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import { studentAvailabilitiesRouter } from '@/modules/students/availabilities/student-availabilities.routes';

jest.mock('@/prisma/client', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    studentProfile: { findUnique: jest.fn() },
    studentAvailability: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  },
}));

type Mock = jest.Mock;
const prismaMock = prisma as unknown as {
  user: { findUnique: Mock };
  studentProfile: { findUnique: Mock };
  studentAvailability: {
    findMany: Mock;
    findFirst: Mock;
    count: Mock;
    create: Mock;
    update: Mock;
    deleteMany: Mock;
  };
  $transaction: Mock;
  $queryRaw: Mock;
};

const studentId = '0f2f2c96-8f55-4a42-86ad-b9d9981edb34';
const availabilityId = '5b1d4f0e-3c2a-4b7e-9f1d-2a6c8e0b4d7f';
const slot = {
  id: availabilityId,
  startsAt: new Date('2030-04-01T12:00:00Z'),
  endsAt: new Date('2030-04-01T16:00:00Z'),
};
const slotJson = {
  id: availabilityId,
  startsAt: '2030-04-01T12:00:00.000Z',
  endsAt: '2030-04-01T16:00:00.000Z',
};

function userWithRoles(roles: UserRole[]) {
  return {
    id: studentId,
    email: 'student@example.com',
    birthDate: new Date('2000-01-01T00:00:00Z'),
    status: AccountStatus.ACTIVE,
    emailVerifiedAt: new Date(),
    roles: roles.map((role) => ({ role })),
  };
}

function token(roles: UserRole[] = [UserRole.STUDENT]) {
  return `Bearer ${jwt.sign({ sub: studentId, roles }, config.jwtSecret)}`;
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', studentAvailabilitiesRouter);
  app.use(errorHandler);
  return app;
}

const app = createTestApp();
const list = (query: Record<string, string>) =>
  request(app)
    .get('/api/student-availabilities/me')
    .set('Authorization', token())
    .query(query);
const add = (body: Record<string, unknown>) =>
  request(app)
    .post('/api/student-availabilities/me')
    .set('Authorization', token())
    .send(body);

describe('Student availability routes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    prismaMock.user.findUnique.mockResolvedValue(
      userWithRoles([UserRole.STUDENT]),
    );
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      userId: studentId,
    });
    prismaMock.studentAvailability.count.mockResolvedValue(0);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock),
    );
  });

  it('lists the owner slots that intersect the period, in start order', async () => {
    prismaMock.studentAvailability.findMany.mockResolvedValue([slot]);

    const response = await list({
      from: '2030-04-01T00:00:00+02:00',
      to: '2030-04-08T00:00:00+02:00',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual([slotJson]);
    expect(prismaMock.studentAvailability.findMany).toHaveBeenCalledWith({
      where: {
        studentId,
        startsAt: { lt: new Date('2030-04-07T22:00:00Z') },
        endsAt: { gt: new Date('2030-03-31T22:00:00Z') },
      },
      select: { id: true, startsAt: true, endsAt: true },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
  });

  it.each([
    [{ to: '2030-04-08T00:00:00Z' }, 'from'],
    [{ from: '2030-04-01T00:00:00', to: '2030-04-08T00:00:00Z' }, 'from'],
    [{ from: '2030-04-08T00:00:00Z', to: '2030-04-01T00:00:00Z' }, 'order'],
    [{ from: '2030-04-01T00:00:00Z', to: '2030-05-02T00:00:01Z' }, 'length'],
  ])('rejects an invalid period (%j)', async (query, _reason) => {
    const response = await list(query);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.studentAvailability.findMany).not.toHaveBeenCalled();
  });

  it('accepts a period of exactly 31 days', async () => {
    prismaMock.studentAvailability.findMany.mockResolvedValue([]);

    const response = await list({
      from: '2030-04-01T00:00:00Z',
      to: '2030-05-02T00:00:00Z',
    });

    expect(response.status).toBe(200);
  });

  it('creates a slot for the session owner, ignoring a studentId in the body', async () => {
    prismaMock.studentAvailability.findFirst.mockResolvedValue(null);
    prismaMock.studentAvailability.create.mockResolvedValue(slot);

    const response = await add({
      studentId: 'a3c1f6d2-1111-4222-8333-944455556666',
      startsAt: '2030-04-01T14:00:00+02:00',
      endsAt: '2030-04-01T18:00:00+02:00',
    });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(slotJson);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.studentAvailability.create).toHaveBeenCalledWith({
      data: {
        studentId,
        startsAt: new Date('2030-04-01T12:00:00Z'),
        endsAt: new Date('2030-04-01T16:00:00Z'),
      },
      select: { id: true, startsAt: true, endsAt: true },
    });
  });

  it.each([
    ['without a time zone', '2030-04-01T10:00:00', '2030-04-01T12:00:00Z'],
    [
      'on a date that does not exist',
      '2030-02-30T10:00:00Z',
      '2030-03-01T12:00:00Z',
    ],
    ['ending when it starts', '2030-04-01T12:00:00Z', '2030-04-01T12:00:00Z'],
    ['ending before it starts', '2030-04-01T12:00:00Z', '2030-04-01T10:00:00Z'],
    ['with a number instead of a date', 1, '2030-04-01T12:00:00Z'],
    ['longer than 24 hours', '2030-04-01T10:00:00Z', '2030-04-02T10:00:01Z'],
    ['spanning centuries', '0001-01-01T00:00:00Z', '9999-12-31T00:00:00Z'],
    ['that is already over', '2020-04-01T10:00:00Z', '2020-04-01T12:00:00Z'],
  ])('rejects a slot %s', async (_case, startsAt, endsAt) => {
    const response = await add({ startsAt, endsAt });

    expect(response.status).toBe(400);
    expect(prismaMock.studentAvailability.create).not.toHaveBeenCalled();
  });

  it('accepts a slot of exactly 24 hours, with microseconds', async () => {
    prismaMock.studentAvailability.findFirst.mockResolvedValue(null);
    prismaMock.studentAvailability.create.mockResolvedValue(slot);

    const response = await add({
      startsAt: '2030-04-01T10:00:00.000000Z',
      endsAt: '2030-04-02T10:00:00.000000Z',
    });

    expect(response.status).toBe(201);
  });

  it('rejects a new slot once 200 upcoming slots exist', async () => {
    prismaMock.studentAvailability.count.mockResolvedValue(200);

    const response = await add({
      startsAt: '2030-04-01T10:00:00Z',
      endsAt: '2030-04-01T12:00:00Z',
    });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('AVAILABILITY_LIMIT_REACHED');
    expect(prismaMock.studentAvailability.count).toHaveBeenCalledWith({
      where: { studentId, endsAt: { gt: expect.any(Date) } },
    });
    expect(prismaMock.studentAvailability.create).not.toHaveBeenCalled();
  });

  it('rejects a slot that overlaps an existing one', async () => {
    prismaMock.studentAvailability.findFirst.mockResolvedValue({ id: 'other' });

    const response = await add({
      startsAt: '2030-04-01T15:00:00Z',
      endsAt: '2030-04-01T17:00:00Z',
    });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('AVAILABILITY_OVERLAP');
    expect(prismaMock.studentAvailability.create).not.toHaveBeenCalled();
  });

  it('changes only the end of an owned slot', async () => {
    prismaMock.studentAvailability.findFirst
      .mockResolvedValueOnce(slot)
      .mockResolvedValueOnce(null);
    prismaMock.studentAvailability.update.mockResolvedValue({
      ...slot,
      endsAt: new Date('2030-04-01T18:00:00Z'),
    });

    const response = await request(app)
      .patch(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token())
      .send({ endsAt: '2030-04-01T18:00:00Z' });

    expect(response.status).toBe(200);
    expect(prismaMock.studentAvailability.findFirst).toHaveBeenNthCalledWith(
      1,
      {
        where: { id: availabilityId, studentId },
        select: { id: true, startsAt: true, endsAt: true },
      },
    );
    expect(prismaMock.studentAvailability.update).toHaveBeenCalledWith({
      where: { id: availabilityId },
      data: {
        startsAt: slot.startsAt,
        endsAt: new Date('2030-04-01T18:00:00Z'),
      },
      select: { id: true, startsAt: true, endsAt: true },
    });
  });

  it('rejects a change that would put the end before the start', async () => {
    prismaMock.studentAvailability.findFirst.mockResolvedValueOnce(slot);

    const response = await request(app)
      .patch(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token())
      .send({ endsAt: '2030-04-01T11:00:00Z' });

    expect(response.status).toBe(400);
    expect(prismaMock.studentAvailability.update).not.toHaveBeenCalled();
  });

  it('rejects a change without startsAt or endsAt', async () => {
    const response = await request(app)
      .patch(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token())
      .send({});

    expect(response.status).toBe(400);
  });

  it('answers 404 for the slot of another student', async () => {
    prismaMock.studentAvailability.findFirst.mockResolvedValue(null);
    prismaMock.studentAvailability.deleteMany.mockResolvedValue({ count: 0 });

    const patched = await request(app)
      .patch(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token())
      .send({ endsAt: '2030-04-01T18:00:00Z' });
    const deleted = await request(app)
      .delete(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token());

    expect(patched.status).toBe(404);
    expect(deleted.status).toBe(404);
    expect(deleted.body.code).toBe('AVAILABILITY_NOT_FOUND');
    expect(prismaMock.studentAvailability.deleteMany).toHaveBeenCalledWith({
      where: { id: availabilityId, studentId },
    });
  });

  it('deletes an owned slot', async () => {
    prismaMock.studentAvailability.deleteMany.mockResolvedValue({ count: 1 });

    const response = await request(app)
      .delete(`/api/student-availabilities/${availabilityId}`)
      .set('Authorization', token());

    expect(response.status).toBe(204);
    // Locked like PATCH, so a simultaneous change answers 404, not 500.
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });

  it('rejects an identifier that is not a UUID', async () => {
    const response = await request(app)
      .delete('/api/student-availabilities/not-a-uuid')
      .set('Authorization', token());

    expect(response.status).toBe(400);
    expect(prismaMock.studentAvailability.deleteMany).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    const response = await request(app).get('/api/student-availabilities/me');

    expect(response.status).toBe(401);
  });

  it('rejects an account without the student role', async () => {
    prismaMock.user.findUnique.mockResolvedValue(
      userWithRoles([UserRole.CUSTOMER]),
    );

    const response = await request(app)
      .post('/api/student-availabilities/me')
      .set('Authorization', token([UserRole.CUSTOMER]))
      .send({
        startsAt: '2030-04-01T12:00:00Z',
        endsAt: '2030-04-01T16:00:00Z',
      });

    expect(response.status).toBe(403);
    expect(prismaMock.studentAvailability.create).not.toHaveBeenCalled();
  });
});
