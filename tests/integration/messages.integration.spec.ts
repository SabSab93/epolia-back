import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { config } from '@/config/env';
import { apiRateLimit } from '@/middlewares/rate-limit.middleware';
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
const inbox = '/api/conversations';
const threads: string[] = [];

function auth(id: string) {
  return (
    'Bearer ' + jwt.sign({ sub: id, roles: ['CUSTOMER'] }, config.jwtSecret)
  );
}

async function pair() {
  const { id: customer } = await directoryStudent('Lou');
  const { id: student } = await directoryStudent('Lena');
  await prisma.userRoleAssignment.create({
    data: { userId: customer, role: 'CUSTOMER' },
  });
  const { id } = await prisma.conversation.create({
    data: { customerUserId: customer, studentId: student },
  });
  threads.push(id);
  function as(userId: string, role: string, threadId = id) {
    const path = inbox + '/' + threadId + '/messages';
    const headers = { Authorization: auth(userId) };
    return {
      send: (content: string, key: string = randomUUID()) =>
        request(app)
          .post(path)
          .query({ role })
          .set(headers)
          .set('Idempotency-Key', key)
          .send({ content }),
      list: () => request(app).get(path).query({ role }).set(headers),
      read: (key: string) =>
        request(app)
          .get(path + '/' + key)
          .query({ role })
          .set(headers),
      withdraw: (key: string) =>
        request(app)
          .delete(path + '/' + key)
          .query({ role })
          .set(headers),
    };
  }
  return {
    customer,
    student,
    id,
    path: inbox + '/' + id + '/messages',
    as,
    owner: as(customer, 'CUSTOMER'),
    recipient: as(student, 'STUDENT'),
  };
}

