import {
  certificateCoverage,
  certificateRenewalDates,
  dateOnly,
  parisDate,
  readCertificateDate,
  renewalDueWhere,
  serializeCertificateDates,
  studentDocumentReviewCutoff,
} from '@/modules/students/verifications/student-verification-validity';
import {
  AccountStatus,
  Prisma,
  StudentDocumentScanStatus,
  UserRole,
  VerificationStatus,
} from '@prisma/client';
import {
  raw,
  Router,
  type ErrorRequestHandler,
  type RequestHandler,
} from 'express';
import { config } from '@/config/env';
import {
  approveEducation,
  educationImpact,
} from '@/modules/students/educations/student-education-change';
import { lockStudentProfile } from '@/modules/students/eligibility';
import { AppError } from '@/errors/app-error';
import {
  scannerWakeRateLimit,
  scannerStudentRateLimit,
  studentDocumentRateLimit,
} from '@/middlewares/rate-limit.middleware';
import { prepareScanner } from './student-verification-scanner';
import { assertCurrent, adminActor } from '@/modules/auth/admin-access';
import {
  recordAction,
  reviewerAccess,
  usedAuthorization,
} from './records-access';
import { logAdminAction } from '@/modules/admin-users/admin-audit';
import { getAuthUser } from '@/modules/auth/auth-user';
import {
  requireAuth,
  requireAuthAllowUnverified,
} from '@/modules/auth/auth.middleware';
import { requireStudent } from '@/modules/students/require-student';
import {
  detectedDocumentReason,
  expiredStudentVerificationDecision,
  scheduleStudentDocumentDeletion,
  studentVerificationSelect,
  submitStudentVerification,
} from '@/modules/students/verifications/student-verification-documents';
import {
  downloadStudentDocument,
  maxStudentDocumentSize,
  studentDocumentType,
  validateStudentDocument,
  verificationStorageConfigured,
} from '@/modules/students/verifications/student-verification-storage';
import {
  readStudentVerificationReview,
  studentVerificationOrder,
} from '@/modules/students/verifications/student-verifications';
import { prisma } from '@/prisma/client';
import { uuidRegex } from '@/validation/input-formats';

export const studentVerificationsRouter = Router();

const adminVerificationSelect = {
  ...studentVerificationSelect,
  studentId: true,
  reviewedByUserId: true,
  catalogOfferId: true,
};

const activeStudentVerification = {
  student: {
    user: {
      status: AccountStatus.ACTIVE,
      roles: { some: { role: UserRole.STUDENT } },
    },
  },
} satisfies Prisma.StudentVerificationWhereInput;

const reviewableVerificationSelect = {
  id: true,
  status: true,
  scanStatus: true,
  createdAt: true,
  validFrom: true,
  validUntil: true,
  student: {
    select: {
      user: {
        select: { profile: { select: { firstName: true, lastName: true } } },
      },
    },
  },
} satisfies Prisma.StudentVerificationSelect;

function reviewableVerification() {
  return {
    ...activeStudentVerification,
    status: VerificationStatus.PENDING,
    scanStatus: StudentDocumentScanStatus.CLEAN,
    validFrom: { not: null },
    createdAt: { gt: studentDocumentReviewCutoff(new Date()) },
    schoolDocumentStorageKey: { not: null },
  } satisfies Prisma.StudentVerificationWhereInput;
}

function serializeReviewableVerification({
  student,
  validFrom,
  validUntil,
  ...verification
}: Prisma.StudentVerificationGetPayload<{
  select: typeof reviewableVerificationSelect;
}>) {
  const { profile } = student.user;
  return {
    ...verification,
    firstName: profile?.firstName ?? null,
    lastName: profile?.lastName ?? null,
    validFrom: validFrom ? dateOnly(validFrom) : null,
    validUntil: validUntil ? dateOnly(validUntil) : null,
  };
}

const queueSize = 50;

