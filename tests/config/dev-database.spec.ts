import { isDevDatabase } from '@root/prisma/check-dev-database';

const dev = {
  DEPLOY_ENV: 'dev',
  DEV_DATABASE_TARGET: 'testproject/postgres',
  DATABASE_URL:
    'postgresql://app.testproject@aws-0-test.pooler.supabase.com:6543/postgres',
  DIRECT_URL:
    'postgresql://migrator@db.testproject.supabase.co:5432/postgres?schema=public',
};

describe('DEV migration target', () => {
  it('accepts one project through two endpoints, even before PROD exists', () => {
    expect(isDevDatabase(dev)).toBe(true);
    expect(
      isDevDatabase({
        ...dev,
        PROD_DATABASE_TARGET: 'otherproject/postgres',
        DIRECT_URL: dev.DATABASE_URL.replace('6543', '5432'),
      }),
    ).toBe(true);
  });

  it('identifies the disposable server by both port and database', () => {
    const local = {
      DEPLOY_ENV: 'dev',
      DEV_DATABASE_TARGET: 'local:5432/test_db',
      DATABASE_URL: 'postgresql://app@localhost/test_db',
      DIRECT_URL: 'postgresql://owner@127.0.0.1:5432/test_db',
    };
    expect(isDevDatabase(local)).toBe(true);
    expect(
      isDevDatabase({
        ...local,
        DIRECT_URL: local.DIRECT_URL.replace('5432', '5433'),
      }),
    ).toBe(false);
  });

  it.each([
    { DEPLOY_ENV: undefined },
    { DEPLOY_ENV: 'pp' },
    { DEPLOY_ENV: 'prod' },
    { DEV_DATABASE_TARGET: undefined },
    { PROD_DATABASE_TARGET: 'testproject/postgres' },
    { PROD_DATABASE_TARGET: 'testproject/another_db' },
    { PROD_DATABASE_TARGET: 'invalid' },
    { DATABASE_URL: undefined },
    { DIRECT_URL: '' },
    { DIRECT_URL: 'invalid' },
    { DIRECT_URL: dev.DATABASE_URL },
    { DATABASE_URL: dev.DATABASE_URL.replace('testproject', 'otherproject') },
    { DIRECT_URL: dev.DIRECT_URL.replace('testproject', 'otherproject') },
    { DIRECT_URL: dev.DIRECT_URL.replace('/postgres?', '/other?') },
    { DIRECT_URL: dev.DIRECT_URL.replace('public', 'admin') },
    { DATABASE_URL: dev.DATABASE_URL + '?host=other' },
    { DATABASE_URL: dev.DATABASE_URL.replace('.com', '.com.invalid') },
  ])('blocks an unsafe target (case %#)', (overrides) => {
    expect(isDevDatabase({ ...dev, ...overrides })).toBe(false);
  });
});
