import {
  AccountStatus,
  Prisma,
  ProfileStatus,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import { eligibleCatalogServices } from '@/modules/students/service-choices/student-service-choices';
import { studentProfilesRouter } from '@/modules/students/student-profiles.routes';

jest.mock('@/modules/students/service-choices/student-service-choices', () => ({
  ...jest.requireActual(
    '@/modules/students/service-choices/student-service-choices',
  ),
  eligibleCatalogServices: jest.fn(),
}));

jest.mock('@/prisma/client', () => {
  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
    },
    userProfile: { findUnique: jest.fn() },
    studentPublicIdentity: { findUnique: jest.fn() },
    studentProfile: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    studentSpecialty: {
      deleteMany: jest.fn(),
    },
    studentServiceChoice: { findMany: jest.fn() },
    studentVerification: { findFirst: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  };

  return {
    prisma: mockPrisma,
  };
});

const userMock = {
  emailVerifiedAt: new Date(),
  birthDate: new Date('2000-01-01T00:00:00Z'),
  id: '0f2f2c96-8f55-4a42-86ad-b9d9981edb34',
  email: 'student@example.com',
  status: AccountStatus.ACTIVE,
  roles: [
    {
      role: UserRole.STUDENT,
    },
  ],
};

const profileMock = {
  userId: userMock.id,
  domainId: '9324c24d-a476-41db-a0e3-12479bd81ed7',
  title: 'Developpeuse web',
  description: 'Creation de sites vitrines.',
  status: ProfileStatus.VISIBLE,
  serviceSelectionRevision: 2,
  travelRadiusKm: 8,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

type SingleArgMock = jest.Mock<Promise<unknown>, [unknown]>;

type PrismaMock = {
  user: {
    findUnique: SingleArgMock;
  };
  userProfile: { findUnique: SingleArgMock };
  studentProfile: {
    findUnique: SingleArgMock;
    create: SingleArgMock;
    update: SingleArgMock;
  };
  studentSpecialty: {
    deleteMany: SingleArgMock;
  };
  studentServiceChoice: { findMany: SingleArgMock };
  studentVerification: { findFirst: SingleArgMock };
  $queryRaw: jest.Mock;
  $transaction: jest.Mock<
    Promise<unknown>,
    [(tx: PrismaMock) => Promise<unknown>]
  >;
};

const prismaMock = prisma as unknown as PrismaMock;
const eligibleServicesMock = jest.mocked(eligibleCatalogServices);
const allowedService = {
  reference: 192,
  label: 'Dépannage informatique',
  family: 'Informatique',
  familyKey: 'informatique',
};

function createAccessToken() {
  return jwt.sign(
    {
      sub: userMock.id,
      email: userMock.email,
      roles: [UserRole.STUDENT],
    },
    config.jwtSecret,
  );
}

function createTestApp() {
  const app = express();

  app.use(express.json());
  app.use('/api', studentProfilesRouter);
  app.use((_request, _response, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Route not found'));
  });
  app.use(errorHandler);

  return app;
}

function firstCallArg<T>(mock: SingleArgMock): T {
  const call = mock.mock.calls[0];

  if (!call) {
    throw new Error('Expected mock to have been called');
  }

  return call[0] as T;
}

function prismaKnownError(code: string) {
  return new Prisma.PrismaClientKnownRequestError('Prisma error', {
    code,
    clientVersion: 'test',
  });
}

describe('Student profile routes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    prismaMock.user.findUnique.mockResolvedValue(userMock);
    prismaMock.studentVerification.findFirst.mockResolvedValue({
      status: VerificationStatus.APPROVED,
      educationId: 'verified-education',
      catalogOfferId: 'verified-offer',
      education: {
        studentId: userMock.id,
        catalogOfferId: 'verified-offer',
        state: 'VERIFIED',
      },
      student: { _count: { educations: 0 } },
      validFrom: new Date('2000-01-01'),
      validUntil: new Date('2099-01-01'),
      reminderOn: new Date('2098-12-01'),
      renewalDeadline: new Date('2099-02-01'),
      replacedOn: null,
    });
    prismaMock.userProfile.findUnique.mockResolvedValue({
      firstName: 'Camille',
      lastName: 'Laurent',
      city: 'Grenoble',
    });
    // One priced service chosen in the onboarding, allowed by a current education.
    prismaMock.studentServiceChoice.findMany.mockResolvedValue([
      { serviceReference: allowedService.reference },
    ]);
    eligibleServicesMock.mockResolvedValue([allowedService]);
    prismaMock.$transaction.mockImplementation(async (callback) =>
      callback(prismaMock),
    );
  });

  it('does not use a profile created after the lock missed its row', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .set('If-Student-Draft', 'true')
      .send({ travelRadiusKm: 5 });
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
    expect(prismaMock.studentProfile.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
  });

  it('creates the authenticated student profile', async () => {
    prismaMock.studentProfile.create.mockResolvedValue({
      ...profileMock,
      status: ProfileStatus.DRAFT,
    });

    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: ' Developpeuse web ',
        description: 'Creation de sites vitrines.',
        domainId: profileMock.domainId,
        status: ProfileStatus.DRAFT,
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      domainId: profileMock.domainId,
      title: 'Developpeuse web',
      status: ProfileStatus.DRAFT,
    });
    expect(firstCallArg(prismaMock.studentProfile.create)).toMatchObject({
      data: {
        userId: userMock.id,
        domainId: profileMock.domainId,
        title: 'Developpeuse web',
        description: 'Creation de sites vitrines.',
        status: ProfileStatus.DRAFT,
      },
    });
  });

  it('creates a draft before a domain is chosen', async () => {
    prismaMock.studentProfile.create.mockResolvedValue({
      ...profileMock,
      domainId: null,
      status: ProfileStatus.DRAFT,
      travelRadiusKm: null,
    });

    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: 'Developpeuse web',
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      domainId: null,
      status: ProfileStatus.DRAFT,
      travelRadiusKm: null,
    });
    expect(firstCallArg(prismaMock.studentProfile.create)).toMatchObject({
      data: { userId: userMock.id, status: ProfileStatus.DRAFT },
    });
  });

  it('rejects an explicit null domain id', async () => {
    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ domainId: null });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'domainId is invalid',
    });
    expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
  });

  it('rejects NUL in a student profile description', async () => {
    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ title: 'Cours de maths', description: 'Soutien\u0000 scolaire' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
  });

  it('rejects a description longer than 2000 characters', async () => {
    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ description: 'a'.repeat(2001) });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'description must be at most 2000 characters',
    );
    expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
  });

  it('rejects profile creation with an invalid domain id', async () => {
    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: 'Developpeuse web',
        domainId: 'not-a-uuid',
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'domainId is invalid',
    });
    expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
  });

  it('returns 404 when profile creation references an unknown domain', async () => {
    prismaMock.studentProfile.create.mockRejectedValue(
      prismaKnownError('P2003'),
    );

    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: 'Developpeuse web',
        domainId: profileMock.domainId,
      });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      status: 404,
      code: 'DOMAIN_NOT_FOUND',
      message: 'Domain not found',
    });
  });

  it('rejects profile creation for a non student user', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      roles: [
        {
          role: UserRole.CUSTOMER,
        },
      ],
    });

    const response = await request(createTestApp())
      .post('/api/student-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: 'Developpeuse web',
        domainId: profileMock.domainId,
      });

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Forbidden',
    });
    expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
  });

  it('returns the authenticated student profile', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      ...profileMock,
      availabilities: [{ id: 'private-slot' }],
    });

    const response = await request(createTestApp())
      .get('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      title: 'Developpeuse web',
      travelRadiusKm: 8,
      hasPastAvailability: true,
      missing: [],
    });
    expect(response.body).not.toHaveProperty('availabilities');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(prismaMock.studentProfile.findUnique).toHaveBeenCalledWith({
      where: {
        userId: userMock.id,
      },
      include: {
        availabilities: {
          where: { endsAt: { lte: expect.any(Date) } },
          select: { id: true },
          take: 1,
        },
      },
    });
  });

  it('returns a student profile by user id', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      title: 'Developpeuse web',
      status: ProfileStatus.VISIBLE,
      serviceSelectionRevision: 2,
    });
    expect(response.body).not.toHaveProperty('travelRadiusKm');
    expect(response.body).not.toHaveProperty('hasPastAvailability');
    // Public read: no SELECT ... FOR UPDATE on the profile, but one
    // consistent snapshot for all its reads.
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  });

  it('returns 404 when a student profile does not exist', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(null);

    const response = await request(createTestApp())
      .get('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      status: 404,
      code: 'STUDENT_PROFILE_NOT_FOUND',
      message: 'Student profile not found',
    });
  });

  it('updates the authenticated student profile', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentProfile.update.mockResolvedValue({
      ...profileMock,
      title: 'Developpeuse mobile',
    });

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        title: 'Developpeuse mobile',
      });

    expect(response.status).toBe(200);
    expect(response.body.title).toBe('Developpeuse mobile');
    expect(firstCallArg(prismaMock.studentProfile.update)).toMatchObject({
      where: {
        userId: userMock.id,
      },
      data: {
        title: 'Developpeuse mobile',
      },
    });
  });

  it('does not fail with a 500 when update has no body', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentProfile.update.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(200);
    expect(prismaMock.studentProfile.update).toHaveBeenCalledWith({
      where: {
        userId: userMock.id,
      },
      data: {
        title: undefined,
        description: undefined,
        domainId: undefined,
        status: undefined,
        travelRadiusKm: undefined,
      },
    });
  });

  it.each([-1, 0, 1.5, '8', true, {}, 2147483648])(
    'rejects an invalid travel radius %p before writing the profile',
    async (travelRadiusKm) => {
      const response = await request(createTestApp())
        .patch('/api/student-profiles/me')
        .set('Authorization', `Bearer ${createAccessToken()}`)
        .send({ travelRadiusKm });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    },
  );

  it('rejects a radius update if the account was deleted after authentication', async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce(userMock)
      .mockResolvedValueOnce({ status: AccountStatus.DELETED });
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ travelRadiusKm: 8 });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('ACCOUNT_NOT_ACTIVE');
    expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
  });

  it('rejects profile update with an invalid domain id', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        domainId: '',
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'domainId is invalid',
    });
    expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
  });

  it('returns 404 when profile update references an unknown domain', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentProfile.update.mockRejectedValue(
      prismaKnownError('P2003'),
    );

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        domainId: '2d7a69bc-bcfe-47bb-b0bf-e23fcb1553e3',
      });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      status: 404,
      code: 'DOMAIN_NOT_FOUND',
      message: 'Domain not found',
    });
  });

  it('removes incompatible specialties when changing domain', async () => {
    const nextDomainId = '2d7a69bc-bcfe-47bb-b0bf-e23fcb1553e3';

    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentProfile.update.mockResolvedValue({
      ...profileMock,
      domainId: nextDomainId,
    });
    prismaMock.studentSpecialty.deleteMany.mockResolvedValue({ count: 2 });

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        domainId: nextDomainId,
      });

    expect(response.status).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(prismaMock.studentSpecialty.deleteMany).toHaveBeenCalledWith({
      where: {
        studentId: userMock.id,
        specialty: {
          NOT: {
            domainId: nextDomainId,
            studyFields: {
              some: {
                studyField: {
                  educations: {
                    some: {
                      studentId: userMock.id,
                      state: { in: ['DECLARED', 'VERIFIED'] },
                      startDate: { lte: expect.any(Date) },
                      endDate: { gte: expect.any(Date) },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(firstCallArg(prismaMock.studentProfile.update)).toMatchObject({
      data: { status: ProfileStatus.DRAFT },
    });
  });

  it.each(['post', 'patch'] as const)(
    'blocks self-service publication through %s',
    async (method) => {
      const path =
        method === 'post'
          ? '/api/student-profiles'
          : '/api/student-profiles/me';
      const response = await request(createTestApp())
        [method](path)
        .set('Authorization', `Bearer ${createAccessToken()}`)
        .send({
          domainId: profileMock.domainId,
          status: ProfileStatus.VISIBLE,
        });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('PROFILE_PUBLICATION_NOT_AVAILABLE');
      expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    },
  );

  it.each(['post', 'patch'] as const)(
    'blocks self-service suspension through %s',
    async (method) => {
      const path =
        method === 'post'
          ? '/api/student-profiles'
          : '/api/student-profiles/me';
      const response = await request(createTestApp())
        [method](path)
        .set('Authorization', `Bearer ${createAccessToken()}`)
        .send({ status: ProfileStatus.SUSPENDED });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('PROFILE_STATUS_NOT_ALLOWED');
      expect(prismaMock.studentProfile.create).not.toHaveBeenCalled();
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    },
  );

  it('does not let a suspended student lift the suspension', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      ...profileMock,
      status: ProfileStatus.SUSPENDED,
    });

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ status: ProfileStatus.DRAFT });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PROFILE_SUSPENDED');
    expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
  });

  it('keeps a suspended profile suspended when its text changes', async () => {
    const suspendedProfile = {
      ...profileMock,
      status: ProfileStatus.SUSPENDED,
    };
    prismaMock.studentProfile.findUnique.mockResolvedValue(suspendedProfile);
    prismaMock.studentProfile.update.mockResolvedValue(suspendedProfile);

    const response = await request(createTestApp())
      .patch('/api/student-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ title: 'Developpeuse mobile' });

    expect(response.status).toBe(200);
    expect(firstCallArg(prismaMock.studentProfile.update)).toMatchObject({
      data: { title: 'Developpeuse mobile', status: undefined },
    });
  });

  it.each([AccountStatus.SUSPENDED, AccountStatus.DELETED, null])(
    'hides public profiles for inactive or missing owners: %s',
    async (status) => {
      prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
      prismaMock.user.findUnique.mockResolvedValue(status ? { status } : null);
      const response = await request(createTestApp()).get(
        `/api/users/${userMock.id}/student-profile`,
      );
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
    },
  );

  it('hides draft profiles from public reads', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      ...profileMock,
      status: ProfileStatus.DRAFT,
    });
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(404);
  });

  it('hides a visible profile whose latest verification is not approved', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentVerification.findFirst.mockResolvedValue({
      status: VerificationStatus.PENDING,
    });
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(404);
  });

  it('keeps an expired certificate covered during a timely pending renewal', async () => {
    const day = 86_400_000;
    const now = Date.now();
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentVerification.findFirst
      .mockResolvedValueOnce({
        status: VerificationStatus.PENDING,
        educationId: 'verified-education',
        createdAt: new Date(now - 5 * day),
      })
      .mockResolvedValueOnce({
        status: VerificationStatus.APPROVED,
        educationId: 'verified-education',
        catalogOfferId: 'verified-offer',
        education: {
          studentId: userMock.id,
          catalogOfferId: 'verified-offer',
          state: 'VERIFIED',
        },
        student: { _count: { educations: 0 } },
        validFrom: new Date(now - 360 * day),
        validUntil: new Date(now - 32 * day),
        reminderOn: new Date(now - 63 * day),
        renewalDeadline: new Date(now - 2 * day),
      });
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(200);
  });

  it('hides the entire profile when just one priced choice loses eligibility', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.studentServiceChoice.findMany.mockResolvedValue([
      { serviceReference: allowedService.reference },
      { serviceReference: 193 },
    ]);
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(404);
  });

  it('hides visible profiles with ineligible specialties', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
    eligibleServicesMock.mockResolvedValue([]);
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(404);
    expect(eligibleServicesMock).toHaveBeenCalled();
  });
  it.each([null, new Date('2020-01-01')])(
    'hides public student profiles without an adult owner: %p',
    async (birthDate) => {
      prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);
      prismaMock.user.findUnique.mockResolvedValue({ ...userMock, birthDate });
      const response = await request(createTestApp()).get(
        `/api/users/${userMock.id}/student-profile`,
      );
      expect(response.status).toBe(404);
      expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
    },
  );

  it('hides a published profile that has become incomplete', async () => {
    prismaMock.studentProfile.findUnique.mockResolvedValue({
      ...profileMock,
      description: null,
    });
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/student-profile`,
    );
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
  });

  describe('publication', () => {
    const publish = () =>
      request(createTestApp())
        .post('/api/student-profiles/me/publish')
        .set('Authorization', `Bearer ${createAccessToken()}`);
    const unpublish = () =>
      request(createTestApp())
        .post('/api/student-profiles/me/unpublish')
        .set('Authorization', `Bearer ${createAccessToken()}`);
    const draft = { ...profileMock, status: ProfileStatus.DRAFT };

    beforeEach(() => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...userMock,
        emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
      });
      prismaMock.studentProfile.findUnique.mockResolvedValue(draft);
      prismaMock.studentProfile.update.mockImplementation(async (args) => ({
        ...draft,
        ...(args as { data: object }).data,
      }));
    });

    it('publishes a complete profile under the profile lock', async () => {
      const response = await publish();

      expect(response.status).toBe(200);
      expect(response.body.status).toBe(ProfileStatus.VISIBLE);
      expect(prismaMock.$queryRaw).toHaveBeenCalled();
      expect(firstCallArg(prismaMock.studentProfile.update)).toEqual({
        where: { userId: userMock.id },
        data: { status: ProfileStatus.VISIBLE },
      });
    });

    it('lists everything missing and keeps the draft', async () => {
      prismaMock.userProfile.findUnique.mockResolvedValue(null);
      prismaMock.studentProfile.findUnique.mockResolvedValue({
        ...draft,
        description: '  ',
        travelRadiusKm: null,
        domainId: null,
      });
      prismaMock.studentServiceChoice.findMany.mockResolvedValue([]);
      prismaMock.studentVerification.findFirst.mockResolvedValue(null);

      const response = await publish();

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        code: 'PROFILE_NOT_PUBLISHABLE',
        missing: [
          'firstName',
          'lastName',
          'city',
          'travelRadiusKm',
          'description',
          'specialty',
          'verification',
        ],
      });
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    });

    it('refuses a profile whose services are no longer allowed', async () => {
      eligibleServicesMock.mockResolvedValue([]);

      const response = await publish();

      expect(response.status).toBe(409);
      expect(response.body.missing).toEqual(['specialtyEligibility']);
    });

    it('only counts services chosen in the onboarding with a price', async () => {
      await publish();

      expect(firstCallArg(prismaMock.studentServiceChoice.findMany)).toEqual({
        where: {
          studentId: userMock.id,
          isPrivate: false,
          priceCents: { not: null },
        },
        select: { serviceReference: true },
      });
    });

    it('refuses a pending school certificate', async () => {
      prismaMock.studentVerification.findFirst.mockResolvedValue({
        status: VerificationStatus.PENDING,
      });

      const response = await publish();

      expect(response.status).toBe(409);
      expect(response.body.missing).toEqual(['verification']);
    });

    it.each([
      ['publish', publish],
      ['unpublish', unpublish],
    ])('does not let a suspended student %s', async (_action, call) => {
      prismaMock.studentProfile.findUnique.mockResolvedValue({
        ...profileMock,
        status: ProfileStatus.SUSPENDED,
      });

      const response = await call();

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('PROFILE_SUSPENDED');
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    });

    it('tells the owner what keeps a published profile hidden', async () => {
      prismaMock.studentProfile.findUnique.mockResolvedValue({
        ...profileMock,
        availabilities: [],
        description: null,
      });

      const response = await request(createTestApp())
        .get('/api/student-profiles/me')
        .set('Authorization', `Bearer ${createAccessToken()}`);

      expect(response.body).toMatchObject({
        status: ProfileStatus.VISIBLE,
        missing: ['description'],
      });
    });

    it.each([
      ['publish', ProfileStatus.VISIBLE, publish],
      ['unpublish', ProfileStatus.DRAFT, unpublish],
    ])(
      'does not write when %s finds the status already set',
      async (_action, status, call) => {
        prismaMock.studentProfile.findUnique.mockResolvedValue({
          ...profileMock,
          status,
        });

        const response = await call();

        expect(response.status).toBe(200);
        expect(response.body.status).toBe(status);
        expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['publish', publish],
      ['unpublish', unpublish],
    ])('answers 404 to %s without a student profile', async (_action, call) => {
      prismaMock.studentProfile.findUnique.mockResolvedValue(null);

      const response = await call();

      expect(response.status).toBe(404);
      expect(response.body.code).toBe('STUDENT_PROFILE_NOT_FOUND');
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    });

    it('takes a published profile back to draft', async () => {
      prismaMock.studentProfile.findUnique.mockResolvedValue(profileMock);

      const response = await unpublish();

      expect(response.status).toBe(200);
      expect(response.body.status).toBe(ProfileStatus.DRAFT);
      expect(firstCallArg(prismaMock.studentProfile.update)).toEqual({
        where: { userId: userMock.id },
        data: { status: ProfileStatus.DRAFT },
      });
    });

    it('still refuses VISIBLE through PATCH', async () => {
      const response = await request(createTestApp())
        .patch('/api/student-profiles/me')
        .set('Authorization', `Bearer ${createAccessToken()}`)
        .send({ status: ProfileStatus.VISIBLE });

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('PROFILE_PUBLICATION_NOT_AVAILABLE');
    });

    it.each([
      ['publish', publish],
      ['unpublish', unpublish],
    ])('requires a confirmed e-mail to %s', async (_action, call) => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...userMock,
        emailVerifiedAt: null,
      });

      const response = await call();

      expect(response.status).toBe(403);
      expect(response.body.code).toBe('EMAIL_NOT_VERIFIED');
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    });

    it('requires authentication', async () => {
      const response = await request(createTestApp()).post(
        '/api/student-profiles/me/publish',
      );

      expect(response.status).toBe(401);
    });

    it('rejects an account without the student role', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...userMock,
        emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
        roles: [{ role: UserRole.CUSTOMER }],
      });

      const response = await publish();

      expect(response.status).toBe(403);
      expect(prismaMock.studentProfile.update).not.toHaveBeenCalled();
    });
  });
});
