import { randomUUID } from 'node:crypto';
import { UserRole } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { recordsFixture } from '@root/tests/students/records-fixture';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { sendEmail } from '@/modules/auth/email/email';
import * as adminAudit from '@/modules/admin-users/admin-audit';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);

jest.mock('@/modules/auth/email/email', () => ({ sendEmail: jest.fn() }));

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;
const path = '/api/student-specialty-suggestions';

describeDatabase('Private specialty suggestions', () => {
  const accounts: string[] = [];
  let student: Awaited<ReturnType<typeof createAccount>>;
  let catalogService: { id: string; domainId: string; label: string };

  async function createAccount(role: UserRole) {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        emailVerifiedAt: role === UserRole.ADMIN ? null : new Date(),
        birthDate: role === UserRole.ADMIN ? null : new Date('2000-01-01'),
        roles: { create: { role } },
        ...(role === UserRole.STUDENT
          ? { studentProfile: { create: {} } }
          : {}),
      },
    });
    accounts.push(id);
    return {
      id,
      token: jwt.sign({ sub: id, roles: [role] }, config.jwtSecret),
    };
  }

  function submit(token: string, values: Record<string, unknown> = {}) {
    return request(app)
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send({
        domainId: catalogService.domainId,
        name: 'Préparer un événement de quartier',
        description: 'Aide à la préparation, sur place.',
        ...values,
      });
  }

  beforeAll(async () => {
    const response = await request(app)
      .get('/api/education-catalog/candidates')
      .expect(200);
    const candidates = response.body as (typeof catalogService)[];
    const service = candidates.find(({ id }) => id === 'hors-cesu-166');
    if (!service)
      throw new Error('Test service absent from the migrated catalog');
    catalogService = service;
    expect(catalogService.domainId).toMatch(/^catalogue:/);
  });

  beforeEach(async () => {
    jest.mocked(sendEmail).mockReset().mockResolvedValue(undefined);
    student = await createAccount(UserRole.STUDENT);
  });

  afterEach(async () => {
    const userIds = accounts.splice(0);
    await prisma.adminAuditLog.deleteMany({
      where: { adminUserId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('records a pending request in the selected domain without changing saved services', async () => {
    const other = await createAccount(UserRole.STUDENT);
    const serviceReference = Number(
      catalogService.id.slice('hors-cesu-'.length),
    );
    await prisma.studentServiceChoice.create({
      data: { studentId: student.id, serviceReference },
    });

    const result = await submit(student.token, {
      name: '  Créer un support pour une fête  ',
      studentId: other.id,
      status: 'APPROVED',
    }).expect(201);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toMatchObject({
      domainId: catalogService.domainId,
      name: 'Créer un support pour une fête',
      status: 'PENDING',
    });
    expect(result.body).not.toHaveProperty('studentId');
    expect(
      await prisma.studentSpecialtySuggestion.findUnique({
        where: { id: result.body.id },
      }),
    ).toMatchObject({ studentId: student.id, status: 'PENDING' });
    expect(
      await prisma.studentServiceChoice.findMany({
        where: { studentId: student.id },
        select: { serviceReference: true },
      }),
    ).toEqual([{ serviceReference }]);
    expect(
      await prisma.studentProfile.findUnique({
        where: { userId: student.id },
        select: { status: true, serviceSelectionRevision: true },
      }),
    ).toEqual({ status: 'DRAFT', serviceSelectionRevision: 0 });
    expect(
      await prisma.nonCesuServiceCandidate.count({
        where: { label: result.body.name },
      }),
    ).toBe(0);
    await request(app).get(path).expect(404);
  });

  it('requires authentication and an active student role', async () => {
    await request(app).post(path).send({}).expect(401);
    const customer = await createAccount(UserRole.CUSTOMER);
    await submit(customer.token).expect(403);
  });

  it('rejects invalid fields, unknown domains and services already in the catalog', async () => {
    await submit(student.token, { domainId: randomUUID() }).expect(400);
    await submit(student.token, { description: ' ' }).expect(400);
    await submit(student.token, { name: 'x'.repeat(101) }).expect(400);
    const invalid = await submit(student.token, {
      description: 'Aide\u0000 à domicile',
    }).expect(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');
    await submit(student.token, {
      domainId: 'catalogue:' + randomUUID(),
    }).expect(404);
    const duplicate = await submit(student.token, {
      name: catalogService.label.toUpperCase(),
    }).expect(409);
    expect(duplicate.body.code).toBe('SPECIALTY_ALREADY_IN_CATALOG');
  });

  it('records a single row when the student submits the same name concurrently', async () => {
    const results = await Promise.all([
      submit(student.token, { name: 'Aide à la mise en page' }),
      submit(student.token, { name: ' AIDE  À la mise en page ' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(results.find(({ status }) => status === 409)?.body.code).toBe(
      'SPECIALTY_SUGGESTION_ALREADY_EXISTS',
    );
    expect(
      await prisma.studentSpecialtySuggestion.count({
        where: { studentId: student.id },
      }),
    ).toBe(1);
  });

  async function verifyStudentEmail() {
    const email = student.id + '@example.test';
    await prisma.user.update({
      where: { id: student.id },
      data: { email, emailVerifiedAt: new Date() },
    });
    return email;
  }

  function review(token: string, id: string, body: Record<string, unknown>) {
    return request(app)
      .post('/api/admin/student-specialty-suggestions/' + id + '/decision')
      .set('Authorization', 'Bearer ' + token)
      .send(body);
  }

  it('records who rejected the suggestion and e-mails the original author only once', async () => {
    const email = await verifyStudentEmail();
    const admin = await createAccount(UserRole.ADMIN);
    const suggestion = await submit(student.token, {
      name: ' Aide <b>à l’organisation</b> ',
    }).expect(201);
    const id = suggestion.body.id;

    await review(student.token, id, {
      status: 'REJECTED',
      reason: 'Hors périmètre',
    }).expect(403);
    await review(admin.token, id, { status: 'REJECTED', reason: ' ' }).expect(
      400,
    );
    const invalid = await review(admin.token, id, {
      status: 'REJECTED',
      reason: 'Hors\u0000 périmètre',
    }).expect(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');

    const pending = await request(app)
      .get('/api/admin/student-specialty-suggestions')
      .set('Authorization', 'Bearer ' + admin.token)
      .expect(200);
    expect(pending.body).toContainEqual(
      expect.objectContaining({
        id,
        studentId: student.id,
        domainId: catalogService.domainId,
      }),
    );
    expect(
      pending.body.find((row: { id: string }) => row.id === id),
    ).not.toHaveProperty('email');

    const decision = {
      status: 'REJECTED',
      reason: 'Ce service sort du périmètre retenu.',
    };
    const rejected = await review(admin.token, id, {
      ...decision,
      email: 'other@example.test',
      reviewedById: student.id,
    }).expect(200);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      reviewedById: admin.id,
      emailStatus: 'SENT',
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: email,
        text: expect.stringContaining(decision.reason),
        html: expect.stringContaining('&lt;b&gt;'),
      }),
      'specialty-suggestion-decision/' + id,
    );
    await review(admin.token, id, decision).expect(200);
    await review(admin.token, id, {
      ...decision,
      reason: 'Autre motif',
    }).expect(409);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('confirms addition only after the matching service exists in the catalog', async () => {
    const email = await verifyStudentEmail();
    const admin = await createAccount(UserRole.ADMIN);
    const name = 'Proposition test ' + randomUUID();
    const suggestion = await submit(student.token, { name }).expect(201);
    const source = await prisma.nonCesuServiceCandidate.findUniqueOrThrow({
      where: { reference: 166 },
    });
    const reference = 2147483001;
    const decision = {
      status: 'APPROVED',
      serviceId: 'hors-cesu-' + reference,
    };
    await review(admin.token, suggestion.body.id, decision).expect(409);
    expect(sendEmail).not.toHaveBeenCalled();
    await prisma.nonCesuServiceCandidate.create({
      data: { ...source, reference, label: name },
    });
    try {
      jest
        .mocked(sendEmail)
        .mockRejectedValueOnce(
          new AppError(502, 'EMAIL_SEND_FAILED', 'Test failure'),
        );
      const pending = await review(
        admin.token,
        suggestion.body.id,
        decision,
      ).expect(200);
      expect(pending.body.emailStatus).toBe('PENDING');
      await prisma.nonCesuServiceCandidate.update({
        where: { reference },
        data: { label: name + ' renommée' },
      });
      const outdated = await review(
        admin.token,
        suggestion.body.id,
        decision,
      ).expect(200);
      expect(outdated.body.emailStatus).toBe('PENDING');
      expect(sendEmail).toHaveBeenCalledTimes(1);
      await prisma.nonCesuServiceCandidate.update({
        where: { reference },
        data: { label: name },
      });

      const approved = await review(
        admin.token,
        suggestion.body.id,
        decision,
      ).expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        reviewedById: admin.id,
        emailStatus: 'SENT',
      });
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: email,
          text: expect.stringContaining(name),
        }),
        'specialty-suggestion-decision/' + suggestion.body.id,
      );
      expect(sendEmail).toHaveBeenCalledTimes(2);
      expect(
        await prisma.studentServiceChoice.count({
          where: { studentId: student.id },
        }),
      ).toBe(0);
    } finally {
      await prisma.studentSpecialtySuggestion.deleteMany({
        where: { id: suggestion.body.id },
      });
      await prisma.nonCesuServiceCandidate.delete({ where: { reference } });
    }
  });

  it('keeps the decision and can retry after verification or an e-mail provider failure', async () => {
    const admin = await createAccount(UserRole.ADMIN);
    const suggestion = await submit(student.token).expect(201);
    const id = suggestion.body.id;
    const decision = {
      status: 'REJECTED',
      reason: 'Ce service sort du périmètre retenu.',
    };

    const awaiting = await review(admin.token, id, decision).expect(200);
    expect(awaiting.body.emailStatus).toBe('AWAITING_VERIFIED_EMAIL');
    expect(sendEmail).not.toHaveBeenCalled();
    const queue = () =>
      request(app)
        .get('/api/admin/student-specialty-suggestions?email=pending')
        .set('Authorization', 'Bearer ' + admin.token);
    const waiting = await queue().expect(200);
    expect(waiting.body).toContainEqual(
      expect.objectContaining({
        id,
        status: 'REJECTED',
        rejectionReason: decision.reason,
      }),
    );

    await verifyStudentEmail();
    jest
      .mocked(sendEmail)
      .mockRejectedValueOnce(
        new AppError(502, 'EMAIL_SEND_FAILED', 'Test failure'),
      );
    const pending = await review(admin.token, id, decision).expect(200);
    expect(pending.body).toMatchObject({
      status: 'REJECTED',
      emailStatus: 'PENDING',
    });

    const sent = await review(admin.token, id, decision).expect(200);
    expect(sent.body).toMatchObject({
      reviewedAt: pending.body.reviewedAt,
      reviewedById: pending.body.reviewedById,
      status: 'REJECTED',
      emailStatus: 'SENT',
    });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    const complete = await queue().expect(200);
    expect(complete.body).not.toContainEqual(expect.objectContaining({ id }));
    expect(jest.mocked(sendEmail).mock.calls.map(([, key]) => key)).toEqual([
      'specialty-suggestion-decision/' + id,
      'specialty-suggestion-decision/' + id,
    ]);
  });

  it('continues through the e-mail queue after the last row of the first page is sent', async () => {
    const admin = await createAccount(UserRole.ADMIN);
    const rows = Array.from({ length: 51 }, (_, index) => ({
      id: randomUUID(),
      studentId: student.id,
      familyKey: catalogService.domainId.slice('catalogue:'.length),
      name: 'Proposition en attente ' + index,
      nameKey: 'proposition en attente ' + index,
      description: 'Description de test',
      status: 'REJECTED' as const,
      rejectionReason: 'Motif de test',
      reviewedById: admin.id,
      reviewedAt: new Date(),
      createdAt: new Date(2026, 0, 1, 0, 0, index),
    }));
    await prisma.studentSpecialtySuggestion.createMany({ data: rows });
    const first = await request(app)
      .get('/api/admin/student-specialty-suggestions?email=pending')
      .set('Authorization', 'Bearer ' + admin.token)
      .expect(200);
    expect(first.body).toHaveLength(50);
    const after = first.body[49].id;
    await prisma.studentSpecialtySuggestion.update({
      where: { id: after },
      data: { decisionEmailSentAt: new Date() },
    });
    const next = await request(app)
      .get(
        '/api/admin/student-specialty-suggestions?email=pending&after=' + after,
      )
      .set('Authorization', 'Bearer ' + admin.token)
      .expect(200);
    expect(next.body).toEqual([expect.objectContaining({ id: rows[50].id })]);
  });

  it('purges earlier suggestions and leaves none after a concurrent anonymization', async () => {
    const admin = await createAccount(UserRole.ADMIN);
    await submit(student.token).expect(201);

    let signalLocked!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const log = adminAudit.logAdminAction;
    const audit = jest
      .spyOn(adminAudit, 'logAdminAction')
      .mockImplementationOnce(async (...args) => {
        // The admin transaction has made its changes and still holds the user lock.
        signalLocked();
        await released;
        await log(...args);
      });
    const anonymization = request(app)
      .post('/api/users/' + student.id + '/anonymize')
      .set('Authorization', 'Bearer ' + admin.token)
      .then((response) => response);
    let submission: Promise<request.Response> | undefined;
    try {
      await Promise.race([
        locked,
        anonymization.then(({ status }) => {
          throw new Error(
            'Anonymization finished before the lock check: ' + status,
          );
        }),
      ]);
      submission = submit(student.token, {
        name: 'Assistance pour préparer une réception',
      }).then((response) => response);
      let waiting = false;
      for (let attempt = 0; attempt < 50 && !waiting; attempt++) {
        const [activity] = await prisma.$queryRaw<
          { waiting: boolean }[]
        >`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query ILIKE '%UPDATE%"users"%'
          ) AS waiting`;
        waiting = activity.waiting;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
    } finally {
      release();
      await Promise.allSettled([anonymization, submission]);
      audit.mockRestore();
    }
    expect((await anonymization).status).toBe(200);
    expect((await submission)?.status).toBe(403);
    expect(
      await prisma.studentSpecialtySuggestion.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
    await submit(student.token).expect(403);
  });

  describe('Independent Admin accounts', () => {
    const { sign, actor, access } = recordsFixture();
    const base = '/api/admin/student-specialty-suggestions';
    const scope = 'SERVICES';
    const rejected = { status: 'REJECTED', reason: 'Outside the scope' };
    beforeEach(() => {
      jest.replaceProperty(config, 'adminRecords', access);
      jest.spyOn(console, 'info').mockImplementation(() => {});
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('requires a scoped proof and limits the queue to moderation fields', async () => {
      const admin = await createAccount(UserRole.ADMIN);
      const {
        body: { id },
      } = await submit(student.token).expect(201);
      for (const proof of [
        'Bearer ' + admin.token,
        sign(base),
        sign(base, undefined, { scope, aud: 'epolia-back:dev' }),
        sign(base, undefined, { scope, exp: 1 }),
      ])
        await request(app).get(base).set('Authorization', proof).expect(401);
      const extra = base + '?studentId=' + student.id;
      await request(app)
        .get(extra)
        .set('Authorization', sign(extra, undefined, { scope }))
        .expect(403);
      const page = await request(app)
        .get(base)
        .set('Authorization', sign(base, undefined, { scope }))
        .expect(200);
      const item = page.body.find((row: { id: string }) => row.id === id);
      expect(item).toMatchObject({
        status: 'PENDING',
        domainId: catalogService.domainId,
      });
      expect(item).not.toHaveProperty('studentId');
      expect(item).not.toHaveProperty('email');
      expect(page.headers['cache-control']).toBe('private, no-store');
      const path = base + '/' + id + '/decision';
      const proof = sign(path, rejected, { scope, method: 'POST' });
      await request(app)
        .post(path)
        .set('Authorization', proof)
        .send({ ...rejected, reason: 'Changed' })
        .expect(401);
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('keeps the original actor across a provider failure, replay and concurrent retries', async () => {
      const email = await verifyStudentEmail();
      const {
        body: { id },
      } = await submit(student.token).expect(201);
      const path = base + '/' + id + '/decision';
      const post = (proof: string) =>
        request(app).post(path).set('Authorization', proof).send(rejected);
      const grant = (sub: string) =>
        sign(path, rejected, { scope, method: 'POST', sub });
      const proof = grant(actor);
      jest
        .mocked(sendEmail)
        .mockRejectedValueOnce(
          new AppError(502, 'EMAIL_SEND_FAILED', 'Fixture'),
        );
      const original = await post(proof).expect(200);
      expect(original.body).toMatchObject({ id, emailStatus: 'PENDING' });
      expect(original.body).not.toHaveProperty('reviewedById');
      await post(proof).expect(409);
      const other = randomUUID();
      const retries = await Promise.all([
        post(grant(other)).expect(200),
        post(grant(other)).expect(200),
      ]);
      for (const retry of retries)
        expect(retry.body).toMatchObject({
          reviewedAt: original.body.reviewedAt,
          emailStatus: 'SENT',
        });
      expect(sendEmail).toHaveBeenCalledTimes(2);
      expect(sendEmail).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: email,
          text: expect.stringContaining(rejected.reason),
        }),
        'specialty-suggestion-decision/' + id,
      );
      const stored = await prisma.studentSpecialtySuggestion.findUniqueOrThrow({
        where: { id },
        include: { actions: true },
      });
      expect(stored.reviewedById).toBeNull();
      expect(
        stored.actions
          .filter((a) => a.action === 'REJECTED')
          .map((a) => a.actorId),
      ).toEqual([actor]);
      expect(
        stored.actions
          .filter((a) => a.action === 'EMAIL_RETRY')
          .map((a) => a.actorId),
      ).toEqual([other, other]);
      expect(
        JSON.stringify(jest.mocked(console.info).mock.calls),
      ).not.toContain(rejected.reason);
    });

    it('commits only one of two incompatible signed decisions', async () => {
      await verifyStudentEmail();
      const {
        body: { id, name },
      } = await submit(student.token).expect(201);
      const source = await prisma.nonCesuServiceCandidate.findUniqueOrThrow({
        where: { reference: 166 },
      });
      const reference = 2147483002;
      const path = base + '/' + id + '/decision';
      const approved = {
        status: 'APPROVED',
        serviceId: 'hors-cesu-' + reference,
      };
      await prisma.nonCesuServiceCandidate.create({
        data: { ...source, reference, label: name },
      });
      try {
        const responses = await Promise.all(
          [approved, rejected].map((body) =>
            request(app)
              .post(path)
              .set(
                'Authorization',
                sign(path, body, { scope, method: 'POST', sub: randomUUID() }),
              )
              .send(body),
          ),
        );
        expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
        const stored =
          await prisma.studentSpecialtySuggestion.findUniqueOrThrow({
            where: { id },
            include: { actions: true },
          });
        expect(stored.status).toEqual(
          responses.find((r) => r.status === 200)?.body.status,
        );
        expect(stored.actions.map((a) => a.action)).toEqual([stored.status]);
        expect(stored.serviceReference).toBe(
          stored.status === 'APPROVED' ? reference : null,
        );
        expect(sendEmail).toHaveBeenCalledTimes(1);
      } finally {
        await prisma.studentSpecialtySuggestion.deleteMany({ where: { id } });
        await prisma.nonCesuServiceCandidate.delete({ where: { reference } });
      }
    });
  });
});
