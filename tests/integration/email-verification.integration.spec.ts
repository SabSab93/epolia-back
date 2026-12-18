import { AccountStatus, UserRole } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { prisma } from '@/prisma/client';
import { sendEmail } from '@/modules/auth/email/email';
import {
  sendVerificationEmail,
  verifyEmailCode,
} from '@/modules/auth/email/email-verification';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

jest.mock('@/modules/auth/email/email', () => ({ sendEmail: jest.fn() }));

const sendEmailMock = sendEmail as jest.Mock;
const databaseTests = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

type TestUser = { id: string; email: string };

function lastSentCode() {
  const { text } = sendEmailMock.mock.lastCall[0] as { text: string };
  return /: (\d{6})/.exec(text)?.[1] ?? '';
}

function wrongCode(code: string) {
  return String((Number(code) + 1) % 1_000_000).padStart(6, '0');
}

// 'VERIFIED' on success, otherwise the error code returned to the app.
async function outcome(user: TestUser, code: string) {
  try {
    await verifyEmailCode(user, code);
    return 'VERIFIED';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

// Skip the one-minute cooldown between two e-mails.
async function skipCooldown(userId: string) {
  await prisma.emailVerificationCode.updateMany({
    where: { userId },
    data: { createdAt: new Date(Date.now() - 2 * 60 * 1000) },
  });
}

async function emailVerifiedAt(userId: string) {
  const { emailVerifiedAt } = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { emailVerifiedAt: true },
  });
  return emailVerifiedAt;
}

