import { Router, type ErrorRequestHandler } from 'express';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';
import { requireAuth } from '@/modules/auth/auth.middleware';
import { lockStudentProfile } from '@/modules/students/eligibility';
import { getPublicStudentProfile } from '@/modules/students/publication';
import { prisma } from '@/prisma/client';
import {
  afterActivity,
  conversationId,
  inbox,
  pageSize,
  recipientId,
} from '@/modules/messaging/conversation-input';
import {
  conversationSelect as select,
  conversationView,
} from '@/modules/messaging/conversation-view';

export const conversationsRouter = Router();

conversationsRouter.use(
  '/conversations',
  requireAuth,
  (_request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    next();
  },
);

conversationsRouter.post('/conversations', async (request, response) => {
  const user = getAuthUser(response);
  inbox(user, 'CUSTOMER');
  const studentId = recipientId(request.body, user.id);
  const pair = { customerUserId: user.id, studentId };
  const where = { customerUserId_studentId: pair };

  // Reopening never changes the activity date or requires a still-public profile.
  const existing = await prisma.conversation.findUnique({ where, select });
  if (existing) {
    response.json(conversationView(existing, user.id));
    return;
  }

  await prisma.$transaction(async (tx) => {
    await lockStudentProfile(tx, studentId);
    // A competing request may have created the thread before the profile was withdrawn.
    const createdWhileWaiting = await tx.conversation.findUnique({
      where,
      select: { id: true },
    });
    if (createdWhileWaiting) return;

    await getPublicStudentProfile(tx, studentId);
    const identity = await tx.studentPublicIdentity.findUnique({
      where: {
        studentId,
        student: {
          user: { emailVerifiedAt: { not: null } },
        },
      },
      select: { studentId: true },
    });
    if (!identity)
      throw new AppError(
        404,
        'STUDENT_PROFILE_NOT_FOUND',
        'Student profile not found',
      );

    // The unique pair also handles two requests that both saw no previous thread.
    await tx.conversation.createMany({ data: [pair], skipDuplicates: true });
  });

  const conversation = await prisma.conversation.findUniqueOrThrow({
    where,
    select,
  });
  response.json(conversationView(conversation, user.id));
});

// An unpublished, withdrawn or missing profile must give the same guidance.
const contactError: ErrorRequestHandler = (
  error,
  _request,
  _response,
  next,
) => {
  if (error instanceof AppError && error.code === 'STUDENT_PROFILE_NOT_FOUND') {
    next(
      new AppError(
        404,
        error.code,
        'This profile is unavailable. Return to the directory to choose another student.',
      ),
    );
    return;
  }
  next(error);
};
conversationsRouter.use('/conversations', contactError);

conversationsRouter.get('/conversations', async (request, response) => {
  const user = getAuthUser(response);
  const filter = inbox(user, request.query.role);
  const limit = pageSize(request.query.limit);
  const rows = await prisma.conversation.findMany({
    where: { ...filter, ...afterActivity(request.query.cursor) },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select,
  });

  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  const last = rows.at(-1);
  response.json({
    items: rows.map((row) => conversationView(row, user.id)),
    nextCursor:
      hasMore && last ? last.updatedAt.toISOString() + '_' + last.id : null,
  });
});

conversationsRouter.get('/conversations/:id', async (request, response) => {
  const user = getAuthUser(response);
  const filter = inbox(user, request.query.role);
  const row = await prisma.conversation.findFirst({
    where: { ...filter, id: conversationId(request.params.id) },
    select,
  });
  if (!row)
    throw new AppError(
      404,
      'CONVERSATION_NOT_FOUND',
      'This conversation is unavailable. Return to your inbox.',
    );
  response.json(conversationView(row, user.id));
});
