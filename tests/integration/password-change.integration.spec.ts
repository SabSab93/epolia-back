import { UserRole } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import app from '@/app';
import { hashPassword } from '@/modules/auth/password';
import { createSession, sessionUserSelect } from '@/modules/auth/session';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

const databaseTests = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
const legacy = 'shortest';
const replacement = 'a'.repeat(15);

function change(
  token: string,
  currentPassword: unknown,
  newPassword: unknown = replacement,
) {
  return request(app)
    .post('/api/auth/password')
    .auth(token, { type: 'bearer' })
    .send({ currentPassword, newPassword });
}

function me(token: string) {
  return request(app).get('/api/auth/me').auth(token, { type: 'bearer' });
}

function login(email: string, password: string) {
  return request(app).post('/api/auth/login').send({ email, password });
}

databaseTests('Password changes with PostgreSQL', () => {
  const ids: string[] = [];
  const trustProxy = app.get('trust proxy');

  beforeAll(() => {
    app.set('trust proxy', 1);
  });

  async function account(verified = true, password = legacy) {
    const email = `password-${randomUUID()}@example.com`;
    const user = await prisma.user.create({
      data: {
        email,
        birthDate: new Date('2000-01-01'),
        passwordHash: await hashPassword(password),
        emailVerifiedAt: verified ? new Date() : null,
        roles: { create: { role: UserRole.CUSTOMER } },
      },
      select: sessionUserSelect,
    });
    ids.push(user.id);
    return { id: user.id, email, token: createSession(user).accessToken };
  }

  afterAll(async () => {
    app.set('trust proxy', trustProxy);
    await prisma.userRoleAssignment.deleteMany({
      where: { userId: { in: ids } },
    });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  it('requires an authenticated verified account', async () => {
    await request(app).post('/api/auth/password').expect(401);
    const { token } = await account(false);
    const result = await change(token, legacy).expect(403);
    expect(result.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('does not count validation errors or reuse as incorrect passwords', async () => {
    const { token, id } = await account(true, replacement);
    for (const invalid of [
      null,
      15,
      '',
      'a'.repeat(14),
      'a'.repeat(129),
      '😀'.repeat(8),
    ]) {
      const error = await change(token, 'wrong', invalid).expect(400);
      expect(error.body.code).toBe('VALIDATION_ERROR');
    }
    await change(token, '').expect(400);
    const same = await change(token, replacement).expect(400);
    expect(same.body.code).toBe('PASSWORD_UNCHANGED');
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(user.passwordChangeFailures).toEqual([]);
    await me(token).expect(200);
  });

  it('changes a legacy password, revokes old tokens and keeps new role and login sessions usable', async () => {
    const { token, email } = await account();
    const second = await login(email, legacy).expect(200);
    const other = await account();
    const result = await change(token, legacy).expect(200);
    expect(Object.keys(result.body).sort()).toEqual(['accessToken', 'user']);
    expect(result.body.user).not.toHaveProperty('passwordHash');
    expect(result.body.user).not.toHaveProperty('passwordChangeFailures');
    await me(token).expect(401);
    await me(second.body.accessToken).expect(401);
    await me(other.token).expect(200);
    await me(result.body.accessToken).expect(200);
    await login(email, legacy).expect(401);
    const fresh = await login(email, replacement).expect(200);
    await me(fresh.body.accessToken).expect(200);
    const role = await request(app)
      .post('/api/auth/roles')
      .auth(result.body.accessToken, { type: 'bearer' })
      .send({ role: UserRole.STUDENT })
      .expect(200);
    await me(role.body.accessToken).expect(200);
  });

  it('preserves spaces and allows up to 128 Unicode characters on subsequent logins and changes', async () => {
    const { token, email } = await account();
    const password = ' ' + '😀'.repeat(126) + ' ';
    await change(token, legacy, password).expect(200);
    await login(email, password.trim()).expect(401);
    const fresh = await login(email, password).expect(200);
    await change(fresh.body.accessToken, password).expect(200);
  });

  it('shares ten failures across sessions and networks, without blocking login, reading or another account', async () => {
    const { token, email, id } = await account();
    await request(app)
      .post('/api/auth/roles')
      .auth(token, { type: 'bearer' })
      .send({ role: UserRole.STUDENT })
      .expect(200);
    const second = await login(email, legacy).expect(200);
    expect(second.body.accessToken).not.toBe(token);
    for (let attempt = 0; attempt < 10; attempt++) {
      const session = attempt % 2 ? token : second.body.accessToken;
      const error = await change(session, 'wrong')
        .set('X-Forwarded-For', `192.0.2.${attempt + 1}`)
        .expect(400);
      expect(error.body.code).toBe('CURRENT_PASSWORD_INCORRECT');
    }
    await change(token, legacy).expect(429);
    await me(token).expect(200);
    const fresh = await login(email, legacy).expect(200);
    await change(fresh.body.accessToken, legacy).expect(429);
    await change((await account()).token, legacy).expect(200);

    const failures = [
      new Date(Date.now() - 16 * 60_000),
      ...Array<Date>(9).fill(new Date()),
    ];
    await prisma.user.update({
      where: { id },
      data: { passwordChangeFailures: failures },
    });
    const renewed = await change(token, legacy).expect(200);
    expect(renewed.body.user.roles.sort()).toEqual(['CUSTOMER', 'STUDENT']);
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(user.passwordChangeFailures).toEqual([]);
  });

  it('allows only one final attempt when two requests arrive after nine failures', async () => {
    const { id, token } = await account();
    await prisma.user.update({
      where: { id },
      data: { passwordChangeFailures: Array<Date>(9).fill(new Date()) },
    });
    const results = await Promise.all([
      change(token, 'wrong'),
      change(token, 'wrong'),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([400, 429]);
    await change(token, legacy).expect(429);
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(user.passwordChangeFailures).toHaveLength(10);
  });

  it('serializes competing changes so only one session can win', async () => {
    const { token } = await account();
    const results = await Promise.all([
      change(token, legacy),
      change(token, legacy, 'another replacement'),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 401]);
    await me(
      results.find((result) => result.status === 200)!.body.accessToken,
    ).expect(200);
  });
});
