import {
  AccountStatus,
  Prisma,
  SpecialtySuggestionStatus,
  UserRole,
} from '@prisma/client';
import { Router, type Request } from 'express';
import {
  adminAccess,
  adminActor,
  assertCurrent,
  type AdminActor,
} from '@/modules/auth/admin-access';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';
import { requireAuthAllowUnverified } from '@/modules/auth/auth.middleware';
import { sendEmail } from '@/modules/auth/email/email';
import { catalogServiceDomainId } from '@/modules/catalog/education-directory';
import { readServiceReference } from '@/modules/students/service-choices/student-service-choices';
import {
  requiredText,
  suggestionNameKey,
} from '@/modules/students/specialties/student-specialty-suggestions.routes';
import { prisma } from '@/prisma/client';
import { uuidRegex } from '@/validation/input-formats';
import { maxLength } from '@/validation/input-limits';

export const studentSpecialtySuggestionDecisionsRouter = Router();

const requireReviewer = adminAccess(
  'SERVICES',
  Router().use(requireAuthAllowUnverified, (_req, res, next) => {
    if (!getAuthUser(res).roles.includes(UserRole.ADMIN))
      throw new AppError(403, 'FORBIDDEN', 'Administrator role required');
    next();
  }),
  (req: Request) => {
    const keys = Object.keys(req.query);
    if (req.method === 'GET')
      return (
        req.body === undefined &&
        keys.every((key) => key === 'after' || key === 'email')
      );
    const body: Record<string, unknown> | undefined = req.body;
    return (
      req.method === 'POST' &&
      !keys.length &&
      !!body &&
      Object.keys(body).length === 2 &&
      typeof (body.status === 'APPROVED' ? body.serviceId : body.reason) ===
        'string'
    );
  },
);

const queuedSuggestionSelect = {
  id: true,
  studentId: true,
  familyKey: true,
  name: true,
  description: true,
  status: true,
  serviceReference: true,
  rejectionReason: true,
  reviewedAt: true,
  createdAt: true,
} satisfies Prisma.StudentSpecialtySuggestionSelect;

const decisionSelect = {
  id: true,
  studentId: true,
  familyKey: true,
  nameKey: true,
  name: true,
  status: true,
  serviceReference: true,
  rejectionReason: true,
  reviewedById: true,
  reviewedAt: true,
  decisionEmailSentAt: true,
} satisfies Prisma.StudentSpecialtySuggestionSelect;

type Decision = {
  status: 'APPROVED' | 'REJECTED';
  serviceReference: number | null;
  rejectionReason: string | null;
};

function readDecision(body: unknown): Decision {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Decision body is invalid');
  }
  const { status, serviceId, reason } = body as Record<string, unknown>;
  if (status === SpecialtySuggestionStatus.APPROVED) {
    return {
      status: SpecialtySuggestionStatus.APPROVED,
      serviceReference: readServiceReference(serviceId),
      rejectionReason: null,
    };
  }
  if (status === SpecialtySuggestionStatus.REJECTED) {
    return {
      status: SpecialtySuggestionStatus.REJECTED,
      serviceReference: null,
      rejectionReason: requiredText(
        reason,
        'reason',
        maxLength.specialtySuggestionRejectionReason,
      ),
    };
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Decision status is invalid');
}

function suggestionNotFound() {
  return new AppError(
    404,
    'SPECIALTY_SUGGESTION_NOT_FOUND',
    'Suggestion not found',
  );
}

async function lockActiveAccount(tx: Prisma.TransactionClient, userId: string) {
  const [user] = await tx.user.updateManyAndReturn({
    where: { id: userId, status: AccountStatus.ACTIVE, anonymizedAt: null },
    data: { status: AccountStatus.ACTIVE },
    select: { email: true, emailVerifiedAt: true },
  });
  return user;
}

async function matchesCatalogService(
  tx: Prisma.TransactionClient,
  suggestion: { familyKey: string; nameKey: string },
  reference: number,
) {
  const service = await tx.nonCesuServiceCandidate.findUnique({
    where: { reference },
    select: { familyKey: true, label: true },
  });
  return (
    service !== null &&
    service.familyKey === suggestion.familyKey &&
    suggestionNameKey(service.label) === suggestion.nameKey
  );
}

