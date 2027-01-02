import type { Prisma } from '@prisma/client';
import { Router, type ErrorRequestHandler } from 'express';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';
import { requireAuth } from '@/modules/auth/auth.middleware';
import { lockStudentProfile } from '@/modules/students/eligibility';
import { checkMessagingLimit } from '@/modules/messaging/messaging-limits';
import { writeConversation } from '@/modules/messaging/message-write';
import { messagesRouter } from '@/modules/messaging/messages.routes';
import { assertFirstContact } from '@/modules/messaging/first-contact';
import { prisma } from '@/prisma/client';
import {
  afterActivity,
  conversationId,
  inbox,
  pageSize,
  recipientId,
} from '@/modules/messaging/conversation-input';
import {
  addInboxPreviews,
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

  await writeConversation('open', async (tx) => {
    await lockStudentProfile(tx, studentId);
    // A competing request may have created the thread before the profile was withdrawn.
    const createdWhileWaiting = await tx.conversation.findUnique({
      where,
      select: { id: true },
    });
    if (createdWhileWaiting) return;

    await assertFirstContact(tx, studentId);
    await checkMessagingLimit(tx, user.id, 'conversation');

    // The unique pair also handles two requests that both saw no previous thread.
    await tx.conversation.createMany({ data: [pair], skipDuplicates: true });
  });

  const conversation = await prisma.conversation.findUniqueOrThrow({
    where,
    select,
  });
  response.json(conversationView(conversation, user.id));
});

conversationsRouter.use(messagesRouter);

// Both the list and the detail used on return share one projection.
// Resolve visibility, activity and previews against the same snapshot.
function conversationPage(
  where: Prisma.ConversationWhereInput,
  viewerId: string,
  limit: number,
) {
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.conversation.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select,
      });
      const hasMore = rows.length > limit;
      if (hasMore) rows.pop();
      const last = rows.at(-1);
      const items = rows.map((row) => conversationView(row, viewerId));
      await addInboxPreviews(tx, items, viewerId);
      return {
        items,
        nextCursor:
          hasMore && last ? last.updatedAt.toISOString() + '_' + last.id : null,
      };
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

conversationsRouter.get('/conversations', async (request, response) => {
  const user = getAuthUser(response);
  const filter = inbox(user, request.query.role);
  const limit = pageSize(request.query.limit);
  const where = {
    ...filter,
    ...afterActivity(request.query.cursor),
    // A withdrawn message still counts. Opening a profile alone does not.
    messages: { some: {} },
  };
  response.json(await conversationPage(where, user.id, limit));
});

conversationsRouter.get('/conversations/:id', async (request, response) => {
  const user = getAuthUser(response);
  const filter = inbox(user, request.query.role);
  const where = { ...filter, id: conversationId(request.params.id) };
  const {
    items: [row],
  } = await conversationPage(where, user.id, 1);
  if (!row)
    throw new AppError(
      404,
      'CONVERSATION_NOT_FOUND',
      'This conversation is unavailable. Return to your inbox.',
    );
  response.json(row);
});

// A database error can contain message text, including lines resembling stack frames.
const messagingError: ErrorRequestHandler = (
  error,
  request,
  response,
  next,
) => {
  if (!(error instanceof AppError)) {
    console.error(`Unexpected error in messaging (${request.method})`);
    return next(
      new AppError(
        500,
        'INTERNAL_SERVER_ERROR',
        'Refresh your inbox and try again.',
      ),
    );
  }
  if (error.code === 'STUDENT_PROFILE_NOT_FOUND') {
    return next(
      new AppError(
        404,
        error.code,
        'This profile is unavailable. Return to the directory to choose another student.',
      ),
    );
  }
  const delay = error.details?.retryAfterSeconds;
  if (error.status === 429 && typeof delay === 'number') {
    response.set('Retry-After', String(delay));
  }
  next(error);
};
conversationsRouter.use('/conversations', messagingError);
