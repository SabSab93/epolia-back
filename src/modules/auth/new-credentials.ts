import { AppError } from '@/errors/app-error';
import { minPasswordLength } from '@/modules/auth/password';
import { emailRegex } from '@/validation/input-formats';
import {
  assertMaxLength,
  assertTextLimits,
  maxLength,
} from '@/validation/input-limits';

export function emailInputError() {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    'Check the email address and try again',
  );
}

export function readEmail(email: unknown) {
  assertTextLimits(email, 'email', maxLength.email);
  if (typeof email !== 'string' || !emailRegex.test(email.trim())) {
    throw emailInputError();
  }
  return email.trim().toLowerCase();
}

export function readNewCredentials(email: unknown, password: unknown) {
  const normalizedEmail = readEmail(email);
  assertMaxLength(password, 'password', maxLength.password);

  if (typeof password !== 'string' || password.length < minPasswordLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'email and password with at least 8 characters are required',
    );
  }
  return { email: normalizedEmail, password };
}
