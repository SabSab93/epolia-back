import { rateLimit } from 'express-rate-limit';
import { AppError } from '@/errors/app-error';
import { getAuthUser } from '@/modules/auth/auth-user';

const oneMinute = 60 * 1000;
const fifteenMinutes = 15 * oneMinute;
const oneHour = 60 * oneMinute;

// Counters are kept in memory, per client IP: enough for a single API
// instance. With several instances, they need a shared store (e.g. Redis).
function limitRequests(
  windowMs: number,
  limit: number,
  skipSuccessfulRequests = false,
  standardHeaders: false | 'draft-8' = 'draft-8',
  perAccount = false,
) {
  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders,
    legacyHeaders: false,
    ...(perAccount
      ? { keyGenerator: (_request, response) => getAuthUser(response).id }
      : {}),
    handler: (_request, _response, next) => {
      next(
        new AppError(429, 'RATE_LIMITED', 'Too many requests, try again later'),
      );
    },
  });
}

/** Every API route: stops a single client from flooding the server. */
export const apiRateLimit = limitRequests(oneMinute, 120);
// Cached tiles must not include client-specific rate limit headers.
export const mapTileRateLimit = limitRequests(oneMinute, 120, false, false);

/** Login: only failed attempts count, to slow down password guessing. */
export const loginRateLimit = limitRequests(fifteenMinutes, 10, true);

/** Independent budgets leave room to complete registration after a resend. */
export const registerRateLimit = limitRequests(oneHour, 10);
export const registrationRequestRateLimit = limitRequests(oneHour, 10);
export const registrationVerifyRateLimit = limitRequests(
  fifteenMinutes,
  10,
  true,
);

/** Student documents cost more memory and storage bandwidth than JSON routes. */
export const studentDocumentRateLimit = limitRequests(fifteenMinutes, 10);
export const scannerWakeRateLimit = limitRequests(oneMinute, 20);
export const scannerStudentRateLimit = limitRequests(
  fifteenMinutes,
  12,
  false,
  'draft-8',
  true,
);
