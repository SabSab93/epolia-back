import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from 'node:crypto';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import type { StudentPublicIdentity } from '@prisma/client';

type Position = Pick<StudentPublicIdentity, 'firstName' | 'studentId'>;

// The last examined candidate may be hidden. Even the cursor must not expose
// their name or id. A stable sort key survives removal of the preceding row.
const key = createHmac('sha256', config.jwtSecret)
  .update('student-directory-v1')
  .digest();

export function directoryCursor(
  { firstName, studentId }: Position,
  query: string,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  // A continuation is valid only for the same normalized search.
  cipher.setAAD(Buffer.from(query));
  const data = cipher.update(JSON.stringify({ firstName, studentId }), 'utf8');
  return Buffer.concat([
    iv,
    data,
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64url');
}

export function readDirectoryCursor(
  value: unknown,
  query: string,
): Position | undefined {
  if (value === undefined) return;
  const invalid = new AppError(
    400,
    'VALIDATION_ERROR',
    'Invalid directory cursor',
  );
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^[\w-]+$/.test(value)
  )
    throw invalid;
  const data = Buffer.from(value, 'base64url');
  if (data.length <= 28 || data.toString('base64url') !== value) throw invalid;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(query));
    cipher.setAuthTag(data.subarray(-16));
    const decoded = Buffer.concat([
      cipher.update(data.subarray(12, -16)),
      cipher.final(),
    ]);
    return JSON.parse(decoded.toString('utf8')) as Position;
  } catch {
    throw invalid;
  }
}
