import { randomUUID } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '@/app';
import { config, readAdminRecords } from '@/config/env';
import { recordsFixture } from '@root/tests/students/records-fixture';

const records = recordsFixture();
const base = '/api/admin/student-verifications';
const queue = base + '?reviewable=true';
const review = base + '/' + randomUUID() + '/review';
const body = { status: 'REJECTED', rejectionReason: 'Test' };

beforeEach(() => {
  jest.replaceProperty(config, 'adminRecords', records.access);
  jest.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('enables internal access only for an explicit, isolated environment and key', () => {
  const key = records.access.key
    .export({ type: 'spki', format: 'pem' })
    .toString();
  const env = { ADMIN_RECORDS_PUBLIC_KEY: key, NODE_ENV: 'production' };
  expect(readAdminRecords({})).toBeUndefined();
  expect(() => readAdminRecords(env)).toThrow();
  expect(() => readAdminRecords({ ...env, DEPLOY_ENV: 'prod' })).toThrow();
  expect(() =>
    readAdminRecords({
      ...env,
      DEPLOY_ENV: 'dev',
      STUDENT_VERIFICATION_REVIEWER_IDS: randomUUID(),
    }),
  ).toThrow();
  expect(readAdminRecords({ ...env, DEPLOY_ENV: 'dev' })?.target).toBe('dev');
});

it('rejects a public session, another server, expired grants and mismatched claims', async () => {
  const invalid = [
    'Bearer ' +
      jwt.sign({ sub: randomUUID(), roles: ['ADMIN'] }, config.jwtSecret),
    recordsFixture().sign(queue),
    ...[
      { exp: 1 },
      { exp: Math.floor(Date.now() / 1000) + 500 },
      { sub: 'email@example.invalid' },
      { iss: 'epolia-admin:dev' },
      { aud: 'epolia-back:dev' },
      { scope: 'PROJECT' },
      { method: 'PATCH' },
      { path: base },
      { jti: 'invalid' },
    ].map((c) => records.sign(queue, undefined, c)),
  ];
  for (const token of invalid) {
    await request(app).get(queue).set('Authorization', token).expect(401);
  }
  expect(JSON.stringify(jest.mocked(console.info).mock.calls)).not.toMatch(
    /Bearer|example.invalid/,
  );
});

it('binds a decision to one record and payload and never accepts extra operations', async () => {
  const proof = records.sign(review, body);
  await request(app)
    .patch(review)
    .set('Authorization', proof)
    .send({ ...body, rejectionReason: 'Other' })
    .expect(401);
  await request(app)
    .patch(base + '/' + randomUUID() + '/review')
    .set('Authorization', proof)
    .send(body)
    .expect(401);
  for (const path of [
    base,
    base + '/renewals',
    base + '/' + randomUUID(),
    queue + '&status=APPROVED',
  ]) {
    await request(app)
      .get(path)
      .set('Authorization', records.sign(path))
      .expect(403);
  }
  const extra = { ...body, reviewedByUserId: randomUUID() };
  const id = randomUUID();
  await request(app)
    .patch(review)
    .set('Authorization', records.sign(review, extra, { jti: id }))
    .send(extra)
    .expect(403);
  expect(console.info).toHaveBeenLastCalledWith('Student records', {
    requestId: id,
    status: 403,
  });
});

it('keeps hosted suggestions closed during records rollout and key removal', async () => {
  jest.replaceProperty(config, 'nodeEnv', 'production');
  jest.replaceProperty(config, 'adminRecords', {
    ...records.access,
    target: 'dev',
  });
  jest.replaceProperty(config, 'adminSuggestionsEnabled', false);
  const path = '/api/admin/student-specialty-suggestions';
  const review = path + '/' + randomUUID() + '/decision';
  await request(app).get(path).expect(503);
  await request(app).post(review).send({}).expect(503);
  jest.replaceProperty(config, 'adminSuggestionsEnabled', true);
  await request(app).get(path).expect(401);
  jest.replaceProperty(config, 'adminRecords', undefined);
  await request(app).get(path).expect(503);
  await request(app).post(review).send({}).expect(503);
});
