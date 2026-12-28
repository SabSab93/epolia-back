import { createHash, randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { uuidRegex } from '@/validation/input-formats';

export interface AdminActor {
  id: string;
  requestId: string;
  expiresAt: number;
}

export function adminActor(response: Response): AdminActor | undefined {
  const actor: AdminActor | undefined = response.locals.adminActor;
  return actor;
}

export function assertCurrent(actor: AdminActor) {
  if (actor.expiresAt <= Date.now()) {
    throw new AppError(401, 'UNAUTHORIZED', 'Expired Admin authorization');
  }
}

export function adminAccess(
  scope: 'STUDENT_RECORDS' | 'SERVICES',
  legacy: RequestHandler,
  allowedRequest: (request: Request) => boolean,
): RequestHandler {
  return (req, res, next) => {
    const access = config.adminRecords;
    // Records rollout alone must never expose suggestions or restore public reviewers.
    if (
      scope === 'SERVICES' &&
      config.nodeEnv === 'production' &&
      (!config.adminSuggestionsEnabled || access?.target !== 'dev')
    ) {
      throw new AppError(
        503,
        'BUSINESS_API_PENDING',
        'Suggestion moderation is disabled',
      );
    }
    if (!access) return legacy(req, res, next);
    let requestId: string = randomUUID();
    res.once('finish', () => {
      console.info(
        scope === 'STUDENT_RECORDS' ? 'Student records' : 'Service suggestions',
        { requestId, status: res.statusCode },
      );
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
        claims.scope !== scope ||
        claims.method !== req.method ||
        claims.path !== req.originalUrl ||
        claims.digest !==
          createHash('sha256')
            .update(JSON.stringify(req.body) ?? '')
            .digest('hex')
      )
        throw new Error();
      requestId = claims.jti;
      res.locals.adminActor = {
        id: claims.sub,
        requestId,
        expiresAt: claims.exp * 1000,
      };
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid Admin authorization');
    }
    res.set('X-Request-Id', requestId);
    if (!allowedRequest(req))
      throw new AppError(403, 'FORBIDDEN', 'Unsupported Admin operation');
    next();
  };
}
