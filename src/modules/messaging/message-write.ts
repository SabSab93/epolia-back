import { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';
import type { AuthUser } from '@/modules/auth/auth-user';
import { checkMessagingLimit } from '@/modules/messaging/messaging-limits';
import { assertFirstContact } from '@/modules/messaging/first-contact';
import {
  messageSelect,
  messageView,
  withdrawalMs,
} from '@/modules/messaging/message-view';
import { prisma } from '@/prisma/client';

function sendConflict() {
  return new AppError(
    409,
    'MESSAGE_CONFLICT',
    'Review the conversation before sending a new message.',
  );
}

// Retry the whole decision so concurrent requests cannot take the same last slot.
export async function writeConversation<T>(
  action: 'open' | 'send' | 'withdraw',
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: 'Serializable',
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        (error.code !== 'P2034' &&
          !(action === 'send' && error.code === 'P2002'))
      )
        throw error;
      // Concurrent retries can race on the same UUID. A persistent collision needs a new key.
      if (error.code === 'P2002' && attempt === 2) throw sendConflict();
    }
  }
  if (action === 'open') {
    throw new AppError(
      409,
      'CONVERSATION_RETRY',
      'Try opening the conversation again.',
    );
  }
  throw new AppError(
    409,
    'MESSAGE_RETRY',
    'Refresh the conversation and retry the same action.',
  );
}

export async function sendMessage(
  tx: Prisma.TransactionClient,
  user: AuthUser,
  thread: Prisma.ConversationWhereUniqueInput,
  id: string,
  content: string,
) {
  const pair = await tx.conversation.findUnique({
    where: thread,
    select: { id: true, customerUserId: true, studentId: true },
  });
  if (!pair)
    throw new AppError(
      404,
      'CONVERSATION_NOT_FOUND',
      'This conversation is unavailable. Return to your inbox.',
    );

  const customer = pair.customerUserId === user.id;
  const active = { status: 'ACTIVE', emailVerifiedAt: { not: null } } as const;
  const allowed = await tx.conversation.findUnique({
    where: {
      id: pair.id,
      customer: {
        ...active,
        roles: { some: { role: 'CUSTOMER' } },
        sessionVersion: customer ? user.sessionVersion : undefined,
      },
      student: {
        status: { not: 'SUSPENDED' },
        user: {
          ...active,
          roles: { some: { role: 'STUDENT' } },
          sessionVersion: customer ? undefined : user.sessionVersion,
        },
      },
    },
    select: { id: true },
  });
  if (!allowed)
    throw new AppError(
      403,
      'MESSAGING_UNAVAILABLE',
      'Sending is unavailable. Return to your inbox.',
    );

  // The client reuses this UUID after a lost response. Never replay a withdrawn body.
  const existing = await tx.message.findUnique({
    where: { id, conversationId: pair.id, senderUserId: user.id },
    select: messageSelect,
  });
  if (existing) {
    if (!existing.deletedAt && existing.content !== content) {
      throw sendConflict();
    }
    return messageView(existing, user.id);
  }

  const started = await tx.message.findFirst({
    where: { conversationId: pair.id, deletedAt: null },
    select: { id: true },
  });
  if (!started) {
    if (!customer)
      throw new AppError(
        403,
        'FIRST_MESSAGE_REQUIRED',
        'Wait for the customer to start the conversation.',
      );
    await assertFirstContact(tx, pair.studentId);
  }
  await checkMessagingLimit(tx, user.id, 'message');
  const createdAt = new Date();
  const message = await tx.message.create({
    data: {
      id,
      conversationId: pair.id,
      senderUserId: user.id,
      content,
      createdAt,
    },
    select: messageSelect,
  });
  await tx.conversation.update({
    where: thread,
    data: { updatedAt: createdAt },
    select: { id: true },
  });
  return messageView(message, user.id);
}

export async function withdrawMessage(
  tx: Prisma.TransactionClient,
  thread: Prisma.ConversationWhereUniqueInput,
  senderUserId: string,
  id: string,
) {
  const own = await tx.message.findFirst({
    where: { id, senderUserId, conversation: thread },
    select: { createdAt: true, deletedAt: true },
  });
  if (!own)
    throw new AppError(
      404,
      'MESSAGE_NOT_FOUND',
      'This message is unavailable. Refresh the conversation.',
    );
  if (own.deletedAt) return;
  const now = new Date();
  if (now.getTime() >= own.createdAt.getTime() + withdrawalMs)
    throw new AppError(
      409,
      'WITHDRAWAL_EXPIRED',
      'The 15-minute window to withdraw this message has ended.',
    );
  await tx.message.update({
    where: { id },
    data: { deletedAt: now },
    select: { id: true },
  });
}
