import { AppError } from '@/errors/app-error';

// Maximum length of each free-text field, in characters. Without them, every
// field accepted up to the JSON body limit (1 MB).
export const maxLength = {
  email: 254, // longest valid e-mail address (RFC 5321)
  password: 128,
  name: 100, // first name, last name
  city: 100,
  phone: 20,
  photoUrl: 2048,
  profileTitle: 100,
  directorySearch: 100,
  profileDescription: 2000,
  message: 2000,
  educationText: 150, // education title, school, level
  pricingDetails: 500,
  specialtySuggestionDomainId: 200,
  specialtySuggestionName: 100,
  specialtySuggestionDescription: 2000,
  specialtySuggestionRejectionReason: 1000,
  studentVerificationRejectionReason: 500,
  portfolioTitle: 100,
  portfolioDescription: 1000,
  portfolioStepTitle: 60,
  portfolioStepContent: 500,
} as const;

export const maxEducationsPerStudent = 1;

export const maxPortfolioItemsPerStudent = 20;

export const maxStepsPerPortfolioItem = 6;

// Longest period listed at once: the app shows the current week and the next
// three, so 31 days is enough.
export const maxAvailabilityRangeDays = 31;

// Enough for about 7 slots a day over the four weeks shown in the app.
export const maxUpcomingAvailabilitiesPerStudent = 200;

// A slot is entered for one day in the app.
export const maxAvailabilityHours = 24;

// Digits with an optional leading +, and spaces, dots or dashes between them.
const phoneRegex = /^\+?[0-9][0-9 .-]{4,18}[0-9]$/;

export function assertMaxLength(
  value: unknown,
  field: string,
  max: number,
): void {
  // Measured as sent, spaces included: a password is hashed untrimmed, so
  // trimming here would let padding get past the limit.
  if (typeof value === 'string' && value.length > max) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} must be at most ${max} characters`,
    );
  }
}

// PostgreSQL text cannot contain NUL. Passwords are hashed before storage
// and only use the length check above.
export function assertTextLimits(
  value: unknown,
  field: string,
  max?: number,
): void {
  if (max !== undefined) assertMaxLength(value, field, max);
  if (typeof value === 'string' && value.includes('\0')) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} must not contain NUL`,
    );
  }
}

export function assertPhone(value: string): void {
  if (!phoneRegex.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'phone is invalid');
  }
}
