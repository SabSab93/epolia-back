import type { Prisma } from '@prisma/client';
import { AppError } from '@/errors/app-error';

const minute = 60_000;
const limits = {
  conversation: { max: 10, windowMs: 60 * minute },
  message: { max: 30, windowMs: minute },
};

// Check inside the serializable write, after resolving reopens and retries.
// Only the timestamp at the limit matters. Withdrawn messages still count.
export async function checkMessagingLimit(
  tx: Prisma.TransactionClient,
  userId: string,
  kind: keyof typeof limits,
) {
  const { max, windowMs } = limits[kind];
  const now = Date.now();
  const createdAt = { gt: new Date(now - windowMs) };
  const options = {
    orderBy: { createdAt: 'desc' },
    skip: max - 1,
    select: { createdAt: true },
  } as const;
  const boundary =
    kind === 'message'
      ? await tx.message.findFirst({
          ...options,
          where: { senderUserId: userId, createdAt },
        })
      : await tx.conversation.findFirst({
          ...options,
          where: { customerUserId: userId, createdAt },
        });
  if (!boundary) return;

  const retryAfterSeconds = Math.ceil(
    (boundary.createdAt.getTime() + windowMs - now) / 1000,
  );
  throw new AppError(
    429,
    'RATE_LIMITED',
    kind === 'message'
      ? 'Keep your draft and try sending it again later.'
      : 'Try starting a new conversation later. You can still open existing conversations.',
    { retryAfterSeconds: Math.max(1, retryAfterSeconds) },
  );
}
