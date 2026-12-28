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
const env = {
  PATH: cwd + ':' + process.env.PATH,
  HOME: cwd,
  GIT_CONFIG_NOSYSTEM: '1',
};
const output = join(cwd, 'output');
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
const ownerId = 167293193;
const partnerId = 119158464;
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
  git('checkout', '-q', '--detach', candidate);
  git('update-ref', 'refs/remotes/origin/main', candidate);
  git('update-ref', 'refs/remotes/origin/feature', changed);
  for (const tag of ['test-photo', 'test-223-rc0', 'v2.3.4-rc1', 'v2.3.4'])
    git('tag', tag, candidate);
  git('tag', 'test-223-rc1', changed);
  // Only the GitHub and registry reads used by the manual rehearsal exist here.
  writeFileSync(
    join(cwd, 'gh'),
    `#!/bin/bash
set -eu
case "$2" in
  */branches/main) echo '{"protected":true,"commit":{"sha":"'"$MAIN_SHA"'"}}' ;;
  */environments/prod-simulation) cat policy.json ;;
  */collaborators/owner/permission) echo '{"permission":"admin"}' ;;
  */collaborators/partner/permission) echo '{"permission":"'"$PARTNER_ACCESS"'"}' ;;
  */actions/runs/400/approvals) cat approvals.json ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(cwd, 'docker'),
    `#!/bin/bash
set -eu
echo "$*" >> calls
[[ "$1 $2 $3" == "buildx imagetools inspect" ]] || exit 2
case "$6" in
  "ghcr.io/sabsab93/epolia-back:sha-$TESTED_COMMIT") echo '{"digest":"'"$REGISTRY_DIGEST"'"}' ;;
  "ghcr.io/sabsab93/epolia-back:v2.3.4") echo '{"digest":"'"$TAG_DIGEST"'"}' ;;
  "ghcr.io/sabsab93/epolia-back@$REGISTRY_DIGEST")
    echo '{"os":"linux","architecture":"amd64","config":{"Labels":{
    "org.opencontainers.image.source":"https://github.com/SabSab93/epolia-back",
    "org.opencontainers.image.revision":"'"$REVISION"'"}}}' ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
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
  writeFileSync(output, '');
  writeFileSync(join(cwd, 'calls'), '');
  writeFileSync(join(cwd, 'approvals.json'), '[]');
  writeFileSync(
    join(cwd, 'policy.json'),
    JSON.stringify({
      name: 'prod-simulation',
      id: 8,
      protection_rules: [
        {
          type: 'required_reviewers',
          prevent_self_review: false,
          reviewers: [
            { type: 'User', reviewer: { id: ownerId, login: 'owner' } },
            { type: 'User', reviewer: { id: partnerId, login: 'partner' } },
          ],
        },
      ],
    }),
  );
  baseline();
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(step: string, tag = 'test-223-rc0', overrides = {}) {
  const commit = tag === 'test-223-rc1' ? changed : candidate;
  const ref = 'refs/tags/' + tag;
  const event = {
    ref,
    created: true,
    deleted: false,
    forced: false,
    after: commit,
  };
  const path = join(cwd, 'event.json');
  writeFileSync(path, JSON.stringify(event));
  const result = spawnSync(process.execPath, [script, step], {
    cwd,
    encoding: 'utf8',
    env: {
      ...env,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_EVENT_PATH: path,
      GITHUB_REF: ref,
      GITHUB_SHA: commit,
      GITHUB_REPOSITORY: 'SabSab93/epolia-back',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_OUTPUT: output,
      PRIOR_APPROVALS: '[]',
      GITHUB_RUN_ID: '400',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_ACTOR: 'owner',
      GITHUB_ACTOR_ID: String(ownerId),
      GITHUB_REF_PROTECTED: 'true',
      MAIN_SHA: candidate,
      PARTNER_ACCESS: 'write',
      REGISTRY_DIGEST: digest,
      TAG_DIGEST: digest,
      REVISION: candidate,
      RUNNER_TEMP: cwd,
      GITHUB_RUN_NUMBER: '42',
      GITHUB_STEP_SUMMARY: summary,
      TESTED_COMMIT: commit,
      CHECKS: 'success',
      IMAGE_DIGEST: digest,
      TESTED_IMAGE: image,
      APPROVED_PLAN: readFileSync(output, 'utf8')
        .trim()
        .split('\n')
        .at(-1)
        ?.slice(5),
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

it.each(['git', 'image'])(
  'prepares only the tested Render %s reference',
  (source) => {
    if (source === 'git') {
      scenario({
        render: {
          source,
          status: 201,
          body: { id: 'dep-simulation', commit: { id: candidate } },
        },
      });
    }
    const canary = {
      RENDER_DEV_DEPLOY_HOOK_URL: 'https://private-marker.invalid',
      RENDER_API_KEY: 'private-marker',
    };
    expect(run('plan', undefined, canary)).toBe(0);
    const { render } = JSON.parse(readFileSync(plan, 'utf8'));
    expect(render.service).toBe('epolia-api-dev');
    expect(render.method).toBe('POST');
    if (source === 'git') {
      expect(render.via).toBe('api');
      expect(render.body).toEqual({ commitId: candidate });
      expect(render.query).toBeUndefined();
    } else {
      expect(render.via).toBe('hook');
      expect([...new URLSearchParams(render.query)]).toEqual([
        ['imgURL', image],
      ]);
      expect(render.body).toBeUndefined();
    }
    expect(readFileSync(plan, 'utf8')).not.toContain('private-marker');
    expect(run('apply', undefined, canary)).toBe(0);
    const report = readFileSync(summary, 'utf8');
    expect(report).toContain('Simulated Render start');
    expect(report).toContain('Verified simulated release');
  },
);

it.each([
  { source: 'git', status: 202 },
  { source: 'git', status: 401 },
  { source: 'git', status: 201, body: {} },
  { source: 'git', status: 201, body: { id: 'dep-demo' } },
  {
    source: 'git',
    status: 201,
    body: { id: 'dep-demo', commit: { id: 'other' } },
  },
  { source: 'image', status: 202 },
  { source: 'image', status: 200, body: {} },
  { source: 'image', status: 200, body: { deploy: { id: 'private-marker' } } },
])(
  'never counts a queued or unconfirmed Render request as served %p',
  (response) => {
    scenario({ render: response });
    expect(run('plan')).toBe(0);
    expect(run('apply')).toBe(1);
    const report = readFileSync(summary, 'utf8');
    expect(report).toContain('failed during Render request');
    expect(report).not.toContain('Simulated migration');
    expect(existsSync(deployed)).toBe(false);
  },
);

it('blocks unknown Render sources, changed sources and stale DEV plans', () => {
  scenario({ render: { source: 'unknown' } });
  expect(run('plan')).toBe(1);
  baseline();
  expect(run('plan')).toBe(0);
  expect(run('apply', undefined, { GITHUB_RUN_ATTEMPT: '2' })).toBe(1);
  expect(run('apply', undefined, { GITHUB_RUN_ID: '401' })).toBe(1);
  scenario({
    render: { source: 'git', status: 201, body: { id: 'dep-demo' } },
  });
  expect(run('apply')).toBe(1);
  expect(existsSync(deployed)).toBe(false);
});

it('plans a stable push automatically but cannot apply it without approval', () => {
  expect(
    run('plan', 'v2.3.4', { GITHUB_EVENT_NAME: 'workflow_dispatch' }),
  ).toBe(1);
  expect(run('plan', 'v2.3.4', { GITHUB_REF: 'refs/heads/main' })).toBe(1);
  expect(run('plan', 'v2.3.4')).toBe(0);
  expect(readFileSync(summary, 'utf8')).not.toContain('epolia-api-dev');
  expect(run('apply', 'v2.3.4')).toBe(1);
});

it('retries the same release with a fresh plan and confirmation', () => {
  const prior = prodPlan();
  writeFileSync(output, '');
  confirm();
  const retry = { GITHUB_RUN_ATTEMPT: '2', PRIOR_APPROVALS: '["partner"]' };
  const fresh = prodPlan(retry);
  expect(fresh).not.toBe(prior);
  expect(run('apply', 'v2.3.4', retry)).toBe(1);
  const history = join(cwd, 'approvals.json');
  const previous = JSON.parse(readFileSync(history, 'utf8'));
  confirm(ownerId, 'owner');
  writeFileSync(
    history,
    JSON.stringify([...previous, ...JSON.parse(readFileSync(history, 'utf8'))]),
  );
  expect(run('apply', 'v2.3.4', { ...retry, APPROVED_PLAN: prior })).toBe(1);
  expect(run('apply', 'v2.3.4', { ...retry, APPROVED_PLAN: fresh })).toBe(0);
});

function prodPlan(overrides = {}) {
  expect(run('plan', 'v2.3.4', overrides)).toBe(0);
  const result = readFileSync(output, 'utf8').trim();
  expect(result).toMatch(/^plan=[a-f0-9]{64}$/);
  return result.slice(5);
}

function confirm(
  id = partnerId,
  login = 'partner',
  state = 'approved',
  environment = 8,
) {
  writeFileSync(
    join(cwd, 'approvals.json'),
    JSON.stringify([
      { state, user: { id, login }, environments: [{ id: environment }] },
    ]),
  );
}

it.each([
  [ownerId, 'owner'],
  [partnerId, 'partner'],
] as const)(
  'allows %s to confirm only the inspected simulation, including self-review',
  (id, login) => {
    const approved = prodPlan();
    confirm(id, login);
    expect(run('apply', 'v2.3.4', { APPROVED_PLAN: approved })).toBe(0);
    const report = readFileSync(summary, 'utf8');
    for (const value of [
      'Execute Plan',
      'Execute Apply',
      'backup',
      'Rollback',
      image,
      state.prod.digest,
      'No backup, migration or deployment performed',
    ])
      expect(report).toContain(value);
    expect(existsSync(deployed)).toBe(false);
    expect(existsSync(plan)).toBe(false);
    const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n');
    expect(calls).toHaveLength(6);
    expect(
      calls.every((line) => line.startsWith('buildx imagetools inspect ')),
    ).toBe(true);
  },
);

it('uses the trusted planner when the tagged feature branch advances', () => {
  const release = 'refs/remotes/origin/fix/example';
  git('checkout', '-q', '--detach', current);
  git('update-ref', 'refs/remotes/origin/main', current);
  git('update-ref', release, candidate);
  try {
    const workflow = {
      MAIN_SHA: current,
      GITHUB_ACTOR: 'partner',
      GITHUB_ACTOR_ID: String(partnerId),
    };
    const options = { ...workflow, APPROVED_PLAN: prodPlan(workflow) };
    confirm(ownerId, 'owner');
    expect(run('apply', 'v2.3.4', options)).toBe(0);
    git('update-ref', release, changed);
    expect(run('apply', 'v2.3.4', options)).toBe(0);
  } finally {
    git('checkout', '-q', '--detach', candidate);
    git('update-ref', 'refs/remotes/origin/main', candidate);
    git('update-ref', '-d', release);
  }
});

it.each([
  { GITHUB_ACTOR_ID: '3' },
  { GITHUB_REF_PROTECTED: 'false' },
  { GITHUB_RUN_ATTEMPT: '0' },
  { TESTED_IMAGE: 'mismatch' },
  { MAIN_SHA: 'stale' },
  { TAG_DIGEST: '' },
  { TAG_DIGEST: 'sha256:' + 'f'.repeat(64) },
  { REVISION: 'private-marker' },
])('refuses unsafe production inputs %p', (overrides) => {
  expect(run('plan', 'v2.3.4', overrides)).toBe(1);
  expect(readFileSync(output, 'utf8')).toBe('');
});

it('rejects missing, rejected, unrelated or revoked approvals', () => {
  const options = { APPROVED_PLAN: prodPlan() };
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  confirm(partnerId, 'partner', 'rejected');
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  confirm(partnerId, 'partner', 'approved', 99);
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  confirm(3, 'other');
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  confirm();
  expect(run('apply', 'v2.3.4', { ...options, PARTNER_ACCESS: 'read' })).toBe(
    1,
  );
  const policyFile = join(cwd, 'policy.json');
  const policy = JSON.parse(readFileSync(policyFile, 'utf8'));
  policy.protection_rules[0].reviewers.push({
    type: 'User',
    reviewer: { id: 3, login: 'other' },
  });
  writeFileSync(policyFile, JSON.stringify(policy));
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  writeFileSync(policyFile, '{"protection_rules":[]}');
  expect(run('apply', 'v2.3.4', options)).toBe(1);
});

it('rejects a changed plan, backup or verified image after approval', () => {
  const options = { APPROVED_PLAN: prodPlan() };
  confirm();
  expect(run('apply', 'v2.3.4', { APPROVED_PLAN: 'wrong' })).toBe(1);
  const other = 'sha256:' + 'e'.repeat(64);
  expect(
    run('apply', 'v2.3.4', {
      ...options,
      REGISTRY_DIGEST: other,
      TAG_DIGEST: other,
    }),
  ).toBe(1);
  const inventory = JSON.parse(readFileSync(join(cwd, fixture), 'utf8'));
  inventory.prod.simulation.backup = 'unavailable';
  writeFileSync(join(cwd, fixture), JSON.stringify(inventory));
  expect(run('apply', 'v2.3.4', options)).toBe(1);
  expect(run('plan', 'v2.3.4')).toBe(1);
  expect(readFileSync(summary, 'utf8')).not.toContain('Simulation complete');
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
  writeFileSync(output, 'plan=changed');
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

it('ignores a moving branch but rejects a moved tag after the plan', () => {
  const tag = 'v2.3.4-rc1';
  const ref = 'refs/tags/' + tag;
  expect(run('plan', tag)).toBe(0);
  git('update-ref', 'refs/remotes/origin/main', changed);
  try {
    expect(run('apply', tag)).toBe(0);
    git('update-ref', ref, changed);
    expect(run('apply', tag)).toBe(1);
  } finally {
    git('update-ref', ref, candidate);
    git('update-ref', 'refs/remotes/origin/main', candidate);
  }
});

function scenario(values: Record<string, unknown>) {
  baseline({ simulation: { ...state.test.simulation, ...values } });
}

function client(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [resolve('scripts/simulate-client-release.mjs'), ...args],
    {
      cwd,
      env: { ...env, RUNNER_TEMP: cwd },
      encoding: 'utf8',
    },
  );
  return { status: result.status, report: result.stdout + result.stderr };
}

it.each([
  ['DEV', 'Front DEV 0.2.0', 'Front PP 0.1.0', 'Admin 0.1.0'],
  ['PP', 'Front PP 0.2.0', 'Front DEV 0.1.0', 'Admin 0.1.0'],
  ['Admin', 'Admin 0.2.0', 'Front DEV 0.1.0', 'Front PP 0.1.0'],
])(
  'rehearses %s alone against the API already serving DEV',
  (name, ...versions) => {
    const result = client('test', name, '0.2.0');
    expect(result.status).toBe(0);
    for (const value of [
      ...versions,
      state.test.digest,
      current,
      'Mobile 0.0.9',
    ])
      expect(result.report).toContain(value);
    expect(existsSync(plan)).toBe(false);
    expect(existsSync(deployed)).toBe(false);
  },
);

it('blocks a client on PROD even when the shared test API supports it', () => {
  expect(client('test', 'PP', '0.2.0').status).toBe(0);
  const result = client('prod', 'Front', '0.2.0');
  expect(result.status).toBe(1);
  expect(result.report).toContain('Front 0.2.0 requires directory.map');
  expect(result.report).toContain('Front 0.1.0');
  expect(result.report).toContain(state.prod.digest);
  expect(result.report).not.toContain(state.test.digest);
  expect(client('prod', 'Front', '0.1.0').status).toBe(0);
});

it.each([
  ['pp', 'DEV', '0.2.0'],
  ['test', 'Mobile', '0.1.0'],
  ['prod', 'PP', '0.2.0'],
  ['test', 'Admin', '9.9.9'],
  ['test', 'DEV', '0.3.0', '--after-api'],
  ['prod', 'Front', '0.1.0', '--after-api'],
])('blocks unknown or unavailable releases %j', (...args) => {
  expect(client(...args).status).toBe(1);
});

it.each([
  { installedMobile: [] },
  { installedMobile: ['0.1.0', '9.9.9'] },
  { capabilities: null },
  { version: 'v0.0.1' },
])('blocks unknown or inconsistent inventory %p', (overrides) => {
  baseline(overrides);
  expect(run('plan')).toBe(1);
  expect(client('test', 'DEV', '0.2.0').status).toBe(1);
});

it('checks older installed apps before migrations even when both sites work', () => {
  scenario({ candidateCapabilities: ['directory', 'verifications'] });
  expect(run('plan')).toBe(1);
  expect(readFileSync(summary, 'utf8')).toContain(
    'Mobile 0.0.9 requires account',
  );
  expect(existsSync(plan)).toBe(false);
  expect(existsSync(deployed)).toBe(false);
});

it('checks the API candidate against PP independently of the DEV interface', () => {
  baseline({
    clients: { ...state.test.clients, PP: '0.2.0' },
    simulation: {
      ...state.test.simulation,
      candidateCapabilities: ['directory', 'verifications', 'account'],
    },
  });
  expect(run('plan')).toBe(1);
  expect(readFileSync(summary, 'utf8')).toContain(
    'Front PP 0.2.0 requires directory.map',
  );
});

it('rechecks the candidate capabilities between plan and apply', () => {
  expect(run('plan')).toBe(0);
  scenario({ candidateCapabilities: state.test.capabilities });
  expect(run('apply')).toBe(1);
  expect(existsSync(deployed)).toBe(false);
});

it('allows different compatible versions on the two sites', () => {
  baseline({ clients: { ...state.test.clients, PP: '0.2.0' } });
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(0);
  expect(readFileSync(summary, 'utf8')).toContain('Front PP 0.2.0');
});

it.each([
  { GITHUB_RUN_NUMBER: '43' },
  { GITHUB_RUN_ID: '401' },
  { GITHUB_RUN_ATTEMPT: '2' },
])(
  'rejects a verified result from a missing plan or a different run or attempt %p',
  (retry) => {
    expect(run('plan')).toBe(0);
    expect(run('apply')).toBe(0);
    rmSync(plan);
    expect(client('test', 'DEV', '0.3.0', '--after-api').status).toBe(1);
    expect(run('plan', 'test-223-rc0', retry)).toBe(0);
    const result = client('test', 'DEV', '0.3.0', '--after-api');
    expect(result.status).toBe(1);
    expect(result.report).toContain('matching this plan');
  },
);

it('requires the new API to be verified before a dependent client', () => {
  expect(client('test', 'DEV', '0.3.0').status).toBe(1);
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(0);
  const result = client('test', 'DEV', '0.3.0', '--after-api');
  expect(result.status).toBe(0);
  for (const value of [
    digest,
    candidate,
    'Front DEV 0.3.0',
    'Admin 0.1.0',
    'Front PP 0.1.0',
  ])
    expect(result.report).toContain(value);
});

it('rejects the new client after an unhealthy API switch', () => {
  scenario({ health: { status: 'unavailable' } });
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(1);
  expect(client('test', 'DEV', '0.3.0', '--after-api').status).toBe(1);
});

it('does not claim a version is served when client verification is unavailable', () => {
  scenario({ clientServed: null });
  const result = client('test', 'Admin', '0.2.0');
  expect(result.status).toBe(1);
  expect(result.report).toContain('Clients in service: unverified');
});

it('keeps the verified API, previous client and rollback references on partial failure', () => {
  scenario({ clientServed: 'previous' });
  expect(run('plan')).toBe(0);
  expect(run('apply')).toBe(0);
  const result = client('test', 'DEV', '0.3.0', '--after-api');
  expect(result.status).toBe(1);
  for (const value of [
    'Partial delivery',
    'No automatic rollback',
    state.test.digest,
    digest,
    candidate,
    'Front DEV 0.1.0',
  ])
    expect(result.report).toContain(value);
  expect(JSON.parse(readFileSync(deployed, 'utf8'))).toMatchObject({
    verified: true,
    image,
  });
});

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
  expect(output).toContain('GET /api/student-profiles passed');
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
  [{ directoryStatus: 500 }, 'GET /api/student-profiles failed (HTTP 500)'],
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