const requireStudentVerificationReviewer: RequestHandler = (
  _request,
  response,
  next,
) => {
  const admin = getAuthUser(response);
  if (!admin.roles.includes(UserRole.ADMIN)) {
    throw new AppError(403, 'FORBIDDEN', 'Administrator role required');
  }
  if (!config.studentVerificationReviewerIds.has(admin.id)) {
    throw new AppError(
      403,
      'STUDENT_VERIFICATION_REVIEW_FORBIDDEN',
      'Student verification reviewer access required',
    );
  }
  next();
};

function readVerificationId(id: unknown) {
  if (typeof id !== 'string' || !uuidRegex.test(id)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Verification ID is invalid');
  }
  return id;
}

function verificationNotFound() {
  return new AppError(
    404,
    'STUDENT_VERIFICATION_NOT_FOUND',
    'Student verification not found',
  );
}

function downloadableVerification(id: string) {
  return {
    id,
    ...activeStudentVerification,
    status: VerificationStatus.PENDING,
    scanStatus: StudentDocumentScanStatus.CLEAN,
    createdAt: { gt: studentDocumentReviewCutoff(new Date()) },
  } satisfies Prisma.StudentVerificationWhereUniqueInput;
}

async function prepareApprovedDates(
  tx: Prisma.TransactionClient,
  original: {
    studentId: string;
    educationId: string | null;
    education: { state: string } | null;
    validFrom: Date | null;
    validUntil: Date | null;
  },
  status: VerificationStatus,
  corrections: { validFrom?: Date; validUntil?: Date },
) {
  if (status !== VerificationStatus.APPROVED) return undefined;
  const validFrom = corrections.validFrom ?? original.validFrom;
  const validUntil = corrections.validUntil ?? original.validUntil;
  if (!original.validFrom || !validUntil) {
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_DATES_REQUIRED',
      'A dated certificate is required for approval',
    );
  }
  if (!validFrom || validUntil < validFrom) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'End date must be on or after the start date',
    );
  }
  const previous =
    original.education?.state === 'VERIFIED'
      ? await tx.studentVerification.findFirst({
          where: {
            studentId: original.studentId,
            educationId: original.educationId,
            status: VerificationStatus.APPROVED,
            validUntil: { not: null },
          },
          orderBy: studentVerificationOrder,
          select: { validUntil: true },
        })
      : null;
  if (previous?.validUntil && validUntil <= previous.validUntil) {
    throw new AppError(
      409,
      'STUDENT_VERIFICATION_NOT_EXTENDED',
      'Renewal must extend the approved end date',
    );
  }
  return { validFrom, validUntil, ...certificateRenewalDates(validUntil) };
}

// Limit buffered uploads per process, including requests waiting for the scanner.
const readDocument = raw({
  type: () => true,
  inflate: false,
  limit: maxStudentDocumentSize,
});
const maxActiveUploads = 3;
let activeUploads = 0;

function boundedUpload(handle: RequestHandler): RequestHandler {
  return async (request, response, next) => {
    if (activeUploads >= maxActiveUploads) {
      throw new AppError(
        503,
        'STUDENT_DOCUMENT_BUSY',
        'All upload slots are in use',
      );
    }
    activeUploads++;
    try {
      await new Promise<void>((resolve, reject) => {
        readDocument(request, response, (error: unknown) => {
          if (!error) resolve();
          else
            reject(
              error instanceof Error
                ? error
                : new Error('Invalid document body'),
            );
        });
      });
      if (!response.destroyed) await handle(request, response, next);
    } finally {
      activeUploads--;
    }
  };
}

function requireDocumentStorage() {
  if (!verificationStorageConfigured()) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE',
      'Private storage is not configured',
    );
  }
}

const scannerStatus: RequestHandler = async (request, response) => {
  requireStudent(response);
  requireDocumentStorage();
  const status = await prepareScanner(request.method === 'POST');
  response.set('Cache-Control', 'private, no-store');
  response.status(status === 'ready' ? 200 : 202).json({ status });
};

