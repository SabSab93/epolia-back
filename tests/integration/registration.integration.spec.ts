import { randomUUID } from 'node:crypto';
import request from 'supertest';
import express from 'express';
import { config } from '@/config/env';
import { errorHandler } from '@/middlewares/error.middleware';
import { authRouter } from '@/modules/auth/auth.routes';
import { sendEmail } from '@/modules/auth/email/email';
import { hashPassword } from '@/modules/auth/password';
import {
  registrationAddressHash,
  purgeRegistrationChallenges,
} from '@/modules/auth/registration';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);
jest.mock('@/modules/auth/email/email', () => ({ sendEmail: jest.fn() }));

const app = express();
app.use(express.json(), authRouter, errorHandler);
const mail = jest.mocked(sendEmail);
const minute = 60_000;
const address = () => randomUUID() + '@test.invalid';
const key = (email: string) => ({ emailHash: registrationAddressHash(email) });
const row = (email: string) =>
  prisma.registrationChallenge.findUniqueOrThrow({ where: key(email) });
const ask = (email: string) =>
  request(app).post('/auth/registration/request').send({ email });
const verify = (email: string, code: string) =>
  request(app).post('/auth/registration/verify').send({ email, code });
const register = (email: string, registrationToken: string) =>
  request(app).post('/auth/register').send({
    email,
    registrationToken,
    password: 'pass-test-285',
    firstName: 'Camille',
    lastName: 'Test',
    termsAccepted: true,
    termsVersion: 'test-285',
    birthDate: '2000-01-01',
  });
