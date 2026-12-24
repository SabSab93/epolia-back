import { isIP } from 'node:net';
import { databaseTarget } from '@/prisma/check-dev-database';

const project = /^([a-z0-9]+)\/[a-zA-Z0-9_-]+$/;
const testSites = new Set(['epolia-dev.vercel.app', 'epolia-pp.vercel.app']);

export function checkDeploymentTargets(env: NodeJS.ProcessEnv) {
  const target = env.DEPLOY_ENV;
  const prod = env.PROD_DATABASE_TARGET;
  // Keep the existing local and DEV setup until a PROD project is declared.
  if (!prod && (!target || target === 'dev')) return;
  if (target !== 'dev' && target !== 'prod') {
    throw new Error('DEPLOY_ENV must be dev or prod');
  }

  const prodRef = project.exec(prod ?? '')?.[1];
  const devRef = project.exec(env.DEV_DATABASE_TARGET ?? '')?.[1];
  const expected = target === 'prod' ? prod : env.DEV_DATABASE_TARGET;
  if (
    env.NODE_ENV !== 'production' ||
    !prodRef ||
    !devRef ||
    prodRef === devRef ||
    (target === 'prod' && env.PRISMA_MIGRATE_ON_START === 'true') ||
    databaseTarget(env.DATABASE_URL, false) !== expected ||
    (env.DIRECT_URL && databaseTarget(env.DIRECT_URL, true) !== expected)
  ) {
    throw new Error('Check DEV and PROD database targets and migration mode');
  }

  // The bucket may be disabled, but it must never point to a different project.
  const ref = target === 'prod' ? prodRef : devRef;
  const storage = env.SUPABASE_STORAGE_URL?.trim();
  if (
    storage &&
    storage.replace(/\/$/, '') !== 'https://' + ref + '.supabase.co'
  ) {
    throw new Error('DEV and PROD storage must match the selected project');
  }
  if (target === 'dev') return;

  const host = env.CLAMAV_TLS_HOST?.trim();
  if (host && host !== env.PROD_SCANNER_HOST?.trim()) {
    throw new Error('PROD requires its dedicated scanner host');
  }
  const vm = env.CLAMAV_AZURE_VM_ID?.toLowerCase();
  if (
    env.CLAMAV_AZURE_WAKE_KEY ||
    vm?.includes('/resourcegroups/rg-epolia-av-dev/')
  ) {
    throw new Error('PROD cannot use the DEV scanner');
  }

  const origins = env.CORS_ORIGIN?.split(',').map((v) => v.trim()) ?? [];
  if (
    !origins.length ||
    origins.some((value) => {
      const url = URL.parse(value);
      return (
        !url ||
        url.protocol !== 'https:' ||
        url.origin !== value ||
        !url.hostname.includes('.') ||
        url.hostname.endsWith('.') ||
        url.hostname.includes('*') ||
        url.hostname.endsWith('.localhost') ||
        isIP(url.hostname) ||
        testSites.has(url.hostname)
      );
    })
  )
    throw new Error('PROD requires dedicated HTTPS web origins');

  const reset = env.PASSWORD_RESET_ORIGIN?.trim();
  if (reset && !origins.includes(reset)) {
    throw new Error('PROD password recovery must use an allowed web origin');
  }
}
