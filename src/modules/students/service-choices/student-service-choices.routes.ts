import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { requireAuth } from '@/modules/auth/auth.middleware';
import { getStudentProfile } from '@/modules/students/eligibility';
import { requireStudent } from '@/modules/students/require-student';
import {
  eligibleCatalogServices,
  lockServiceChoices,
  readServicePrices,
  readServiceReference,
  readServiceSelection,
  requirePriceInBounds,
} from '@/modules/students/service-choices/student-service-choices';
import {
  cleanPriceCents,
  cleanPricingType,
} from '@/modules/students/specialties/student-specialties-input';
import {
  assertStudentDraft,
  requiresStudentDraft,
} from '@/modules/students/student-draft';
import { prisma } from '@/prisma/client';

export const studentServiceChoicesRouter = Router();
const snapshot = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
};

studentServiceChoicesRouter.get(
  '/student-service-selection/me',
  requireAuth,
  async (_request, response) => {
    const { id } = requireStudent(response);
    const selection = await prisma.$transaction(
      (tx) => readServiceSelection(tx, id),
      snapshot,
    );
    response.json(selection);
  },
);

studentServiceChoicesRouter.put(
  '/student-service-selection/me',
  requireAuth,
  async (request, response) => {
    const { id: studentId } = requireStudent(response);
    const { revision, specialtyIds } = request.body ?? {};
    if (typeof revision !== 'string' || !Array.isArray(specialtyIds)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Selection and revision are required',
      );
    }
    const references = [...new Set(specialtyIds.map(readServiceReference))];
    const selection = await prisma.$transaction(async (tx) => {
      const profile = await lockServiceChoices(tx, studentId);
      if (requiresStudentDraft(request)) assertStudentDraft(profile.status);
      const eligible = await eligibleCatalogServices(tx, studentId);
      const allowed = new Set(eligible.map(({ reference }) => reference));
      if (references.some((reference) => !allowed.has(reference))) {
        throw new AppError(
          403,
          'SPECIALTY_NOT_ELIGIBLE',
          'A service is unavailable for your studies',
        );
      }
      const previous = await tx.studentServiceChoice.findMany({
        where: { studentId, isPrivate: false },
        select: { serviceReference: true },
      });
      const saved = new Set(
        previous.map(({ serviceReference }) => serviceReference),
      );
      const same =
        saved.size === references.length &&
        references.every((ref) => saved.has(ref));
      if (same) return readServiceSelection(tx, studentId, profile);
      if (String(profile.serviceSelectionRevision) !== revision) {
        throw new AppError(
          409,
          'SELECTION_CHANGED',
          'Reload the saved service selection',
        );
      }
      await tx.studentServiceChoice.deleteMany({
        where: {
          studentId,
          isPrivate: false,
          serviceReference: { notIn: references },
        },
      });
      // A private choice can only rejoin the selection through an explicit choice.
      await tx.studentServiceChoice.updateMany({
        where: {
          studentId,
          isPrivate: true,
          serviceReference: { in: references },
        },
        data: { isPrivate: false },
      });
      await tx.studentServiceChoice.createMany({
        skipDuplicates: true,
        data: references
          .filter((ref) => !saved.has(ref))
          .map((serviceReference) => ({
            studentId,
            serviceReference,
          })),
      });
      const updated = await tx.studentProfile.update({
        where: { userId: studentId },
        data: { serviceSelectionRevision: { increment: 1 } },
      });
      return readServiceSelection(tx, studentId, updated);
    });
    response.json(selection);
  },
);

studentServiceChoicesRouter.get(
  '/student-service-prices/me',
  requireAuth,
  async (_request, response) => {
    const { id } = requireStudent(response);
    const prices = await prisma.$transaction(async (tx) => {
      await getStudentProfile(tx, id);
      return readServicePrices(tx, id);
    }, snapshot);
    response.json(prices);
  },
);

studentServiceChoicesRouter.put(
  '/student-service-prices/me',
  requireAuth,
  async (request, response) => {
    const { id: studentId } = requireStudent(response);
    const raw = request.body?.prices;
    if (!Array.isArray(raw) || !raw.length) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'At least one price is required',
      );
    }
    const changes = raw.map((row: unknown) => {
      if (
        !row ||
        typeof row !== 'object' ||
        !('id' in row) ||
        !('pricingType' in row) ||
        !('priceCents' in row)
      ) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid price');
      }
      return {
        id: row.id as string,
        serviceReference: readServiceReference(row.id),
        pricingType: cleanPricingType(row.pricingType, true),
        priceCents: cleanPriceCents(row.priceCents, true),
      };
    });
    if (
      new Set(changes.map(({ serviceReference }) => serviceReference)).size !==
      changes.length
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate services');
    }
    const prices = await prisma.$transaction(async (tx) => {
      const profile = await lockServiceChoices(tx, studentId);
      if (requiresStudentDraft(request)) assertStudentDraft(profile.status);
      const current = await readServicePrices(tx, studentId);
      const selected = new Map(current.map((item) => [item.id, item]));
      for (const { id, pricingType, priceCents } of changes) {
        const item = selected.get(id);
        if (!item)
          throw new AppError(
            404,
            'SERVICE_NOT_SELECTED',
            'Service not selected',
          );
        if (!item.eligible) {
          throw new AppError(
            403,
            'SPECIALTY_NOT_ELIGIBLE',
            'Service unavailable for your studies',
          );
        }
        if (
          item.pricingType !== pricingType ||
          item.priceCents !== priceCents
        ) {
          requirePriceInBounds(id, item.guides, pricingType, priceCents);
        }
      }
      for (const { serviceReference, pricingType, priceCents } of changes) {
        await tx.studentServiceChoice.update({
          where: {
            studentId_serviceReference: { studentId, serviceReference },
          },
          data: { pricingType, priceCents },
        });
      }
      return readServicePrices(tx, studentId);
    });
    response.json(prices);
  },
);