function receivedCode() {
  const message = mail.mock.calls.at(-1)?.[0];
  const code = message?.text.match(/\d{6}/)?.[0];
  if (!code) throw new Error('Expected simulated mail');
  expect(message?.subject).not.toContain(code);
  return code;
}
async function skipCooldown(email: string) {
  const challenge = await row(email);
  await prisma.registrationChallenge.update({
    where: key(email),
    data: {
      requestedAt: challenge.requestedAt.map(
        (time) => new Date(time.getTime() - 2 * minute),
      ),
    },
  });
}
const databaseTests = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
databaseTests('Registration before account creation with PostgreSQL', () => {
  beforeAll(() => {
    jest.replaceProperty(config, 'registrationTermsVersion', 'test-285');
  });
  beforeEach(() => {
    mail.mockReset().mockResolvedValue(undefined);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.$disconnect();
  });

  it('rejects invalid addresses before any dispatch', async () => {
    for (const email of ['', 'not-an-email', 'a\0b@test.invalid'])
      await ask(email).expect(400);
    expect(mail).not.toHaveBeenCalled();
  });

  it('binds a one-use proof to the corrected address and allows a second device', async () => {
    const email = address();
    const corrected = address();
    await ask(' ' + email.toUpperCase() + ' ').expect(202);
    expect(mail.mock.calls[0]?.[0].to).toBe(email);
    const code = receivedCode();
    const challenge = await row(email);
    expect(JSON.stringify(challenge)).not.toContain(email);
    expect(challenge.codeHash).toHaveLength(64);
    expect(challenge.tokenHash).toBeNull();
    expect(
      challenge.purgeAt.getTime() - challenge.requestedAt[0]!.getTime(),
    ).toBe(24 * 60 * minute);
    await verify(corrected, code).expect(410);
    await ask(corrected).expect(202);
    const secondCode = receivedCode();
    const results = await Promise.all([
      verify(corrected, secondCode),
      verify(corrected, secondCode),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    const success = results.find((r) => r.status === 200)!;
    expect(success.headers['cache-control']).toBe('no-store');
    expect(success.body).toEqual({
      next: 'REGISTER',
      registrationToken: expect.any(String),
    });
    const token = success.body.registrationToken;
    const verified = await row(corrected);
    expect(verified.codeHash).toBeNull();
    expect(verified.tokenHash).not.toBe(token);
    await verify(corrected, secondCode).expect(410);
    await request(app)
      .get('/auth/terms-acceptance')
      .set('Authorization', 'Bearer ' + token)
      .expect(401);
    await register(email, token).expect(400);
    expect(
      await prisma.user.count({ where: { email: { in: [email, corrected] } } }),
    ).toBe(0);
    await register(corrected, token).expect(201);
    await register(corrected, token).expect(400);
    expect((await row(corrected)).tokenHash).toBeNull();
    expect(mail).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    'leaves existing accounts untouched (verified %s)',
    async (verified) => {
      const email = address();
      const account = await prisma.user.create({
        data: {
          email,
          passwordHash: await hashPassword('existing-test'),
          birthDate: new Date('2000-01-01'),
          emailVerifiedAt: verified ? new Date() : null,
          roles: { create: { role: 'CUSTOMER' } },
        },
      });
      const fresh = await ask(address()).expect(202);
      const existing = await ask(email).expect(202);
      expect(existing.text).toBe(fresh.text);
      expect(existing.headers['set-cookie']).toBeUndefined();
      const code = receivedCode();
      const result = await verify(email, code).expect(200);
      expect(result.body).toEqual({ next: 'LOGIN' });
      await verify(email, code).expect(410);
      expect((await row(email)).tokenHash).toBeNull();
      expect(await prisma.user.findUnique({ where: { email } })).toEqual(
        account,
      );
      const login = await request(app)
        .post('/auth/login')
        .send({ email, password: 'existing-test' })
        .expect(200);
      expect(login.body.user.emailVerified).toBe(verified);
      if (!verified)
        await request(app)
          .get('/auth/terms-acceptance')
          .set('Authorization', 'Bearer ' + login.body.accessToken)
          .expect(403)
          .expect(({ body }) => expect(body.code).toBe('EMAIL_NOT_VERIFIED'));
    },
  );

  it('limits concurrent requests, resends and concurrent guesses', async () => {
    const email = address();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ask(email)),
    );
    expect(results.every((r) => [202, 429].includes(r.status))).toBe(true);
    expect(mail).toHaveBeenCalledTimes(1);
    const code = receivedCode();
    const wrong = code === '111111' ? '222222' : '111111';
    await verify(email, '123').expect(400);
    expect((await row(email)).attempts).toBe(0);
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => verify(email, wrong)),
    );
    expect(attempts.every((r) => [400, 410].includes(r.status))).toBe(true);
    expect((await row(email)).attempts).toBe(5);
    await verify(email, code).expect(410);
    await ask(email).expect(429);
    for (let i = 0; i < 4; i++) {
      await skipCooldown(email);
      await ask(email).expect(202);
    }
    await skipCooldown(email);
    await ask(email).expect(429);
    expect(mail).toHaveBeenCalledTimes(5);
  });

  it('keeps the previous code on delivery failure, replacing it only on success', async () => {
    const email = address();
    await ask(email).expect(202);
    const code = receivedCode();
    const initial = await row(email);
    await skipCooldown(email);
    mail.mockRejectedValueOnce(new Error('private provider response'));
    const failure = await ask(email).expect(503);
    expect(failure.text).not.toContain('private');
    expect((await row(email)).codeHash).toEqual(initial.codeHash);
    await skipCooldown(email);
    await ask(email).expect(202);
    const latest = receivedCode();
    await verify(email, code).expect(400);
    const proof = await verify(email, latest).expect(200);
    await skipCooldown(email);
    await ask(email).expect(202);
    await register(email, proof.body.registrationToken).expect(201);
  });

  it('accepts only the most recent confirmation across devices', async () => {
    const email = address();
    await ask(email).expect(202);
    await ask(email).expect(202);
    expect(mail).toHaveBeenCalledTimes(1);
    const first = await verify(email, receivedCode()).expect(200);
    await skipCooldown(email);
    await ask(email).expect(202);
    const second = await verify(email, receivedCode()).expect(200);
    await register(email, first.body.registrationToken)
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('REGISTRATION_VERIFICATION_REQUIRED'),
      );
    await register(email, second.body.registrationToken).expect(201);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it('checks both expiries before maintenance and purges abandoned requests', async () => {
    const email = address();
    await ask(email).expect(202);
    const expired = new Date(Date.now() - minute);
    await prisma.registrationChallenge.update({
      where: key(email),
      data: { codeExpiresAt: expired },
    });
    await verify(email, receivedCode()).expect(410);
    const other = address();
    await ask(other).expect(202);
    const verified = await verify(other, receivedCode()).expect(200);
    await prisma.registrationChallenge.update({
      where: key(other),
      data: { confirmedAt: new Date(Date.now() - 31 * minute) },
    });
    await register(other, verified.body.registrationToken).expect(400);
    await purgeRegistrationChallenges();
    expect((await row(email)).codeHash).toBeNull();
    expect((await row(other)).tokenHash).toBeNull();
    await prisma.registrationChallenge.update({
      where: key(email),
      data: { purgeAt: expired },
    });
    await purgeRegistrationChallenges();
    expect(
      await prisma.registrationChallenge.findUnique({ where: key(email) }),
    ).toBeNull();
    expect(await row(other)).toBeDefined();
    expect(
      await prisma.user.count({ where: { email: { in: [email, other] } } }),
    ).toBe(0);
  });
});
