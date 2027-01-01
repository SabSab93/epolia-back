import type { Prisma } from '@prisma/client';
import type { AuthUser } from '@/modules/auth/auth-user';
import { AppError } from '@/errors/app-error';
import { uuidRegex } from '@/validation/input-formats';

function invalid(field: string) {
  return new AppError(400, 'VALIDATION_ERROR', field + ' is invalid');
}

export function conversationId(value: unknown) {
  if (typeof value !== 'string' || !uuidRegex.test(value)) throw invalid('id');
  return value.toLowerCase();
}

export function recipientId(body: unknown, customerId: string) {
  if (
    !body ||
    typeof body !== 'object' ||
    Object.keys(body).length !== 1 ||
    !('studentId' in body) ||
    typeof body.studentId !== 'string' ||
    !uuidRegex.test(body.studentId) ||
    body.studentId.toLowerCase() === customerId.toLowerCase()
  )
    throw invalid('studentId');
  return body.studentId.toLowerCase();
}

// The role selects one inbox. Only the authenticated account supplies its owner.
export function inbox(user: AuthUser, role: unknown) {
  if (role !== 'CUSTOMER' && role !== 'STUDENT') throw invalid('role');
  if (!user.roles.includes(role))
    throw new AppError(403, 'FORBIDDEN', 'Forbidden');
  return role === 'CUSTOMER'
    ? { customerUserId: user.id }
    : { studentId: user.id };
}

export function pageSize(value: unknown) {
  if (value === undefined) return 20;
  if (typeof value !== 'string' || !/^([1-9]|[1-4][0-9]|50)$/.test(value))
    throw invalid('limit');
  return Number(value);
}

// Keep the original position even when the previous item becomes active again.
export function afterActivity(value: unknown): Prisma.ConversationWhereInput {
  if (value === undefined) return {};
  if (typeof value !== 'string') throw invalid('cursor');
  const [stamp, id, extra] = value.split('_', 3);
  if (extra !== undefined || stamp.length !== 24) throw invalid('cursor');
  const updatedAt = new Date(stamp);
  if (
    !uuidRegex.test(id) ||
    !Number.isFinite(updatedAt.getTime()) ||
    updatedAt.toISOString() !== stamp
  )
    throw invalid('cursor');
  return {
    OR: [{ updatedAt: { lt: updatedAt } }, { updatedAt, id: { lt: id } }],
  };
}
