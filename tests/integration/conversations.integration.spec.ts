import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import * as eligibility from '@/modules/students/eligibility';
import { certificateRenewalDates } from '@/modules/students/verifications/student-verification-validity';
import { prisma } from '@/prisma/client';
import {
  directoryStudent,
  removeDirectoryStudents,
} from '@root/tests/integration/directory-fixtures';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);
const database = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
const path = '/api/conversations';
const customers: string[] = [];

async function customer() {
  const { id } = await prisma.user.create({
    data: {
      birthDate: new Date('2000-01-01'),
      emailVerifiedAt: new Date(),
      roles: { create: { role: 'CUSTOMER' } },
      profile: { create: { firstName: 'Alex', lastName: 'Private' } },
    },
  });
  customers.push(id);
  return id;
}

// A token's role claim may be stale. The database decides which inboxes exist.
function auth(id: string) {
  return (
    'Bearer ' + jwt.sign({ sub: id, roles: ['CUSTOMER'] }, config.jwtSecret)
  );
}

function open(userId: string, studentId: string) {
  return request(app)
    .post(path)
    .set('Authorization', auth(userId))
    .send({ studentId });
}

function read(userId: string, role: string, id?: string) {
  return request(app)
    .get(id ? path + '/' + id : path)
    .set('Authorization', auth(userId))
    .query({ role });
}

