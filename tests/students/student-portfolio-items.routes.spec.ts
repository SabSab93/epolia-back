import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import { AppError } from '@/errors/app-error';
import { getPublicStudentProfile } from '@/modules/students/publication';
import { studentPortfolioItemsRouter } from '@/modules/students/portfolio/student-portfolio-items.routes';

// The visibility rule has its own tests (student profile routes).
jest.mock('@/modules/students/publication', () => ({
  getPublicStudentProfile: jest.fn(),
}));
const getPublicStudentProfileMock = getPublicStudentProfile as jest.Mock;

jest.mock('@/prisma/client', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    studentProfile: { findUnique: jest.fn() },
    studentSpecialty: { findUnique: jest.fn() },
    studentPortfolioItem: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    studentPortfolioStep: { deleteMany: jest.fn(), createMany: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  },
}));

type Mock = jest.Mock;
const prismaMock = prisma as unknown as {
  user: { findUnique: Mock };
  studentProfile: { findUnique: Mock };
  studentSpecialty: { findUnique: Mock };
  studentPortfolioItem: {
    findMany: Mock;
    findFirst: Mock;
    count: Mock;
    create: Mock;
    update: Mock;
    deleteMany: Mock;
  };
  studentPortfolioStep: { deleteMany: Mock; createMany: Mock };
  $transaction: Mock;
  $queryRaw: Mock;
};

const studentId = '0f2f2c96-8f55-4a42-86ad-b9d9981edb34';
const itemId = '5b1d4f0e-3c2a-4b7e-9f1d-2a6c8e0b4d7f';
const specialtyId = '7c3e9a1b-2d4f-4a6b-8c0d-1e2f3a4b5c6d';
const select = {
  id: true,
  title: true,
  description: true,
  isVisible: true,
  specialty: { select: { id: true, label: true } },
  steps: {
    select: { position: true, title: true, content: true },
    orderBy: { position: 'asc' },
  },
  createdAt: true,
  updatedAt: true,
};
const item = {
  id: itemId,
  title: 'Réparation d’un iMac',
  description: null,
  isVisible: true,
  specialty: { id: specialtyId, label: 'Diagnostic matériel' },
  steps: [],
  createdAt: new Date('2030-04-01T12:00:00Z'),
  updatedAt: new Date('2030-04-01T12:00:00Z'),
};
const itemJson = {
  ...item,
  createdAt: '2030-04-01T12:00:00.000Z',
  updatedAt: '2030-04-01T12:00:00.000Z',
};

function userWithRoles(roles: UserRole[]) {
  return {
    id: studentId,
    email: 'student@example.com',
    birthDate: new Date('2000-01-01T00:00:00Z'),
    status: AccountStatus.ACTIVE,
    emailVerifiedAt: new Date('2030-01-01T00:00:00Z'),
    roles: roles.map((role) => ({ role })),
  };
}

function token(roles: UserRole[] = [UserRole.STUDENT]) {
  return `Bearer ${jwt.sign({ sub: studentId, roles }, config.jwtSecret)}`;
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', studentPortfolioItemsRouter);
  app.use(errorHandler);
  return app;
}

const app = createTestApp();
const add = (body: Record<string, unknown>) =>
  request(app)
    .post('/api/student-portfolio-items/me')
    .set('Authorization', token())
    .send(body);
const change = (body: Record<string, unknown>, id = itemId) =>
  request(app)
    .patch(`/api/student-portfolio-items/${id}`)
    .set('Authorization', token())
    .send(body);
const replaceSteps = (body: Record<string, unknown>) =>
  request(app)
    .put(`/api/student-portfolio-items/${itemId}/steps`)
    .set('Authorization', token())
    .send(body);

