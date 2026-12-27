import { metrics } from '@/metrics';
import { config } from '@/config/env';
import { AppError } from '@/errors/app-error';
import { requestPower, startConfigured } from '@/scanner/azure';
import { remainingWindow } from '@/scanner/schedule';
import { pingScanner } from './student-verification-antivirus';

export function onDemandScanner() {
  return Object.keys(process.env).some(
    (key) => key.startsWith('CLAMAV_AZURE_') && process.env[key],
  );
}

function unavailable() {
  return new AppError(
    503,
    'STUDENT_DOCUMENT_SCAN_UNAVAILABLE',
    'Scanner unavailable',
  );
}

function checkWindow() {
  const env = process.env.DEPLOY_ENV;
  if (env !== 'dev' && env !== 'prod') throw unavailable();
  if (!remainingWindow(env)) {
    throw new AppError(
      503,
      'STUDENT_DOCUMENT_CLOSED',
      'Outside document submission hours',
    );
  }
}

// One start for concurrent requests on the single Render instance.
let starting: Promise<void> | undefined;
let retryAt = 0;
let failed = false;

async function startOnce() {
  if (starting) return starting;
  if (Date.now() < retryAt) {
    if (failed) throw unavailable();
    return;
  }
  starting = requestPower('start')
    .then(() => {
      metrics?.wake(true, Date.now());
      retryAt = Date.now() + 180_000;
      failed = false;
      console.log(JSON.stringify({ event: 'scanner_start_requested' }));
    })
    .catch(() => {
      metrics?.wake(false, Date.now());
      retryAt = Date.now() + 30_000;
      failed = true;
      console.error(JSON.stringify({ event: 'scanner_start_failed' }));
      throw unavailable();
    })
    .finally(() => {
      starting = undefined;
    });
  return starting;
}

export async function prepareScanner(activity: boolean) {
  if (!onDemandScanner()) {
    // Render also uses production mode in DEV. Never announce an unverified scanner.
    if (config.nodeEnv === 'production' && !(await pingScanner(false))) {
      throw unavailable();
    }
    return 'ready';
  }
  checkWindow();
  if (
    !config.clamavHost ||
    !config.clamavKey ||
    !config.clamavCert ||
    !config.clamavCa ||
    !/^\d+$/.test(config.clamavPort ?? '') ||
    Number(config.clamavPort) < 1 ||
    Number(config.clamavPort) > 65535 ||
    !startConfigured()
  )
    throw unavailable();

  const ready = await pingScanner(activity);
  checkWindow();
  if (ready) {
    metrics?.ready(Date.now());
    return 'ready';
  }
  if (activity) await startOnce();
  checkWindow();
  return 'starting';
}
