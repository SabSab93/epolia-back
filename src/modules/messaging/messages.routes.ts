import { Router, type Request, type Response } from 'express';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';
import {
  conversationId,
  inbox,
  pageSize,
} from '@/modules/messaging/conversation-input';
import {
  messageContent,
  messageId,
  sendingKey,
} from '@/modules/messaging/message-input';
import {
  conversationSelect,
  conversationView,
  attachPreview,
} from '@/modules/messaging/conversation-view';
import { messageSelect, messageView } from '@/modules/messaging/message-view';
import {
  sendMessage,
  withdrawMessage,
  writeConversation,
} from '@/modules/messaging/message-write';
import { prisma } from '@/prisma/client';

export const messagesRouter = Router();
const path = '/conversations/:id/messages';
const item = '/conversations/:id/messages/:messageId';

function participant(request: Request, response: Response) {
  const user = getAuthUser(response);
  const thread = {
    id: conversationId(request.params.id),
    ...inbox(user, request.query.role),
  };
  return { user, thread };
}

messagesRouter.post(path, async (request, response) => {
  const { user, thread } = participant(request, response);
  const id = sendingKey(request.get('Idempotency-Key'));
  const content = messageContent(request.body);
  const result = await writeConversation('send', (tx) =>
    sendMessage(tx, user, thread, id, content),
  );
  response.json(result);
});

messagesRouter.get(path, async (request, response) => {
  const { user, thread } = participant(request, response);
  const limit = pageSize(request.query.limit);
  const cursor =
    request.query.cursor === undefined
      ? undefined
      : messageId(request.query.cursor);
  const page = await prisma.$transaction(
    async (tx) => {
      const anchor = cursor
        ? await tx.message.findFirst({
            where: { id: cursor, conversation: thread },
            select: { createdAt: true },
          })
        : null;
      if (cursor && !anchor)
        throw new AppError(
          400,
          'INVALID_MESSAGE_PAGE',
          'Refresh the conversation to start again.',
        );
      const row = cursor
        ? null
        : await tx.conversation.findUnique({
            where: thread,
            select: conversationSelect,
          });
      if (!cursor && !row)
        throw new AppError(
          404,
          'CONVERSATION_NOT_FOUND',
          'This conversation is unavailable. Return to your inbox.',
        );

      // Bound the index scan. Prisma's cursor still compares the full database timestamp and ID.
      const rows = await tx.message.findMany({
        where: {
          conversationId: thread.id,
          createdAt: anchor
            ? { lt: new Date(anchor.createdAt.getTime() + 1) }
            : undefined,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        cursor: cursor ? { id: cursor } : undefined,
        skip: cursor ? 1 : 0,
        take: limit + 1,
        select: messageSelect,
      });
      const more = rows.length > limit;
      if (more) rows.pop();
      const nextCursor = more ? rows.at(-1)?.id : null;
      const items = rows
        .reverse()
        .map((message) => messageView(message, user.id));
      if (!row) return { items, nextCursor };
      // Derive the summary from the same authorized page, never a second read.
      const conversation = conversationView(row, user.id);
      const last = items.at(-1);
      if (last) attachPreview(conversation, last.content, last.mine);
      return { conversation, items, nextCursor };
    },
    { isolationLevel: 'RepeatableRead' },
  );
  response.json(page);
});

messagesRouter.get(item, async (request, response) => {
  const { user, thread } = participant(request, response);
  const row = await prisma.message.findFirst({
    where: { id: messageId(request.params.messageId), conversation: thread },
    select: messageSelect,
  });
  if (!row)
    throw new AppError(
      404,
      'MESSAGE_NOT_FOUND',
      'This message is unavailable. Refresh the conversation.',
    );
  response.json(messageView(row, user.id));
});

messagesRouter.delete(item, async (request, response) => {
  const { user, thread } = participant(request, response);
  const id = messageId(request.params.messageId);
  await writeConversation('withdraw', (tx) =>
    withdrawMessage(tx, thread, user.id, id),
  );
  response.status(204).end();
});