studentVerificationsRouter.post(
  '/student-verifications/prepare',
  requireAuth,
  scannerWakeRateLimit,
  scannerStudentRateLimit,
  scannerStatus,
);
studentVerificationsRouter.get(
  '/student-verifications/prepare',
  requireAuth,
  scannerStatus,
);

studentVerificationsRouter.post(
  '/student-verifications',
  requireAuth,
  studentDocumentRateLimit,
  async (request, response, next) => {
    requireStudent(response);
    studentDocumentType(request.get('Content-Type'));
    requireDocumentStorage();
    if ((await prepareScanner(false)) !== 'ready')
      throw new AppError(
        503,
        'STUDENT_DOCUMENT_SCAN_STARTING',
        'Scanner is starting',
      );
    next();
  },
  boundedUpload(async (request, response) => {
    const student = requireStudent(response);
    const { educationId } = request.query;
    if (typeof educationId !== 'string' || !uuidRegex.test(educationId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Education ID is invalid');
    }
    const validFrom = readCertificateDate(request.query.validFrom, 'validFrom');
    const validUntil = readCertificateDate(
      request.query.validUntil,
      'validUntil',
    );
    if (validUntil < validFrom) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'End date must be on or after the start date',
      );
    }
    const type = studentDocumentType(request.get('Content-Type'));
    const document = validateStudentDocument(type, request.body);
    const verification = await submitStudentVerification(
      student.id,
      educationId,
      { validFrom, validUntil },
      { ...document, type },
    );
    response.set('Cache-Control', 'private, no-store');
    if (verification.scanStatus === StudentDocumentScanStatus.DETECTED) {
      throw new AppError(
        422,
        'STUDENT_DOCUMENT_DETECTED',
        detectedDocumentReason,
      );
    }
    response.status(201).json(serializeCertificateDates(verification));
  }),
);

