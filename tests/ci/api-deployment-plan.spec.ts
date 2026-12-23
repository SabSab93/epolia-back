import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'epolia-plan-'));
const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
const fixture = 'tests/ci/fixtures/api-deployments.json';
const script = resolve('scripts/api-deployment-plan.mjs');
const state = JSON.parse(readFileSync(fixture, 'utf8'));
const summary = join(cwd, 'summary');
const plan = join(cwd, 'api-deployment-plan.json');
const deployed = join(cwd, 'api-dev-result.json');
const digest = 'sha256:' + 'c'.repeat(64);
const image = 'ghcr.io/sabsab93/epolia-back@' + digest;
const initial = '20260101000000_init';
const next = '20260202000000_next';
let current: string;
let candidate: string;
let changed: string;
let review: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

function migration(name: string, sql: string) {
  const dir = join(cwd, 'prisma/migrations', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'migration.sql'), sql);
  git('add', 'prisma');
  git('commit', '-qm', name);
  return git('rev-parse', 'HEAD');
}

beforeAll(() => {
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(cwd, 'tests/ci/fixtures'), { recursive: true });
  mkdirSync(join(cwd, 'prisma/migrations'), { recursive: true });
  writeFileSync(
    join(cwd, 'prisma/migrations/migration_lock.toml'),
    'provider = "postgresql"',
  );
  current = migration(initial, 'CREATE TABLE example(id int);');
  candidate = migration(next, 'ALTER TABLE example ADD title text;');
  review = git(
    'rev-parse',
    candidate + ':prisma/migrations/' + next + '/migration.sql',
  );
  changed = migration(initial, 'DROP TABLE example;');
  git('update-ref', 'refs/remotes/origin/main', candidate);
  git('update-ref', 'refs/remotes/origin/feature', changed);
  for (const tag of ['test-photo', 'test-223-rc0', 'v2.3.4-rc1', 'v2.3.4'])
    git('tag', tag, candidate);
  git('tag', 'test-223-rc1', changed);
  for (const entry of [state.test, state.prod]) {
    entry.commit = current;
    entry.reviewedMigrations = { [next]: review };
  }
});

function baseline(overrides = {}) {
  writeFileSync(
    join(cwd, fixture),
    JSON.stringify({ ...state, test: { ...state.test, ...overrides } }),
  );
}

