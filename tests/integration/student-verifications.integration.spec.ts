import { randomUUID } from 'node:crypto';
import { recordsFixture } from '@root/tests/students/records-fixture';
import { jpeg, png, schoolPdf } from '@root/tests/students/document-fixtures';
import { AccountStatus, UserRole, VerificationStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '@/app';
import { AppError } from '@/errors/app-error';
import { config } from '@/config/env';
import * as scanner from '@/modules/students/verifications/student-verification-scanner';
import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';
import { purgeDueStudentDocuments } from '@/modules/students/verifications/student-verification-documents';
import { purgeStudentVerificationHistory } from '@/modules/students/verifications/student-verification-retention';
import { maxStudentDocumentSize } from '@/modules/students/verifications/student-verification-storage';
import {
  certificateRenewalDates,
  dateOnly,
  parisDate,
} from '@/modules/students/verifications/student-verification-validity';
import { prisma } from '@/prisma/client';
import {
  meetPublicationRequirements,
  confirmedEducation,
  removePublicationCatalog,
} from '@root/tests/integration/publication-requirements';

jest.mock('@/prisma/client', () =>
  jest.requireActual('@root/tests/integration/test-database'),
);
jest.mock('@/modules/students/verifications/student-verification-antivirus');

const describeDatabase = process.env.CATALOG_TEST_DATABASE_URL
  ? describe
  : describe.skip;

const ownPath = '/api/student-verifications/me';
const adminPath = '/api/admin/student-verifications';
const submitPath = '/api/student-verifications';
const document = schoolPdf();
const today = parisDate(new Date());
const defaultDates = {
  validFrom: dateOnly(today),
  validUntil: dateOnly(
    new Date(
      Date.UTC(
        today.getUTCFullYear() + 1,
        today.getUTCMonth(),
        today.getUTCDate(),
      ),
    ),
  ),
};

describeDatabase('Student verification decisions', () => {
  const accounts: string[] = [];
  const objects = new Map<string, Buffer>();
  const uploadedKeys = new Set<string>();
  const reviewerIds = new Set<string>();
  const trustProxy = app.get('trust proxy');
  let uploadClient = 0;

  async function createAccount(
    role: UserRole,
    withProfile = true,
    canReview = role === UserRole.ADMIN,
  ) {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        emailVerifiedAt: role === UserRole.ADMIN ? null : new Date(),
        birthDate: role === UserRole.ADMIN ? null : new Date('2000-01-01'),
        roles: { create: { role } },
        ...(role === UserRole.STUDENT && withProfile
          ? { studentProfile: { create: {} } }
          : {}),
      },
    });
    accounts.push(id);
    if (canReview) reviewerIds.add(id);
    return {
      id,
      authorization:
        'Bearer ' + jwt.sign({ sub: id, roles: [role] }, config.jwtSecret),
    };
  }

  function createVerification(
    studentId: string,
    status: VerificationStatus = VerificationStatus.PENDING,
    createdAt = new Date(),
  ) {
    return prisma.studentVerification.create({
      data: {
        studentId,
        status,
        scanStatus: 'CLEAN',
        createdAt,
        validFrom: new Date(defaultDates.validFrom),
        validUntil: new Date(defaultDates.validUntil),
        schoolDocumentStorageKey: 'fixture/private-object',
        adminComment: 'fixture/private-note',
      },
    });
  }

  function review(authorization: string, id: string, body: object) {
    return request(app)
      .patch(adminPath + '/' + id + '/review')
      .set('Authorization', authorization)
      .send(body);
  }

  function upload(
    authorization: string,
    educationId: string,
    bytes = document,
    type = 'application/pdf',
  ) {
    return request(app)
      .post(submitPath)
      .query({ educationId, ...defaultDates })
      .set('Authorization', authorization)
      .set('X-Forwarded-For', '192.0.2.' + uploadClient)
      .set('Content-Type', type)
      .send(bytes);
  }

  beforeAll(() => {
    // Supertest uses the same loopback address for every test. Give each
    // scenario its own client address while keeping the real rate limiter.
    app.set('trust proxy', 'loopback');
  });

  beforeEach(() => {
    uploadClient += 1;
    reviewerIds.clear();
    jest.replaceProperty(config, 'studentVerificationReviewerIds', reviewerIds);
    jest.mocked(scanStudentDocument).mockReset().mockResolvedValue('CLEAN');
    jest.replaceProperty(
      config,
      'supabaseStorageUrl',
      'https://storage.example.test',
    );
    jest.replaceProperty(
      config,
      'supabaseStorageSecret',
      'sb_secret_integration_test',
    );
    jest.replaceProperty(
      config,
      'studentVerificationBucket',
      'student-documents-test',
    );
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/storage/v1/bucket/student-documents-test') {
        return Response.json({
          public: false,
          file_size_limit: maxStudentDocumentSize,
          allowed_mime_types: ['application/pdf', 'image/jpeg', 'image/png'],
        });
      }
      if (options?.method === 'DELETE') {
        const { prefixes } = JSON.parse(String(options.body)) as {
          prefixes: string[];
        };
        for (const key of prefixes) objects.delete(key);
        return Response.json([]);
      }
      const key = path.slice(path.indexOf('/proofs/') + 1);
      if (options?.method === 'POST') {
        uploadedKeys.add(key);
        const body = options.body as Uint8Array;
        objects.set(key, Buffer.from(body));
        return Response.json({});
      }
      const file = objects.get(key);
      return file
        ? new Response(new Uint8Array(file))
        : new Response(null, { status: 404 });
    });
  });

  afterEach(async () => {
    const userIds = accounts.splice(0);
    await prisma.studentVerificationObjectCleanup.deleteMany({
      where: { storageKey: { in: [...objects.keys(), ...uploadedKeys] } },
    });
    await prisma.adminAuditLog.deleteMany({
      where: { adminUserId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    objects.clear();
    uploadedKeys.clear();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    app.set('trust proxy', trustProxy);
    await prisma.$disconnect();
  });

  it('preserves public history and records a separate internal reviewer across cutover and rollback', async () => {
    const legacy = await createAccount(UserRole.ADMIN);
    const student = await createAccount(UserRole.STUDENT);
    const old = await createVerification(student.id);
    await review(legacy.authorization, old.id, {
      status: 'REJECTED',
      rejectionReason: 'Historical',
    }).expect(200);
    const current = await createVerification(student.id);
    const key = 'proofs/' + randomUUID() + '.pdf';
    objects.set(key, document);
    await prisma.studentVerification.update({
      where: { id: current.id },
      data: { schoolDocumentStorageKey: key },
    });
    const internal = recordsFixture();
    reviewerIds.clear();
    jest.replaceProperty(config, 'adminRecords', internal.access);
    const path = adminPath + '/' + current.id;
    const queue = adminPath + '?reviewable=true';
    const detail = path + '?reviewable=true';
    await request(app)
      .get(queue)
      .set('Authorization', legacy.authorization)
      .expect(401);
    for (const url of [queue, detail]) {
      const result = await request(app)
        .get(url)
        .set('Authorization', internal.sign(url))
        .expect(200);
      expect(result.text).toContain(current.id);
      expect(result.text).not.toMatch(
        /private-note|storageKey|studentId|reviewedBy|proofs\//i,
      );
    }
    const download = path + '/document';
    const proof = internal.sign(download);
    const file = await request(app)
      .get(download)
      .set('Authorization', proof)
      .expect(200);
    expect(file.body).toEqual(document);
    const reads = jest.mocked(fetch).mock.calls.length;
    await request(app).get(download).set('Authorization', proof).expect(409);
    expect(fetch).toHaveBeenCalledTimes(reads);
    const body = {
      status: 'APPROVED',
      ...defaultDates,
      validUntil: '2099-01-01',
    };
    const decision = await review(
      internal.sign(path + '/review', body),
      current.id,
      body,
    ).expect(200);
    expect(decision.body).toEqual({ id: current.id, ...body });
    await request(app)
      .get(download)
      .set('Authorization', internal.sign(download))
      .expect(404);
    jest.replaceProperty(config, 'adminRecords', undefined);
    await request(app)
      .get(queue)
      .set('Authorization', legacy.authorization)
      .expect(403);
    await request(app)
      .get(queue)
      .set('Authorization', internal.sign(queue))
      .expect(401);
    expect(
      await prisma.studentVerification.findUnique({ where: { id: old.id } }),
    ).toMatchObject({ reviewedByUserId: legacy.id });
    const saved = await prisma.studentVerification.findUniqueOrThrow({
      where: { id: current.id },
      include: { internalActions: true },
    });
    expect(saved.reviewedByUserId).toBeNull();
    expect(saved.internalActions).toHaveLength(2);
    expect(saved.internalActions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'DOWNLOADED',
          actorId: internal.actor,
        }),
        expect.objectContaining({
          action: 'APPROVED',
          actorId: internal.actor,
          requestId: decision.headers['x-request-id'],
          corrections: {
            previousValidUntil: defaultDates.validUntil,
            validUntil: body.validUntil,
          },
        }),
      ]),
    );
  });

  it('commits exactly one simultaneous decision and never accepts a failed scan', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const pending = await createVerification(student.id);
    const internal = recordsFixture();
    jest.replaceProperty(config, 'adminRecords', internal.access);
    const path = adminPath + '/' + pending.id + '/review';
    const body = { status: 'REJECTED', rejectionReason: 'Unreadable' };
    const reviewers = [internal.actor, randomUUID()];
    const outcomes = await Promise.all(
      reviewers.map((sub) =>
        review(internal.sign(path, body, { sub }), pending.id, body),
      ),
    );
    expect(outcomes.map((result) => result.status).sort()).toEqual([200, 409]);
    const actions = await prisma.studentRecordAction.findMany({
      where: { verificationId: pending.id },
    });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      action: 'REJECTED',
      actorId: reviewers[outcomes.findIndex((r) => r.status === 200)],
    });
    expect(JSON.stringify(actions)).not.toContain('Unreadable');
    const blocked = await createVerification(student.id);
    await prisma.studentVerification.update({
      where: { id: blocked.id },
      data: { scanStatus: 'DETECTED' },
    });
    const blockedPath = adminPath + '/' + blocked.id + '/review';
    await review(internal.sign(blockedPath, body), blocked.id, body).expect(
      409,
    );
    expect(
      await prisma.studentRecordAction.count({
        where: { verificationId: blocked.id },
      }),
    ).toBe(0);
  });

  const unavailable = {
    status: 503,
    code: 'STUDENT_DOCUMENT_UNAVAILABLE',
    message:
      'Le dépôt est temporairement indisponible. Réessayez dans quelques instants.',
  };
  const rejected = {
    status: 422,
    code: 'STUDENT_DOCUMENT_REJECTED',
    message:
      'Ce fichier ne peut pas être accepté. Choisissez un autre document sans rouvrir celui-ci.',
  };

  it('keeps diagnostic fields out of preparation responses', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const prepare = jest.spyOn(scanner, 'prepareScanner');
    prepare.mockRejectedValueOnce(
      new AppError(
        503,
        'STUDENT_DOCUMENT_SCAN_UNAVAILABLE',
        'Internal detail',
        { reason: 'Internal reason' },
      ),
    );
    await request(app)
      .get(submitPath + '/prepare')
      .set('Authorization', student.authorization)
      .expect('Cache-Control', 'private, no-store')
      .expect(503, unavailable);
    expect(scanStudentDocument).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('only lets authenticated students wake the scanner and keeps polls passive', async () => {
    const prepare = jest
      .spyOn(scanner, 'prepareScanner')
      .mockResolvedValue('starting');
    const student = await createAccount(UserRole.STUDENT);
    const customer = await createAccount(UserRole.CUSTOMER);
    const path = submitPath + '/prepare';
    await request(app).post(path).expect(401);
    await request(app)
      .post(path)
      .set('Authorization', customer.authorization)
      .expect(403);
    await request(app)
      .get(path)
      .set('Authorization', customer.authorization)
      .expect(403);
    expect(prepare).not.toHaveBeenCalled();
    await request(app)
      .post(path)
      .set('Authorization', student.authorization)
      .expect(202, { status: 'starting' });
    prepare.mockResolvedValueOnce('ready');
    await request(app)
      .get(path)
      .set('Authorization', student.authorization)
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { status: 'ready' });
    expect(prepare.mock.calls).toEqual([[true], [false]]);
    await upload(student.authorization, randomUUID()).expect(503, unavailable);
    expect(prepare).toHaveBeenLastCalledWith(false);
    expect(scanStudentDocument).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
    config.studentVerificationBucket = '';
    await request(app)
      .post(path)
      .set('Authorization', student.authorization)
      .expect(503, unavailable);
    expect(prepare).toHaveBeenCalledTimes(3);
  });

  it('shows only the authenticated student their most recent status and history', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const other = await createAccount(UserRole.STUDENT);
    const customer = await createAccount(UserRole.CUSTOMER);
    const noProfile = await createAccount(UserRole.STUDENT, false);
    await createVerification(other.id);
    const older = await createVerification(
      student.id,
      VerificationStatus.REJECTED,
      new Date('2026-01-01'),
    );
    const latest = await createVerification(student.id);

    await request(app).get(ownPath).expect(401);
    await request(app)
      .get(ownPath)
      .set('Authorization', customer.authorization)
      .expect(403);
    await request(app)
      .get(ownPath)
      .set('Authorization', noProfile.authorization)
      .expect(404);
    const result = await request(app)
      .get(ownPath)
      .query({ studentId: other.id })
      .set('Authorization', student.authorization)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(result.body.currentStatus).toBe('PENDING');
    expect(result.body.history.map(({ id }: { id: string }) => id)).toEqual([
      latest.id,
      older.id,
    ]);
    expect(result.body.history[1]).toMatchObject({ rejectionReason: null });
    expect(result.text).not.toContain('fixture/private');
    expect(result.body.history[0]).not.toHaveProperty('reviewedByUserId');
  });

  it('limits verification data and actions to active admins on the reviewer list', async () => {
    const student = await createAccount(UserRole.STUDENT, true, true);
    const activeAdmin = await createAccount(UserRole.ADMIN);
    const otherAdmin = await createAccount(UserRole.ADMIN, true, false);
    const pending = await createVerification(student.id);
    const rejected = await createVerification(
      student.id,
      VerificationStatus.REJECTED,
    );
    const detailPath = adminPath + '/' + pending.id;
    await request(app).get(adminPath).expect(401);
    await request(app)
      .get(adminPath)
      .set('Authorization', student.authorization)
      .expect(403);
    await request(app)
      .get(detailPath)
      .set('Authorization', student.authorization)
      .expect(403);
    await review(student.authorization, pending.id, {
      status: 'APPROVED',
    }).expect(403);

    for (const path of [
      adminPath,
      adminPath + '?reviewable=true',
      adminPath + '/renewals',
      detailPath,
      detailPath + '?reviewable=true',
      detailPath + '/document',
    ]) {
      await request(app)
        .get(path)
        .set('Authorization', otherAdmin.authorization)
        .expect(403)
        .expect(({ body }) =>
          expect(body.code).toBe('STUDENT_VERIFICATION_REVIEW_FORBIDDEN'),
        );
    }
    await review(otherAdmin.authorization, pending.id, {
      status: 'REJECTED',
      rejectionReason: 'Test fixture',
    }).expect(403);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const queue = await request(app)
      .get(adminPath)
      .set('Authorization', activeAdmin.authorization)
      .expect(200);
    expect(queue.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: pending.id })]),
    );
    expect(queue.body.items.map(({ id }: { id: string }) => id)).not.toContain(
      rejected.id,
    );
    const detail = await request(app)
      .get(detailPath)
      .set('Authorization', activeAdmin.authorization)
      .expect(200);
    expect(detail.body).toMatchObject({
      id: pending.id,
      studentId: student.id,
    });
    expect(detail.text).not.toContain('fixture/private');

    await prisma.userProfile.create({
      data: { userId: student.id, firstName: 'Camille', lastName: 'Martin' },
    });
    const reviewable = await request(app)
      .get(adminPath + '?reviewable=true')
      .set('Authorization', activeAdmin.authorization)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    const namedRequest = {
      id: pending.id,
      firstName: 'Camille',
      lastName: 'Martin',
      status: 'PENDING',
      scanStatus: 'CLEAN',
      ...defaultDates,
      createdAt: pending.createdAt.toISOString(),
    };
    expect(reviewable.body.items).toContainEqual(namedRequest);
    expect(reviewable.body.items).not.toContainEqual(
      expect.objectContaining({ id: rejected.id }),
    );
    await request(app)
      .get(detailPath + '?reviewable=true')
      .set('Authorization', activeAdmin.authorization)
      .expect(200, namedRequest);
    await prisma.studentVerification.update({
      where: { id: pending.id },
      data: { scanStatus: null },
    });
    await request(app)
      .get(detailPath + '?reviewable=true')
      .set('Authorization', activeAdmin.authorization)
      .expect(404);
    await prisma.user.update({
      where: { id: activeAdmin.id },
      data: { status: AccountStatus.SUSPENDED },
    });
    await request(app)
      .get(detailPath)
      .set('Authorization', activeAdmin.authorization)
      .expect(403);
  });

  it('requires dates to approve a historical submission', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const legacy = await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        schoolDocumentStorageKey: 'fixture/private-object',
      },
    });
    const response = await review(admin.authorization, legacy.id, {
      status: 'APPROVED',
    }).expect(409);
    expect(response.body.code).toBe('STUDENT_VERIFICATION_DATES_REQUIRED');
    await review(admin.authorization, legacy.id, {
      status: 'REJECTED',
      rejectionReason: 'Merci de redéposer un justificatif daté.',
    }).expect(200);
  });

  it('keeps a failed object deletion for retry and continues purging other documents', async () => {
    const failingKey = 'proofs/' + randomUUID() + '.pdf';
    const otherKey = 'proofs/' + randomUUID() + '.pdf';
    const due = new Date(Date.now() - 1000);
    await prisma.studentVerificationObjectCleanup.createMany({
      data: [
        { storageKey: failingKey, deleteAfter: due },
        { storageKey: otherKey, deleteAfter: due },
      ],
    });
    objects.set(failingKey, document);
    objects.set(otherKey, document);
    const storageMock = jest.mocked(globalThis.fetch);
    const defaultFetch = storageMock.getMockImplementation()!;
    const cleanupLog = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    storageMock.mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE' && String(init.body).includes(failingKey)) {
        return new Response(null, { status: 503 });
      }
      return defaultFetch(input, init);
    });

    await purgeDueStudentDocuments();
    const retry = await prisma.studentVerificationObjectCleanup.findUnique({
      where: { storageKey: failingKey },
    });
    expect(retry?.deleteAfter).toEqual(due);
    expect(retry?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());
    expect(objects.has(otherKey)).toBe(false);
    expect(objects.has(failingKey)).toBe(true);
    expect(cleanupLog).toHaveBeenCalledTimes(1);
    expect(JSON.parse(cleanupLog.mock.calls[0][0])).toEqual({
      event: 'student_document_cleanup_overdue',
      overdueCount: 1,
      oldestDelaySeconds: expect.any(Number),
      failedAttempts: 1,
    });

    cleanupLog.mockClear();
    storageMock.mockClear();
    await purgeDueStudentDocuments();
    expect(storageMock).not.toHaveBeenCalled();
    expect(JSON.parse(cleanupLog.mock.calls[0][0])).toMatchObject({
      overdueCount: 1,
      failedAttempts: 0,
    });

    cleanupLog.mockClear();
    storageMock.mockImplementation(defaultFetch);
    await prisma.studentVerificationObjectCleanup.update({
      where: { storageKey: failingKey },
      data: { nextAttemptAt: due },
    });
    await purgeDueStudentDocuments();
    expect(objects.has(failingKey)).toBe(false);
    expect(
      await prisma.studentVerificationObjectCleanup.findUnique({
        where: { storageKey: failingKey },
      }),
    ).toBeNull();
    expect(cleanupLog).not.toHaveBeenCalled();
  });

  it('keeps approval history for 90 days after a timely renewal closes and purges its linked audit events', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const validUntil = new Date('2026-06-25');
    const verification = await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        status: 'APPROVED',
        createdAt: new Date('2026-01-03T10:00:00Z'),
        reviewedAt: new Date('2026-01-04T10:00:00Z'),
        validFrom: new Date('2026-01-01'),
        validUntil,
        ...certificateRenewalDates(validUntil),
      },
    });
    const renewal = await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        status: 'REJECTED',
        createdAt: new Date('2026-07-25T12:00:00Z'),
        reviewedAt: new Date('2026-08-18T12:00:00Z'),
      },
    });
    const audit = await prisma.adminAuditLog.create({
      data: {
        adminUserId: admin.id,
        action: 'STUDENT_DOCUMENT_END_DATE_CORRECTED',
        targetType: 'USER',
        targetId: student.id,
        details: { verificationId: verification.id },
      },
    });

    await purgeStudentVerificationHistory(new Date('2026-11-15T12:00:00Z'));
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(2);
    await purgeStudentVerificationHistory(new Date('2026-11-16T12:00:00Z'));
    expect(
      await prisma.studentVerification.count({
        where: { id: { in: [verification.id, renewal.id] } },
      }),
    ).toBe(0);
    expect(
      await prisma.adminAuditLog.findUnique({ where: { id: audit.id } }),
    ).toBeNull();
  });

  it('keeps an approval of a past validity period and its corrections for 90 days after the decision', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const verification = await createVerification(student.id);
    const dayMs = 86_400_000;
    const decision = await review(admin.authorization, verification.id, {
      status: 'APPROVED',
      validFrom: dateOnly(new Date(today.getTime() - 365 * dayMs)),
      validUntil: dateOnly(new Date(today.getTime() - 180 * dayMs)),
    }).expect(200);
    const decisionOn = parisDate(new Date(decision.body.reviewedAt));
    const auditWhere = {
      adminUserId: admin.id,
      targetId: student.id,
    };

    await purgeStudentVerificationHistory(
      new Date(decisionOn.getTime() + 89 * dayMs),
    );
    expect(
      await prisma.studentVerification.findUnique({
        where: { id: verification.id },
      }),
    ).not.toBeNull();
    expect(await prisma.adminAuditLog.count({ where: auditWhere })).toBe(2);

    await purgeStudentVerificationHistory(
      new Date(decisionOn.getTime() + 90 * dayMs),
    );
    expect(
      await prisma.studentVerification.findUnique({
        where: { id: verification.id },
      }),
    ).toBeNull();
    expect(await prisma.adminAuditLog.count({ where: auditWhere })).toBe(0);
  });

  it('purges an expired request without losing its object deletion task', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const storageKey = 'proofs/' + randomUUID() + '.pdf';
    const expired = await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        createdAt: new Date('2026-01-01T12:00:00Z'),
        schoolDocumentStorageKey: storageKey,
      },
    });
    try {
      await purgeStudentVerificationHistory(new Date('2026-04-30T12:00:00Z'));
      expect(
        await prisma.studentVerification.findUnique({
          where: { id: expired.id },
        }),
      ).not.toBeNull();
      await purgeStudentVerificationHistory(new Date('2026-05-01T12:00:00Z'));
      expect(
        await prisma.studentVerification.findUnique({
          where: { id: expired.id },
        }),
      ).toBeNull();
      expect(
        await prisma.studentVerificationObjectCleanup.findUnique({
          where: { storageKey },
        }),
      ).toMatchObject({ deleteAfter: new Date('2026-01-31T12:00:00Z') });
    } finally {
      await prisma.studentVerificationObjectCleanup.deleteMany({
        where: { storageKey },
      });
    }
  });

  it('requires a refusal reason and keeps it separate from internal notes', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const pending = await createVerification(student.id);
    await review(admin.authorization, pending.id, { status: 'PENDING' }).expect(
      400,
    );
    await review(admin.authorization, pending.id, {
      status: 'REJECTED',
      rejectionReason: ' ',
    }).expect(400);
    await review(admin.authorization, pending.id, {
      status: 'REJECTED',
      rejectionReason: 'x'.repeat(501),
    }).expect(400);
    const invalid = await review(admin.authorization, pending.id, {
      status: 'REJECTED',
      rejectionReason: 'Document\u0000 illisible',
    }).expect(400);
    expect(invalid.body.code).toBe('VALIDATION_ERROR');
    const result = await review(admin.authorization, pending.id, {
      status: 'REJECTED',
      rejectionReason: '  Le document est illisible.  ',
    }).expect(200);
    expect(result.body).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'Le document est illisible.',
      reviewedByUserId: admin.id,
      reviewedAt: expect.any(String),
    });
    await review(admin.authorization, pending.id, {
      status: 'APPROVED',
    }).expect(409);

    const history = await request(app)
      .get(ownPath)
      .set('Authorization', student.authorization)
      .expect(200);
    expect(history.body).toMatchObject({
      currentStatus: 'REJECTED',
      history: [
        { id: pending.id, rejectionReason: 'Le document est illisible.' },
      ],
    });
    expect(history.text).not.toContain('fixture/private');
  });

  it('records exactly one concurrent decision and keeps the approved profile in draft', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const firstAdmin = await createAccount(UserRole.ADMIN);
    const secondAdmin = await createAccount(UserRole.ADMIN);
    const pending = await createVerification(student.id);
    const results = await Promise.all(
      [firstAdmin, secondAdmin].map(({ authorization }) =>
        review(authorization, pending.id, { status: 'APPROVED' }),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    const accepted = results.find(({ status }) => status === 200);
    expect(accepted?.body).toMatchObject({ status: 'APPROVED' });
    const saved = await prisma.studentVerification.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(saved.reviewedByUserId).toBe(accepted?.body.reviewedByUserId);
    expect(saved.reviewedAt?.toISOString()).toBe(accepted?.body.reviewedAt);
    await request(app)
      .get('/api/student-profiles/me')
      .set('Authorization', student.authorization)
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('DRAFT'));
    await request(app)
      .get('/api/users/' + student.id + '/student-profile')
      .expect(404);
  });

  it('serializes review with education edits and keeps the accepted course locked after history cleanup', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const auth = { Authorization: student.authorization };
    const path = '/api/student-educations';
    const education = await request(app)
      .post(path)
      .set(auth)
      .send({ title: 'Original' })
      .expect(201);
    const id = education.body.id;
    const url = path + '/' + id;
    const change = () =>
      request(app).patch(url).set(auth).send({ title: 'Corrected' });
    const remove = () => request(app).delete(url).set(auth);
    const first = await upload(student.authorization, id).expect(201);
    await change().expect(409);
    await remove().expect(409);
    await review(admin.authorization, first.body.id, {
      status: 'REJECTED',
      rejectionReason: 'Wrong course',
    }).expect(200);
    await change().expect(200);
    const second = await upload(student.authorization, id).expect(201);
    await Promise.all([
      review(admin.authorization, second.body.id, {
        status: 'APPROVED',
      }).expect(200),
      request(app)
        .patch(url)
        .set(auth)
        .send({ title: 'Stale edit' })
        .expect(409),
      remove().expect(409),
    ]);
    await prisma.studentVerification.deleteMany({
      where: { studentId: student.id },
    });
    await change().expect(409);
    await remove().expect(409);
    const list = await request(app)
      .get(path + '/me')
      .set(auth)
      .expect(200);
    expect(list.body).toMatchObject([
      { id, title: 'Corrected', editLock: 'VERIFIED' },
    ]);
    await request(app)
      .patch('/api/student-profiles/me')
      .set(auth)
      .send({ travelRadiusKm: 5 })
      .expect(200);
  });

  it('keeps the active profile until a replacement is received, then requires explicit republication with compatible prices', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const studentId = student.id;
    const auth = { Authorization: student.authorization };
    const original = await meetPublicationRequirements(studentId);
    const offerId = randomUUID();
    const publicPath = '/api/users/' + studentId + '/student-profile';
    const publish = () =>
      request(app)
        .post('/api/student-profiles/me/publish')
        .set(auth)
        .send({
          publicIdentity: {
            firstName: 'Camille',
            lastNameInitial: 'L',
            city: 'Grenoble',
            travelRadiusKm: 10,
          },
        });
    const status = () => request(app).get(ownPath).set(auth);
    try {
      await prisma.educationDirectoryOffer.create({
        data: { id: offerId, campusId: original.offerId, label: 'New program' },
      });
      await prisma.offerServiceCandidate.createMany({
        data: [
          { offerId, serviceReference: 192 },
          { offerId, serviceReference: 121 },
          { offerId: original.offerId, serviceReference: 191 },
        ],
      });
      await prisma.studentServiceChoice.create({
        data: {
          studentId,
          serviceReference: 191,
          pricingType: 'HOURLY',
          priceCents: 1500,
        },
      });
      const old = await prisma.studentEducation.findFirstOrThrow({
        where: { studentId },
      });
      const first = await upload(student.authorization, old.id).expect(201);
      await review(admin.authorization, first.body.id, {
        status: 'APPROVED',
      }).expect(200);
      await publish().expect(200);
      const prepare = () =>
        request(app)
          .put('/api/student-educations/' + old.id + '/replacement')
          .set(auth)
          .send({ catalogOfferId: offerId, startDate: defaultDates.validFrom });
      const draft = await prepare().expect(200);
      expect(draft.body.services).toMatchObject([
        { serviceReference: 191, compatible: false, priceCents: 1500 },
        { serviceReference: 192, compatible: true, priceCents: 1800 },
      ]);
      jest.mocked(scanStudentDocument).mockResolvedValueOnce('DETECTED');
      await upload(student.authorization, draft.body.id).expect(422, rejected);
      await request(app).get(publicPath).expect(200);
      expect((await status()).body.currentStatus).toBe('APPROVED');
      const sent = await upload(student.authorization, draft.body.id).expect(
        201,
      );
      await request(app).get(publicPath).expect(404);
      await publish().expect(409);
      await prepare().expect(409);
      await review(admin.authorization, sent.body.id, {
        status: 'REJECTED',
        rejectionReason: 'Unreadable',
      }).expect(200);
      await publish().expect(409);
      expect((await status()).body).toMatchObject({
        coverage: { allowsPublicProfile: false },
        education: {
          activeId: old.id,
          id: sent.body.educationId,
          catalogCampusId: original.offerId,
          startDate: defaultDates.validFrom,
          changing: true,
          canChange: true,
          canRenew: false,
        },
      });
      const corrected = await prepare().expect(200);
      const retry = await upload(
        student.authorization,
        corrected.body.id,
      ).expect(201);
      await review(admin.authorization, retry.body.id, {
        status: 'APPROVED',
      }).expect(200);
      await request(app).get(publicPath).expect(404);
      const list = await request(app)
        .get('/api/student-educations/me')
        .set(auth);
      expect(list.body).toMatchObject([
        { id: corrected.body.id, editLock: 'VERIFIED' },
      ]);
      expect(
        (
          await prisma.studentEducation.findUniqueOrThrow({
            where: { id: old.id },
          })
        ).state,
      ).toBe('ARCHIVED');
      expect((await status()).body.education).toMatchObject({
        changed: true,
        changing: false,
        services: [
          { serviceReference: 191, compatible: false },
          { serviceReference: 192, compatible: true, priceCents: 1800 },
        ],
      });
      await publish().expect(200);
      expect((await status()).body.education.changed).toBe(false);
      const result = await request(app).get(publicPath).expect(200);
      expect(result.body.services).toMatchObject([
        { id: 'hors-cesu-192', priceCents: 1800 },
      ]);
      const directory = await request(app)
        .get('/api/student-profiles')
        .expect(200);
      expect(directory.body.items).toMatchObject([
        {
          userId: studentId,
          education: 'New program',
          services: [{ id: 'hors-cesu-192', priceCents: 1800 }],
        },
      ]);
      await upload(student.authorization, old.id).expect(409);
    } finally {
      await prisma.offerServiceCandidate.deleteMany({ where: { offerId } });
      await removePublicationCatalog(studentId, original);
    }
  });

  it('does not let a direct upload or approval pick a course on an ambiguous legacy account', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const studentId = student.id;
    const first = await prisma.studentEducation.create({
      data: { studentId, title: 'Current course' },
    });
    const second = await prisma.studentEducation.create({
      data: { studentId, title: 'Old course', state: 'VERIFIED' },
    });
    await upload(student.authorization, first.id).expect(409);
    expect(
      (
        await request(app)
          .get(ownPath)
          .set('Authorization', student.authorization)
      ).body.education.canChange,
    ).toBe(false);
    await prisma.studentEducation.delete({ where: { id: second.id } });
    const previous = await createVerification(
      studentId,
      VerificationStatus.APPROVED,
    );
    await prisma.studentVerification.update({
      where: { id: previous.id },
      data: { educationId: first.id },
    });
    const pending = await upload(student.authorization, first.id).expect(201);
    const extra = await prisma.studentEducation.create({
      data: { studentId, title: 'Imported' },
    });
    await review(admin.authorization, pending.body.id, {
      status: 'APPROVED',
    }).expect(409);
    await prisma.studentEducation.delete({ where: { id: extra.id } });
    // An untrusted historical link is not a renewal, even with the same end date.
    await review(admin.authorization, pending.body.id, {
      status: 'APPROVED',
      validFrom: dateOnly(new Date(today.getTime() + 86_400_000)),
    }).expect(200);
    expect(
      (
        await prisma.studentVerification.findUniqueOrThrow({
          where: { id: previous.id },
        })
      ).replacedOn,
    ).toEqual(today);
  });

  it('cannot use the previous course during a future replacement or silently republish on approval', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const studentId = student.id;
    const auth = { Authorization: student.authorization };
    const catalog = await meetPublicationRequirements(studentId);
    try {
      const current = await prisma.studentEducation.findFirstOrThrow({
        where: { studentId },
      });
      const first = await upload(student.authorization, current.id).expect(201);
      await review(admin.authorization, first.body.id, {
        status: 'APPROVED',
      }).expect(200);
      const replace = () =>
        request(app)
          .put('/api/student-educations/' + current.id + '/replacement')
          .set(auth)
          .send({
            catalogOfferId: catalog.offerId,
            startDate: defaultDates.validFrom,
          });
      const stale = await replace().expect(200);
      const next = await replace().expect(200);
      await upload(student.authorization, stale.body.id).expect(404);
      const sent = await upload(student.authorization, next.body.id).expect(
        201,
      );
      const tomorrow = dateOnly(new Date(today.getTime() + 86_400_000));
      await review(admin.authorization, sent.body.id, {
        status: 'APPROVED',
        validFrom: tomorrow,
      }).expect(200);
      const history = await request(app).get(ownPath).set(auth).expect(200);
      expect(history.body.coverage).toMatchObject({
        validityStatus: 'NOT_YET_VALID',
        allowsPublicProfile: false,
      });
      await request(app)
        .post('/api/student-profiles/me/publish')
        .set(auth)
        .expect(409);
    } finally {
      await removePublicationCatalog(studentId, catalog);
    }
  });

  it('stores the file privately, preserves refusal history and accepts a replacement', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const other = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Formation test' },
    });
    await upload(other.authorization, education.id).expect(404);
    const submitted = await upload(student.authorization, education.id).expect(
      201,
    );
    expect(submitted.body).toMatchObject({
      educationId: education.id,
      ...defaultDates,
      status: 'PENDING',
      scanStatus: 'CLEAN',
    });
    expect(submitted.body).not.toHaveProperty('schoolDocumentStorageKey');
    expect(objects.size).toBe(1);

    const documentPath = adminPath + '/' + submitted.body.id + '/document';
    await request(app)
      .get(documentPath)
      .set('Authorization', student.authorization)
      .expect(403);
    await prisma.studentVerification.update({
      where: { id: submitted.body.id },
      data: { scanStatus: null },
    });
    const callsBefore = jest.mocked(globalThis.fetch).mock.calls.length;
    await request(app)
      .get(documentPath)
      .set('Authorization', admin.authorization)
      .expect(404);
    expect(jest.mocked(globalThis.fetch).mock.calls).toHaveLength(callsBefore);
    await prisma.studentVerification.update({
      where: { id: submitted.body.id },
      data: { scanStatus: 'CLEAN' },
    });
    const attachment = await request(app)
      .get(documentPath)
      .set('Authorization', admin.authorization)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(attachment.body).toEqual(document);
    await review(admin.authorization, submitted.body.id, {
      status: 'REJECTED',
      rejectionReason: 'Justificatif illisible',
    }).expect(200);
    await request(app)
      .get(documentPath)
      .set('Authorization', admin.authorization)
      .expect(404);
    await purgeDueStudentDocuments();
    expect(objects.size).toBe(0);

    const replacement = await upload(
      student.authorization,
      education.id,
    ).expect(201);
    const history = await request(app)
      .get(ownPath)
      .set('Authorization', student.authorization)
      .expect(200);
    expect(history.body.history).toMatchObject([
      { id: replacement.body.id, status: 'PENDING' },
      {
        id: submitted.body.id,
        status: 'REJECTED',
        rejectionReason: 'Justificatif illisible',
      },
    ]);
  });

  it('does not send a document to the scanner when storage is unconfigured', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course' },
    });
    jest.replaceProperty(config, 'supabaseStorageSecret', '');
    await upload(student.authorization, education.id)
      .expect('Cache-Control', 'private, no-store')
      .expect(503, unavailable);
    expect(scanStudentDocument).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
  });

  it.each([
    ['image/jpeg', jpeg, '.jpg'],
    ['image/png', png, '.png'],
  ] as const)(
    'stores only the scanned %s bytes',
    async (type, image, extension) => {
      const student = await createAccount(UserRole.STUDENT);
      const education = await prisma.studentEducation.create({
        data: { studentId: student.id, title: 'Test course' },
      });
      await upload(student.authorization, education.id, image, type).expect(
        201,
      );
      expect(scanStudentDocument).toHaveBeenCalledWith(image);
      expect([...objects.values()]).toEqual([image]);
      expect([...objects.keys()][0].endsWith(extension)).toBe(true);
    },
  );

  it('does not reserve, write or delete an object when the bucket is incompatible', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course' },
    });
    const before = await prisma.studentVerificationObjectCleanup.count();
    jest
      .mocked(globalThis.fetch)
      .mockResolvedValueOnce(Response.json({ public: true }));
    await upload(student.authorization, education.id).expect(503);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(await prisma.studentVerificationObjectCleanup.count()).toBe(before);
    expect(objects.size).toBe(0);
  });

  it('removes an uploaded object if the storage acknowledgement is lost and allows retry', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course' },
    });
    const storage = jest.mocked(globalThis.fetch);
    const handle = storage.getMockImplementation()!;
    storage
      .mockImplementationOnce(handle)
      .mockImplementationOnce(async (url, options) => {
        await handle(url, options);
        throw new Error('Storage response lost');
      });
    await upload(student.authorization, education.id)
      .expect('Cache-Control', 'private, no-store')
      .expect(503, unavailable);
    expect(objects.size).toBe(0);
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
    await upload(student.authorization, education.id).expect(201);
    expect(objects.size).toBe(1);
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(1);
  });

  it('removes a late storage write on the second pass without touching a retry', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course' },
    });
    const storage = jest.mocked(globalThis.fetch);
    const handle = storage.getMockImplementation()!;
    let lateWrite: () => Promise<Response>;
    storage
      .mockImplementationOnce(handle)
      .mockImplementationOnce(async (url, options) => {
        lateWrite = () => handle(url, options);
        throw new Error('Storage timed out before writing');
      });
    await upload(student.authorization, education.id).expect(503);
    expect(objects.size).toBe(0);
    await lateWrite!();
    const [abandoned] = objects.keys();
    await upload(student.authorization, education.id).expect(201);
    expect(objects.size).toBe(2);
    await prisma.studentVerificationObjectCleanup.update({
      where: { storageKey: abandoned },
      data: { deleteAfter: new Date(0) },
    });
    await purgeDueStudentDocuments();
    expect(objects.has(abandoned)).toBe(false);
    expect([...objects.values()]).toEqual([document]);
  });

  it('limits concurrent uploads and frees the slots after a scanner failure', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course' },
    });
    let release!: () => void;
    let notify!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      notify = resolve;
    });
    let count = 0;
    jest.mocked(scanStudentDocument).mockImplementation(async () => {
      if (++count === 3) notify();
      await held;
      return 'UNAVAILABLE' as const;
    });
    const pending = Promise.all(
      Array.from({ length: 3 }, () =>
        upload(student.authorization, education.id).expect(503),
      ),
    );
    try {
      await started;
      const busy = await upload(student.authorization, education.id).expect(
        503,
      );
      expect(busy.body).toEqual(unavailable);
      expect(scanStudentDocument).toHaveBeenCalledTimes(3);
    } finally {
      release();
      await pending;
    }
    expect(objects.size).toBe(0);
    jest.mocked(scanStudentDocument).mockResolvedValue('CLEAN');
    await upload(student.authorization, education.id).expect(201);
  });

  it('blocks a failed scan, records a detection without an object and accepts a clean replacement', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Formation test' },
    });
    jest
      .mocked(scanStudentDocument)
      .mockResolvedValueOnce('UNAVAILABLE')
      .mockResolvedValueOnce('DETECTED');

    await upload(student.authorization, education.id)
      .expect('Cache-Control', 'private, no-store')
      .expect(503, unavailable);
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id },
      }),
    ).toBe(0);
    await upload(student.authorization, education.id)
      .expect('Cache-Control', 'private, no-store')
      .expect(422, rejected);
    const refused = await prisma.studentVerification.findFirstOrThrow({
      where: { studentId: student.id },
    });
    expect(refused).toMatchObject({
      status: 'REJECTED',
      scanStatus: 'DETECTED',
      schoolDocumentStorageKey: null,
      rejectionReason: rejected.message,
    });
    const legacyReason = 'Former internal detail';
    await prisma.studentVerification.update({
      where: { id: refused.id },
      data: { rejectionReason: legacyReason },
    });
    const readHistory = () =>
      request(app)
        .get(ownPath)
        .set('Authorization', student.authorization)
        .expect('Cache-Control', 'private, no-store')
        .expect(200);
    const decision = await readHistory();
    expect(decision.body.history[0]).toMatchObject({
      id: refused.id,
      status: 'REJECTED',
      scanStatus: null,
      rejectionReason: rejected.message,
    });
    expect(decision.text).not.toContain(legacyReason);
    await request(app)
      .get(adminPath + '/' + refused.id)
      .set('Authorization', student.authorization)
      .expect(403);
    const internal = await request(app)
      .get(adminPath + '/' + refused.id)
      .set('Authorization', admin.authorization)
      .expect(200);
    expect(internal.body).toMatchObject({
      scanStatus: 'DETECTED',
      rejectionReason: legacyReason,
    });
    await request(app)
      .get(adminPath + '/' + refused.id + '/document')
      .set('Authorization', admin.authorization)
      .expect(404);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    const replacement = await upload(
      student.authorization,
      education.id,
    ).expect(201);
    expect(replacement.body).toMatchObject({
      status: 'PENDING',
      scanStatus: 'CLEAN',
    });
    const history = await readHistory();
    expect(history.body.history).toMatchObject([
      { id: replacement.body.id, status: 'PENDING', scanStatus: null },
      {
        id: refused.id,
        status: 'REJECTED',
        scanStatus: null,
        rejectionReason: rejected.message,
      },
    ]);
    expect(history.text).not.toContain(legacyReason);
    expect(objects.size).toBe(1);
  });

  it('rejects empty, oversized and incompatible documents before storing an object', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Formation test' },
    });
    await upload(student.authorization, education.id, Buffer.alloc(0)).expect(
      400,
    );
    await upload(
      student.authorization,
      education.id,
      Buffer.from('Invalid file'),
    ).expect(415);
    await upload(
      student.authorization,
      education.id,
      Buffer.alloc(maxStudentDocumentSize + 1),
    ).expect(413);
    await upload(
      student.authorization,
      education.id,
      Buffer.from('%PDF-1.7\ntruncated'),
    ).expect(415);
    expect(scanStudentDocument).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('shows an expired request and accepts a replacement before the old file is cleaned up', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Formation test' },
    });
    const first = await upload(student.authorization, education.id).expect(201);
    await upload(student.authorization, education.id).expect(409);
    const [oldKey] = objects.keys();
    const day = 86_400_000;
    const now = Date.now();
    await prisma.studentVerification.update({
      where: { id: first.body.id },
      data: { createdAt: new Date(now - 31 * day) },
    });
    await prisma.studentVerificationObjectCleanup.update({
      where: { storageKey: oldKey },
      data: { deleteAfter: new Date(now - day) },
    });

    const current = () =>
      request(app).get(ownPath).set('Authorization', student.authorization);
    const expired = await current().expect(200);
    expect(expired.body.currentStatus).toBe('REJECTED');
    expect(expired.body.history[0]).toMatchObject({
      id: first.body.id,
      status: 'REJECTED',
      rejectionReason: expect.stringContaining('échéance'),
      reviewedAt: null,
    });
    await request(app)
      .get(adminPath + '/' + first.body.id + '/document')
      .set('Authorization', admin.authorization)
      .expect(404);
    await review(admin.authorization, first.body.id, {
      status: 'APPROVED',
    }).expect(409);
    expect(objects.has(oldKey)).toBe(true);

    const replacement = await upload(
      student.authorization,
      education.id,
    ).expect(201);
    const history = await current().expect(200);
    expect(history.body.currentStatus).toBe('PENDING');
    expect(history.body.history).toMatchObject([
      { id: replacement.body.id, status: 'PENDING' },
      { id: first.body.id, status: 'REJECTED', reviewedAt: null },
    ]);
    const previous = await prisma.studentVerification.findUniqueOrThrow({
      where: { id: first.body.id },
    });
    expect(previous).toMatchObject({
      status: 'REJECTED',
      reviewedAt: null,
      schoolDocumentStorageKey: oldKey,
    });
    expect(objects.size).toBe(2);

    await purgeDueStudentDocuments();
    expect(objects.has(oldKey)).toBe(false);
    expect(objects.size).toBe(1);
  });

  it('keeps one pending request and cleans up the second upload under concurrency', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Formation test' },
    });
    const responses = await Promise.all([
      upload(student.authorization, education.id),
      upload(student.authorization, education.id),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(objects.size).toBe(1);
    expect(
      await prisma.studentVerification.count({
        where: { studentId: student.id, status: 'PENDING' },
      }),
    ).toBe(1);
  });

  it('uses the corrected start for replacement and the corrected end for renewal', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const admin = await createAccount(UserRole.ADMIN);
    const education = await prisma.studentEducation.create({
      data: { studentId: student.id, title: 'Test course', state: 'VERIFIED' },
    });
    const oldEnd = new Date(today.getTime() - 86_400_000);
    const previous = await prisma.studentVerification.create({
      data: {
        studentId: student.id,
        educationId: education.id,
        status: 'APPROVED',
        createdAt: new Date(today.getTime() - 365 * 86_400_000),
        validFrom: new Date(today.getTime() - 365 * 86_400_000),
        validUntil: oldEnd,
        ...certificateRenewalDates(oldEnd),
      },
    });
    const pending = await upload(student.authorization, education.id).expect(
      201,
    );
    const reviewPath = pending.body.id as string;
    const correctedStart = dateOnly(new Date(today.getTime() + 2 * 86_400_000));
    const correctedEnd = dateOnly(new Date(today.getTime() + 7 * 86_400_000));
    await prisma.studentVerification.update({
      where: { id: reviewPath },
      data: { scanStatus: null },
    });
    const blocked = await review(admin.authorization, reviewPath, {
      status: 'APPROVED',
      validUntil: correctedEnd,
    }).expect(409);
    expect(blocked.body.code).toBe('STUDENT_DOCUMENT_SCAN_NOT_CLEAN');
    await prisma.studentVerification.update({
      where: { id: reviewPath },
      data: { scanStatus: 'CLEAN' },
    });
    await review(admin.authorization, reviewPath, {
      status: 'APPROVED',
      validFrom: correctedEnd,
      validUntil: correctedStart,
    }).expect(400);
    await review(admin.authorization, reviewPath, {
      status: 'REJECTED',
      rejectionReason: 'Test fixture',
      validFrom: correctedStart,
    }).expect(400);
    const decision = await review(admin.authorization, reviewPath, {
      status: 'APPROVED',
      validFrom: correctedStart,
      validUntil: correctedEnd,
    }).expect(200);
    expect(decision.body).toMatchObject({
      validFrom: correctedStart,
      validUntil: correctedEnd,
      status: 'APPROVED',
    });
    const replaced = await prisma.studentVerification.findUniqueOrThrow({
      where: { id: previous.id },
    });
    expect(replaced.replacedOn).toEqual(new Date(correctedStart));
    const saved = await prisma.studentVerification.findUniqueOrThrow({
      where: { id: reviewPath },
    });
    expect(saved).toMatchObject({
      validFrom: new Date(correctedStart),
      validUntil: new Date(correctedEnd),
      ...certificateRenewalDates(new Date(correctedEnd)),
    });
    expect(
      await prisma.adminAuditLog.findFirst({
        where: {
          action: 'STUDENT_DOCUMENT_START_DATE_CORRECTED',
          targetId: student.id,
        },
        select: { details: true },
      }),
    ).toEqual({
      details: {
        verificationId: reviewPath,
        previousValidFrom: defaultDates.validFrom,
        validFrom: correctedStart,
      },
    });
    await request(app)
      .get(adminPath + '/renewals')
      .set('Authorization', student.authorization)
      .expect(403);
    const queue = await request(app)
      .get(adminPath + '/renewals')
      .set('Authorization', admin.authorization)
      .expect(200);
    expect(queue.body.items).toContainEqual(
      expect.objectContaining({
        id: reviewPath,
        coverage: expect.objectContaining({
          validityStatus: 'NOT_YET_VALID',
          validUntil: correctedEnd,
        }),
      }),
    );
  });

  it('hides an overdue profile, keeps timely renewals visible while pending and accepts late renewals in draft', async () => {
    const student = await createAccount(UserRole.STUDENT);
    const domain = await prisma.domain.create({
      data: { label: randomUUID() },
    });
    const profilePath = '/api/users/' + student.id + '/student-profile';
    const validUntil = new Date(today.getTime() - 37 * 86_400_000);
    const dates = certificateRenewalDates(validUntil);
    let catalog: Awaited<
      ReturnType<typeof meetPublicationRequirements>
    > | null = null;
    try {
      await prisma.studentProfile.update({
        where: { userId: student.id },
        data: { status: 'VISIBLE', domainId: domain.id },
      });
      catalog = await meetPublicationRequirements(student.id);
      const link = await confirmedEducation(student.id);
      await prisma.studentVerification.create({
        data: {
          studentId: student.id,
          status: 'APPROVED',
          ...link,
          validFrom: new Date(today.getTime() - 180 * 86_400_000),
          validUntil,
          createdAt: new Date(today.getTime() - 180 * 86_400_000),
          ...dates,
        },
      });
      await request(app).get(profilePath).expect(404);
      const timely = await createVerification(
        student.id,
        VerificationStatus.PENDING,
        dates.renewalDeadline,
      );
      await prisma.studentVerification.update({
        where: { id: timely.id },
        data: link,
      });
      await request(app).get(profilePath).expect(200);
      await prisma.studentVerification.update({
        where: { id: timely.id },
        data: { status: 'REJECTED' },
      });
      await request(app).get(profilePath).expect(404);
      await upload(student.authorization, link.educationId).expect(201);
      expect(
        await prisma.studentProfile.findUnique({
          where: { userId: student.id },
        }),
      ).toMatchObject({ status: 'DRAFT' });
    } finally {
      if (catalog) await removePublicationCatalog(student.id, catalog);
      await prisma.studentProfile.update({
        where: { userId: student.id },
        data: { domainId: null },
      });
      await prisma.domain.delete({ where: { id: domain.id } });
    }
  });
});
