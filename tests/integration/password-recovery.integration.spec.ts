import { AccountStatus, UserRole } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { sendEmail } from '@/modules/auth/email/email';
import { sendVerificationEmail } from '@/modules/auth/email/email-verification';
import { hashPassword } from '@/modules/auth/password';
import * as recovery from '@/modules/auth/password-recovery';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);
jest.mock('@/modules/auth/email/email', () => ({ sendEmail: jest.fn() }));

const origin = 'https://app.example.org';
const deliver = jest.mocked(sendEmail);
const minute = 60_000;
const legacy = 'previous-password';
const databaseTests = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

function lastToken() {
  const text = deliver.mock.lastCall?.[0].text ?? '';
  const token = text.match(/#token=([\w-]{43})/)?.[1];
  if (!token) throw new Error('Missing recovery token');
  return token;
}

describe('Recovery requests', () => {
  const settings = { ...config };
  beforeEach(() => {
    Object.assign(config, {
      passwordResetOrigin: origin,
      resendApiKey: 'test',
      emailFrom: 'test@example.org',
    });
  });
  afterEach(() => {
    Object.assign(config, settings);
    jest.restoreAllMocks();
  });

  it('accepts a normalized address before delivery finishes, without trusting the Host header', async () => {
    const queue = jest
      .spyOn(recovery, 'sendRecoveryLink')
      .mockImplementation(() => new Promise(() => {}));
    const result = await request(app)
      .post('/api/auth/password-reset/request')
      .set('Host', 'other.example.org')
      .send({ email: ' User@Example.org ' })
      .expect(202);
    expect(result.text).toBe('');
    expect(queue).toHaveBeenCalledWith('user@example.org', origin);
    await request(app)
      .post('/api/auth/password-reset/request')
      .send({ email: 'invalid' })
      .expect(400);
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it('fails closed without a trusted production origin or delivery configuration', async () => {
    config.nodeEnv = 'production';
    for (const passwordResetOrigin of [
      undefined,
      'http://example.org',
      'file:///tmp',
      'https://user@example.org',
    ]) {
      config.passwordResetOrigin = passwordResetOrigin;
      expect(recovery.getRecoveryOrigin).toThrow();
    }
    config.passwordResetOrigin = origin;
    config.emailFrom = undefined;
    expect(recovery.getRecoveryOrigin).toThrow();
  });
});

databaseTests('Password recovery with PostgreSQL', () => {
  const ids: string[] = [];
  async function account(
    verified = true,
    roles: UserRole[] = [UserRole.CUSTOMER],
  ) {
    const email = 'recovery-' + randomUUID() + '@example.com';
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(legacy),
        birthDate: new Date('2000-01-01'),
        emailVerifiedAt: verified ? new Date() : null,
        roles: { create: roles.map((role) => ({ role })) },
      },
      select: { id: true },
    });
    ids.push(user.id);
    return { userId: user.id, email };
  }
  beforeEach(() => deliver.mockReset().mockResolvedValue(undefined));
  afterAll(async () => {
    await prisma.userRoleAssignment.deleteMany({
      where: { userId: { in: ids } },
    });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  function inspect(token: string) {
    return request(app)
      .post('/api/auth/password-reset/inspect')
      .send({ token });
  }
  function submit(token: string, newPassword: unknown = 'newvalue') {
    return request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token, newPassword });
  }
  function login(email: string, password = legacy) {
    return request(app).post('/api/auth/login').send({ email, password });
  }
  function me(token: string) {
    return request(app).get('/api/auth/me').auth(token, { type: 'bearer' });
  }

  it('only consumes a valid link on success and requires another login on every device', async () => {
    const { email } = await account(true, [
      UserRole.STUDENT,
      UserRole.CUSTOMER,
    ]);
    const first = await login(email).expect(200);
    const second = await login(email).expect(200);
    await recovery.sendRecoveryLink(email, origin);
    const token = lastToken();
    await inspect(token)
      .expect('Cache-Control', 'no-store')
      .expect(200, { email });
    await inspect(token).expect(200, { email });
    for (const password of [null, 12, '😀'.repeat(7), 'a'.repeat(129)]) {
      await submit(token, password).expect(400);
    }
    const reuse = await submit(token, legacy).expect(400);
    expect(reuse.body.code).toBe('PASSWORD_UNCHANGED');
    await me(first.body.accessToken).expect(200);
    const results = await Promise.all([submit(token), submit(token)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    expect(results.find((r) => r.status === 400)?.body.code).toBe(
      'INVALID_RESET_LINK',
    );
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.lastCall?.[0].text).not.toContain(token);
    expect(deliver.mock.lastCall?.[0].text).not.toContain('newvalue');
    await inspect(token).expect(400);
    await submit(token).expect(400);
    await me(first.body.accessToken).expect(401);
    await me(second.body.accessToken).expect(401);
    await login(email).expect(401);
    await login(email, 'newvalue').expect(200);
  });

  it('keeps verification mandatory after recovery and tolerates a failed notification', async () => {
    const { email } = await account(false);
    await recovery.sendRecoveryLink(email, origin);
    const token = lastToken();
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      deliver.mockRejectedValueOnce(new Error('delivery failed'));
      await submit(token, '😀'.repeat(128)).expect(204);
      expect(log).toHaveBeenCalledWith('Password reset notification failed');
    } finally {
      log.mockRestore();
    }
    const result = await login(email, '😀'.repeat(128)).expect(200);
    expect(result.body.user.emailVerified).toBe(false);
    const privateRoute = await request(app)
      .get('/api/auth/terms-acceptance')
      .auth(result.body.accessToken, { type: 'bearer' })
      .expect(403);
    expect(privateRoute.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('rejects invalid, replaced, expired and suspended links without changing credentials', async () => {
    const { email, userId } = await account();
    await recovery.sendRecoveryLink(email, origin);
    const original = lastToken();
    await prisma.passwordRecovery.update({
      where: { userId },
      data: { sentAt: [new Date(Date.now() - 2 * minute)] },
    });
    await recovery.sendRecoveryLink(email, origin);
    const token = lastToken();
    await submit(original).expect(400);
    await inspect('invalid').expect(400);
    await prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.SUSPENDED },
    });
    await inspect(token).expect(400);
    await submit(token).expect(400);
    await prisma.user.update({
      where: { id: userId },
      data: { status: AccountStatus.ACTIVE },
    });
    await prisma.passwordRecovery.update({
      where: { userId },
      data: { expiresAt: new Date(0) },
    });
    await submit(token).expect(400);
    await login(email).expect(200);
  });

  it('invalidates recovery links after a signed-in password change', async () => {
    const { email } = await account();
    await recovery.sendRecoveryLink(email, origin);
    const token = lastToken();
    const session = await login(email).expect(200);
    await request(app)
      .post('/api/auth/password')
      .auth(session.body.accessToken, { type: 'bearer' })
      .send({ currentPassword: legacy, newPassword: 'signedin' })
      .expect(200);
    await submit(token).expect(400);
    await login(email, 'signedin').expect(200);
  });

  it('rechecks roles and invalidates a link on address correction', async () => {
    const user = await account();
    await recovery.sendRecoveryLink(user.email, origin);
    const original = lastToken();
    await prisma.userRoleAssignment.create({
      data: { userId: user.userId, role: UserRole.ADMIN },
    });
    await inspect(original).expect(400);
    await submit(original).expect(400);

    const pending = await account(false);
    await recovery.sendRecoveryLink(pending.email, origin);
    const link = lastToken();
    await sendVerificationEmail(
      { id: pending.userId, email: randomUUID() + '@example.com' },
      pending.email,
    );
    await inspect(link).expect(400);
    await submit(link).expect(400);
  });

  it('skips missing, suspended, administrator and passwordless accounts', async () => {
    const admin = await account(true, [UserRole.STUDENT, UserRole.ADMIN]);
    const suspended = await account();
    const external = await account();
    await prisma.user.update({
      where: { id: suspended.userId },
      data: { status: AccountStatus.SUSPENDED },
    });
    await prisma.user.update({
      where: { id: external.userId },
      data: { passwordHash: null },
    });
    for (const email of [
      admin.email,
      suspended.email,
      external.email,
      randomUUID() + '@example.com',
    ]) {
      await recovery.sendRecoveryLink(email, origin);
    }
    expect(deliver).not.toHaveBeenCalled();
  });

  it('reserves one delivery across simultaneous requests and stores only the digest', async () => {
    const { email, userId } = await account(false, [UserRole.STUDENT]);
    const send = () => recovery.sendRecoveryLink(email, origin);
    await Promise.all([send(), send()]);
    await send();
    expect(deliver).toHaveBeenCalledTimes(1);
    const token = lastToken();
    expect(deliver.mock.lastCall?.[0].html).toContain(
      origin + '/nouveau-mot-de-passe#token=' + token,
    );
    const record = await prisma.passwordRecovery.findUniqueOrThrow({
      where: { userId },
      include: { user: true },
    });
    expect(record.tokenHash).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
    expect(record.expiresAt!.getTime() - Date.now()).toBeGreaterThan(
      29 * minute,
    );
    expect(record.user.emailVerifiedAt).toBeNull();
    expect(record.expiresAt!.getTime() - record.sentAt[0].getTime()).toBe(
      30 * minute,
    );
    expect(record.user.sessionVersion).toBe(0);
  });

  it('replaces only after provider acceptance and applies the rolling daily limit', async () => {
    const { email, userId } = await account();
    const send = () => recovery.sendRecoveryLink(email, origin);
    await send();
    const read = () =>
      prisma.passwordRecovery.findUniqueOrThrow({ where: { userId } });
    const original = await read();
    const older = Array.from(
      { length: 4 },
      (_, i) => new Date(Date.now() - (i + 2) * minute),
    );
    await prisma.passwordRecovery.update({
      where: { userId },
      data: { sentAt: older },
    });
    deliver.mockRejectedValueOnce(new Error('delivery failed'));
    await expect(send()).rejects.toThrow();
    expect((await read()).tokenHash).toBe(original.tokenHash);
    await send();
    const current = await read();
    expect(current.tokenHash).not.toBe(original.tokenHash);
    expect(current.sentAt).toHaveLength(5);
    await prisma.passwordRecovery.update({
      where: { userId },
      data: { sentAt: [...older, new Date(Date.now() - 10 * minute)] },
    });
    await send();
    expect(deliver).toHaveBeenCalledTimes(3);
    await prisma.passwordRecovery.update({
      where: { userId },
      data: { sentAt: [...older, new Date(Date.now() - 25 * 60 * minute)] },
    });
    await send();
    expect(deliver).toHaveBeenCalledTimes(4);
  });
});