async function auditAction(
  tx: Prisma.TransactionClient,
  actor: AdminActor,
  suggestionId: string,
  action: Decision['status'] | 'EMAIL_RETRY',
) {
  assertCurrent(actor);
  const { count } = await tx.studentSuggestionAction.createMany({
    data: {
      requestId: actor.requestId,
      actorId: actor.id,
      suggestionId,
      action,
    },
    skipDuplicates: true,
  });
  if (!count)
    throw new AppError(
      409,
      'SUGGESTION_AUTHORIZATION_USED',
      'Authorization already used',
    );
}

async function recordDecision(
  id: string,
  reviewer: string | AdminActor,
  decision: Decision,
) {
  return prisma.$transaction(async (tx) => {
    if (typeof reviewer === 'string') {
      const adminId = reviewer;
      if (!(await lockActiveAccount(tx, adminId))) {
        throw new AppError(403, 'ACCOUNT_NOT_ACTIVE', 'Account is not active');
      }
      const adminRole = await tx.userRoleAssignment.findUnique({
        where: { userId_role: { userId: adminId, role: UserRole.ADMIN } },
        select: { userId: true },
      });
      if (!adminRole)
        throw new AppError(403, 'FORBIDDEN', 'Administrator role required');
    }
    const original = await tx.studentSpecialtySuggestion.findUnique({
      where: { id },
      select: { studentId: true },
    });
    if (!original) throw suggestionNotFound();

    // Same applicant row as the submission and anonymization.
    await tx.user.updateMany({
      where: { id: original.studentId },
      data: { updatedAt: new Date() },
    });
    const suggestion = await tx.studentSpecialtySuggestion.findUnique({
      where: { id },
      select: decisionSelect,
    });
    if (!suggestion) throw suggestionNotFound();
    if (suggestion.status !== SpecialtySuggestionStatus.PENDING) {
      if (
        suggestion.status === decision.status &&
        suggestion.serviceReference === decision.serviceReference &&
        suggestion.rejectionReason === decision.rejectionReason
      ) {
        if (typeof reviewer !== 'string')
          await auditAction(tx, reviewer, id, 'EMAIL_RETRY');
        return suggestion;
      }
      throw new AppError(
        409,
        'SPECIALTY_SUGGESTION_ALREADY_REVIEWED',
        'Suggestion already reviewed',
      );
    }

    if (
      decision.serviceReference !== null &&
      !(await matchesCatalogService(tx, suggestion, decision.serviceReference))
    ) {
      throw new AppError(
        409,
        'SPECIALTY_SUGGESTION_NOT_IN_CATALOG',
        'Add the suggested service to its catalog domain before approving',
      );
    }
    if (typeof reviewer !== 'string')
      await auditAction(tx, reviewer, id, decision.status);
    return tx.studentSpecialtySuggestion.update({
      where: { id },
      data: {
        ...decision,
        reviewedAt: new Date(),
        reviewedById: typeof reviewer === 'string' ? reviewer : null,
      },
      select: decisionSelect,
    });
  });
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function emailDecision(id: string, studentId: string) {
  // The decision has already been committed. Hold the recipient row only during
  // the delivery attempt so anonymization or another retry cannot race the send.
  return prisma.$transaction(
    async (tx) => {
      const recipient = await lockActiveAccount(tx, studentId);
      const suggestion = await tx.studentSpecialtySuggestion.findUnique({
        where: { id },
        select: {
          status: true,
          name: true,
          familyKey: true,
          nameKey: true,
          serviceReference: true,
          rejectionReason: true,
          decisionEmailSentAt: true,
        },
      });
      if (!suggestion) throw suggestionNotFound();
      if (suggestion.decisionEmailSentAt) return 'SENT';
      if (!recipient) return 'PENDING';
      if (!recipient.email || !recipient.emailVerifiedAt)
        return 'AWAITING_VERIFIED_EMAIL';

      const approved = suggestion.status === SpecialtySuggestionStatus.APPROVED;
      if (
        approved &&
        (suggestion.serviceReference === null ||
          !(await matchesCatalogService(
            tx,
            suggestion,
            suggestion.serviceReference,
          )))
      ) {
        return 'PENDING';
      }
      const subject = approved
        ? 'Votre proposition de prestation a été ajoutée au catalogue Epolia'
        : 'Votre proposition de prestation Epolia a été refusée';
      const text = approved
        ? 'Votre proposition « ' +
          suggestion.name +
          ' » figure désormais dans le catalogue Epolia.'
        : 'L’équipe Epolia a refusé votre proposition « ' +
          suggestion.name +
          ' ».\n\nMotif du refus\n' +
          suggestion.rejectionReason;
      try {
        await sendEmail(
          {
            to: recipient.email,
            subject,
            text,
            html:
              '<p>' +
              escapeHtml(text)
                .replace(/\n\n/g, '</p><p>')
                .replace(/\n/g, '<br>') +
              '</p>',
          },
          'specialty-suggestion-decision/' + id,
        );
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === 'EMAIL_SERVICE_UNAVAILABLE' ||
            error.code === 'EMAIL_SEND_FAILED')
        ) {
          return 'PENDING';
        }
        throw error;
      }
      await tx.studentSpecialtySuggestion.update({
        where: { id },
        data: { decisionEmailSentAt: new Date() },
      });
      return 'SENT';
    },
    { timeout: 15000 },
  );
}