describe('Student portfolio routes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    prismaMock.user.findUnique.mockResolvedValue(
      userWithRoles([UserRole.STUDENT]),
    );
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      userId: studentId,
    });
    prismaMock.studentSpecialty.findUnique.mockResolvedValue({ specialtyId });
    prismaMock.studentPortfolioItem.count.mockResolvedValue(0);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock),
    );
  });

  it('lists the owner items, hidden ones included, newest first', async () => {
    prismaMock.studentPortfolioItem.findMany.mockResolvedValue([
      { ...item, isVisible: false },
    ]);

    const response = await request(app)
      .get('/api/student-portfolio-items/me')
      .set('Authorization', token());

    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ ...itemJson, isVisible: false }]);
    expect(prismaMock.studentPortfolioItem.findMany).toHaveBeenCalledWith({
      where: { studentId },
      select,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
  });

  it('answers 404 when the student profile does not exist yet', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(null);

    const response = await request(app)
      .get('/api/student-portfolio-items/me')
      .set('Authorization', token());

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
  });

  it('creates an item for the session owner, ignoring a studentId in the body', async () => {
    prismaMock.studentPortfolioItem.create.mockResolvedValue(item);

    const response = await add({
      studentId: 'a3c1f6d2-1111-4222-8333-944455556666',
      specialtyId,
      title: ' Réparation d’un iMac ',
      description: '   ',
    });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(itemJson);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.studentSpecialty.findUnique).toHaveBeenCalledWith({
      where: { studentId_specialtyId: { studentId, specialtyId } },
      select: { specialtyId: true },
    });
    expect(prismaMock.studentPortfolioItem.create).toHaveBeenCalledWith({
      data: {
        specialtyId,
        title: 'Réparation d’un iMac',
        description: null,
        isVisible: undefined,
        studentId,
      },
      select,
    });
  });

  it.each([
    ['without a specialty', { title: 'Réparation' }],
    [
      'with a specialty that is not a UUID',
      { specialtyId: 'informatique', title: 'Réparation' },
    ],
    ['without a title', { specialtyId }],
    ['with a blank title', { specialtyId, title: '   ' }],
    ['with a title that is not text', { specialtyId, title: 12 }],
    [
      'with a title longer than 100 characters',
      { specialtyId, title: 'a'.repeat(101) },
    ],
    [
      'with a description longer than 1000 characters',
      { specialtyId, title: 'Réparation', description: 'a'.repeat(1001) },
    ],
    [
      'with a visibility that is not a boolean',
      { specialtyId, title: 'Réparation', isVisible: 'non' },
    ],
  ])('rejects an item %s', async (_case, body) => {
    const response = await add(body);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.studentPortfolioItem.create).not.toHaveBeenCalled();
  });

  it('rejects a specialty the student does not offer', async () => {
    prismaMock.studentSpecialty.findUnique.mockResolvedValue(null);

    const response = await add({ specialtyId, title: 'Réparation' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('SPECIALTY_NOT_OFFERED');
    expect(prismaMock.studentPortfolioItem.create).not.toHaveBeenCalled();
  });

  it('rejects a new item once 20 items exist', async () => {
    prismaMock.studentPortfolioItem.count.mockResolvedValue(20);

    const response = await add({ specialtyId, title: 'Réparation' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PORTFOLIO_LIMIT_REACHED');
    expect(prismaMock.studentPortfolioItem.count).toHaveBeenCalledWith({
      where: { studentId },
    });
    expect(prismaMock.studentPortfolioItem.create).not.toHaveBeenCalled();
  });

  it('hides an owned item without touching its other fields', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentPortfolioItem.update.mockResolvedValue({
      ...item,
      isVisible: false,
    });

    const response = await change({ isVisible: false });

    expect(response.status).toBe(200);
    expect(response.body.isVisible).toBe(false);
    expect(prismaMock.studentSpecialty.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.studentPortfolioItem.findFirst).toHaveBeenCalledWith({
      where: { id: itemId, studentId },
      select: { id: true },
    });
    expect(prismaMock.studentPortfolioItem.update).toHaveBeenCalledWith({
      where: { id: itemId },
      data: {
        specialtyId: undefined,
        title: undefined,
        description: undefined,
        isVisible: false,
      },
      select,
    });
  });

  it('changes the specialty to another one the student offers', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentPortfolioItem.update.mockResolvedValue(item);

    const response = await change({ specialtyId });

    expect(response.status).toBe(200);
    expect(prismaMock.studentSpecialty.findUnique).toHaveBeenCalledWith({
      where: { studentId_specialtyId: { studentId, specialtyId } },
      select: { specialtyId: true },
    });
  });

  it('refuses to change the specialty to one the student does not offer', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentSpecialty.findUnique.mockResolvedValue(null);

    const response = await change({ specialtyId });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('SPECIALTY_NOT_OFFERED');
    expect(prismaMock.studentPortfolioItem.update).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty body', {}],
    ['a null title', { title: null }],
    ['a blank title', { title: '  ' }],
    ['an invalid specialty', { specialtyId: 'informatique' }],
  ])('rejects a change with %s', async (_case, body) => {
    const response = await change(body);

    expect(response.status).toBe(400);
    expect(prismaMock.studentPortfolioItem.update).not.toHaveBeenCalled();
  });

  it('answers 404 for the item of another student', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue(null);
    prismaMock.studentPortfolioItem.deleteMany.mockResolvedValue({ count: 0 });

    const patched = await change({ isVisible: false });
    const deleted = await request(app)
      .delete(`/api/student-portfolio-items/${itemId}`)
      .set('Authorization', token());

    expect(patched.status).toBe(404);
    expect(patched.body.code).toBe('PORTFOLIO_ITEM_NOT_FOUND');
    expect(deleted.status).toBe(404);
    expect(prismaMock.studentPortfolioItem.update).not.toHaveBeenCalled();
    expect(prismaMock.studentPortfolioItem.deleteMany).toHaveBeenCalledWith({
      where: { id: itemId, studentId },
    });
  });

  it('deletes an owned item', async () => {
    prismaMock.studentPortfolioItem.deleteMany.mockResolvedValue({ count: 1 });

    const response = await request(app)
      .delete(`/api/student-portfolio-items/${itemId}`)
      .set('Authorization', token());

    expect(response.status).toBe(204);
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });

  it('replaces the steps, numbered in the order sent', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentPortfolioItem.update.mockResolvedValue(item);

    const response = await replaceSteps({
      steps: [
        { title: ' Trouver la panne ', content: 'Test du disque\nDisque HS' },
        { title: 'Remplacer la pièce', content: 'Pose d’un SSD', position: 9 },
      ],
    });

    expect(response.status).toBe(200);
    expect(prismaMock.studentPortfolioItem.findFirst).toHaveBeenCalledWith({
      where: { id: itemId, studentId },
      select: { id: true },
    });
    expect(prismaMock.studentPortfolioStep.deleteMany).toHaveBeenCalledWith({
      where: { portfolioItemId: itemId },
    });
    expect(prismaMock.studentPortfolioStep.createMany).toHaveBeenCalledWith({
      data: [
        {
          position: 1,
          title: 'Trouver la panne',
          content: 'Test du disque\nDisque HS',
          portfolioItemId: itemId,
        },
        {
          position: 2,
          title: 'Remplacer la pièce',
          content: 'Pose d’un SSD',
          portfolioItemId: itemId,
        },
      ],
    });
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });

  it('drops the blank lines of a step content, so no bullet is empty', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentPortfolioItem.update.mockResolvedValue(item);

    const response = await replaceSteps({
      steps: [
        {
          title: 'Trouver la panne',
          content: 'Test du disque\r\n\n   \n  Disque HS  ',
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(prismaMock.studentPortfolioStep.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ content: 'Test du disque\nDisque HS' })],
    });
  });

  it('rejects a steps identifier that is not a UUID before any query', async () => {
    const response = await request(app)
      .put('/api/student-portfolio-items/not-a-uuid/steps')
      .set('Authorization', token())
      .send({ steps: [] });

    expect(response.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('removes every step with an empty list', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue({ id: itemId });
    prismaMock.studentPortfolioItem.update.mockResolvedValue(item);

    const response = await replaceSteps({ steps: [] });

    expect(response.status).toBe(200);
    expect(prismaMock.studentPortfolioStep.deleteMany).toHaveBeenCalled();
    expect(prismaMock.studentPortfolioStep.createMany).toHaveBeenCalledWith({
      data: [],
    });
  });

  it.each([
    ['no list', {}],
    ['a list that is not an array', { steps: 'Trouver la panne' }],
    [
      'more than 6 steps',
      { steps: Array(7).fill({ title: 'Étape', content: 'Texte' }) },
    ],
    ['a step that is not an object', { steps: ['Trouver la panne'] }],
    ['a step without title', { steps: [{ content: 'Texte' }] }],
    ['a blank content', { steps: [{ title: 'Étape', content: '  ' }] }],
    [
      'NUL in the content',
      { steps: [{ title: 'Étape', content: 'Texte\nAvec\u0000 NUL' }] },
    ],
    [
      'a title over 60 characters',
      { steps: [{ title: 'a'.repeat(61), content: 'Texte' }] },
    ],
    [
      'a content over 500 characters',
      { steps: [{ title: 'Étape', content: 'a'.repeat(501) }] },
    ],
  ])('rejects steps with %s', async (_case, body) => {
    const response = await replaceSteps(body);

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.studentPortfolioStep.deleteMany).not.toHaveBeenCalled();
  });

  it('names the step at fault in the error message', async () => {
    const response = await replaceSteps({
      steps: [
        { title: 'Trouver la panne', content: 'Texte' },
        { title: 'a'.repeat(61), content: 'Texte' },
      ],
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'steps[1].title must be at most 60 characters',
    );
  });

  it('answers 404 when replacing the steps of another student item', async () => {
    prismaMock.studentPortfolioItem.findFirst.mockResolvedValue(null);

    const response = await replaceSteps({ steps: [] });

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PORTFOLIO_ITEM_NOT_FOUND');
    expect(prismaMock.studentPortfolioStep.deleteMany).not.toHaveBeenCalled();
  });

  describe('public read', () => {
    const publicPath = `/api/users/${studentId}/student-portfolio-items`;

    it('lists only the visible items of a public profile, without auth', async () => {
      getPublicStudentProfileMock.mockResolvedValue({ userId: studentId });
      prismaMock.studentPortfolioItem.findMany.mockResolvedValue([
        {
          id: itemId,
          title: item.title,
          description: null,
          specialty: item.specialty,
          steps: [],
          createdAt: item.createdAt,
        },
      ]);

      const response = await request(app).get(publicPath);

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        {
          id: itemId,
          title: item.title,
          description: null,
          specialty: item.specialty,
          steps: [],
          createdAt: '2030-04-01T12:00:00.000Z',
        },
      ]);
      expect(getPublicStudentProfileMock).toHaveBeenCalledWith(
        prismaMock,
        studentId,
      );
      expect(prismaMock.studentPortfolioItem.findMany).toHaveBeenCalledWith({
        where: { studentId, isVisible: true },
        select: {
          id: true,
          title: true,
          description: true,
          specialty: select.specialty,
          steps: select.steps,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      // Public read: one consistent snapshot, no lock.
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
    });

    it('answers 404 when the profile is not public', async () => {
      getPublicStudentProfileMock.mockRejectedValue(
        new AppError(
          404,
          'STUDENT_PROFILE_NOT_FOUND',
          'Student profile not found',
        ),
      );

      const response = await request(app).get(publicPath);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
      expect(prismaMock.studentPortfolioItem.findMany).not.toHaveBeenCalled();
    });

    it('rejects a user identifier that is not a UUID', async () => {
      const response = await request(app).get(
        '/api/users/not-a-uuid/student-portfolio-items',
      );

      expect(response.status).toBe(400);
      expect(getPublicStudentProfileMock).not.toHaveBeenCalled();
    });
  });

  it('rejects an identifier that is not a UUID', async () => {
    const response = await change({ isVisible: false }, 'not-a-uuid');

    expect(response.status).toBe(400);
    expect(prismaMock.studentPortfolioItem.findFirst).not.toHaveBeenCalled();
  });

  describe.each([
    ['get', '/api/student-portfolio-items/me'],
    ['post', '/api/student-portfolio-items/me'],
    ['patch', `/api/student-portfolio-items/${itemId}`],
    ['delete', `/api/student-portfolio-items/${itemId}`],
    ['put', `/api/student-portfolio-items/${itemId}/steps`],
  ] as const)('%s %s', (method, path) => {
    const body = { specialtyId, title: 'Réparation', steps: [] };

    function expectNoPortfolioAccess() {
      for (const query of [
        ...Object.values(prismaMock.studentPortfolioItem),
        ...Object.values(prismaMock.studentPortfolioStep),
      ]) {
        expect(query).not.toHaveBeenCalled();
      }
    }

    it('requires authentication', async () => {
      const response = await request(app)[method](path).send(body);

      expect(response.status).toBe(401);
      expectNoPortfolioAccess();
    });

    it('rejects an account without the student role', async () => {
      prismaMock.user.findUnique.mockResolvedValue(
        userWithRoles([UserRole.CUSTOMER]),
      );

      const response = await request(app)
        [method](path)
        .set('Authorization', token([UserRole.CUSTOMER]))
        .send(body);

      expect(response.status).toBe(403);
      expectNoPortfolioAccess();
    });

    it('rejects a student whose e-mail is not confirmed', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...userWithRoles([UserRole.STUDENT]),
        emailVerifiedAt: null,
      });

      const response = await request(app)
        [method](path)
        .set('Authorization', token())
        .send(body);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('EMAIL_NOT_VERIFIED');
      expectNoPortfolioAccess();
    });
  });
});