databaseTests('Email verification with PostgreSQL', () => {
  const userIds: string[] = [];

  async function createUser(
    role: UserRole = UserRole.STUDENT,
  ): Promise<TestUser> {
    const email = `verify-${randomUUID()}@example.com`;
    const { id } = await prisma.user.create({
      data: {
        email,
        status: AccountStatus.ACTIVE,
        birthDate: new Date('2000-01-01'),
        roles: { create: { role } },
      },
      select: { id: true },
    });
    userIds.push(id);
    return { id, email };
  }

  beforeEach(() => sendEmailMock.mockResolvedValue(undefined));

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  function authorization(user: TestUser, role: UserRole = UserRole.STUDENT) {
    return (
      'Bearer ' + jwt.sign({ sub: user.id, roles: [role] }, config.jwtSecret)
    );
  }

  function correctAddress(user: TestUser, email: string) {
    return request(app)
      .patch('/api/auth/email-verification')
      .set('Authorization', authorization(user))
      .send({ previousEmail: user.email, email });
  }

  it.each([UserRole.STUDENT, UserRole.CUSTOMER])(
    'blocks private access before confirmation and keeps the same session for both roles: %s',
    async (role) => {
      const user = await createUser(role);
      const token = authorization(user, role);
      const other =
        role === UserRole.STUDENT ? UserRole.CUSTOMER : UserRole.STUDENT;
      await request(app)
        .get('/api/auth/me')
        .set('Authorization', token)
        .expect(200);
      const blocked = [
        request(app).get('/api/auth/terms-acceptance'),
        request(app).post('/api/auth/roles').send({ role: other }),
        request(app).patch('/api/user-profiles/me'),
        request(app).get('/api/student-profiles/me'),
        request(app).post('/api/student-profiles'),
        request(app).get('/api/student-educations/me'),
        request(app).post('/api/student-verifications'),
        request(app).get('/api/student-verifications/me'),
        request(app).get('/api/student-specialties/me'),
        request(app).post('/api/student-specialty-suggestions'),
        request(app).get('/api/student-service-selection/me'),
        request(app).get('/api/student-service-prices/me'),
        request(app).get('/api/student-availabilities/me'),
        request(app).post('/api/student-profiles/me/publish'),
      ];
      for (const route of blocked) {
        const response = await route.set('Authorization', token).expect(403);
        expect(response.body.code).toBe('EMAIL_NOT_VERIFIED');
      }
      await request(app)
        .post('/api/auth/email-verification')
        .set('Authorization', token)
        .expect(202);
      await request(app)
        .post('/api/auth/email-verification/verify')
        .set('Authorization', token)
        .send({ code: lastSentCode() })
        .expect(200);
      const activated = await request(app)
        .post('/api/auth/roles')
        .set('Authorization', token)
        .send({ role: other })
        .expect(200);
      expect(activated.body.user).toMatchObject({
        id: user.id,
        emailVerified: true,
        roles: expect.arrayContaining([role, other]),
      });
    },
  );

  it('keeps the account and draft, invalidates the old code and confirms only the new address', async () => {
    const user = await createUser();
    const email = randomUUID() + '@example.com';
    await prisma.studentProfile.create({
      data: { userId: user.id, description: 'Draft' },
    });
    await sendVerificationEmail(user);
    const oldCode = lastSentCode();
    await correctAddress(user, email).expect(429);
    await skipCooldown(user.id);
    await correctAddress(user, email).expect(200, {
      email,
      emailVerificationSent: true,
    });
    const newCode = lastSentCode();
    expect(await outcome(user, oldCode)).toBe(
      'EMAIL_VERIFICATION_CODE_EXPIRED',
    );
    expect(await emailVerifiedAt(user.id)).toBeNull();
    await request(app)
      .post('/api/auth/email-verification/verify')
      .set('Authorization', authorization(user))
      .send({ code: newCode })
      .expect(200);
    const profile = await request(app)
      .get('/api/student-profiles/me')
      .set('Authorization', authorization(user))
      .expect(200);
    expect(profile.body.description).toBe('Draft');
    await correctAddress({ ...user, email }, user.email).expect(409);
  });

  it('rolls back code invalidation when the corrected address is taken', async () => {
    const user = await createUser();
    const other = await createUser();
    await sendVerificationEmail(user);
    await skipCooldown(user.id);
    const result = await correctAddress(user, other.email).expect(409);
    expect(result.body.code).toBe('EMAIL_ALREADY_USED');
    expect(await outcome(user, lastSentCode())).toBe('VERIFIED');
  });

  it('commits only one of two simultaneous corrections', async () => {
    const user = await createUser();
    const results = await Promise.all([
      correctAddress(user, randomUUID() + '@example.com'),
      correctAddress(user, randomUUID() + '@example.com'),
    ]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(
      results.every((result) => [200, 409, 429].includes(result.status)),
    ).toBe(true);
    const saved = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });
    expect(saved.email).toBe(
      results.find((result) => result.status === 200)?.body.email,
    );
    expect(
      await prisma.emailVerificationCode.count({ where: { userId: user.id } }),
    ).toBe(1);
  });

  it('keeps the corrected address after a provider failure and allows retry', async () => {
    const user = await createUser();
    const email = randomUUID() + '@example.com';
    await sendVerificationEmail(user);
    const oldCode = lastSentCode();
    await skipCooldown(user.id);
    sendEmailMock.mockRejectedValueOnce(
      new AppError(502, 'EMAIL_SEND_FAILED', 'Failed'),
    );
    await correctAddress(user, email).expect(200, {
      email,
      emailVerificationSent: false,
    });
    expect(await outcome(user, oldCode)).toBe(
      'EMAIL_VERIFICATION_CODE_EXPIRED',
    );
    const sends = sendEmailMock.mock.calls.length;
    await expect(sendVerificationEmail(user)).rejects.toMatchObject({
      code: 'EMAIL_CHANGED',
    });
    expect(sendEmailMock.mock.calls).toHaveLength(sends);
    await request(app)
      .post('/api/auth/email-verification')
      .set('Authorization', authorization(user))
      .expect(202);
    expect(sendEmailMock.mock.lastCall[0].to).toBe(email);
    expect(await outcome({ ...user, email }, lastSentCode())).toBe('VERIFIED');
  });

  it('never stores the code itself', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const code = lastSentCode();

    const stored = await prisma.emailVerificationCode.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(Object.values(stored).map(String)).not.toContain(code);
    expect(stored.codeHash).not.toContain(code);
  });

  it('never checks more than 5 values, even with 20 simultaneous requests', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const code = lastSentCode();

    const results = await Promise.all(
      Array.from({ length: 20 }, () => outcome(user, wrongCode(code))),
    );

    expect(
      results.every(
        (result) =>
          result === 'EMAIL_VERIFICATION_CODE_INVALID' ||
          result === 'EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS',
      ),
    ).toBe(true);
    const stored = await prisma.emailVerificationCode.findFirstOrThrow({
      where: { userId: user.id },
      select: { attempts: true },
    });
    expect(stored.attempts).toBe(5);
    // The right code no longer works: a new one must be requested.
    expect(await outcome(user, code)).toBe(
      'EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS',
    );
    expect(await emailVerifiedAt(user.id)).toBeNull();
  });

  it('counts down the attempts and accepts the right code on the fifth try', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const code = lastSentCode();

    const remaining: unknown[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await verifyEmailCode(user, wrongCode(code));
      } catch (error) {
        remaining.push((error as AppError).details?.attemptsRemaining);
      }
    }

    expect(remaining).toEqual([4, 3, 2, 1]);
    expect(await outcome(user, code)).toBe('VERIFIED');
    expect(await emailVerifiedAt(user.id)).toBeInstanceOf(Date);
  });

  it('asks for a new code at the fifth wrong attempt', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const wrong = wrongCode(lastSentCode());

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await outcome(user, wrong);
    }

    expect(await outcome(user, wrong)).toBe(
      'EMAIL_VERIFICATION_TOO_MANY_ATTEMPTS',
    );
  });

  it('confirms the address once when the right code is sent twice at the same time', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const code = lastSentCode();

    const results = await Promise.all([
      outcome(user, code),
      outcome(user, code),
    ]);

    expect(results).toContain('VERIFIED');
    expect(await emailVerifiedAt(user.id)).toBeInstanceOf(Date);
    const used = await prisma.emailVerificationCode.findFirstOrThrow({
      where: { userId: user.id },
      select: { usedAt: true },
    });
    expect(used.usedAt).toBeInstanceOf(Date);
  });

  it('refuses a code older than 10 minutes', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    await prisma.emailVerificationCode.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect(await outcome(user, lastSentCode())).toBe(
      'EMAIL_VERIFICATION_CODE_EXPIRED',
    );
  });

  it('invalidates the previous code when a new one is sent', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const oldCode = lastSentCode();
    await skipCooldown(user.id);
    await sendVerificationEmail(user);
    const newCode = lastSentCode();

    // Two random codes can be equal: only test the old one when they differ.
    if (oldCode !== newCode) {
      expect(await outcome(user, oldCode)).toBe(
        'EMAIL_VERIFICATION_CODE_INVALID',
      );
    }
    expect(await outcome(user, newCode)).toBe('VERIFIED');
  });

  it('keeps the previous code working while the new e-mail is being sent', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const previousCode = lastSentCode();
    await skipCooldown(user.id);
    let duringSend = '';
    sendEmailMock.mockImplementationOnce(async () => {
      duringSend = await outcome(user, previousCode);
    });

    await sendVerificationEmail(user);

    expect(duringSend).toBe('VERIFIED');
  });

  it('stops sending codes after 20 wrong attempts on the account', async () => {
    const user = await createUser();
    for (let sent = 0; sent < 4; sent += 1) {
      await sendVerificationEmail(user);
      const wrong = wrongCode(lastSentCode());
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await outcome(user, wrong);
      }
      await skipCooldown(user.id);
    }

    await expect(sendVerificationEmail(user)).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_LOCKED',
    });
  });

  it('keeps the previous code working when a resend fails', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const firstCode = lastSentCode();
    await skipCooldown(user.id);
    sendEmailMock.mockRejectedValueOnce(new Error('Resend down'));

    await expect(sendVerificationEmail(user)).rejects.toThrow('Resend down');
    expect(await outcome(user, firstCode)).toBe('VERIFIED');
  });

  it('sends only one e-mail when two resends arrive at the same time', async () => {
    const user = await createUser();
    sendEmailMock.mockClear();

    const results = await Promise.allSettled([
      sendVerificationEmail(user),
      sendVerificationEmail(user),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailVerificationCode.count({ where: { userId: user.id } }),
    ).toBe(1);
  });

  it('does not let one account use the code sent to another', async () => {
    const owner = await createUser();
    const other = await createUser();
    await sendVerificationEmail(owner);
    const ownerCode = lastSentCode();
    await sendVerificationEmail(other);
    const otherCode = lastSentCode();

    if (ownerCode !== otherCode) {
      expect(await outcome(other, ownerCode)).toBe(
        'EMAIL_VERIFICATION_CODE_INVALID',
      );
    }
    expect(await emailVerifiedAt(other.id)).toBeNull();
  });

  it('does not confirm a new address with a code sent to the old one', async () => {
    const user = await createUser();
    await sendVerificationEmail(user);
    const code = lastSentCode();
    const newEmail = `changed-${randomUUID()}@example.com`;
    await prisma.user.update({
      where: { id: user.id },
      data: { email: newEmail },
    });

    expect(await outcome({ id: user.id, email: newEmail }, code)).toBe(
      'EMAIL_VERIFICATION_CODE_EXPIRED',
    );
    expect(await emailVerifiedAt(user.id)).toBeNull();
  });
});
