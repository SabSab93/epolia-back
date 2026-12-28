import type { Request, RequestHandler } from 'express';
import type { Prisma } from '@prisma/client';
import {
  adminAccess,
  assertCurrent,
  type AdminActor,
} from '@/modules/auth/admin-access';
import { AppError } from '@/errors/app-error';
import { uuidRegex } from '@/validation/input-formats';

export function usedAuthorization() {
  return new AppError(
    409,
    'RECORDS_AUTHORIZATION_USED',
    'Records authorization already used',
  );
}

export async function recordAction(
  tx: Prisma.TransactionClient,
  actor: AdminActor,
  verificationId: string,
  action: 'DOWNLOADED' | 'REJECTED' | 'APPROVED',
  corrections?: Prisma.InputJsonObject,
) {
  assertCurrent(actor);
  // Avoid RETURNING the audit row. The API can read request IDs only.
  const { count } = await tx.studentRecordAction.createMany({
    data: {
      requestId: actor.requestId,
      actorId: actor.id,
      verificationId,
      action,
      corrections,
    },
    skipDuplicates: true,
  });
  if (!count) throw usedAuthorization();
}

// This router is mounted below /api/admin/student-verifications. In particular,
// the historical status filters, renewals and unrestricted detail are excluded.
function allowedRequest(request: Request) {
  const [, id, operation, extra] = request.path.split('/');
  if (extra !== undefined || (id && !uuidRegex.test(id))) return false;
  const keys = Object.keys(request.query);
  if (request.method === 'GET' && request.body === undefined) {
    if (id && operation === 'document') return !keys.length;
    return (
      operation === undefined &&
      request.query.reviewable === 'true' &&
      keys.every((key) => key === 'reviewable' || (!id && key === 'after'))
    );
  }
  if (
    request.method !== 'PATCH' ||
    !id ||
    operation !== 'review' ||
    keys.length
  )
    return false;
  const body: Record<string, unknown> | undefined = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const fields =
    body.status === 'APPROVED'
      ? ['status', 'validFrom', 'validUntil']
      : ['status', 'rejectionReason'];
  return (
    Object.keys(body).length === fields.length &&
    fields.every((field) => typeof body[field] === 'string')
  );
}

export function reviewerAccess(legacy: RequestHandler) {
  return adminAccess('STUDENT_RECORDS', legacy, allowedRequest);
}
