import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { prepareDatabase } from '@/prisma/prepare-database';
import { prisma } from '@/prisma/client';

jest.mock('@/prisma/client', () => ({ prisma: { $queryRaw: jest.fn() } }));

const query = jest.mocked(prisma.$queryRaw);
const history = readdirSync('prisma/migrations', { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => ({
    name,
    finished: true,
    checksum: createHash('sha256')
      .update(readFileSync('prisma/migrations/' + name + '/migration.sql'))
      .digest('hex'),
  }))
  .sort((a, b) => (a.name < b.name ? -1 : 1));
const original = process.env;

beforeEach(() => {
  query.mockReset();
  process.env = {
    ...original,
    NODE_ENV: 'production',
    PRISMA_MIGRATE_ON_START: 'false',
  };
});

afterEach(() => {
  process.env = original;
});

it.each(
  [
    [],
    [{ ...history[0], finished: false }],
    [{ ...history[0], checksum: 'changed' }],
    history.slice(1),
    [...history, history[0]],
  ].map((rows) => ({ rows })),
)('rejects invalid migration history (case %#)', async ({ rows }) => {
  query.mockResolvedValueOnce(rows);
  await expect(prepareDatabase()).rejects.toThrow(
    'Unexpected migration history',
  );
  expect(query).toHaveBeenCalledTimes(1);
});

it('refuses missing relations even with a complete history', async () => {
  query
    .mockResolvedValueOnce(history)
    .mockRejectedValueOnce(new Error('missing relation'));
  await expect(prepareDatabase()).rejects.toThrow('missing relation');
});

it.each(['prod', 'pp', 'dev'])(
  'refuses an unsafe migration target in %s',
  async (target) => {
    Object.assign(process.env, {
      PRISMA_MIGRATE_ON_START: 'true',
      DEPLOY_ENV: target,
      DEV_DATABASE_TARGET: 'local:5432/test',
      DATABASE_URL: 'postgresql://app@localhost/test',
      DIRECT_URL: 'postgresql://migrator@localhost/test',
    });
    await expect(prepareDatabase()).rejects.toThrow(
      'Invalid DEV migration target',
    );
    expect(query).not.toHaveBeenCalled();
  },
);

it('requires manual review for historical Supabase upgrades', async () => {
  Object.assign(process.env, {
    DEPLOY_ENV: 'dev',
    DEV_DATABASE_TARGET: 'testproject/postgres',
    DATABASE_URL: 'postgresql://app@db.testproject.supabase.co/postgres',
    DIRECT_URL: 'postgresql://migrator@db.testproject.supabase.co/postgres',
    PRISMA_MIGRATE_ON_START: 'true',
    DATABASE_SSL_CA: 'fixture',
  });
  delete process.env.PROD_DATABASE_TARGET;
  query.mockResolvedValueOnce(history.slice(0, 1));
  await expect(prepareDatabase()).rejects.toThrow(
    'Manual Supabase upgrade required',
  );
});
