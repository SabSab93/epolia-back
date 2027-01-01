import { AccountStatus, UserRole } from '@prisma/client';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import { userProfilesRouter } from '@/modules/profiles/user-profiles.routes';

jest.mock('@/prisma/client', () => {
  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
    },
    userProfile: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };

  return {
    prisma: mockPrisma,
  };
});

const userMock = {
  emailVerifiedAt: new Date(),
  birthDate: new Date('2000-01-01T00:00:00Z'),
  id: '0f2f2c96-8f55-4a42-86ad-b9d9981edb34',
  email: 'user@example.com',
  status: AccountStatus.ACTIVE,
  roles: [
    {
      role: UserRole.CUSTOMER,
    },
  ],
};

const profileMock = {
  userId: userMock.id,
  firstName: 'Sabrina',
  lastName: 'Hammadi',
  photoUrl: null,
  city: 'Paris',
  latitude: 48.8566,
  longitude: 2.3522,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

type SingleArgMock = jest.Mock<Promise<unknown>, [unknown]>;

type PrismaMock = {
  user: {
    findUnique: SingleArgMock;
  };
  userProfile: {
    findUnique: SingleArgMock;
    create: SingleArgMock;
    update: SingleArgMock;
    delete: SingleArgMock;
  };
};

const prismaMock = prisma as unknown as PrismaMock;

function createAccessToken() {
  return jwt.sign(
    {
      sub: userMock.id,
      email: userMock.email,
      roles: [UserRole.CUSTOMER],
    },
    config.jwtSecret,
  );
}

function createTestApp() {
  const app = express();

  app.use(express.json());
  app.use('/api', userProfilesRouter);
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

describe('User profile routes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    prismaMock.user.findUnique.mockResolvedValue(userMock);
  });

  it('creates the authenticated user profile', async () => {
    prismaMock.userProfile.create.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .post('/api/user-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        firstName: ' Sabrina ',
        lastName: 'Hammadi',
        city: 'Paris',
        latitude: 48.8566,
        longitude: 2.3522,
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      firstName: 'Sabrina',
      lastName: 'Hammadi',
      city: 'Paris',
      latitude: 48.8566,
      longitude: 2.3522,
    });
    expect(firstCallArg(prismaMock.userProfile.create)).toMatchObject({
      data: {
        userId: userMock.id,
        firstName: 'Sabrina',
        lastName: 'Hammadi',
        city: 'Paris',
        latitude: 48.8566,
        longitude: 2.3522,
      },
    });
  });

  it('rejects profile creation without firstName', async () => {
    const response = await request(createTestApp())
      .post('/api/user-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        city: 'Paris',
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'firstName is required',
    });
    expect(prismaMock.userProfile.create).not.toHaveBeenCalled();
  });

  it('rejects a city longer than 100 characters', async () => {
    const response = await request(createTestApp())
      .post('/api/user-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ firstName: 'Camille', city: 'a'.repeat(101) });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('city must be at most 100 characters');
    expect(prismaMock.userProfile.create).not.toHaveBeenCalled();
  });

  it('rejects profile creation with an invalid latitude', async () => {
    const response = await request(createTestApp())
      .post('/api/user-profiles')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        firstName: 'Sabrina',
        latitude: 200,
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'latitude is invalid',
    });
    expect(prismaMock.userProfile.create).not.toHaveBeenCalled();
  });

  it('returns the authenticated user full profile', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .get('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      firstName: 'Sabrina',
      city: 'Paris',
      latitude: 48.8566,
      longitude: 2.3522,
    });
    expect(prismaMock.userProfile.findUnique).toHaveBeenCalledWith({
      where: {
        userId: userMock.id,
      },
    });
  });

  it('returns a profile by user id to its owner', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue({
      userId: userMock.id,
      firstName: 'Sabrina',
      lastName: 'Hammadi',
      photoUrl: null,
      city: 'Paris',
    });

    const response = await request(createTestApp())
      .get(`/api/users/${userMock.id}/profile`)
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      userId: userMock.id,
      firstName: 'Sabrina',
      city: 'Paris',
    });
    expect(response.body).not.toHaveProperty('latitude');
    expect(response.body).not.toHaveProperty('longitude');
    const prismaCall = firstCallArg<{
      where: { userId: string };
      select: Record<string, boolean>;
    }>(prismaMock.userProfile.findUnique);

    expect(prismaCall.where.userId).toBe(userMock.id);
    expect(prismaCall.select).not.toHaveProperty('latitude');
    expect(prismaCall.select).not.toHaveProperty('longitude');
  });

  it('requires authentication to read a profile by user id', async () => {
    const response = await request(createTestApp()).get(
      `/api/users/${userMock.id}/profile`,
    );
    expect(response.status).toBe(401);
    expect(prismaMock.userProfile.findUnique).not.toHaveBeenCalled();
  });

  it('does not disclose another user’s profile', async () => {
    const response = await request(createTestApp())
      .get('/api/users/b3bb8efe-0a97-4f88-8857-6b15b7e2fc2a/profile')
      .set('Authorization', `Bearer ${createAccessToken()}`);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PROFILE_NOT_FOUND');
    expect(prismaMock.userProfile.findUnique).not.toHaveBeenCalled();
  });

  it('returns 404 when a profile does not exist', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(null);

    const response = await request(createTestApp())
      .get(`/api/users/${userMock.id}/profile`)
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      status: 404,
      code: 'PROFILE_NOT_FOUND',
      message: 'Profile not found',
    });
  });

  it('updates the authenticated user profile', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.userProfile.update.mockResolvedValue({
      ...profileMock,
      city: 'Lyon',
    });

    const response = await request(createTestApp())
      .patch('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        city: 'Lyon',
      });

    expect(response.status).toBe(200);
    expect(response.body.city).toBe('Lyon');
    expect(firstCallArg(prismaMock.userProfile.update)).toMatchObject({
      where: {
        userId: userMock.id,
      },
      data: {
        city: 'Lyon',
      },
    });
  });

  it('rejects NUL in a city before updating the profile', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .patch('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({ city: 'Ly\u0000on' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.userProfile.update).not.toHaveBeenCalled();
  });

  it('clears nullable profile fields', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.userProfile.update.mockResolvedValue({
      ...profileMock,
      latitude: null,
    });

    const response = await request(createTestApp())
      .patch('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        latitude: null,
      });

    expect(response.status).toBe(200);
    expect(response.body.latitude).toBeNull();
    expect(firstCallArg(prismaMock.userProfile.update)).toMatchObject({
      where: {
        userId: userMock.id,
      },
      data: {
        latitude: null,
      },
    });
  });

  it('rejects profile update with an invalid longitude', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .patch('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`)
      .send({
        longitude: '2.3522',
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'longitude is invalid',
    });
    expect(prismaMock.userProfile.update).not.toHaveBeenCalled();
  });

  it('deletes the authenticated user profile', async () => {
    prismaMock.userProfile.findUnique.mockResolvedValue(profileMock);
    prismaMock.userProfile.delete.mockResolvedValue(profileMock);

    const response = await request(createTestApp())
      .delete('/api/user-profiles/me')
      .set('Authorization', `Bearer ${createAccessToken()}`);

    expect(response.status).toBe(204);
    expect(prismaMock.userProfile.delete).toHaveBeenCalledWith({
      where: {
        userId: userMock.id,
      },
    });
  });
});
