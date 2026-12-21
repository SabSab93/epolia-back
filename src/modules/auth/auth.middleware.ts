import { AccountStatus, UserRole } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { assertAdult } from '@/modules/auth/age';
import type { AuthUser } from '@/modules/auth/auth-user';
import { prisma } from '@/prisma/client';

type JwtPayload = {
  sub?: string;
  roles?: UserRole[];
  sessionVersion?: number;
};

/**
 * Default for every signed-in route: the account must have confirmed its
 * e-mail address. New routes are protected without anyone having to think
 * about it.
 */
export const requireAuth: RequestHandler = (request, response, next) =>
  authenticate(request, response, next, { allowUnverifiedEmail: false });

/**
 * Keep setup and verification available before e-mail confirmation.
 * Admin-only routes use their separate authorization checks.
 */
export const requireAuthAllowUnverified: RequestHandler = (
  request,
  response,
  next,
) => authenticate(request, response, next, { allowUnverifiedEmail: true });

async function authenticate(
  request: Request,
  response: Response,
  next: NextFunction,
  { allowUnverifiedEmail }: { allowUnverifiedEmail: boolean },
) {
  const authorization = request.headers.authorization;

  if (!authorization?.startsWith('Bearer ')) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    return;
  }

  try {
    const token = authorization.replace('Bearer ', '');
    const payload = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
    }) as JwtPayload;

    if (
      !payload.sub ||
      !Array.isArray(payload.roles) ||
      payload.roles.some((role) => !Object.values(UserRole).includes(role))
    ) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }

    const user = await prisma.user.findUnique({
      where: {
        id: payload.sub,
      },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        sessionVersion: true,
        status: true,
        birthDate: true,
        roles: {
          select: {
            role: true,
          },
        },
      },
    });

    // Tokens issued before session versioning belong to the initial version.
    if (!user || (payload.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }

    if (user.status !== AccountStatus.ACTIVE) {
      next(new AppError(403, 'ACCOUNT_NOT_ACTIVE', 'Account is not active'));
      return;
    }

    if (!user.roles.some(({ role }) => role === UserRole.ADMIN)) {
      assertAdult(user.birthDate);
    }

    if (!allowUnverifiedEmail && !user.emailVerifiedAt) {
      next(
        new AppError(
          403,
          'EMAIL_NOT_VERIFIED',
          'Confirm your e-mail address to continue',
        ),
      );
      return;
    }

    response.locals.authUser = {
      id: user.id,
      email: user.email,
      emailVerified: Boolean(user.emailVerifiedAt),
      sessionVersion: user.sessionVersion,
      roles: user.roles.map((role) => role.role),
    } satisfies AuthUser;

    next();
  } catch (error) {
    if (error instanceof AppError) {
      next(error);
      return;
    }
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  }
}