studentVerificationsRouter.get(
  '/student-verifications/me',
  requireAuth,
  async (_request, response) => {
    const student = requireStudent(response);
    const profile = await prisma.studentProfile.findUnique({
      where: { userId: student.id },
      select: {
        status: true,
        _count: { select: { educations: { where: { state: 'ARCHIVED' } } } },
        educations: {
          where: { state: { in: ['DECLARED', 'VERIFIED', 'SUBMITTED'] } },
          select: {
            id: true,
            state: true,
            title: true,
            school: true,
            level: true,
            source: true,
            studyFieldId: true,
            catalogCampusId: true,
            catalogOfferId: true,
            startDate: true,
            endDate: true,
          },
        },
        verifications: {
          orderBy: studentVerificationOrder,
          select: studentVerificationSelect,
        },
      },
    });
    if (!profile) {
      throw new AppError(
        404,
        'STUDENT_PROFILE_NOT_FOUND',
        'Student profile not found',
      );
    }

    const now = new Date();
    const today = parisDate(now);
    const latest = profile.verifications[0] ?? null;
    const approved =
      profile.verifications.find(
        (item) =>
          item.status === VerificationStatus.APPROVED &&
          item.validFrom &&
          item.validFrom <= today &&
          (!item.replacedOn || item.replacedOn > today),
      ) ?? null;
    const cutoff = studentDocumentReviewCutoff(now);
    const history = profile.verifications.map((verification) => {
      const decision =
        verification.status === VerificationStatus.PENDING &&
        verification.createdAt <= cutoff
          ? { ...verification, ...expiredStudentVerificationDecision }
          : verification;
      return serializeCertificateDates({
        ...decision,
        // Keep the nullable field for existing clients, not the internal result.
        scanStatus: null,
        rejectionReason:
          verification.scanStatus === StudentDocumentScanStatus.DETECTED
            ? detectedDocumentReason
            : decision.rejectionReason,
      });
    });
    const active = profile.educations.find((row) => row.state === 'VERIFIED');
    const change = profile.educations.find((row) => row.state === 'SUBMITTED');
    const completed =
      !change &&
      !!active &&
      profile._count.educations > 0 &&
      profile.status === 'DRAFT';
    const subject = change ?? active;
    const pending = history[0]?.status === 'PENDING';
    const coverage = certificateCoverage(approved, latest, now);
    if (change || !active || active.id !== approved?.educationId)
      coverage.allowsPublicProfile = false;

    const lastApproval = profile.verifications.find(
      (row) => row.educationId === active?.id && row.status === 'APPROVED',
    );
    const renewalOpen =
      !lastApproval?.reminderOn || lastApproval.reminderOn <= today;
    const single =
      !!active &&
      profile.educations.filter((row) => row.state !== 'SUBMITTED').length ===
        1;
    const actions = subject
      ? {
          activeId: active?.id,
          id: subject.id,
          title: subject.title,
          school: subject.school,
          level: subject.level,
          source: subject.source,
          studyFieldId: subject.studyFieldId,
          startDate: subject.startDate ? dateOnly(subject.startDate) : null,
          endDate: subject.endDate ? dateOnly(subject.endDate) : null,
          catalogCampusId: subject.catalogCampusId,
          catalogOfferId: subject.catalogOfferId,
          changing: !!change,
          changed: completed,
          canChange: !pending && single,
          canRenew: single && !change && !pending && renewalOpen,
          services:
            change || completed
              ? await educationImpact(
                  prisma,
                  student.id,
                  subject.catalogOfferId,
                  completed,
                )
              : [],
        }
      : undefined;
    response.set('Cache-Control', 'private, no-store').json({
      ...(actions && { education: actions }),
      currentStatus: history[0]?.status ?? null,
      coverage,
      history,
    });
  },
);

// Only translate errors on the student routes. Reviewers retain their own contract.
const studentDocumentError: ErrorRequestHandler = (
  error,
  _request,
  response,
  next,
) => {
  response.set('Cache-Control', 'private, no-store');
  if (!(error instanceof AppError)) return next(error);
  switch (error.code) {
    case 'STUDENT_DOCUMENT_DETECTED':
      return next(
        new AppError(422, 'STUDENT_DOCUMENT_REJECTED', detectedDocumentReason),
      );
    case 'STUDENT_DOCUMENT_BUSY':
    case 'STUDENT_DOCUMENT_SCAN_STARTING':
    case 'STUDENT_DOCUMENT_SCAN_UNAVAILABLE':
    case 'STUDENT_DOCUMENT_STORAGE_UNAVAILABLE':
      return next(
        new AppError(
          503,
          'STUDENT_DOCUMENT_UNAVAILABLE',
          'Le dépôt est temporairement indisponible. Réessayez dans quelques instants.',
        ),
      );
    default:
      return next(error);
  }
};

studentVerificationsRouter.use('/student-verifications', studentDocumentError);

studentVerificationsRouter.use(
  '/admin/student-verifications',
  reviewerAccess(
    Router().use(
      requireAuthAllowUnverified,
      requireStudentVerificationReviewer,
    ),
  ),
);

