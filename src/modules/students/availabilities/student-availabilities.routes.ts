import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { AppError } from '@/errors/app-error';
import { requireAuthAllowUnverified } from '@/modules/auth/auth.middleware';
import {
  getStudentProfile,
  lockStudentProfile,
} from '@/modules/students/eligibility';
import { requireStudent } from '@/modules/students/require-student';
import { prisma } from '@/prisma/client';
import { uuidRegex } from '@/validation/input-formats';
import {
  maxAvailabilityHours,
  maxAvailabilityRangeDays,
  maxUpcomingAvailabilitiesPerStudent,
} from '@/validation/input-limits';

export const studentAvailabilitiesRouter = Router();

// An ISO date-time with Z or an explicit offset: a slot without a time zone
// would depend on the server's.
const instantPattern =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const availabilitySelect = {
  id: true,
  startsAt: true,
  endsAt: true,
} satisfies Prisma.StudentAvailabilitySelect;

function parseInstant(value: unknown, field: string) {
  const match = typeof value === 'string' ? instantPattern.exec(value) : null;
  if (match) {
    // Rejects calendar dates that do not exist, such as 2030-02-30.
    const day = new Date(`${match[1]}T00:00:00Z`);
    const instant = new Date(match[0]);
    if (
      day.toISOString().slice(0, 10) === match[1] &&
      Number.isFinite(instant.getTime())
    ) {
      return instant;
    }
  }

  throw new AppError(
    400,
    'VALIDATION_ERROR',
    `${field} must be an ISO date-time with a time zone offset`,
  );
}

function assertInterval(start: Date, end: Date) {
  if (start >= end) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'The end must be after the start',
    );
  }
}

// A slot is entered day by day in the app: at most 24 hours, and not over.
function assertSlot(start: Date, end: Date) {
  assertInterval(start, end);
  if (end.getTime() - start.getTime() > maxAvailabilityHours * 3_600_000) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `A slot must last at most ${maxAvailabilityHours} hours`,
    );
  }
  if (end <= new Date()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The slot is already over');
  }
}

function parseAvailabilityId(id: unknown) {
  if (typeof id !== 'string' || !uuidRegex.test(id)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'availabilityId is invalid');
  }
  return id;
}

function availabilityNotFound() {
  return new AppError(404, 'AVAILABILITY_NOT_FOUND', 'Availability not found');
}

async function assertNoOverlap(
  tx: Prisma.TransactionClient,
  studentId: string,
  startsAt: Date,
  endsAt: Date,
  excludedId?: string,
) {
  // Adjacent slots (one ends when the next starts) do not overlap.
  const conflict = await tx.studentAvailability.findFirst({
    where: {
      studentId,
      id: excludedId ? { not: excludedId } : undefined,
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
    },
    select: { id: true },
  });

  if (conflict) {
    throw new AppError(
      409,
      'AVAILABILITY_OVERLAP',
      'Availability overlaps an existing slot',
    );
  }
}

studentAvailabilitiesRouter.get(
  '/student-availabilities/me',
  requireAuthAllowUnverified,
  async (request, response) => {
    const user = requireStudent(response);
    const from = parseInstant(request.query.from, 'from');
    const to = parseInstant(request.query.to, 'to');
    assertInterval(from, to);
    if (to.getTime() - from.getTime() > maxAvailabilityRangeDays * 86_400_000) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `The period must be at most ${maxAvailabilityRangeDays} days`,
      );
    }

    await getStudentProfile(prisma, user.id);
    // A slot that crosses a bound is still returned.
    const slots = await prisma.studentAvailability.findMany({
      where: { studentId: user.id, startsAt: { lt: to }, endsAt: { gt: from } },
      select: availabilitySelect,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });

    response.status(200).json(slots);
  },
);

studentAvailabilitiesRouter.post(
  '/student-availabilities/me',
  requireAuthAllowUnverified,
  async (request, response) => {
    const user = requireStudent(response);
    const startsAt = parseInstant(request.body?.startsAt, 'startsAt');
    const endsAt = parseInstant(request.body?.endsAt, 'endsAt');
    assertSlot(startsAt, endsAt);

    const slot = await prisma.$transaction(async (tx) => {
      // The lock makes two simultaneous overlapping writes produce one slot.
      await lockStudentProfile(tx, user.id);
      const upcoming = await tx.studentAvailability.count({
        where: { studentId: user.id, endsAt: { gt: new Date() } },
      });
      if (upcoming >= maxUpcomingAvailabilitiesPerStudent) {
        throw new AppError(
          409,
          'AVAILABILITY_LIMIT_REACHED',
          `A student can have at most ${maxUpcomingAvailabilitiesPerStudent} upcoming slots`,
        );
      }
      await assertNoOverlap(tx, user.id, startsAt, endsAt);
      return tx.studentAvailability.create({
        data: { studentId: user.id, startsAt, endsAt },
        select: availabilitySelect,
      });
    });

    response.status(201).json(slot);
  },
);

studentAvailabilitiesRouter.patch(
  '/student-availabilities/:availabilityId',
  requireAuthAllowUnverified,
  async (request, response) => {
    const user = requireStudent(response);
    const id = parseAvailabilityId(request.params.availabilityId);
    const body = request.body ?? {};
    if (body.startsAt === undefined && body.endsAt === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Provide startsAt or endsAt');
    }
    const start =
      body.startsAt === undefined
        ? undefined
        : parseInstant(body.startsAt, 'startsAt');
    const end =
      body.endsAt === undefined
        ? undefined
        : parseInstant(body.endsAt, 'endsAt');

    const slot = await prisma.$transaction(async (tx) => {
      await lockStudentProfile(tx, user.id);
      const existing = await tx.studentAvailability.findFirst({
        where: { id, studentId: user.id },
        select: availabilitySelect,
      });
      if (!existing) throw availabilityNotFound();

      const startsAt = start ?? existing.startsAt;
      const endsAt = end ?? existing.endsAt;
      assertSlot(startsAt, endsAt);
      await assertNoOverlap(tx, user.id, startsAt, endsAt, id);

      return tx.studentAvailability.update({
        where: { id },
        data: { startsAt, endsAt },
        select: availabilitySelect,
      });
    });

    response.status(200).json(slot);
  },
);

studentAvailabilitiesRouter.delete(
  '/student-availabilities/:availabilityId',
  requireAuthAllowUnverified,
  async (request, response) => {
    const user = requireStudent(response);
    const id = parseAvailabilityId(request.params.availabilityId);
    // Same lock as PATCH: a simultaneous change then sees the slot gone (404).
    await prisma.$transaction(async (tx) => {
      await lockStudentProfile(tx, user.id);
      const deleted = await tx.studentAvailability.deleteMany({
        where: { id, studentId: user.id },
      });
      if (!deleted.count) throw availabilityNotFound();
    });

    response.sendStatus(204);
  },
);