studentSpecialtySuggestionDecisionsRouter.get(
  '/admin/student-specialty-suggestions',
  requireReviewer,
  async (request, response) => {
    const actor = adminActor(response);
    if (
      request.query.email !== undefined &&
      request.query.email !== 'pending'
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'email filter is invalid');
    }
    const { after } = request.query;
    if (
      after !== undefined &&
      (typeof after !== 'string' || !uuidRegex.test(after))
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'after is invalid');
    }
    const boundary = after
      ? await prisma.studentSpecialtySuggestion.findUnique({
          where: { id: after },
          select: { id: true, createdAt: true },
        })
      : undefined;
    if (after && !boundary) throw suggestionNotFound();

    const pending = await prisma.studentSpecialtySuggestion.findMany({
      where: {
        ...(request.query.email === 'pending'
          ? {
              status: { not: SpecialtySuggestionStatus.PENDING },
              decisionEmailSentAt: null,
            }
          : { status: SpecialtySuggestionStatus.PENDING }),
        ...(boundary && {
          OR: [
            { createdAt: { gt: boundary.createdAt } },
            { createdAt: boundary.createdAt, id: { gt: boundary.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
      select: queuedSuggestionSelect,
    });
    response.set('Cache-Control', 'private, no-store').json(
      pending.map(
        ({ familyKey, serviceReference, studentId, ...suggestion }) => ({
          ...(!actor && { studentId }),
          ...suggestion,
          domainId: catalogServiceDomainId(familyKey),
          serviceId:
            serviceReference === null ? null : 'hors-cesu-' + serviceReference,
        }),
      ),
    );
  },
);

studentSpecialtySuggestionDecisionsRouter.post(
  '/admin/student-specialty-suggestions/:suggestionId/decision',
  requireReviewer,
  async (request, response) => {
    const actor = adminActor(response);
    const { suggestionId } = request.params;
    if (typeof suggestionId !== 'string' || !uuidRegex.test(suggestionId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'suggestionId is invalid');
    }
    const suggestion = await recordDecision(
      suggestionId,
      actor ?? getAuthUser(response).id,
      readDecision(request.body ?? {}),
    );
    const emailStatus = await emailDecision(
      suggestion.id,
      suggestion.studentId,
    );
    response.set('Cache-Control', 'private, no-store').json({
      id: suggestion.id,
      status: suggestion.status,
      reviewedAt: suggestion.reviewedAt,
      ...(!actor && { reviewedById: suggestion.reviewedById }),
      emailStatus,
    });
  },
);
