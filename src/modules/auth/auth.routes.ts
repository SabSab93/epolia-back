import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import { Router } from 'express';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { isAdult, parseAdultBirthDate } from '@/modules/auth/age';
import { getAuthUser } from '@/modules/auth/auth-user';
import { changePassword } from '@/modules/auth/change-password';
import {
  requireAuth,
  requireAuthAllowUnverified,
} from '@/modules/auth/auth.middleware';
import { verificationCooldown } from '@/modules/auth/email/email-verification';
import {
  emailInputError,
  readEmail,
  readNewCredentials,
} from '@/modules/auth/new-credentials';
import { passwordRecoveryRouter } from '@/modules/auth/password-recovery.routes';
import {
  dummyPasswordHash,
  hasPasswordLength,
  hashPassword,
  verifyPassword,
} from '@/modules/auth/password';
import {
  requestRegistration,
  verifyRegistration,
  readRegistrationToken,
  consumeRegistration,
} from '@/modules/auth/registration';
import { createSession, sessionUserSelect } from '@/modules/auth/session';
import { activateUserRole } from '@/modules/auth/user-roles';
import { prisma } from '@/prisma/client';
import { emailRegex } from '@/validation/input-formats';
import { assertTextLimits, maxLength } from '@/validation/input-limits';

const authUserSelect = {
  ...sessionUserSelect,
  passwordHash: true,
  birthDate: true,
} satisfies Prisma.UserSelect;

const termsOfUseConsentType = 'TERMS_OF_USE';

export const authRouter = Router();

authRouter.use('/auth/password-reset', passwordRecoveryRouter);

authRouter.post('/auth/registration/request', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  await requestRegistration(readEmail(request.body?.email));
  response.status(202).end();
});

authRouter.post('/auth/registration/verify', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  response.json(
    await verifyRegistration(
      readEmail(request.body?.email),
      request.body?.code,
    ),
  );
});

authRouter.post('/auth/register', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  const body = request.body || {};
  const { role, firstName, lastName } = body;
  const credentials = readNewCredentials(body.email, body.password);

  if (
    role !== undefined &&
    role !== UserRole.STUDENT &&
    role !== UserRole.CUSTOMER
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'role is invalid');
  }

  const birthDate = parseAdultBirthDate(body.birthDate);
  if (
    typeof firstName !== 'string' ||
    !firstName.trim() ||
    typeof lastName !== 'string' ||
    !lastName.trim()
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'firstName and lastName are required',
    );
  }
  assertTextLimits(firstName.trim(), 'firstName', maxLength.name);
  assertTextLimits(lastName.trim(), 'lastName', maxLength.name);

  const termsVersion = config.registrationTermsVersion;
  if (!termsVersion) {
    throw new AppError(
      503,
      'REGISTRATION_TERMS_UNAVAILABLE',
      'Registration terms are not available',
    );
  }
  if (body.termsAccepted !== true) {
    throw new AppError(
      400,
      'TERMS_ACCEPTANCE_REQUIRED',
      'Terms of use must be accepted',
    );
  }
  if (body.termsVersion !== termsVersion) {
    throw new AppError(
      400,
      'TERMS_VERSION_INVALID',
      'Terms of use version is invalid',
    );
  }

  const registrationToken = readRegistrationToken(body.registrationToken);
  const passwordHash = await hashPassword(credentials.password);
  const userRole =
    role === UserRole.STUDENT ? UserRole.STUDENT : UserRole.CUSTOMER;

  try {
    const session = await prisma.$transaction(async (tx) => {
      const emailVerifiedAt = await consumeRegistration(
        tx,
        credentials.email,
        registrationToken,
      );
      const user = await tx.user.create({
        data: {
          emailVerifiedAt,
          email: credentials.email,
          passwordHash,
          birthDate,
          status: AccountStatus.ACTIVE,
          roles: {
            create: [{ role: userRole }],
          },
          profile: {
            create: { firstName: firstName.trim(), lastName: lastName.trim() },
          },
          consents: {
            create: {
              consentType: termsOfUseConsentType,
              consentVersion: termsVersion,
              granted: true,
            },
          },
        },
        select: authUserSelect,
      });

      return createSession(user);
    });
    response.status(201).json(session);
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw emailInputError();
    }

    throw error;
  }
});

authRouter.post('/auth/login', async (request, response) => {
  const body = request.body || {};
  const { email, password } = body;
  // Lengths first: the e-mail regex must never run on a huge input.
  assertTextLimits(email, 'email', maxLength.email);

  if (
    typeof email !== 'string' ||
    !emailRegex.test(email.trim()) ||
    !hasPasswordLength(password)
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'email and password are required',
    );
  }

  const user = await prisma.user.findUnique({
    where: {
      email: email.trim().toLowerCase(),
    },
    select: authUserSelect,
  });

  const passwordMatches = await verifyPassword(
    password,
    user?.passwordHash ?? dummyPasswordHash,
  );

  // Always verify a password before exposing a single login refusal.
  if (
    !user?.passwordHash ||
    !passwordMatches ||
    user.status !== AccountStatus.ACTIVE ||
    (!user.roles.some(({ role }) => role === UserRole.ADMIN) &&
      !isAdult(user.birthDate))
  ) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  response.status(200).json(createSession(user));
});

authRouter.post('/auth/password', requireAuth, async (request, response) => {
  const session = await changePassword(
    getAuthUser(response),
    request.body?.currentPassword,
    request.body?.newPassword,
  );
  response.set('Cache-Control', 'no-store').status(200).json(session);
});

authRouter.get(
  '/auth/me',
  requireAuthAllowUnverified,
  async (_request, response) => {
    const user = getAuthUser(response);
    const verificationRetryAfterSeconds = user.emailVerified
      ? undefined
      : await verificationCooldown(user.id);
    const { id, email, emailVerified, roles } = user;
    response
      .status(200)
      .json({ id, email, emailVerified, roles, verificationRetryAfterSeconds });
  },
);

authRouter.get(
  '/auth/terms-acceptance',
  requireAuth,
  async (_request, response) => {
    const { id: userId } = getAuthUser(response);
    const acceptance = await prisma.userConsent.findFirst({
      where: { userId, consentType: termsOfUseConsentType, granted: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { consentVersion: true, createdAt: true },
    });

    const proof = acceptance && {
      version: acceptance.consentVersion,
      acceptedAt: acceptance.createdAt,
    };
    response.status(200).json(proof);
  },
);

authRouter.post('/auth/roles', requireAuth, async (request, response) => {
  const role: unknown = request.body?.role;
  if (role !== UserRole.STUDENT && role !== UserRole.CUSTOMER) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'role must be STUDENT or CUSTOMER',
    );
  }

  const { id, sessionVersion } = getAuthUser(response);
  const user = await activateUserRole(id, role, sessionVersion);

  response.status(200).json(createSession(user));
});
