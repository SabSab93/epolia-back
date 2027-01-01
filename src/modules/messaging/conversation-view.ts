import type { Prisma } from '@prisma/client';
import type { IConversationDto } from '@/modules/messaging/models/dtos/conversation.dto';

const firstName = { select: { firstName: true } };

export const conversationSelect = {
  id: true,
  createdAt: true,
  updatedAt: true,
  customerUserId: true,
  customer: { select: { status: true, profile: firstName } },
  student: {
    select: {
      status: true,
      user: { select: { status: true } },
      publicIdentity: firstName,
    },
  },
} satisfies Prisma.ConversationSelect;

export function conversationView(
  row: Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>,
  viewerId: string,
): IConversationDto {
  const { id, createdAt, updatedAt, student, customer } = row;
  const isCustomer = row.customerUserId === viewerId;
  const counterpart = isCustomer ? student.user : customer;
  let status: IConversationDto['status'] = 'OPEN';
  if (counterpart.status === 'DELETED') status = 'UNAVAILABLE';
  else if (counterpart.status === 'SUSPENDED') status = 'ACCOUNT_SUSPENDED';
  else if (student.status === 'SUSPENDED') status = 'EXCHANGES_SUSPENDED';

  // A withdrawn public identity must never fall back to the student's private name.
  const identity = isCustomer ? student.publicIdentity : customer.profile;
  return {
    id,
    createdAt,
    updatedAt,
    status,
    counterpart: {
      role: isCustomer ? 'STUDENT' : 'CUSTOMER',
      firstName: status === 'OPEN' ? (identity?.firstName ?? null) : null,
    },
  };
}
