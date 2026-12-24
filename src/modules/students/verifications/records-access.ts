import { createHash, randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Prisma } from '@prisma/client';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { uuidRegex } from '@/validation/input-formats';

export interface RecordsActor {
  id: string;
  requestId: string;
  expiresAt: number;
}

export function recordsActor(response: Response): RecordsActor | undefined {
  const actor: RecordsActor | undefined = response.locals.recordsActor;
  return actor;
}

export function assertCurrent(actor: RecordsActor) {
  if (actor.expiresAt <= Date.now()) {
    throw new AppError(401, 'UNAUTHORIZED', 'Expired records authorization');
  }
}

export function usedAuthorization() {
  return new AppError(
    409,
    'RECORDS_AUTHORIZATION_USED',
    'Records authorization already used',
  );
}

export async function recordAction(
  tx: Prisma.TransactionClient,
  actor: RecordsActor,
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

export function reviewerAccess(legacy: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const access = config.adminRecords;
    if (!access) return legacy(req, res, next);
    let requestId: string = randomUUID();
    res.once('finish', () => {
      console.info('Student records', { requestId, status: res.statusCode });
    });
    try {
      const token = /^Bearer ([\w.-]+)$/.exec(
        req.headers.authorization ?? '',
      )?.[1];
      if (!token) throw new Error();
      const claims = jwt.verify(token, access.key, {
        algorithms: ['RS256'],
        issuer: 'epolia-admin:' + access.target,
        audience: 'epolia-back:' + access.target,
        maxAge: 30,
      });
      const now = Math.floor(Date.now() / 1000);
      if (
        typeof claims === 'string' ||
        !claims.sub ||
        !uuidRegex.test(claims.sub) ||
        !claims.jti ||
        !uuidRegex.test(claims.jti) ||
        !Number.isInteger(claims.iat) ||
        !claims.iat ||
        claims.iat > now ||
        !Number.isInteger(claims.exp) ||
        !claims.exp ||
        claims.exp > claims.iat + 30 ||
        claims.scope !== 'STUDENT_RECORDS' ||
        claims.method !== req.method ||
        claims.path !== req.originalUrl ||
        claims.digest !==
          createHash('sha256')
            .update(JSON.stringify(req.body) ?? '')
            .digest('hex')
      )
        throw new Error();
      requestId = claims.jti;
      res.locals.recordsActor = {
        id: claims.sub,
        requestId,
        expiresAt: claims.exp * 1000,
      };
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid records authorization');
    }
    res.set('X-Request-Id', requestId);
    if (!allowedRequest(req))
      throw new AppError(403, 'FORBIDDEN', 'Unsupported records operation');
    next();
  };
}
