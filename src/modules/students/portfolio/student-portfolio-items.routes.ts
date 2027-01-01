import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { requireAuth } from '@/modules/auth/auth.middleware';
import {
  getStudentProfile,
  lockStudentProfile,
} from '@/modules/students/eligibility';
import { getPublicStudentProfile } from '@/modules/students/publication';
import { requireStudent } from '@/modules/students/require-student';
import { prisma } from '@/prisma/client';
import { cleanOptionalText, uuidRegex } from '@/validation/input-formats';
import {
  assertTextLimits,
  maxLength,
  maxPortfolioItemsPerStudent,
  maxStepsPerPortfolioItem,
} from '@/validation/input-limits';

export const studentPortfolioItemsRouter = Router();

const portfolioItemSelect = {
  id: true,
  title: true,
  description: true,
  isVisible: true,
  specialty: { select: { id: true, label: true } },
  steps: {
    select: { position: true, title: true, content: true },
    orderBy: { position: 'asc' },
  },
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.StudentPortfolioItemSelect;

// What others see: no visibility flag, no update date.
const publicPortfolioItemSelect = {
  id: true,
  title: true,
  description: true,
  specialty: portfolioItemSelect.specialty,
  steps: portfolioItemSelect.steps,
  createdAt: true,
} satisfies Prisma.StudentPortfolioItemSelect;

function invalid(message: string) {
  return new AppError(400, 'VALIDATION_ERROR', message);
}

function parseTitle(value: unknown) {
  return parseRequiredText(value, 'title', maxLength.portfolioTitle);
}

function parseSpecialtyId(value: unknown) {
  if (typeof value !== 'string' || !uuidRegex.test(value)) {
    throw invalid('specialtyId is invalid');
  }
  return value;
}

// Absent keeps the description, null or blank clears it.
function parseDescription(value: unknown) {
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== 'string') {
    throw invalid('description must be a string');
  }
  assertTextLimits(value, 'description', maxLength.portfolioDescription);
  return cleanOptionalText(value);
}

function parseVisibility(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalid('isVisible must be a boolean');
  return value;
}

function parseRequiredText(value: unknown, field: string, max: number) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid(`${field} is required`);
  }
  assertTextLimits(value, field, max);
  return value.trim();
}

// Each line is shown as a bullet point: blank lines are dropped so that no
// bullet is empty.
function parseStepContent(value: unknown, field: string) {
  return parseRequiredText(value, field, maxLength.portfolioStepContent)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line)
    .join('\n');
}

// The list order gives the position, from 1. An empty list removes the steps.
function parseSteps(value: unknown) {
  if (!Array.isArray(value)) throw invalid('steps must be an array');
  if (value.length > maxStepsPerPortfolioItem) {
    throw invalid(`steps must have at most ${maxStepsPerPortfolioItem} items`);
  }
  return value.map((step: unknown, index) => {
    // Errors name the step, e.g. "steps[0].title is required".
    const field = `steps[${index}]`;
    if (typeof step !== 'object' || step === null) {
      throw invalid(`${field} must be an object`);
    }
    const { title, content } = step as Record<string, unknown>;
    return {
      position: index + 1,
      title: parseRequiredText(
        title,
        `${field}.title`,
        maxLength.portfolioStepTitle,
      ),
      content: parseStepContent(content, `${field}.content`),
    };
  });
}

function parseItemId(id: unknown) {
  if (typeof id !== 'string' || !uuidRegex.test(id)) {
    throw invalid('portfolioItemId is invalid');
  }
  return id;
}

// For now the student picks one of the specialties they offer. Once missions
// exist, it will come from the mission the item describes. The portfolio is a
// history: an item keeps its specialty if the student stops offering it.
async function assertOfferedSpecialty(
  tx: Prisma.TransactionClient,
  studentId: string,
  specialtyId: string,
) {
  const offered = await tx.studentSpecialty.findUnique({
    where: { studentId_specialtyId: { studentId, specialtyId } },
    select: { specialtyId: true },
  });
  if (!offered) {
    throw new AppError(
      400,
      'SPECIALTY_NOT_OFFERED',
      'specialtyId must be one of your specialties',
    );
  }
}

function itemNotFound() {
  return new AppError(
    404,
    'PORTFOLIO_ITEM_NOT_FOUND',
    'Portfolio item not found',
  );
}

// The owner also sees hidden items, even while the profile is a draft.
// No pagination: a student has at most maxPortfolioItemsPerStudent items.
studentPortfolioItemsRouter.get(
  '/student-portfolio-items/me',
  requireAuth,
  async (_request, response) => {
    const user = requireStudent(response);
    await getStudentProfile(prisma, user.id);
    const items = await prisma.studentPortfolioItem.findMany({
      where: { studentId: user.id },
      select: portfolioItemSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });

    response.status(200).json(items);
  },
);