database('Private conversation inboxes', () => {
  afterEach(async () => {
    await prisma.conversation.deleteMany({
      where: { customerUserId: { in: customers } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: customers.splice(0) } },
    });
    await removeDirectoryStudents();
  });
  afterAll(() => prisma.$disconnect());

  it('only counts new conversations and grants the last place once per customer', async () => {
    const owner = await customer();
    const students: string[] = [];
    for (let index = 0; index < 11; index++) {
      students.push((await directoryStudent('Lena')).id);
    }
    await prisma.conversation.createMany({
      data: students.slice(0, 9).map((studentId) => ({
        customerUserId: owner,
        studentId,
      })),
    });

    await open(owner, randomUUID()).expect(404);
    const results = await Promise.all(
      students.slice(9).map((id) => open(owner, id)),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 429]);
    const refused = results.findIndex((result) => result.status === 429);
    const limited = results[refused];
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(limited.headers['retry-after']).toBe(
      String(limited.body.retryAfterSeconds),
    );
    expect(
      await prisma.conversation.count({ where: { customerUserId: owner } }),
    ).toBe(10);

    await open(owner, students[0]).expect(200);
    const target = students[9 + refused];
    await open(await customer(), target).expect(200);
    await prisma.conversation.updateMany({
      where: { customerUserId: owner, studentId: students[0] },
      data: { createdAt: new Date(Date.now() - 3_601_000) },
    });
    await open(owner, target).expect(200);
  });

  it('creates one thread on concurrent requests and never bumps it on reopen', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    const [first, second] = await Promise.all([
      open(owner, id).expect(200),
      open(owner, id).expect(200),
    ]);
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.body).toEqual({
      id: expect.any(String),
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      counterpart: { role: 'STUDENT', firstName: 'Lena' },
      status: 'OPEN',
    });
    expect(second.body).toEqual(first.body);
    expect((await open(owner, id).expect(200)).body).toEqual(first.body);
    expect((await read(owner, 'CUSTOMER').expect(200)).body).toEqual({
      items: [],
      nextCursor: null,
    });
    const studentView = await read(id, 'STUDENT', first.body.id).expect(200);
    expect(studentView.body).toEqual({
      ...first.body,
      counterpart: { role: 'CUSTOMER', firstName: 'Alex' },
    });
    expect((await read(id, 'STUDENT').expect(200)).body.items).toEqual([]);
    const sent = await request(app)
      .post(path + '/' + first.body.id + '/messages')
      .query({ role: 'CUSTOMER' })
      .set('Authorization', auth(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ content: 'First' })
      .expect(200);
    for (const [userId, role] of [
      [id, 'STUDENT'],
      [owner, 'CUSTOMER'],
    ]) {
      expect((await read(userId, role).expect(200)).body.items).toMatchObject([
        { id: first.body.id, preview: { text: 'First' } },
      ]);
    }
    await request(app)
      .delete(path + '/' + first.body.id + '/messages/' + sent.body.id)
      .query({ role: 'CUSTOMER' })
      .set('Authorization', auth(owner))
      .expect(204);
    expect((await read(id, 'STUDENT').expect(200)).body.items).toMatchObject([
      { id: first.body.id, preview: { withdrawn: true } },
    ]);
  });

  it('limits previews to the last message of each visible thread in the selected inbox', async () => {
    const owner = await customer();
    const student = await directoryStudent('Lena');
    const other = await directoryStudent('Lou');
    const { body: first } = await open(owner, student.id).expect(200);
    const { body: second } = await open(owner, other.id).expect(200);
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const createdAt = new Date();
    const text = '🙂'.repeat(120);
    await prisma.message.createMany({
      data: [
        {
          conversationId: first.id,
          senderUserId: student.id,
          id: high,
          content: text + 'private tail',
          createdAt,
        },
        {
          conversationId: first.id,
          senderUserId: owner,
          id: low,
          content: 'Previous',
          createdAt,
        },
        {
          conversationId: second.id,
          senderUserId: owner,
          content: 'Hello\nthere',
          createdAt,
        },
      ],
    });

    const page = await read(owner, 'CUSTOMER').query({ limit: 1 }).expect(200);
    expect(page.headers['cache-control']).toBe('private, no-store');
    const next = await read(owner, 'CUSTOMER')
      .query({ cursor: page.body.nextCursor, limit: 1 })
      .expect(200);
    expect([...page.body.items, ...next.body.items]).toEqual(
      expect.arrayContaining([
        {
          ...first,
          preview: { withdrawn: false, mine: false, text: text + '…' },
        },
        {
          ...second,
          preview: { withdrawn: false, mine: true, text: 'Hello there' },
        },
      ]),
    );
    expect((await read(student.id, 'STUDENT')).body.items[0].preview).toEqual({
      withdrawn: false,
      mine: true,
      text: text + '…',
    });
    expect((await read(owner, 'CUSTOMER', first.id)).body).toEqual(first);
    const latest = await request(app)
      .get(path + '/' + first.id + '/messages')
      .query({ role: 'CUSTOMER' })
      .set('Authorization', auth(owner))
      .expect(200);
    expect(latest.body.conversation).toEqual({
      ...first,
      preview: { withdrawn: false, mine: false, text: text + '…' },
    });
    expect(latest.body.items.at(-1).id).toBe(high);
    expect((await read(await customer(), 'CUSTOMER')).body.items).toEqual([]);
    const prefix = '🙂'.repeat(119);
    for (const ending of ['👩🏽‍💻', 'e\u0301']) {
      await prisma.message.update({
        where: { id: high },
        data: { content: prefix + ending },
      });
      expect(
        (await read(student.id, 'STUDENT')).body.items[0].preview.text,
      ).toBe(prefix + '…');
    }
    await prisma.message.update({
      where: { id: high },
      data: { deletedAt: new Date() },
    });
    for (const [id, role] of [
      [owner, 'CUSTOMER'],
      [student.id, 'STUDENT'],
    ]) {
      const list = await read(id, role).expect(200);
      expect(
        list.body.items.find((row: { id: string }) => row.id === first.id)
          .preview,
      ).toEqual({ withdrawn: true });
      expect(list.text).not.toContain('Previous');
      expect(list.text).not.toContain('private tail');
    }
  });

  it('omits previews when the identity disappears or exchanges are suspended', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    const { body } = await open(owner, id).expect(200);
    await prisma.message.create({
      data: {
        conversationId: body.id,
        senderUserId: owner,
        content: 'Private',
      },
    });
    for (const status of ['DRAFT', 'SUSPENDED'] as const) {
      await prisma.studentProfile.update({
        where: { userId: id },
        data: { status },
      });
      const page = await read(owner, 'CUSTOMER').expect(200);
      expect(page.body.items[0]).not.toHaveProperty('preview');
      expect(page.text).not.toContain('Private');
    }
  });

  it('finds a thread created before a withdrawal while waiting for the profile lock', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    const threadId = randomUUID();
    const lock = eligibility.lockStudentProfile;
    // Force the other opening and withdrawal to commit between the first read and the lock.
    const pending = jest
      .spyOn(eligibility, 'lockStudentProfile')
      .mockImplementationOnce(async (tx, studentId) => {
        await prisma.conversation.create({
          data: { id: threadId, customerUserId: owner, studentId },
        });
        await prisma.studentProfile.update({
          where: { userId: studentId },
          data: { status: 'DRAFT' },
        });
        return lock(tx, studentId);
      });
    try {
      const result = await open(owner, id).expect(200);
      expect(result.body.id).toBe(threadId);
      expect(result.body.counterpart.firstName).toBeNull();
    } finally {
      pending.mockRestore();
    }
    await open(await customer(), id).expect(404);
  });

  it('hides other conversations even from a signed-in user who knows the id', async () => {
    const owner = await customer();
    const outsider = await customer();
    const student = await directoryStudent('Lena');
    const { body } = await open(owner, student.id).expect(200);
    const missing = await read(outsider, 'CUSTOMER', randomUUID()).expect(404);
    expect(missing.body).toEqual({
      status: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: expect.stringContaining('Return to your inbox'),
    });
    expect(
      (await read(outsider, 'CUSTOMER', body.id).expect(404)).body,
    ).toEqual(missing.body);
    expect((await read(outsider, 'CUSTOMER').expect(200)).body.items).toEqual(
      [],
    );
    await read(outsider, 'STUDENT', body.id).expect(403);
    await open(student.id, owner).expect(403);
    await prisma.user.update({
      where: { id: owner },
      data: { emailVerifiedAt: null },
    });
    await open(owner, student.id).expect(403);
    await read(owner, 'CUSTOMER', body.id).expect(403);
  });

  it('separates both inboxes of the same account and checks current roles', async () => {
    const dual = await directoryStudent('Lena');
    customers.push(dual.id);
    const other = await directoryStudent('Lou');
    const owner = await customer();
    await prisma.userRoleAssignment.create({
      data: { userId: dual.id, role: 'CUSTOMER' },
    });
    const received = await open(owner, dual.id).expect(200);
    const initiated = await open(dual.id, other.id).expect(200);
    await open(dual.id, dual.id.toUpperCase()).expect(400);
    await read(dual.id, 'STUDENT', initiated.body.id).expect(404);
    await read(dual.id, 'CUSTOMER', received.body.id).expect(404);
    expect((await read(dual.id, 'CUSTOMER').expect(200)).body.items).toEqual(
      [],
    );
    expect((await read(dual.id, 'STUDENT').expect(200)).body.items).toEqual([]);
    await prisma.message.createMany({
      data: [
        {
          conversationId: received.body.id,
          senderUserId: owner,
          content: 'Only student',
        },
        {
          conversationId: initiated.body.id,
          senderUserId: dual.id,
          content: 'Only customer',
        },
      ],
    });
    expect(
      (await read(dual.id, 'STUDENT')).body.items.map((row) => row.preview),
    ).toEqual([{ withdrawn: false, mine: false, text: 'Only student' }]);
    expect(
      (await read(dual.id, 'CUSTOMER')).body.items.map((row) => row.preview),
    ).toEqual([{ withdrawn: false, mine: true, text: 'Only customer' }]);
    await prisma.studentProfile.update({
      where: { userId: dual.id },
      data: { status: 'SUSPENDED' },
    });
    expect(
      (await read(dual.id, 'CUSTOMER', initiated.body.id)).body.status,
    ).toBe('OPEN');
    expect((await read(owner, 'CUSTOMER', received.body.id)).body.status).toBe(
      'EXCHANGES_SUSPENDED',
    );
    await prisma.userRoleAssignment.delete({
      where: { userId_role: { userId: dual.id, role: 'CUSTOMER' } },
    });
    await read(dual.id, 'CUSTOMER', initiated.body.id).expect(403);
    await open(dual.id, other.id).expect(403);
  });

  it('rejects unknown, unpublished and unverified profiles with the same response', async () => {
    const owner = await customer();
    const legacy = await directoryStudent(null);
    const unverified = await directoryStudent('Lena', false);
    const missing = await open(owner, randomUUID()).expect(404);
    expect(missing.body).toEqual({
      status: 404,
      code: 'STUDENT_PROFILE_NOT_FOUND',
      message: expect.stringContaining('Return to the directory'),
    });
    for (const studentId of [legacy.id, unverified.id]) {
      expect((await open(owner, studentId).expect(404)).body).toEqual(
        missing.body,
      );
    }
    expect((await read(owner, 'CUSTOMER')).body.items).toEqual([]);
  });

  it('keeps both views after withdrawal without exposing the private student name', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    const { body } = await open(owner, id).expect(200);
    await prisma.studentProfile.update({
      where: { userId: id },
      data: { status: 'DRAFT' },
    });
    const outsider = await customer();
    const missing = await open(outsider, randomUUID()).expect(404);
    expect((await open(outsider, id).expect(404)).body).toEqual(missing.body);
    const reopened = await open(owner, id).expect(200);
    expect(reopened.body).toEqual({
      ...body,
      counterpart: { role: 'STUDENT', firstName: null },
    });
    expect((await read(id, 'STUDENT', body.id).expect(200)).body.status).toBe(
      'OPEN',
    );
  });

  it('respects the renewal grace period and keeps a thread when coverage ends', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    async function expire(daysAgo: number) {
      const validUntil = new Date(Date.now() - daysAgo * 86400000);
      await prisma.studentVerification.updateMany({
        where: { studentId: id },
        data: {
          validFrom: new Date(Date.now() - 150 * 86400000),
          validUntil,
          ...certificateRenewalDates(validUntil),
        },
      });
    }
    await expire(5);
    const { body } = await open(owner, id).expect(200);
    await expire(60);
    await open(await customer(), id).expect(404);
    expect(
      (await read(owner, 'CUSTOMER', body.id).expect(200)).body.status,
    ).toBe('OPEN');
    expect((await read(id, 'STUDENT', body.id).expect(200)).body.status).toBe(
      'OPEN',
    );
  });

  it('distinguishes a suspended account from deletion, without disclosing a reason', async () => {
    const owner = await customer();
    const { id } = await directoryStudent('Lena');
    const { body } = await open(owner, id).expect(200);
    await prisma.message.create({
      data: {
        conversationId: body.id,
        senderUserId: owner,
        content: 'Private',
      },
    });
    await prisma.user.update({ where: { id }, data: { status: 'SUSPENDED' } });
    await read(id, 'STUDENT', body.id).expect(403);
    await open(await customer(), id).expect(404);
    const suspended = await read(owner, 'CUSTOMER', body.id).expect(200);
    expect(suspended.body).toEqual({
      ...body,
      status: 'ACCOUNT_SUSPENDED',
      counterpart: { role: 'STUDENT', firstName: null },
    });
    await prisma.user.update({ where: { id }, data: { status: 'DELETED' } });
    const deleted = await read(owner, 'CUSTOMER').expect(200);
    expect(deleted.body.items).toEqual([
      { ...suspended.body, status: 'UNAVAILABLE' },
    ]);
  });

  it('shows only a participant the status of an unavailable customer', async () => {
    const owner = await customer();
    const student = await directoryStudent('Lena');
    const outsider = await directoryStudent('Lou');
    const { body } = await open(owner, student.id).expect(200);
    await prisma.message.create({
      data: {
        conversationId: body.id,
        senderUserId: owner,
        content: 'Private',
      },
    });
    await prisma.user.update({
      where: { id: owner },
      data: { status: 'SUSPENDED' },
    });
    await read(outsider.id, 'STUDENT', body.id).expect(404);
    await open(owner, student.id).expect(403);
    const suspended = await read(student.id, 'STUDENT', body.id).expect(200);
    expect(suspended.body).toEqual({
      ...body,
      status: 'ACCOUNT_SUSPENDED',
      counterpart: { role: 'CUSTOMER', firstName: null },
    });
    await prisma.user.update({
      where: { id: owner },
      data: { status: 'DELETED' },
    });
    const deleted = await read(student.id, 'STUDENT').expect(200);
    expect(deleted.body.items).toEqual([
      { ...suspended.body, status: 'UNAVAILABLE' },
    ]);
  });

  it('paginates by activity and breaks ties without duplicates', async () => {
    const owner = await customer();
    const ids: string[] = [];
    for (const name of ['Lena', 'Lou', 'Jules']) {
      const student = await directoryStudent(name);
      const { body } = await open(owner, student.id).expect(200);
      ids.push(body.id);
    }
    await prisma.message.createMany({
      data: ids.map((conversationId) => ({
        conversationId,
        senderUserId: owner,
        content: 'Hello',
      })),
    });
    // A newer empty conversation must not take a place on either page.
    await open(owner, (await directoryStudent('Emma')).id).expect(200);
    const [latest, ...tied] = ids;
    await prisma.conversation.updateMany({
      where: { id: { in: tied } },
      data: { updatedAt: new Date('2025-01-01') },
    });
    const first = await read(owner, 'CUSTOMER').query({ limit: 2 }).expect(200);
    expect(first.body.items.map((item) => item.id)).toEqual([
      latest,
      tied.sort()[1],
    ]);
    const cursor = first.body.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    const last = await read(owner, 'CUSTOMER')
      .query({ cursor, limit: 2 })
      .expect(200);
    expect(last.body.items).toMatchObject([{ id: tied[0] }]);
    expect(last.body.nextCursor).toBeNull();
    const outsider = await customer();
    expect(
      (await read(outsider, 'CUSTOMER').query({ cursor })).body.items,
    ).toEqual([]);
  });

  it('rejects invalid roles, identifiers, pagination and spoofed participant fields', async () => {
    const id = await customer();
    await request(app).get(path).set('Authorization', auth(id)).expect(400);
    await read(id, 'ADMIN').expect(400);
    await read(id, 'CUSTOMER', 'bad-id').expect(400);
    await open(id, 'bad-id').expect(400);
    await request(app)
      .post(path)
      .set('Authorization', auth(id))
      .send({ studentId: randomUUID(), customerUserId: randomUUID() })
      .expect(400);
    for (const params of [
      { limit: 0 },
      { limit: 51 },
      { limit: '1.2' },
      { cursor: 'bad' },
      { cursor: '2025-02-31T00:00:00.000Z_' + randomUUID() },
    ]) {
      const invalid = await read(id, 'CUSTOMER').query(params).expect(400);
      expect(invalid.body).toEqual({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Refresh your inbox and try again.',
      });
    }
  });
});
