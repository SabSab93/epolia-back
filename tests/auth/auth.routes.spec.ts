import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import { scryptSync } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { errorHandler } from '@/middlewares/error.middleware';
import { prisma } from '@/prisma/client';
import { authRouter } from '@/modules/auth/auth.routes';

// Real scrypt with a call counter, so a test can check that the login always
// computes a hash. Not a jest.fn: `jest.resetAllMocks()` would erase it.
// Only counts the callback `scrypt` that auth.routes.ts uses: switching to
// another hash function means updating this mock too.
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  const scrypt = Object.assign(
    (...args: Parameters<typeof actual.scrypt>) => {
      scrypt.calls += 1;
      return actual.scrypt(...args);
    },
    { calls: 0 },
  );
  return { ...actual, scrypt };
});

jest.mock('@/prisma/client', () => {
  const mockPrisma = {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    userConsent: { findFirst: jest.fn() },
    emailVerificationCode: { findFirst: jest.fn() },
    registrationChallenge: { updateManyAndReturn: jest.fn() },
    $transaction: (fn: (tx: PrismaMock) => unknown): unknown => fn(mockPrisma),
  };

  return {
    prisma: mockPrisma,
  };
});

const userMock = {
  birthDate: new Date('2000-01-01T00:00:00Z'),
  id: '0f2f2c96-8f55-4a42-86ad-b9d9981edb34',
  email: 'user@example.com',
  status: AccountStatus.ACTIVE,
  passwordHash: 'salt:hash',
  roles: [
    {
      role: UserRole.CUSTOMER,
    },
  ],
};

const registrationTermsVersion = 'terms-test-v1';
const testRegistration = {
  registrationToken: 't'.repeat(43),
  email: userMock.email,
  password: 'password123',
  birthDate: '2000-01-01',
  firstName: 'Camille',
  lastName: 'Dupont',
  termsAccepted: true,
  termsVersion: registrationTermsVersion,
};

type SingleArgMock = jest.Mock<Promise<unknown>, [unknown]>;

type PrismaMock = {
  registrationChallenge: { updateManyAndReturn: SingleArgMock };
  user: {
    findUnique: SingleArgMock;
    create: SingleArgMock;
  };
  userConsent: { findFirst: SingleArgMock };
};

const prismaMock = prisma as unknown as PrismaMock;