database('Private conversation messages', () => {
  afterEach(async () => {
    // All Supertest accounts share one loopback address. Isolate independent scenarios.
    await apiRateLimit.resetKey('127.0.0.1');
    await prisma.conversation.deleteMany({
      where: { id: { in: threads.splice(0) } },
    });
    await removeDirectoryStudents();
  });
  afterAll(() => prisma.$disconnect());

  it('shares the sending limit across roles, including withdrawn messages but not retries', async () => {
    const { owner, recipient, customer, as } = await pair();
    const other = await pair();
    const second = await prisma.conversation.create({
      data: { customerUserId: other.customer, studentId: customer },
    });
    threads.push(second.id);
    await prisma.message.create({
      data: {
        conversationId: second.id,
        senderUserId: other.customer,
        content: 'Question',
      },
    });
    await prisma.message.createMany({
      data: Array.from({ length: 28 }, () => ({
        conversationId: second.id,
        senderUserId: customer,
        content: 'Answer',
      })),
    });
    const first = await owner.send('First').expect(200);
    await recipient.send('Reply').expect(200);
    await owner.withdraw(first.body.id).expect(204);
    const senders = [owner, as(customer, 'STUDENT', second.id)];
    const results = await Promise.all(
      senders.map((sender) => sender.send('Next')),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 429]);
    const limited = results.find((result) => result.status === 429)!;
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(limited.headers['retry-after']).toBe(
      String(limited.body.retryAfterSeconds),
    );
    expect(
      await prisma.message.count({ where: { senderUserId: customer } }),
    ).toBe(30);

    const index = results.findIndex((result) => result.status === 200);
    const sent = results[index].body;
    const retry = await senders[index].send('Next', sent.id).expect(200);
    expect(retry.body).toEqual(sent);
    expect(
      (await owner.send('First', first.body.id).expect(200)).body.content,
    ).toBeNull();
    await as(other.customer, 'CUSTOMER').send('Third party').expect(404);
    await recipient.send('Another reply').expect(200);
    await senders[index].withdraw(sent.id).expect(204);
    await owner.send('Still limited').expect(429);
    await prisma.message.update({
      where: { id: first.body.id },
      data: { createdAt: new Date(Date.now() - 61_000) },
    });
    await owner.send('After the window').expect(200);
    expect(
      await prisma.message.count({ where: { senderUserId: customer } }),
    ).toBe(31);
  });

  it('refuses a revoked session on all routes without affecting the other participant', async () => {
    const { id, customer, student, owner, recipient } = await pair();
    const message = await owner.send('Question').expect(200);
    await prisma.user.update({
      where: { id: customer },
      data: { sessionVersion: { increment: 1 } },
    });
    const header = { Authorization: auth(customer) };
    await request(app)
      .post(inbox)
      .set(header)
      .send({ studentId: student })
      .expect(401);
    await request(app)
      .get(inbox)
      .set(header)
      .query({ role: 'CUSTOMER' })
      .expect(401);
    await request(app)
      .get(inbox + '/' + id)
      .set(header)
      .query({ role: 'CUSTOMER' })
      .expect(401);
    await owner.list().expect(401);
    await owner.read(message.body.id).expect(401);
    await owner.send('Question', message.body.id).expect(401);
    await owner.send('Another').expect(401);
    await owner.withdraw(message.body.id).expect(401);
    expect(
      (await recipient.read(message.body.id).expect(200)).body.content,
    ).toBe('Question');
  });

  it('keeps message text and private identifiers out of error logs and responses', async () => {
    const { id, owner, customer } = await pair();
    const content = 'Meet me\n    at the private address';
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = jest
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error(content));
    try {
      const result = await owner.send(content).expect(500);
      expect(log).toHaveBeenCalled();
      failure.mockRejectedValueOnce(new Error(content));
      const list = await request(app)
        .get(inbox)
        .query({ role: 'CUSTOMER' })
        .set('Authorization', auth(customer))
        .expect(500);
      const output = JSON.stringify(log.mock.calls) + result.text + list.text;
      expect(output).not.toContain('Meet me');
      expect(output).not.toContain('private address');
      expect(output).not.toContain(id);
    } finally {
      failure.mockRestore();
      log.mockRestore();
    }
  });

  it('saves one message across concurrent retries and only bumps the inbox for new sends', async () => {
    const { owner, recipient, customer, id } = await pair();
    const key = randomUUID();
    const content = 'Private question';
    const [first, retry] = await Promise.all([
      owner.send(content, key).expect(200),
      owner.send(content, key).expect(200),
    ]);
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.body).toEqual({
      id: key,
      content,
      mine: true,
      createdAt: expect.any(String),
      deletedAt: null,
      withdrawUntil: expect.any(String),
    });
    expect(
      Date.parse(first.body.withdrawUntil) - Date.parse(first.body.createdAt),
    ).toBe(900000);
    expect(retry.body).toEqual(first.body);
    expect(await prisma.message.count({ where: { conversationId: id } })).toBe(
      1,
    );
    expect((await recipient.read(key).expect(200)).body).toEqual({
      ...first.body,
      mine: false,
      withdrawUntil: null,
    });
    await owner.send('Changed text', key).expect(409);
    await recipient.send('Another author', key).expect(409);
    const reply = await recipient.send('Private reply').expect(200);
    expect((await owner.send(content, key).expect(200)).body).toEqual(
      first.body,
    );
    const page = await request(app)
      .get(inbox)
      .query({ role: 'CUSTOMER' })
      .set('Authorization', auth(customer))
      .expect(200);
    expect(page.body.items[0].updatedAt).toBe(reply.body.createdAt);
    expect(page.body.items[0].preview).toEqual({
      withdrawn: false,
      mine: false,
      text: 'Private reply',
    });
    expect(page.text).not.toContain(content);
    expect(page.text).not.toContain(reply.body.id);
    expect(page.text).not.toContain(customer);
    await recipient.withdraw(reply.body.id).expect(204);
    const removed = await request(app)
      .get(inbox)
      .query({ role: 'CUSTOMER' })
      .set('Authorization', auth(customer))
      .expect(200);
    expect(removed.body.items[0].preview).toEqual({ withdrawn: true });
    expect(removed.text).not.toContain('Private');
    expect((await owner.list().expect(200)).body.items).toHaveLength(2);
  });

  it('keeps message reads, sends, withdrawals and cursors in the selected inbox and thread', async () => {
    const { owner, recipient, as, customer } = await pair();
    const other = await pair();
    const { body } = await owner.send('Private').expect(200);
    for (const actor of [
      as(customer, 'STUDENT'),
      as(other.customer, 'CUSTOMER'),
    ]) {
      await actor.list().expect(404);
      await actor.read(body.id).expect(404);
      await actor.send('Hello').expect(404);
      await actor.withdraw(body.id).expect(404);
    }
    await recipient.withdraw(body.id).expect(404);
    await other.owner.read(body.id).expect(404);
    await other.owner.list().query({ cursor: body.id }).expect(400);
    expect(
      (await other.owner.send('Other thread', body.id).expect(409)).body.code,
    ).toBe('MESSAGE_CONFLICT');
    await prisma.userRoleAssignment.deleteMany({
      where: { userId: customer, role: 'CUSTOMER' },
    });
    await owner.list().expect(403);
    await recipient.send('No longer a pair').expect(403);
  });

  it('accepts only plain text and a fresh send key, counting Unicode code points', async () => {
    const { owner, path, customer } = await pair();
    for (const value of ['   ', '\0', '\uD800', '🙂'.repeat(2001)])
      await owner.send(value).expect(400);
    for (const body of [
      { content: 'Hi', senderUserId: customer },
      { content: 42 },
      { file: 'report' },
    ]) {
      await request(app)
        .post(path)
        .set('Authorization', auth(customer))
        .query({ role: 'CUSTOMER' })
        .set('Idempotency-Key', randomUUID())
        .send(body)
        .expect(400);
    }
    await request(app)
      .post(path)
      .set('Authorization', auth(customer))
      .query({ role: 'CUSTOMER' })
      .send({ content: 'Hi' })
      .expect(400);
    await owner.send('Hi', 'invalid').expect(400);
    await owner.list().query({ limit: 51 }).expect(400);
    expect((await owner.list().expect(200)).body.items).toEqual([]);
    const text = '🙂'.repeat(2000);
    expect((await owner.send(text).expect(200)).body.content).toBe(text);
  });

  it('requires visible text to start a conversation and preserves emoji joiners', async () => {
    const { owner, recipient } = await pair();
    for (const text of [
      '\u2800',
      '\u200B',
      '\u200D',
      '\u2060',
      ' \u200B ',
      '\u0007',
      '\uFE0F',
      '\u200E\u200F',
    ]) {
      const error = await owner.send(text).expect(400);
      expect(error.body.code).toBe('INVALID_MESSAGE');
    }
    expect((await owner.list().expect(200)).body.items).toEqual([]);
    await recipient.send('Wait').expect(403);
    const braille = '⠁\u2800⠃';
    expect((await owner.send(braille).expect(200)).body.content).toBe(braille);
    const emoji = '👩‍💻';
    expect((await owner.send(emoji).expect(200)).body.content).toBe(emoji);
  });

  it('returns a consistent summary with the latest page, including a withdrawal followed by a new send', async () => {
    const { owner, id } = await pair();
    const empty = await owner.list().expect(200);
    expect(empty.body.conversation.id).toBe(id);
    expect(empty.body.conversation).not.toHaveProperty('preview');
    const sent = await owner.send('Removed text').expect(200);
    await owner.withdraw(sent.body.id).expect(204);
    const reply = await owner.send('Follow-up').expect(200);
    const latest = await owner.list().expect(200);
    expect(latest.text).not.toContain('Removed text');
    expect(latest.body.conversation).toMatchObject({
      id,
      updatedAt: reply.body.createdAt,
      preview: { withdrawn: false, mine: true, text: 'Follow-up' },
    });
    expect(latest.body.items.at(-1).id).toBe(reply.body.id);
    expect(latest.body.items[0].content).toBeNull();
  });

  it('masks a withdrawn message for both participants, including retries, without losing the original', async () => {
    const { owner, recipient } = await pair();
    const text = 'Only for the recipient';
    const { body } = await owner.send(text).expect(200);
    await owner.withdraw(body.id).expect(204);
    await owner.withdraw(body.id).expect(204);
    for (const actor of [owner, recipient]) {
      const read = await actor.read(body.id).expect(200);
      expect(read.body).toEqual({
        ...body,
        mine: actor === owner,
        deletedAt: expect.any(String),
        content: null,
        withdrawUntil: null,
      });
      const latest = await actor.list().expect(200);
      expect(latest.body.items).toEqual([read.body]);
      expect(latest.body.nextCursor).toBeNull();
      expect(latest.body.conversation.preview).toEqual({ withdrawn: true });
      expect(latest.text).not.toContain(text);
    }
    const retry = await owner.send(text, body.id).expect(200);
    expect(retry.body.content).toBeNull();
    expect(retry.text).not.toContain(text);
    const changed = await owner.send('New draft', body.id).expect(200);
    expect(changed.body).toEqual(retry.body);
    expect(
      (await prisma.message.findUniqueOrThrow({ where: { id: body.id } }))
        .content,
    ).toBe(text);
    await recipient.send('Wait').expect(403);
    await owner.send('Restart').expect(200);
  });

  it('enforces the withdrawal deadline on the server', async () => {
    const { owner } = await pair();
    const { body } = await owner.send('Earlier message').expect(200);
    await prisma.message.update({
      where: { id: body.id },
      data: { createdAt: new Date(Date.now() - 900000) },
    });
    expect((await owner.withdraw(body.id).expect(409)).body.code).toBe(
      'WITHDRAWAL_EXPIRED',
    );
    expect((await owner.read(body.id).expect(200)).body.content).toBe(
      'Earlier message',
    );
  });

  it('checks first contact again when the last visible message is withdrawn', async () => {
    const { owner, recipient, student } = await pair();
    await recipient.send('First').expect(403);
    const { body } = await owner.send('Hello').expect(200);
    await prisma.studentProfile.update({
      where: { userId: student },
      data: { status: 'DRAFT' },
    });
    const reply = await recipient.send('Hi').expect(200);
    await owner.withdraw(body.id).expect(204);
    const followUp = await owner.send('Still active').expect(200);
    await owner.withdraw(followUp.body.id).expect(204);
    await recipient.withdraw(reply.body.id).expect(204);
    await owner.send('New contact').expect(404);
    await recipient.send('No new contact').expect(403);
  });

  it('rechecks coverage on an empty thread but keeps earlier exchanges open', async () => {
    const active = await pair();
    const empty = await pair();
    await active.owner.send('Question').expect(200);
    const validUntil = new Date(Date.now() - 60 * 86400000);
    await prisma.studentVerification.updateMany({
      where: { studentId: { in: [active.student, empty.student] } },
      data: {
        validFrom: new Date(Date.now() - 150 * 86400000),
        validUntil,
        ...certificateRenewalDates(validUntil),
      },
    });
    await empty.owner.send('Question').expect(404);
    await active.recipient.send('Reply').expect(200);
  });

  it('keeps a pending report private and only stops sending after suspension', async () => {
    const { owner, recipient, customer, student } = await pair();
    const first = await owner.send('First question').expect(200);
    const report = await prisma.userReport.create({
      data: {
        reporterUserId: student,
        reportedUserId: customer,
        reason: 'Private report reason',
        status: 'PENDING',
      },
    });
    try {
      await recipient.read(first.body.id).expect(200);
      const reply = await recipient.send('Reply').expect(200);
      await owner.read(reply.body.id).expect(200);
      await owner.send('Thank you').expect(200);
      expect((await owner.list().expect(200)).text).not.toContain(
        report.reason,
      );

      await prisma.user.update({
        where: { id: customer },
        data: { status: 'SUSPENDED' },
      });
      await owner.list().expect(403);
      await owner.send('Blocked').expect(403);
      await recipient.send('Blocked').expect(403);
      await recipient.read(first.body.id).expect(200);
    } finally {
      await prisma.userReport.delete({ where: { id: report.id } });
    }
  });

  it('blocks new sends after moderation or account loss while preserving the other inbox', async () => {
    const { owner, recipient, student } = await pair();
    const { body } = await owner.send('Earlier message').expect(200);
    await prisma.studentProfile.update({
      where: { userId: student },
      data: { status: 'SUSPENDED' },
    });
    await owner.send('Blocked').expect(403);
    await recipient.send('Blocked').expect(403);
    await prisma.studentProfile.update({
      where: { userId: student },
      data: { status: 'VISIBLE' },
    });
    for (const status of ['SUSPENDED', 'DELETED'] as const) {
      await prisma.user.update({ where: { id: student }, data: { status } });
      await owner.send('Blocked').expect(403);
      await owner.read(body.id).expect(200);
      await recipient.list().expect(403);
    }
  });

  it('keeps a consistent thread when a reply and the last withdrawal overlap', async () => {
    const { owner, recipient, student } = await pair();
    const first = await owner.send('First').expect(200);
    await prisma.studentProfile.update({
      where: { userId: student },
      data: { status: 'DRAFT' },
    });
    const [, reply] = await Promise.all([
      owner.withdraw(first.body.id).expect(204),
      recipient.send('Reply'),
    ]);
    // The reply can precede the withdrawal or arrive after the thread becomes empty.
    expect([200, 403]).toContain(reply.status);
    const listed = await owner.list().expect(200);
    expect(listed.body.items.map((item) => item.content)).toEqual(
      reply.status === 200 ? [null, 'Reply'] : [null],
    );
    await owner.send('Next').expect(reply.status === 200 ? 200 : 404);
  });

  it('allows a reply when the only visible message is on an older page', async () => {
    const { owner, recipient, customer, id } = await pair();
    const start = Date.now() - 60000;
    await prisma.message.createMany({
      data: Array.from({ length: 21 }, (_, position) => ({
        conversationId: id,
        senderUserId: customer,
        content: 'Earlier',
        createdAt: new Date(start + position),
        deletedAt: position === 0 ? null : new Date(),
      })),
    });
    const recent = await recipient.list().expect(200);
    expect(recent.body.items.map((item) => item.content)).toEqual(
      Array(20).fill(null),
    );
    expect(recent.body.nextCursor).not.toBeNull();
    await recipient.send('Reply to the earlier question').expect(200);
    expect((await owner.list().expect(200)).body.items.at(-1).content).toBe(
      'Reply to the earlier question',
    );
  });

  it('orders ties deterministically across pages even after a new send and withdrawal of the cursor', async () => {
    const { owner, customer, id } = await pair();
    const ids = Array.from({ length: 4 }, () => randomUUID()).sort();
    const createdAt = new Date(Date.now() - 5000);
    await prisma.message.createMany({
      data: [ids[2], ids[0], ids[3], ids[1]].map((key) => ({
        id: key,
        conversationId: id,
        senderUserId: customer,
        content: 'Tied',
        createdAt,
      })),
    });
    const latest = await owner.list().query({ limit: 2 }).expect(200);
    expect(latest.body.items.map((item) => item.id)).toEqual(ids.slice(2));
    expect(latest.body.nextCursor).toBe(ids[2]);
    await owner.withdraw(ids[2]).expect(204);
    await owner.send('Newer').expect(200);
    const older = await owner
      .list()
      .query({ limit: 2, cursor: latest.body.nextCursor })
      .expect(200);
    expect(older.body.items.map((item) => item.id)).toEqual(ids.slice(0, 2));
    expect(older.body.nextCursor).toBeNull();
    expect(older.body).not.toHaveProperty('conversation');
  });
});