beforeEach(() => {
  rmSync(plan, { force: true });
  rmSync(deployed, { force: true });
  writeFileSync(summary, '');
  baseline();
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(
  step: string,
  tag = 'test-223-rc0',
  overrides = {},
  manual = false,
) {
  const commit = tag === 'test-223-rc1' ? changed : candidate;
  const ref = 'refs/tags/' + tag;
  const event = manual
    ? { inputs: { tag } }
    : { ref, created: true, deleted: false, forced: false, after: commit };
  const path = join(cwd, 'event.json');
  writeFileSync(path, JSON.stringify(event));
  const result = spawnSync(process.execPath, [script, step], {
    cwd,
    encoding: 'utf8',
    env: {
      ...env,
      GITHUB_EVENT_NAME: manual ? 'workflow_dispatch' : 'push',
      GITHUB_EVENT_PATH: path,
      GITHUB_REF: manual ? 'refs/heads/main' : ref,
      GITHUB_SHA: commit,
      GITHUB_REPOSITORY: 'SabSab93/epolia-back',
      RUNNER_TEMP: cwd,
      GITHUB_RUN_NUMBER: '42',
      GITHUB_STEP_SUMMARY: summary,
      TESTED_COMMIT: commit,
      CHECKS: 'success',
      IMAGE_DIGEST: digest,
      TESTED_IMAGE: manual ? '' : image,
      ...overrides,
    },
  });
  expect(
    result.stdout + result.stderr + readFileSync(summary, 'utf8'),
  ).not.toContain('private-marker');
  return result.status;
}

it.each(['test-photo', 'test-223-rc0', 'v2.3.4-rc1'])(
  'rehearses %s on the single test API',
  (tag) => {
    expect(run('plan', tag)).toBe(0);
    expect(run('apply', tag)).toBe(0);
    const output = readFileSync(summary, 'utf8');
    for (const expected of [
      'simulation',
      'DEV',
      'PP',
      'Admin',
      tag,
      candidate,
      image,
      next,
      review,
      state.test.digest,
      'Execute Apply',
    ]) {
      expect(output).toContain(expected);
    }
    expect(output).not.toContain(initial);
  },
);

it('allows a stable plan only on manual dispatch from main, never production apply', () => {
  expect(run('plan', 'v2.3.4')).toBe(1);
  expect(run('plan', 'test-photo', {}, true)).toBe(1);
  expect(run('plan', 'v2.3.4-rc1', {}, true)).toBe(1);
  expect(
    run('plan', 'v2.3.4', { GITHUB_REF: 'refs/heads/feature' }, true),
  ).toBe(1);
  expect(run('plan', 'v2.3.4', {}, true)).toBe(0);
  expect(run('apply', 'v2.3.4', {}, true)).toBe(1);
});

it.each([
  { CHECKS: 'failure' },
  { TESTED_COMMIT: 'unknown' },
  { TESTED_IMAGE: 'other' },
  { IMAGE_DIGEST: 'private-marker' },
  { GITHUB_REPOSITORY: 'other/repo' },
])('rejects invalid build inputs %p', (values) => {
  expect(run('plan', undefined, values)).toBe(1);
  expect(existsSync(plan)).toBe(false);
});

it.each([
  { version: '' },
  { commit: '' },
  { clients: {} },
  { costInCents: 1 },
  { digest: 'private-marker' },
  { reviewedMigrations: {} },
  { reviewedMigrations: { [next]: 'old' } },
])('blocks unsafe or incomplete state %p', (values) => {
  baseline(values);
  expect(run('plan')).toBe(1);
  expect(existsSync(plan)).toBe(false);
});

it('blocks edits to an applied migration even with a reviewed replacement', () => {
  baseline({
    reviewedMigrations: {
      [initial]: git(
        'rev-parse',
        changed + ':prisma/migrations/' + initial + '/migration.sql',
      ),
    },
  });
  expect(run('plan', 'test-223-rc1')).toBe(1);
});

it('requires the same saved plan, release, clients, migrations and image', () => {
  expect(run('apply')).toBe(1);
  expect(run('plan')).toBe(0);
  expect(run('apply', 'v2.3.4-rc1')).toBe(1);
  baseline({ clients: { ...state.test.clients, PP: '0.2.0' } });
  expect(run('apply')).toBe(1);
  baseline({ reviewedMigrations: {} });
  expect(run('apply')).toBe(1);
  baseline();
  const other = 'sha256:' + 'd'.repeat(64);
  expect(
    run('apply', undefined, {
      IMAGE_DIGEST: other,
      TESTED_IMAGE: image.replace(digest, other),
    }),
  ).toBe(1);
  writeFileSync(plan, '{}');
  expect(run('apply')).toBe(1);
});

it('explains why unreviewed migrations block the simulated apply', () => {
  baseline({ reviewedMigrations: {} });
  expect(run('plan')).toBe(1);
  expect(readFileSync(summary, 'utf8')).toContain(
    '**Review required** — ' + next,
  );
  expect(run('apply')).toBe(1);
});

it('stops if the release branch moved after the plan', () => {
  expect(run('plan', 'v2.3.4-rc1')).toBe(0);
  git('update-ref', 'refs/remotes/origin/main', changed);
  try {
    expect(run('apply', 'v2.3.4-rc1')).toBe(1);
  } finally {
    git('update-ref', 'refs/remotes/origin/main', candidate);
  }
});

function scenario(values: Record<string, unknown>) {
  baseline({ simulation: { ...state.test.simulation, ...values } });
}

it('simulates DEV migrations before switching the API and verifies the result', () => {
  expect(run('plan')).toBe(0);
  expect(existsSync(deployed)).toBe(false);
  expect(run('apply')).toBe(0);
  expect(run('apply')).toBe(0);
  const output = readFileSync(summary, 'utf8');
  expect(output.match(/Simulated migration/g)).toHaveLength(1);
  expect(output.match(/Simulated API deployment/g)).toHaveLength(1);
  expect(output.indexOf('Simulated migration')).toBeLessThan(
    output.indexOf('Simulated API deployment'),
  );
  expect(output.match(/GET \/api\/auth\/me passed/g)).toHaveLength(2);
  expect(JSON.parse(readFileSync(deployed, 'utf8'))).toMatchObject({
    commit: candidate,
    image,
    runNumber: 42,
  });
});

it('checks an image already in DEV without a second deployment', () => {
  baseline({
    version: 'test-connexion-rc2',
    commit: candidate,
    digest,
    lastRun: 42,
  });
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(0);
  expect(existsSync(deployed)).toBe(false);
  const output = readFileSync(summary, 'utf8');
  expect(output).toContain('GET /api/health passed');
  expect(output).toContain('GET /api/auth/me passed');
  expect(output).not.toContain('Simulated API deployment');
});

it.each([{ lastRun: 43 }, { lastRun: 42 }, { lastRun: null }, { digest }])(
  'prevents stale or conflicting releases %p',
  (values) => {
    baseline(values);
    expect(run('plan')).toBe(0);
    expect(run('apply')).toBe(1);
    expect(existsSync(deployed)).toBe(false);
    expect(readFileSync(summary, 'utf8')).not.toContain('Simulated migration');
  },
);

it.each([
  [{ database: 'prod' }, 'DEV database'],
  [{ database: 'pp' }, 'DEV database'],
  [
    { supportedClients: { ...state.test.clients, PP: '0.3.0' } },
    'Incompatible client: PP',
  ],
  [{ migrations: 'failed' }, 'Migration failed'],
  [{ deployment: 'failed' }, 'Image deployment failed'],
] as const)('rejects %s before the API switch', (values, message) => {
  scenario(values);
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(1);
  expect(existsSync(deployed)).toBe(false);
  const output = readFileSync(summary, 'utf8');
  expect(output).toContain(message);
  expect(output).not.toContain('GET /api/health passed');
});

it.each([
  [{ served: 'previous' }, 'Unexpected API version'],
  [
    {
      account: {
        id: 'demo-student',
        emailVerified: true,
        roles: 'NOT_STUDENT',
      },
    },
    'GET /api/auth/me failed',
  ],
  [{ health: { status: 'unavailable' } }, 'GET /api/health failed'],
  [
    {
      account: {
        id: 'private-marker',
        roles: ['STUDENT'],
        emailVerified: true,
      },
    },
    'GET /api/auth/me failed',
  ],
] as const)(
  'reports a partial delivery after %s and keeps the original reference',
  (values, message) => {
    scenario(values);
    expect(run('plan')).toBe(0);
    expect(run('apply')).toBe(1);
    expect(existsSync(deployed)).toBe(true);
    const output = readFileSync(summary, 'utf8');
    expect(output).toContain(message);
    expect(output).toContain(state.test.digest);
    expect(output).toContain('No automatic rollback');
    expect(output).not.toContain('Result: verified');
  },
);

it('rejects a second digest for the commit already served', () => {
  baseline({ commit: candidate });
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(1);
  expect(existsSync(deployed)).toBe(false);
});

it.each([null, 'unknown'])(
  'fails closed on a missing or invalid served version %p even for a duplicate',
  (served) => {
    baseline({
      commit: candidate,
      digest,
      simulation: { ...state.test.simulation, served },
    });
    expect(run('plan')).toBe(0);
    expect(run('apply')).toBe(1);
    expect(readFileSync(summary, 'utf8')).toContain('Missing API version');
  },
);
