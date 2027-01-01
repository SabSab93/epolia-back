import {
  pricedServices,
  publicServices,
} from '@/modules/students/directory/directory-services';
import {
  readMapBounds,
  directoryScope,
} from '@/modules/students/directory/directory-geography';
import { readDirectoryCursor } from '@/modules/students/directory/directory-cursor';
import { readDirectorySearch } from '@/modules/students/directory/directory-search';
import { readDirectoryPage } from '@/modules/students/directory/student-directory';
import { AccountStatus, Prisma, ProfileStatus } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { requireAuth } from '@/modules/auth/auth.middleware';
import {
  lockStudentProfile,
  removeIneligibleSpecialties,
} from '@/modules/students/eligibility';
import {
  readPublication,
  getPublicStudentProfile,
} from '@/modules/students/publication';
import { assertIdentityConfirmation } from '@/modules/students/public-identity';
import { requireStudent } from '@/modules/students/require-student';
import {
  assertStudentDraft,
  requiresStudentDraft,
} from '@/modules/students/student-draft';
import { prisma } from '@/prisma/client';
import { uuidRegex, cleanOptionalText } from '@/validation/input-formats';
import { assertTextLimits, maxLength } from '@/validation/input-limits';

export const studentProfilesRouter = Router();

studentProfilesRouter.get('/student-profiles', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  const query = readDirectorySearch(request.query.q);
  const bounds = readMapBounds(request.query.bbox);
  const after = readDirectoryCursor(
    request.query.cursor,
    directoryScope(query, bounds),
  );
  const page = await prisma.$transaction(
    (tx) => readDirectoryPage(tx, after, query, bounds),
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    },
  );
  response.status(200).json(page);
});

function cleanProfileStatus(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (
    typeof value !== 'string' ||
    !Object.values(ProfileStatus).includes(value as ProfileStatus)
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'status is invalid');
  }

  if (value === ProfileStatus.VISIBLE) {
    throw new AppError(
      403,
      'PROFILE_PUBLICATION_NOT_AVAILABLE',
      'Publish with POST /api/student-profiles/me/publish',
    );
  }

  // Suspension is a moderation decision, never a self-service status.
  if (value === ProfileStatus.SUSPENDED) {
    throw new AppError(
      403,
      'PROFILE_STATUS_NOT_ALLOWED',
      'Only moderation can suspend a profile',
    );
  }

  return value as ProfileStatus;
}

function suspendedProfile() {
  return new AppError(
    403,
    'PROFILE_SUSPENDED',
    'A suspended profile can only be reinstated by moderation',
  );
}

function cleanDomainId(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, 'VALIDATION_ERROR', 'domainId is invalid');
  }

  const domainId = value.trim();

  if (!uuidRegex.test(domainId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'domainId is invalid');
  }

  return domainId;
}

function cleanTravelRadiusKm(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return value;

  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2147483647
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'travelRadiusKm is invalid');
  }

  return value;
}

function handleStudentProfilePrismaError(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    throw new AppError(
      409,
      'STUDENT_PROFILE_ALREADY_EXISTS',
      'Student profile already exists',
    );
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2003'
  ) {
    throw new AppError(404, 'DOMAIN_NOT_FOUND', 'Domain not found');
  }

  throw error;
}

studentProfilesRouter.post(
  '/student-profiles',
  requireAuth,
  async (request, response) => {
    const authUser = requireStudent(response);

    const body = request.body || {};
    const title = cleanOptionalText(body.title);
    const status = cleanProfileStatus(body.status);
    const domainId = cleanDomainId(body.domainId);

    if (body.title !== undefined && !title) {
      throw new AppError(400, 'VALIDATION_ERROR', 'title must be a string');
    }
    assertTextLimits(body.title, 'title', maxLength.profileTitle);
    assertTextLimits(
      body.description,
      'description',
      maxLength.profileDescription,
    );

    try {
      const profile = await prisma.studentProfile.create({
        data: {
          userId: authUser.id,
          domainId,
          title,
          description: cleanOptionalText(body.description),
          status: status ?? ProfileStatus.DRAFT,
        },
      });

      response.status(201).json(profile);
    } catch (error) {
      handleStudentProfilePrismaError(error);
    }
  },
);

