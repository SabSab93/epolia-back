import { AccountStatus, Prisma, UserRole } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { requireAuthAllowUnverified } from '@/modules/auth/auth.middleware';
import { catalogServiceDomainPrefix } from '@/modules/catalog/education-directory';
import { getStudentProfile } from '@/modules/students/eligibility';
import { requireStudent } from '@/modules/students/require-student';
import { prisma } from '@/prisma/client';
import { assertMaxLength, maxLength } from '@/validation/input-limits';

export const studentSpecialtySuggestionsRouter = Router();

export function requiredText(value: unknown, field: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new AppError(400, 'VALIDATION_ERROR', field + ' is invalid');
  }
  assertMaxLength(value, field, max);
  return value.trim();
}

export function suggestionNameKey(name: string) {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

studentSpecialtySuggestionsRouter.post(
  '/student-specialty-suggestions',
  requireAuthAllowUnverified,
  async (request, response) => {
    const { id: studentId } = requireStudent(response);
    const body = request.body ?? {};
    const domainId = requiredText(
      body.domainId,
      'domainId',
      maxLength.specialtySuggestionDomainId,
    );
    if (
      !domainId.startsWith(catalogServiceDomainPrefix) ||
      domainId === catalogServiceDomainPrefix
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'domainId is invalid');
    }
    const familyKey = domainId.slice(catalogServiceDomainPrefix.length);
    const name = requiredText(
      body.name,
      'name',
      maxLength.specialtySuggestionName,
    );
    const nameKey = suggestionNameKey(name);
    const description = requiredText(
      body.description,
      'description',
      maxLength.specialtySuggestionDescription,
    );

    try {
      const suggestion = await prisma.$transaction(async (tx) => {
        // Account moderation and anonymization lock this same user row.
        const { count } = await tx.user.updateMany({
          where: {
            id: studentId,
            status: AccountStatus.ACTIVE,
            anonymizedAt: null,
          },
          data: { status: AccountStatus.ACTIVE },
        });
        if (count !== 1) {
          throw new AppError(
            403,
            'ACCOUNT_NOT_ACTIVE',
            'Account is not active',
          );
        }
        const studentRole = await tx.userRoleAssignment.findUnique({
          where: { userId_role: { userId: studentId, role: UserRole.STUDENT } },
          select: { userId: true },
        });
        if (!studentRole) throw new AppError(403, 'FORBIDDEN', 'Forbidden');
        await getStudentProfile(tx, studentId);

        const candidates = await tx.nonCesuServiceCandidate.findMany({
          where: { familyKey },
          select: { label: true },
        });
        if (!candidates.length) {
          throw new AppError(
            404,
            'DOMAIN_NOT_FOUND',
            'Catalog domain not found',
          );
        }
        if (
          candidates.some(({ label }) => suggestionNameKey(label) === nameKey)
        ) {
          throw new AppError(
            409,
            'SPECIALTY_ALREADY_IN_CATALOG',
            'Service already listed in this domain',
          );
        }
        return tx.studentSpecialtySuggestion.create({
          data: { studentId, familyKey, name, nameKey, description },
          select: {
            id: true,
            name: true,
            description: true,
            status: true,
            createdAt: true,
          },
        });
      });

      response
        .set('Cache-Control', 'private, no-store')
        .status(201)
        .json({
          ...suggestion,
          domainId,
        });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppError(
          409,
          'SPECIALTY_SUGGESTION_ALREADY_EXISTS',
          'Service already suggested in this domain',
        );
      }
      throw error;
    }
  },
);