// Public read, like the profile it belongs to: visitors browse students before
// signing up. It only reads (no lock) and only shows the items the student
// left visible, on a profile that is public. No pagination: a student has at
// most maxPortfolioItemsPerStudent items.
studentPortfolioItemsRouter.get(
  '/users/:userId/student-portfolio-items',
  async (request, response) => {
    const studentId = request.params.userId;
    if (!uuidRegex.test(studentId)) throw invalid('userId is invalid');

    // RepeatableRead: the visibility check and the items see the same moment.
    const items = await prisma.$transaction(
      async (tx) => {
        await getPublicStudentProfile(tx, studentId);
        return tx.studentPortfolioItem.findMany({
          where: { studentId, isVisible: true },
          select: publicPortfolioItemSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    response.set('Cache-Control', 'no-store').status(200).json(items);
  },
);

studentPortfolioItemsRouter.post(
  '/student-portfolio-items/me',
  requireAuth,
  async (request, response) => {
    const user = requireStudent(response);
    const body = request.body ?? {};
    const data = {
      specialtyId: parseSpecialtyId(body.specialtyId),
      title: parseTitle(body.title),
      description: parseDescription(body.description),
      isVisible: parseVisibility(body.isVisible),
    };

    const item = await prisma.$transaction(async (tx) => {
      // The lock makes two simultaneous additions respect the limit.
      await lockStudentProfile(tx, user.id);
      await assertOfferedSpecialty(tx, user.id, data.specialtyId);
      const count = await tx.studentPortfolioItem.count({
        where: { studentId: user.id },
      });
      if (count >= maxPortfolioItemsPerStudent) {
        throw new AppError(
          409,
          'PORTFOLIO_LIMIT_REACHED',
          `A student can have at most ${maxPortfolioItemsPerStudent} portfolio items`,
        );
      }
      return tx.studentPortfolioItem.create({
        data: { ...data, studentId: user.id },
        select: portfolioItemSelect,
      });
    });

    response.status(201).json(item);
  },
);

// Also hides or shows an item with isVisible.
studentPortfolioItemsRouter.patch(
  '/student-portfolio-items/:portfolioItemId',
  requireAuth,
  async (request, response) => {
    const user = requireStudent(response);
    const id = parseItemId(request.params.portfolioItemId);
    const body = request.body ?? {};
    const data = {
      specialtyId:
        body.specialtyId === undefined
          ? undefined
          : parseSpecialtyId(body.specialtyId),
      title: body.title === undefined ? undefined : parseTitle(body.title),
      description: parseDescription(body.description),
      isVisible: parseVisibility(body.isVisible),
    };
    if (Object.values(data).every((value) => value === undefined)) {
      throw invalid('Provide specialtyId, title, description or isVisible');
    }

    const item = await prisma.$transaction(async (tx) => {
      await lockStudentProfile(tx, user.id);
      const owned = await tx.studentPortfolioItem.findFirst({
        where: { id, studentId: user.id },
        select: { id: true },
      });
      if (!owned) throw itemNotFound();
      if (data.specialtyId) {
        await assertOfferedSpecialty(tx, user.id, data.specialtyId);
      }
      return tx.studentPortfolioItem.update({
        where: { id },
        data,
        select: portfolioItemSelect,
      });
    });

    response.status(200).json(item);
  },
);

// Replaces all the steps at once: adding, removing and reordering are one call.
studentPortfolioItemsRouter.put(
  '/student-portfolio-items/:portfolioItemId/steps',
  requireAuth,
  async (request, response) => {
    const user = requireStudent(response);
    const id = parseItemId(request.params.portfolioItemId);
    const steps = parseSteps((request.body ?? {}).steps);

    const item = await prisma.$transaction(async (tx) => {
      await lockStudentProfile(tx, user.id);
      const owned = await tx.studentPortfolioItem.findFirst({
        where: { id, studentId: user.id },
        select: { id: true },
      });
      if (!owned) throw itemNotFound();
      await tx.studentPortfolioStep.deleteMany({
        where: { portfolioItemId: id },
      });
      await tx.studentPortfolioStep.createMany({
        data: steps.map((step) => ({ ...step, portfolioItemId: id })),
      });
      // Also marks the item as changed.
      return tx.studentPortfolioItem.update({
        where: { id },
        data: { updatedAt: new Date() },
        select: portfolioItemSelect,
      });
    });

    response.status(200).json(item);
  },
);

studentPortfolioItemsRouter.delete(
  '/student-portfolio-items/:portfolioItemId',
  requireAuth,
  async (request, response) => {
    const user = requireStudent(response);
    const id = parseItemId(request.params.portfolioItemId);
    // Same lock as PATCH: a simultaneous change then sees the item gone (404).
    await prisma.$transaction(async (tx) => {
      await lockStudentProfile(tx, user.id);
      const deleted = await tx.studentPortfolioItem.deleteMany({
        where: { id, studentId: user.id },
      });
      if (!deleted.count) throw itemNotFound();
    });

    response.sendStatus(204);
  },
);
