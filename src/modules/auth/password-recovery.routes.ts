import { Router } from 'express';
import { inspectResetLink, resetPassword } from '@/modules/auth/reset-password';
import { readEmail } from '@/modules/auth/new-credentials';
import {
  getRecoveryOrigin,
  sendRecoveryLink,
} from '@/modules/auth/password-recovery';

export const passwordRecoveryRouter = Router();

passwordRecoveryRouter.post('/request', (request, response) => {
  const email = readEmail(request.body?.email);
  const origin = getRecoveryOrigin();
  // Do not let account lookups or provider latency affect the public response.
  response.set('Cache-Control', 'no-store').status(202).end();
  void sendRecoveryLink(email, origin).catch(() => {
    console.error('Password recovery delivery failed');
  });
});

passwordRecoveryRouter.post('/inspect', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  response.json(await inspectResetLink(request.body?.token));
});

passwordRecoveryRouter.post('/confirm', async (request, response) => {
  response.set('Cache-Control', 'no-store');
  await resetPassword(request.body?.token, request.body?.newPassword);
  response.status(204).end();
});