function createTestApp() {
  const app = express();

  app.use(express.json());
  app.use('/api', authRouter);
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

describe('Auth routes', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    prismaMock.registrationChallenge.updateManyAndReturn.mockResolvedValue([
      { confirmedAt: new Date() },
    ]);
    jest.replaceProperty(
      config,
      'registrationTermsVersion',
      registrationTermsVersion,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('requires authentication to read terms acceptance', async () => {
    const response = await request(createTestApp()).get(
      '/api/auth/terms-acceptance',
    );
    expect(response.status).toBe(401);
    expect(prismaMock.userConsent.findFirst).not.toHaveBeenCalled();
  });

  it('returns null when the authenticated account has no terms acceptance', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      emailVerifiedAt: new Date(),
    });
    prismaMock.userConsent.findFirst.mockResolvedValue(null);
    const token = jwt.sign(
      { sub: userMock.id, roles: [UserRole.CUSTOMER] },
      config.jwtSecret,
    );

    const response = await request(createTestApp())
      .get('/api/auth/terms-acceptance')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(prismaMock.userConsent.findFirst).toHaveBeenCalledWith({
      where: {
        userId: userMock.id,
        consentType: 'TERMS_OF_USE',
        granted: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { consentVersion: true, createdAt: true },
    });
  });

  it('allows an active ADMIN to log in and use protected routes without a birth date', async () => {
    const password = 'admin-test-password';
    const salt = 'admin-test-salt';
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      birthDate: null,
      roles: [{ role: UserRole.ADMIN }],
      passwordHash: `${salt}:${scryptSync(password, salt, 64).toString('hex')}`,
    });
    const login = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password });
    expect(login.status).toBe(200);
    const me = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.roles).toEqual([UserRole.ADMIN]);
    expect(me.body).not.toHaveProperty('birthDate');
  });

  it('uses stored roles rather than an ADMIN claim to decide the exemption', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      birthDate: null,
    });
    const token = jwt.sign(
      { sub: userMock.id, roles: [UserRole.ADMIN] },
      config.jwtSecret,
    );
    const response = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('BIRTH_DATE_REQUIRED');
  });

  it('does not allow public registration to request the ADMIN exemption', async () => {
    const response = await request(createTestApp())
      .post('/api/auth/register')
      .send({
        ...testRegistration,
        role: UserRole.ADMIN,
      });
    expect(response.status).toBe(400);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it.each([UserRole.CUSTOMER, UserRole.STUDENT])(
    'registers %s with a hashed password, identity and dated terms acceptance',
    async (role) => {
      prismaMock.user.create.mockImplementation(async (args) => {
        const createArgs = args as {
          data: {
            email: string;
            passwordHash: string;
            status: AccountStatus;
            roles: { create: { role: UserRole }[] };
          };
        };

        return {
          ...userMock,
          email: createArgs.data.email,
          emailVerifiedAt: new Date(),
          passwordHash: createArgs.data.passwordHash,
          roles: createArgs.data.roles.create,
        };
      });

      const response = await request(createTestApp())
        .post('/api/auth/register')
        .send({
          ...testRegistration,
          email: 'USER@example.com',
          role,
          firstName: ' Camille ',
          lastName: ' Dupont ',
        });

      const createCall = firstCallArg<{
        data: {
          email: string;
          passwordHash: string;
          roles: { create: { role: UserRole }[] };
        };
      }>(prismaMock.user.create);

      expect(response.status).toBe(201);
      expect(createCall.data.email).toBe('user@example.com');
      expect(createCall.data.passwordHash).not.toBe('password123');
      expect(createCall.data.passwordHash).toContain(':');
      expect(createCall.data.roles.create).toEqual([{ role }]);
      expect(createCall.data).toMatchObject({
        emailVerifiedAt: expect.any(Date),
        profile: { create: { firstName: 'Camille', lastName: 'Dupont' } },
        consents: {
          create: {
            consentType: 'TERMS_OF_USE',
            consentVersion: registrationTermsVersion,
            granted: true,
          },
        },
      });
      expect(response.body.user).toMatchObject({
        email: 'user@example.com',
        roles: [role],
      });
      expect(response.body.user).not.toHaveProperty('profile');
      expect(response.body.user).not.toHaveProperty('consents');
      expect(typeof response.body.accessToken).toBe('string');
    },
  );

  it.each([
    [{ firstName: undefined }, 'VALIDATION_ERROR'],
    [{ lastName: '  ' }, 'VALIDATION_ERROR'],
    [{ firstName: 'Cam\u0000ille' }, 'VALIDATION_ERROR'],
    [{ lastName: 'Du\u0000pont' }, 'VALIDATION_ERROR'],
    [{ email: 'us\u0000er@example.com' }, 'VALIDATION_ERROR'],
    [{ termsAccepted: false }, 'TERMS_ACCEPTANCE_REQUIRED'],
    [{ termsAccepted: 'true' }, 'TERMS_ACCEPTANCE_REQUIRED'],
    [{ termsVersion: undefined }, 'TERMS_VERSION_INVALID'],
    [{ termsVersion: 'unknown-version' }, 'TERMS_VERSION_INVALID'],
  ])(
    'rejects invalid registration data %j before writing',
    async (input, code) => {
      const response = await request(createTestApp())
        .post('/api/auth/register')
        .send({ ...testRegistration, ...input });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe(code);
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    },
  );

  it('leaves registration unavailable when no terms version is configured', async () => {
    jest.replaceProperty(config, 'registrationTermsVersion', undefined);

    const response = await request(createTestApp())
      .post('/api/auth/register')
      .send(testRegistration);

    expect(response.status).toBe(503);
    expect(response.body.code).toBe('REGISTRATION_TERMS_UNAVAILABLE');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('refuses the old registration form without writing or starting a session', async () => {
    const result = await request(createTestApp())
      .post('/api/auth/register')
      .send({ ...testRegistration, registrationToken: undefined });
    expect(result.status).toBe(400);
    expect(result.body.code).toBe('REGISTRATION_VERIFICATION_REQUIRED');
    expect(result.body).not.toHaveProperty('accessToken');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(
      prismaMock.registrationChallenge.updateManyAndReturn,
    ).not.toHaveBeenCalled();
  });

  it('uses the same refusal for an unavailable and an invalid email', async () => {
    prismaMock.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: Prisma.prismaVersion.client,
        meta: { target: ['email'] },
      }),
    );

    const response = await request(createTestApp())
      .post('/api/auth/register')
      .send(testRegistration);

    const invalid = await request(createTestApp())
      .post('/api/auth/register')
      .send({ ...testRegistration, email: 'invalid' });
    expect(response.status).toBe(400);
    expect(response.body).toEqual(invalid.body);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('logs in with a valid password', async () => {
    let passwordHash = '';

    prismaMock.user.create.mockImplementation(async (args) => {
      const createArgs = args as { data: { passwordHash: string } };
      passwordHash = createArgs.data.passwordHash;

      return {
        ...userMock,
        passwordHash,
      };
    });

    const registered = await request(createTestApp())
      .post('/api/auth/register')
      .send(testRegistration);
    expect(registered.status).toBe(201);

    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      passwordHash,
    });

    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: userMock.email,
        password: 'password123',
      });

    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({
      id: userMock.id,
      email: userMock.email,
      status: AccountStatus.ACTIVE,
      roles: [UserRole.CUSTOMER],
    });
    expect(typeof response.body.accessToken).toBe('string');
  });

  it.each([
    [
      'firstName',
      { firstName: 'a'.repeat(101) },
      'firstName must be at most 100 characters',
    ],
    [
      'password',
      { password: 'a'.repeat(129) },
      'password must be at most 128 characters',
    ],
  ])(
    'rejects a registration with a too long %s',
    async (_field, override, message) => {
      const response = await request(createTestApp())
        .post('/api/auth/register')
        .send({ ...testRegistration, ...override });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(message);
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    },
  );

  it('rejects an e-mail longer than 254 characters before checking its format', async () => {
    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: `a@${'a.'.repeat(200)}fr`, password: 'password123' });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('email must be at most 254 characters');
  });

  it('rejects NUL in a login email before looking up the user', async () => {
    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: 'us\u0000er@example.com',
        password: testRegistration.password,
      });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a login password longer than 128 characters', async () => {
    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password: 'a'.repeat(129) });

    expect(response.status).toBe(400);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('uses the same error for an unknown email or a wrong password', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    const unknownEmailResponse = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: 'missing@example.com',
        password: 'password123',
      });

    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      passwordHash: 'salt:invalid',
    });

    const wrongPasswordResponse = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: userMock.email,
        password: 'wrong-password',
      });

    expect(unknownEmailResponse.status).toBe(401);
    expect(wrongPasswordResponse.status).toBe(401);
    expect(unknownEmailResponse.body).toEqual(wrongPasswordResponse.body);
    expect(unknownEmailResponse.body).toEqual({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });

  // Without a hash, these cases answer faster and reveal who has an account.
  it.each([
    ['an unknown e-mail', null],
    ['an account without password', { ...userMock, passwordHash: null }],
    ['an empty stored hash', { ...userMock, passwordHash: '' }],
    ['a malformed stored hash', { ...userMock, passwordHash: 'no-separator' }],
  ])('computes a hash for %s', async (_case, account) => {
    const { scrypt } = jest.requireMock<{ scrypt: { calls: number } }>(
      'crypto',
    );
    const callsBefore = scrypt.calls;
    prismaMock.user.findUnique.mockResolvedValue(account);

    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password: 'password123' });

    expect(response.status).toBe(401);
    expect(scrypt.calls - callsBefore).toBe(1);
  });

  it('keeps the e-mail out of the access token', async () => {
    const salt = 'test-salt';
    const hash = scryptSync('password123', salt, 64).toString('hex');
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      passwordHash: `${salt}:${hash}`,
    });

    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password: 'password123' });

    expect(response.status).toBe(200);
    expect(
      jwt.verify(response.body.accessToken, config.jwtSecret),
    ).not.toHaveProperty('email');
  });

  it('rejects login for inactive accounts', async () => {
    let passwordHash = '';

    prismaMock.user.create.mockImplementation(async (args) => {
      const createArgs = args as { data: { passwordHash: string } };
      passwordHash = createArgs.data.passwordHash;

      return {
        ...userMock,
        passwordHash,
      };
    });

    const registered = await request(createTestApp())
      .post('/api/auth/register')
      .send(testRegistration);
    expect(registered.status).toBe(201);

    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      status: AccountStatus.SUSPENDED,
      passwordHash,
    });

    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: userMock.email,
        password: 'password123',
      });

    prismaMock.user.findUnique.mockResolvedValue(null);
    const missing = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password: 'password123' });
    expect(response.status).toBe(401);
    expect(response.status).toBe(missing.status);
    expect(response.body).toEqual(missing.body);
    expect(response.body).toEqual({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
    expect(response.headers['set-cookie']).toBeUndefined();
    for (const header of [
      'content-type',
      'content-length',
      'cache-control',
      'www-authenticate',
      'location',
      'etag',
    ]) {
      expect(response.headers[header]).toEqual(missing.headers[header]);
    }
  });

  it('rejects login for anonymized accounts', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      email: null,
      status: AccountStatus.DELETED,
      passwordHash: null,
    });

    const response = await request(createTestApp())
      .post('/api/auth/login')
      .send({
        email: userMock.email,
        password: 'password123',
      });

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });

  it('returns every role for a multi-role authenticated user', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      roles: [{ role: UserRole.CUSTOMER }, { role: UserRole.STUDENT }],
    });

    const accessToken = jwt.sign(
      {
        sub: userMock.id,
        email: userMock.email,
        roles: [UserRole.CUSTOMER, UserRole.STUDENT],
      },
      config.jwtSecret,
    );

    const response = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: userMock.id,
      email: userMock.email,
      emailVerified: false,
      roles: [UserRole.CUSTOMER, UserRole.STUDENT],
    });
  });

  it('returns the authenticated user from the JWT', async () => {
    prismaMock.user.findUnique.mockResolvedValue(userMock);

    const accessToken = jwt.sign(
      {
        sub: userMock.id,
        email: userMock.email,
        roles: [UserRole.CUSTOMER],
      },
      config.jwtSecret,
    );

    const response = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: userMock.id,
      email: userMock.email,
      emailVerified: false,
      roles: [UserRole.CUSTOMER],
    });
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: userMock.id },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        sessionVersion: true,
        status: true,
        birthDate: true,
        roles: {
          select: {
            role: true,
          },
        },
      },
    });
  });

  it('rejects a valid JWT when the account is not active anymore', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      status: AccountStatus.SUSPENDED,
    });

    const accessToken = jwt.sign(
      {
        sub: userMock.id,
        email: userMock.email,
        roles: [UserRole.CUSTOMER],
      },
      config.jwtSecret,
    );

    const response = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      status: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Account is not active',
    });
  });

  it('rejects authenticated routes without a token', async () => {
    const response = await request(createTestApp()).get('/api/auth/me');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
  });
  it.each([UserRole.CUSTOMER, UserRole.STUDENT])(
    'requires an adult birth date before registering %s',
    async (role) => {
      for (const [birthDate, status] of [
        [undefined, 400],
        ['2099-01-01', 400],
        ['2001-02-29', 400],
        ['2020-01-01', 403],
      ] as const) {
        const response = await request(createTestApp())
          .post('/api/auth/register')
          .send({
            ...testRegistration,
            email: 'new@example.com',
            role,
            birthDate,
          });
        expect(response.status).toBe(status);
        expect(prismaMock.user.create).not.toHaveBeenCalled();
      }
    },
  );

  it('does not expose birth dates through register, login, JWT or auth/me', async () => {
    prismaMock.user.create.mockImplementation(async (args) => ({
      ...userMock,
      passwordHash: (args as { data: { passwordHash: string } }).data
        .passwordHash,
    }));
    const registered = await request(createTestApp())
      .post('/api/auth/register')
      .send(testRegistration);
    expect(registered.status).toBe(201);
    expect(registered.body.user).not.toHaveProperty('birthDate');
    expect(
      jwt.verify(registered.body.accessToken, config.jwtSecret),
    ).not.toHaveProperty('birthDate');
    const created = firstCallArg<{ data: { passwordHash: string } }>(
      prismaMock.user.create,
    );
    prismaMock.user.findUnique.mockResolvedValue({
      ...userMock,
      passwordHash: created.data.passwordHash,
    });
    const login = await request(createTestApp())
      .post('/api/auth/login')
      .send({ email: userMock.email, password: 'password123' });
    expect(login.status).toBe(200);
    expect(login.body.user).not.toHaveProperty('birthDate');
    const me = await request(createTestApp())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body).not.toHaveProperty('birthDate');
  });

  it.each([null, new Date('2020-01-01')])(
    'rejects login and old JWT access with an ineligible stored birth date: %p',
    async (birthDate) => {
      prismaMock.user.create.mockImplementation(async (args) => ({
        ...userMock,
        passwordHash: (args as { data: { passwordHash: string } }).data
          .passwordHash,
      }));
      const registered = await request(createTestApp())
        .post('/api/auth/register')
        .send(testRegistration);
      const created = firstCallArg<{ data: { passwordHash: string } }>(
        prismaMock.user.create,
      );
      prismaMock.user.findUnique.mockResolvedValue({
        ...userMock,
        birthDate,
        passwordHash: created.data.passwordHash,
      });
      const login = await request(createTestApp())
        .post('/api/auth/login')
        .send({
          email: userMock.email,
          password: 'password123',
          birthDate: '2000-01-01',
        });
      expect(login.status).toBe(401);
      expect(login.body.code).toBe('INVALID_CREDENTIALS');
      const me = await request(createTestApp())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${registered.body.accessToken}`);
      expect(me.status).toBe(403);
    },
  );
});