studentVerificationsRouter.get(
  '/admin/student-verifications',
  async (request, response) => {
    const {
      status = VerificationStatus.PENDING,
      after,
      reviewable,
    } = request.query;
    if (
      typeof status !== 'string' ||
      !Object.values(VerificationStatus).includes(status as VerificationStatus)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Verification status is invalid',
      );
    }
    if (
      after !== undefined &&
      (typeof after !== 'string' || !uuidRegex.test(after))
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Page cursor is invalid');
    }

    const page = {
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      take: queueSize + 1,
    } satisfies Prisma.StudentVerificationFindManyArgs;
    response.set('Cache-Control', 'private, no-store');
    if (reviewable === 'true') {
      const rows = await prisma.studentVerification.findMany({
        ...page,
        where: reviewableVerification(),
        select: reviewableVerificationSelect,
      });
      response.json({
        items: rows.slice(0, queueSize).map(serializeReviewableVerification),
        nextCursor: rows.length > queueSize ? rows[queueSize - 1].id : null,
      });
      return;
    }

    const rows = await prisma.studentVerification.findMany({
      ...page,
      where: {
        ...activeStudentVerification,
        status: status as VerificationStatus,
      },
      select: adminVerificationSelect,
    });
    const items = rows.slice(0, queueSize);
    response.json({
      items: items.map(serializeCertificateDates),
      nextCursor: rows.length > queueSize ? items[queueSize - 1].id : null,
    });
  },
);

studentVerificationsRouter.get(
  '/admin/student-verifications/renewals',
  async (request, response) => {
    const after = request.query.after;
    if (
      after !== undefined &&
      (typeof after !== 'string' || !uuidRegex.test(after))
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Page cursor is invalid');
    }
    const today = parisDate(new Date());
    const rows = await prisma.studentVerification.findMany({
      where: {
        ...activeStudentVerification,
        ...renewalDueWhere(today),
        student: {
          ...activeStudentVerification.student,
          educations: { none: { state: 'SUBMITTED' } },
        },
      },
      orderBy: [{ renewalDeadline: 'asc' }, { id: 'asc' }],
      ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      take: queueSize + 1,
      select: {
        ...adminVerificationSelect,
        student: {
          select: {
            verifications: {
              orderBy: studentVerificationOrder,
              take: 1,
              select: studentVerificationSelect,
            },
          },
        },
      },
    });
    const items = rows
      .slice(0, queueSize)
      .map(({ student, ...certificate }) => {
        const latest = student.verifications[0] ?? null;
        return {
          ...serializeCertificateDates(certificate),
          currentStatus: latest?.status ?? null,
          coverage: certificateCoverage(certificate, latest, new Date()),
        };
      });
    response.set('Cache-Control', 'private, no-store').json({
      items,
      nextCursor: rows.length > queueSize ? items[queueSize - 1].id : null,
    });
  },
);

