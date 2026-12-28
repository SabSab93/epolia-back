// Use only the historical fixture on the CI PostgreSQL service.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');

const env = process.env;
assert.equal(env.PGDATABASE, 'epolia_catalog_test');
assert.match(env.PGPORT, /^\d+$/);
const url =
  'postgresql://postgres:postgres@127.0.0.1:' +
  env.PGPORT +
  '/epolia_catalog_test?schema=public';
Object.assign(env, {
  NODE_ENV: 'test',
  DEPLOY_ENV: 'dev',
  DEV_DATABASE_TARGET: 'local:' + env.PGPORT + '/epolia_catalog_test',
  DATABASE_URL: url,
  DIRECT_URL: url,
  DATABASE_SSL_CA: '',
  PRISMA_MIGRATE_ON_START: 'false',
});
const { prepareDatabase } = require('../../dist/prisma/prepare-database');
const { prisma } = require('../../dist/prisma/client');

async function checkStartup() {
  const result = spawnSync(process.execPath, ['dist/server.js'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /API startup blocked. Pending database migrations/,
  );
  assert.doesNotMatch(result.stdout, /Server running/);
  await assert.rejects(prepareDatabase(), /Pending database migrations/);

  env.PRISMA_MIGRATE_ON_START = 'true';
  env.DIRECT_URL = url.replace('catalog', 'other');
  await assert.rejects(prepareDatabase(), /Invalid DEV migration target/);
  env.DIRECT_URL = url;
  await prepareDatabase();
  await prepareDatabase();

  // Existing hosted API with no migration credentials or deployment settings.
  delete env.PRISMA_MIGRATE_ON_START;
  delete env.DEPLOY_ENV;
  delete env.DEV_DATABASE_TARGET;
  delete env.DIRECT_URL;
  await prepareDatabase();
  console.log('Verified startup before and after the DEV upgrade.');

  // This pending change must not be deployed by the hosted API at startup.
  execFileSync('psql', [
    '-X',
    '-1',
    '-v',
    'ON_ERROR_STOP=1',
    '-h',
    '127.0.0.1',
    '-p',
    env.PGPORT,
    '-d',
    'epolia_catalog_test',
    '-f',
    'prisma/staged/student_record_actions/migration.sql',
    '-f',
    'tests/integration/records-runtime.sql',
    '-f',
    'prisma/staged/student_suggestion_actions/migration.sql',
    '-f',
    'tests/integration/suggestions-runtime.sql',
  ]);
}

checkStartup().finally(() => prisma.$disconnect());
