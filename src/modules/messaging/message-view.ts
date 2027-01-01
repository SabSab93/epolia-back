import type { Prisma } from '@prisma/client';
import type { IMessageDto } from '@/modules/messaging/models/dtos/message.dto';

export const withdrawalMs = 15 * 60 * 1000;

export const messageSelect = {
  id: true,
  senderUserId: true,
  content: true,
  createdAt: true,
  deletedAt: true,
} satisfies Prisma.MessageSelect;

export function messageView(
  row: Prisma.MessageGetPayload<{ select: typeof messageSelect }>,
  viewerId: string,
): IMessageDto {
  const { id, createdAt, deletedAt } = row;
  const mine = row.senderUserId === viewerId;
  return {
    id,
    mine,
    createdAt,
    deletedAt,
    content: deletedAt ? null : row.content,
    withdrawUntil:
      mine && !deletedAt ? new Date(createdAt.getTime() + withdrawalMs) : null,
  };
}
