import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDevDatabase } from '@/prisma/check-dev-database';
import { prisma } from '@/prisma/client';

export class DatabaseStartupError extends Error {}

interface IMigration {
  name: string;
  checksum: string;
  finished: boolean;
}

function migrationFiles() {
  const root = 'prisma/migrations';
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (!names.length) throw new DatabaseStartupError('Missing migration files');
  return names.map((name) => ({
    name,
    checksum: createHash('sha256')
      .update(readFileSync(join(root, name, 'migration.sql')))
      .digest('hex'),
  }));
}

// Read the history through the application's connection, including after deployment.
async function pendingCount(files: ReturnType<typeof migrationFiles>) {
  const rows = await prisma.$queryRaw<IMigration[]>`
    SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL
    ORDER BY migration_name COLLATE "C"
  `;
  if (
    !rows.length ||
    rows.some(
      (row, i) =>
        !row.finished ||
        row.name !== files[i]?.name ||
        row.checksum !== files[i].checksum,
    )
  )
    throw new DatabaseStartupError('Unexpected migration history');
  return files.length - rows.length;
}

function deploy(direct: URL, ca?: string) {
  // Prisma CLI connects independently of the application's pg adapter.
  const dir = mkdtempSync(join(tmpdir(), 'epolia-prisma-'));
  try {
    if (ca) {
      const cert = join(dir, 'ca.pem');
      writeFileSync(cert, ca, { mode: 0o600 });
      direct.searchParams.set('sslmode', 'require');
      direct.searchParams.set('sslaccept', 'strict');
      direct.searchParams.set('sslcert', cert);
    }
    execFileSync('node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: { PATH: process.env.PATH, DIRECT_URL: direct.href },
      stdio: 'ignore',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function prepareDatabase() {
  const env = process.env;
  const enabled = env.PRISMA_MIGRATE_ON_START === 'true';
  if (enabled) {
    const local = env.DEV_DATABASE_TARGET?.startsWith('local:');
    if (
      !isDevDatabase(env) ||
      (local
        ? env.NODE_ENV !== 'test'
        : env.NODE_ENV !== 'production' || !env.DATABASE_SSL_CA?.trim())
    ) {
      throw new DatabaseStartupError('Invalid DEV migration target');
    }
  }
  const files = migrationFiles();
  const pending = await pendingCount(files);
  if (pending) {
    if (!enabled) throw new DatabaseStartupError('Pending database migrations');
    // The historical Supabase upgrade also required a separate access review.
    if (
      env.NODE_ENV === 'production' &&
      files[files.length - pending].name <= '20261221160000_password_recovery'
    ) {
      throw new DatabaseStartupError('Manual Supabase upgrade required');
    }
    deploy(new URL(env.DIRECT_URL!), env.DATABASE_SSL_CA?.trim());
    if (await pendingCount(files))
      throw new DatabaseStartupError('Incomplete deployment');
  }
  // Verify the relations that failed in DEV even if the history looks current.
  await prisma.$queryRaw`
    SELECT i.student_id, e.state, s.is_private, u.session_version, u.password_change_failures, p.user_id, r.email_hash
    FROM public.student_public_identities i, public.student_educations e,
         public.student_service_choices s, public.users u, public.password_recoveries p,
         public.registration_challenges r
    WHERE false
  `;
}