studentVerificationsRouter.get(
  '/admin/student-verifications/:id/document',
  async (request, response) => {
    const actor = adminActor(response);
    const id = readVerificationId(request.params.id);
    const where = actor
      ? { id, ...reviewableVerification() }
      : downloadableVerification(id);
    const verification = await prisma.studentVerification.findUnique({
      where,
      select: { studentId: true, schoolDocumentStorageKey: true },
    });
    if (!verification?.schoolDocumentStorageKey) throw verificationNotFound();
    if (
      actor &&
      (await prisma.studentRecordAction.findUnique({
        where: { requestId: actor.requestId },
        select: { requestId: true },
      }))
    )
      throw usedAuthorization();
    const document = await downloadStudentDocument(
      verification.schoolDocumentStorageKey,
    );
    await prisma.$transaction(
      async (tx) => {
        const pending = await tx.studentVerification.findUnique({
          where: {
            ...where,
            schoolDocumentStorageKey: verification.schoolDocumentStorageKey,
          },
          select: { id: true },
        });
        if (!pending) throw verificationNotFound();
        if (actor) {
          await recordAction(tx, actor, id, 'DOWNLOADED');
          return;
        }
        const admin = getAuthUser(response);
        const reviewer = await tx.user.findUnique({
          where: {
            id: admin.id,
            status: AccountStatus.ACTIVE,
            roles: { some: { role: UserRole.ADMIN } },
          },
          select: { id: true },
        });
        if (!reviewer)
          throw new AppError(
            403,
            'FORBIDDEN',
            'Active administrator account required',
          );
        await logAdminAction(
          tx,
          admin.id,
          'STUDENT_DOCUMENT_DOWNLOADED',
          verification.studentId,
          { verificationId: id },
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    response
      .set('Cache-Control', 'private, no-store')
      .attachment(
        'justificatif.' +
          verification.schoolDocumentStorageKey.split('.').at(-1),
      )
      .type('application/octet-stream')
      .send(document);
  },
);

studentVerificationsRouter.get(
  '/admin/student-verifications/:id',
  async (request, response) => {
    const id = readVerificationId(request.params.id);
    response.set('Cache-Control', 'private, no-store');
    if (request.query.reviewable === 'true') {
      const verification = await prisma.studentVerification.findUnique({
        where: { id, ...reviewableVerification() },
        select: reviewableVerificationSelect,
      });
      if (!verification) throw verificationNotFound();
      response.json(serializeReviewableVerification(verification));
      return;
    }
    const verification = await prisma.studentVerification.findUnique({
      where: { id, ...activeStudentVerification },
      select: adminVerificationSelect,
    });
    if (!verification) throw verificationNotFound();
    response.json(serializeCertificateDates(verification));
  },
);

studentVerificationsRouter.patch(
  '/admin/student-verifications/:id/review',
  async (request, response) => {
    const actor = adminActor(response);
    const admin = actor ? undefined : getAuthUser(response);
    const id = readVerificationId(request.params.id);
    const review = readStudentVerificationReview(request.body);
    const correctedStart =
      request.body.validFrom === undefined
        ? undefined
        : readCertificateDate(request.body.validFrom, 'validFrom');
    const correctedEnd =
      request.body.validUntil === undefined
        ? undefined
        : readCertificateDate(request.body.validUntil, 'validUntil');
    if (
      (correctedStart || correctedEnd) &&
      review.status !== VerificationStatus.APPROVED
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Only an approval can correct validity dates',
      );
    }

    const verification = await prisma.$transaction(async (tx) => {
      if (admin) {
        // Serialize with changes to the legacy reviewer's public account.
        const adminAccount = await tx.user.updateMany({
          where: { id: admin.id, status: AccountStatus.ACTIVE },
          data: { status: AccountStatus.ACTIVE },
        });
        if (
          adminAccount.count === 0 ||
          !(await tx.userRoleAssignment.findUnique({
            where: { userId_role: { userId: admin.id, role: UserRole.ADMIN } },
            select: { userId: true },
          }))
        ) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Active administrator account required',
          );
        }
      }

      const where = { id, ...activeStudentVerification };
      const owner = await tx.studentVerification.findUnique({
        where,
        select: { studentId: true },
      });
      if (!owner) throw verificationNotFound();
      await lockStudentProfile(tx, owner.studentId);
      const reviewedAt = new Date();
      const original = await tx.studentVerification.findUnique({
        where,
        select: {
          studentId: true,
          educationId: true,
          catalogOfferId: true,
          education: { select: { state: true } },
          validFrom: true,
          validUntil: true,
          status: true,
          scanStatus: true,
          createdAt: true,
        },
      });
      if (!original) throw verificationNotFound();
      if (
        original.status === VerificationStatus.PENDING &&
        original.createdAt <= studentDocumentReviewCutoff(reviewedAt)
      ) {
        throw new AppError(
          409,
          'STUDENT_VERIFICATION_REVIEW_EXPIRED',
          'The review window has expired',
        );
      }
      const dates =
        original.status === VerificationStatus.PENDING
          ? await prepareApprovedDates(tx, original, review.status, {
              validFrom: correctedStart,
              validUntil: correctedEnd,
            })
          : undefined;
      const approval = review.status === VerificationStatus.APPROVED;
      if (
        (actor || approval) &&
        original.status === VerificationStatus.PENDING &&
        original.scanStatus !== StudentDocumentScanStatus.CLEAN
      ) {
        throw new AppError(
          409,
          'STUDENT_DOCUMENT_SCAN_NOT_CLEAN',
          'A favorable antivirus result is required before approval',
        );
      }
      if (actor) assertCurrent(actor);
      const [updated] = await tx.studentVerification.updateManyAndReturn({
        where: {
          ...where,
          ...(actor ? reviewableVerification() : {}),
          status: VerificationStatus.PENDING,
          ...(approval ? { scanStatus: StudentDocumentScanStatus.CLEAN } : {}),
          schoolDocumentStorageKey: { not: null },
        },
        data: {
          ...review,
          ...dates,
          reviewedByUserId: admin?.id ?? null,
          reviewedAt,
        },
        select: { ...adminVerificationSelect, schoolDocumentStorageKey: true },
      });
      if (updated) {
        const { schoolDocumentStorageKey, ...decision } = updated;
        if (dates) {
          const today = parisDate(reviewedAt);
          if (original.educationId)
            await approveEducation(
              tx,
              original.studentId,
              original.educationId,
              original.catalogOfferId,
              original.createdAt,
            );
          const replacedOn =
            original.education?.state === 'VERIFIED' && dates.validFrom > today
              ? dates.validFrom
              : today;
          await tx.studentVerification.updateMany({
            where: {
              studentId: updated.studentId,
              status: VerificationStatus.APPROVED,
              id: { not: id },
              OR: [{ replacedOn: null }, { replacedOn: { gt: replacedOn } }],
            },
            data: { replacedOn },
          });
          if (
            admin &&
            original.validFrom &&
            dates.validFrom.getTime() !== original.validFrom.getTime()
          ) {
            await logAdminAction(
              tx,
              admin.id,
              'STUDENT_DOCUMENT_START_DATE_CORRECTED',
              updated.studentId,
              {
                verificationId: id,
                previousValidFrom: dateOnly(original.validFrom),
                validFrom: dateOnly(dates.validFrom),
              },
            );
          }
          if (
            admin &&
            correctedEnd &&
            correctedEnd.getTime() !== original.validUntil?.getTime()
          ) {
            await logAdminAction(
              tx,
              admin.id,
              'STUDENT_DOCUMENT_END_DATE_CORRECTED',
              updated.studentId,
              {
                verificationId: id,
                previousValidUntil: original.validUntil
                  ? dateOnly(original.validUntil)
                  : null,
                validUntil: dateOnly(correctedEnd),
              },
            );
          }
        }
        if (actor) {
          const corrections = {
            ...(dates &&
            original.validFrom &&
            dates.validFrom.getTime() !== original.validFrom.getTime()
              ? {
                  previousValidFrom: dateOnly(original.validFrom),
                  validFrom: dateOnly(dates.validFrom),
                }
              : {}),
            ...(dates &&
            dates.validUntil.getTime() !== original.validUntil?.getTime()
              ? {
                  previousValidUntil: original.validUntil
                    ? dateOnly(original.validUntil)
                    : null,
                  validUntil: dateOnly(dates.validUntil),
                }
              : {}),
          };
          await recordAction(
            tx,
            actor,
            id,
            review.status,
            Object.keys(corrections).length ? corrections : undefined,
          );
        }
        await scheduleStudentDocumentDeletion(
          tx,
          schoolDocumentStorageKey,
          reviewedAt,
        );
        return decision;
      }

      if (
        !(await tx.studentVerification.findUnique({
          where,
          select: { id: true },
        }))
      ) {
        throw verificationNotFound();
      }
      throw new AppError(
        409,
        'STUDENT_VERIFICATION_ALREADY_REVIEWED',
        'Student verification has already been reviewed',
      );
    });

    const result = serializeCertificateDates(verification);
    response.set('Cache-Control', 'private, no-store');
    if (actor) {
      const { id, status, validFrom, validUntil } = result;
      response.json({ id, status, validFrom, validUntil });
      return;
    }
    response.json(result);
  },
);