studentProfilesRouter.get(
  '/student-profiles/me',
  requireAuth,
  async (_request, response) => {
    const authUser = requireStudent(response);

    const profile = await prisma.studentProfile.findUnique({
      where: {
        userId: authUser.id,
      },
      include: {
        availabilities: {
          where: { endsAt: { lte: new Date() } },
          select: { id: true },
          take: 1,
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

    // What still keeps the profile from being public. A published profile
    // with missing items stays VISIBLE but is hidden until they are fixed.
    const { availabilities, ...ownProfile } = profile;
    const { missing, preview } = await readPublication(prisma, ownProfile);

    response
      .set('Cache-Control', 'private, no-store')
      .status(200)
      .json({
        ...ownProfile,
        hasPastAvailability: availabilities.length > 0,
        missing,
        ...(preview && { publicationPreview: preview }),
      });
  },
);

studentProfilesRouter.get(
  '/users/:userId/student-profile',
  async (request, response) => {
    if (!uuidRegex.test(request.params.userId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'userId is invalid');
    }

    // Public read: no lock. A lock here would let anyone block the
    // student's own changes by calling this route in a loop. RepeatableRead
    // makes the reads below see the same moment, without locking.
    const profile = await prisma.$transaction(
      async (tx) => {
        const profile = await getPublicStudentProfile(
          tx,
          request.params.userId,
        );

        const identity = await tx.studentPublicIdentity.findUnique({
          where: { studentId: profile.userId },
          select: {
            firstName: true,
            lastNameInitial: true,
            city: true,
            travelRadiusKm: true,
          },
        });
        return {
          ...(identity && {
            publicIdentity: identity,
            services: publicServices(
              await pricedServices(tx, [profile.userId]),
            ),
          }),
          userId: profile.userId,
          domainId: profile.domainId,
          title: profile.title,
          description: profile.description,
          status: profile.status,
          serviceSelectionRevision: profile.serviceSelectionRevision,
          createdAt: profile.createdAt,
          updatedAt: profile.updatedAt,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    response.set('Cache-Control', 'no-store').status(200).json(profile);
  },
);

// The first publication is a deliberate action of the student: approving the
// school certificate does not publish a draft. A published profile that loses
// a requirement later stays VISIBLE but hidden, and is public again once the
// requirement is met (a renewed certificate, for instance).
studentProfilesRouter.post(
  '/student-profiles/me/publish',
  requireAuth,
  async (request, response) => {
    const authUser = requireStudent(response);

    const confirmation: unknown = request.body?.publicIdentity;
    const profile = await prisma.$transaction(async (tx) => {
      // Exclude anonymization and role removal before taking the student lock.
      const owner = await tx.$queryRaw<{ id: string }[]>`
        SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id
        WHERE u.id = ${authUser.id}::uuid AND u.status = 'ACTIVE' AND r.role = 'STUDENT'
        FOR SHARE OF u, r
      `;
      if (owner?.length === 0)
        throw new AppError(403, 'FORBIDDEN', 'Inactive student');
      const existingProfile = await lockStudentProfile(tx, authUser.id);
      if (existingProfile.status === ProfileStatus.SUSPENDED) {
        throw suspendedProfile();
      }
      if (existingProfile.status === ProfileStatus.VISIBLE) {
        // Nothing to change, so updatedAt is not touched. A missing
        // requirement is reported by GET /student-profiles/me.
        return existingProfile;
      }
      // The city autosave holds the student lock before updating the shared profile.
      const locked = await tx.$queryRaw<{ user_id: string }[]>`
        SELECT user_id FROM user_profiles WHERE user_id = ${authUser.id}::uuid FOR SHARE
      `;
      const { missing, preview } = await readPublication(tx, existingProfile);

      if (missing.length > 0 || locked?.length === 0) {
        throw new AppError(
          409,
          'PROFILE_NOT_PUBLISHABLE',
          'The profile is not complete enough to be published',
          { missing },
        );
      }
      // A legacy request has no confirmation and must never add public data.
      if (confirmation !== undefined) {
        assertIdentityConfirmation(confirmation, preview);
        await tx.studentPublicIdentity.create({
          data: { studentId: authUser.id, ...preview },
        });
      }
      return tx.studentProfile.update({
        where: { userId: authUser.id },
        data: { status: ProfileStatus.VISIBLE },
      });
    });

    response
      .set('Cache-Control', 'private, no-store')
      .status(200)
      .json(profile);
  },
);

studentProfilesRouter.post(
  '/student-profiles/me/unpublish',
  requireAuth,
  async (_request, response) => {
    const authUser = requireStudent(response);

    const profile = await prisma.$transaction(async (tx) => {
      const existingProfile = await lockStudentProfile(tx, authUser.id);
      if (existingProfile.status === ProfileStatus.SUSPENDED) {
        throw suspendedProfile();
      }
      if (existingProfile.status === ProfileStatus.DRAFT) {
        return existingProfile;
      }
      return tx.studentProfile.update({
        where: { userId: authUser.id },
        data: { status: ProfileStatus.DRAFT },
      });
    });

    response
      .set('Cache-Control', 'private, no-store')
      .status(200)
      .json(profile);
  },
);

studentProfilesRouter.patch(
  '/student-profiles/me',
  requireAuth,
  async (request, response) => {
    const authUser = requireStudent(response);

    const body = request.body || {};
    const title = cleanOptionalText(body.title);
    const status = cleanProfileStatus(body.status);
    const domainId = cleanDomainId(body.domainId);
    const travelRadiusKm = cleanTravelRadiusKm(body.travelRadiusKm);

    if (body.title !== undefined && !title) {
      throw new AppError(400, 'VALIDATION_ERROR', 'title must be a string');
    }
    assertTextLimits(body.title, 'title', maxLength.profileTitle);
    assertTextLimits(
      body.description,
      'description',
      maxLength.profileDescription,
    );

    try {
      const profile = await prisma.$transaction(async (tx) => {
        const existingProfile = await lockStudentProfile(tx, authUser.id);
        if (requiresStudentDraft(request))
          assertStudentDraft(existingProfile.status);
        if (travelRadiusKm !== undefined) {
          // Anonymization clears the radius under the same profile row lock.
          // Recheck after locking in case it finished since authentication.
          const owner = await tx.user.findUnique({
            where: { id: authUser.id },
            select: { status: true },
          });
          if (owner?.status !== AccountStatus.ACTIVE) {
            throw new AppError(
              403,
              'ACCOUNT_NOT_ACTIVE',
              'Account is not active',
            );
          }
        }
        // Only moderation can lift a suspension.
        if (
          existingProfile.status === ProfileStatus.SUSPENDED &&
          status !== undefined
        ) {
          throw suspendedProfile();
        }
        const domainChanged =
          domainId !== undefined && domainId !== existingProfile.domainId;
        const updatedProfile = await tx.studentProfile.update({
          where: { userId: authUser.id },
          data: {
            domainId,
            title: title ?? undefined,
            description: cleanOptionalText(body.description),
            travelRadiusKm,
            status:
              domainChanged && existingProfile.status === ProfileStatus.VISIBLE
                ? ProfileStatus.DRAFT
                : status,
          },
        });

        if (domainChanged) {
          await removeIneligibleSpecialties(tx, authUser.id, domainId);
        }

        return updatedProfile;
      });

      response
        .set('Cache-Control', 'private, no-store')
        .status(200)
        .json(profile);
    } catch (error) {
      handleStudentProfilePrismaError(error);
    }
  },
);
