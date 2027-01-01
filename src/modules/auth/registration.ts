import type { Prisma } from '@prisma/client';
import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { sendEmail } from '@/modules/auth/email/email';
import {
  maxCodeAttempts,
  verificationCodeFormat,
} from '@/modules/auth/email/email-verification';
import { prisma } from '@/prisma/client';

const minute = 60_000;
const day = 24 * 60 * minute;
const codeLifetime = 10 * minute;
const proofLifetime = 30 * minute;
const dailyLimit = 5;

// Separate this usage from JWTs and from signed-in address verification.
const key = createHmac('sha256', config.jwtSecret)
  .update('registration:v1')
  .digest();
function digest(purpose: 'address' | 'code' | 'proof', value: string) {
  return createHmac('sha256', key)
    .update(purpose + ':' + value)
    .digest('hex');
}

export function registrationAddressHash(email: string) {
  return digest('address', email);
}

function limited() {
  return new AppError(
    429,
    'EMAIL_VERIFICATION_RATE_LIMITED',
    'Please try again later',
  );
}

// This upsert takes a row lock even on the first concurrent requests. Never
// hold it over the network. Count dispatch attempts, even if a provider times out.
async function reserve(emailHash: string) {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const purgeAt = new Date(now.getTime() + day);
    const row = await tx.registrationChallenge.upsert({
      where: { emailHash },
      create: { emailHash, purgeAt },
      update: { emailHash },
    });
    const recent = row.requestedAt.filter(
      (date) => now.getTime() - date.getTime() < day,
    );
    if (recent.some((date) => now.getTime() - date.getTime() < minute)) {
      if (
        row.codeExpiresAt &&
        row.codeExpiresAt > now &&
        row.attempts < maxCodeAttempts
      )
        return null;
      throw limited();
    }
    if (recent.length >= dailyLimit) throw limited();
    await tx.registrationChallenge.update({
      where: { emailHash },
      data: { requestedAt: [...recent, now], purgeAt },
    });
    return { purgeAt, previous: row.codeHash };
  });
}

export async function requestRegistration(email: string) {
  const emailHash = registrationAddressHash(email);
  const reservation = await reserve(emailHash);
  if (!reservation) return;
  let code: string;
  let codeHash: string;
  do {
    code = randomInt(1_000_000).toString().padStart(6, '0');
    codeHash = digest('code', emailHash + ':' + code);
  } while (codeHash === reservation.previous);
  const notice =
    'Ce code est valable 10 minutes. Ne le partagez avec personne. Si vous n’avez pas demandé ce code, ignorez cet e-mail.';
  try {
    await sendEmail({
      to: email,
      subject: 'Confirmez votre adresse e-mail sur Epolia',
      text: 'Votre code pour poursuivre sur Epolia est ' + code + '. ' + notice,
      html:
        '<p>Votre code pour poursuivre sur Epolia est <strong>' +
        code +
        '</strong>.</p><p>' +
        notice +
        '</p>',
    });
  } catch {
    throw new AppError(
      503,
      'EMAIL_SERVICE_UNAVAILABLE',
      'Please try again later',
    );
  }
  // An older delivery cannot replace a later reservation. An unsolicited
  // request must never invalidate a proof already held by the mailbox owner.
  const result = await prisma.registrationChallenge.updateMany({
    where: { emailHash, purgeAt: reservation.purgeAt },
    data: {
      codeHash,
      codeExpiresAt: new Date(Date.now() + codeLifetime),
      attempts: 0,
    },
  });
  if (!result.count) throw limited();
}

function invalidCode() {
  return new AppError(
    400,
    'EMAIL_VERIFICATION_CODE_INVALID',
    'Check the code and try again',
  );
}
function newCodeRequired() {
  return new AppError(
    410,
    'EMAIL_VERIFICATION_CODE_EXPIRED',
    'Request a new confirmation code',
  );
}

export async function verifyRegistration(email: string, code: unknown) {
  if (typeof code !== 'string' || !verificationCodeFormat.test(code))
    throw invalidCode();
  const emailHash = registrationAddressHash(email);
  const result = await prisma.$transaction(async (tx) => {
    // The conditional update serializes verification with resend and purge.
    // Return failed attempts so the transaction commits the counter.
    const [row] = await tx.registrationChallenge.updateManyAndReturn({
      where: {
        emailHash,
        codeHash: { not: null },
        codeExpiresAt: { gt: new Date() },
        attempts: { lt: maxCodeAttempts },
      },
      data: { attempts: { increment: 1 } },
      select: { codeHash: true, attempts: true },
    });
    if (!row?.codeHash) return newCodeRequired();
    const actual = digest('code', emailHash + ':' + code);
    if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(actual))) {
      return row.attempts >= maxCodeAttempts
        ? newCodeRequired()
        : invalidCode();
    }
    // Only proven possession permits consulting the account, never changing it.
    const existing = await tx.user.findUnique({
      where: { email },
      select: { id: true },
    });
    const registrationToken = existing
      ? null
      : randomBytes(32).toString('base64url');
    await tx.registrationChallenge.update({
      where: { emailHash },
      data: {
        codeHash: null,
        codeExpiresAt: null,
        tokenHash: registrationToken
          ? digest('proof', registrationToken)
          : null,
        confirmedAt: registrationToken ? new Date() : null,
      },
    });
    return registrationToken
      ? { next: 'REGISTER', registrationToken }
      : { next: 'LOGIN' };
  });
  if (result instanceof AppError) throw result;
  return result;
}

function verificationRequired() {
  return new AppError(
    400,
    'REGISTRATION_VERIFICATION_REQUIRED',
    'Confirm your email address to continue',
  );
}

export function readRegistrationToken(token: unknown) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw verificationRequired();
  return token;
}

// Must run in the same transaction as account creation and terms acceptance.
export async function consumeRegistration(
  tx: Prisma.TransactionClient,
  email: string,
  token: string,
) {
  const [proof] = await tx.registrationChallenge.updateManyAndReturn({
    where: {
      emailHash: registrationAddressHash(email),
      tokenHash: digest('proof', token),
      confirmedAt: { gt: new Date(Date.now() - proofLifetime) },
    },
    data: { tokenHash: null, codeHash: null, codeExpiresAt: null },
    select: { confirmedAt: true },
  });
  if (!proof?.confirmedAt) throw verificationRequired();
  return proof.confirmedAt;
}

export async function purgeRegistrationChallenges(now = new Date()) {
  await prisma.registrationChallenge.deleteMany({
    where: { purgeAt: { lte: now } },
  });
  await prisma.registrationChallenge.updateMany({
    where: { codeExpiresAt: { lte: now } },
    data: { codeHash: null, codeExpiresAt: null },
  });
  await prisma.registrationChallenge.updateMany({
    where: { confirmedAt: { lte: new Date(now.getTime() - proofLifetime) } },
    data: { tokenHash: null, confirmedAt: null },
  });
}

export function startRegistrationMaintenance() {
  async function run() {
    try {
      await purgeRegistrationChallenges();
    } catch {
      console.error('Registration cleanup failed');
    } finally {
      setTimeout(() => void run(), minute).unref();
    }
  }
  void run();
}
