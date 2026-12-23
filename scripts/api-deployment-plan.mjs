import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, identifyTag, resolveRelease } from './resolve-release-tag.mjs';
import { simulateDevApply } from './simulate-dev-apply.mjs';

const env = process.env;
const digest = /^sha256:[0-9a-f]{64}$/;
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function migrations(commit) {
  const tree = git('ls-tree', '-r', commit, '--', 'prisma/migrations');
  const files = new Map();
  for (const entry of tree.split('\n')) {
    const match =
      /^100644 blob ([a-f0-9]{40})\tprisma\/migrations\/(?:(\d{14}_[a-z0-9_]+)\/migration\.sql|(migration_lock\.toml))$/.exec(
        entry,
      );
    assert(match, 'Unexpected migration file');
    files.set(match[2] ?? match[3], match[1]);
  }
  assert(
    files.has('migration_lock.toml') && files.size > 1,
    'Missing migration history',
  );
  return files;
}

function buildPlan() {
  const { tag, target, commit } = resolveRelease();
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  assert(
    target === (manual ? 'prod' : 'test'),
    'Production requires a manual plan',
  );
  assert(
    env.CHECKS === 'success' && commit === env.TESTED_COMMIT,
    'Unverified commit',
  );
  const repo = env.GITHUB_REPOSITORY.toLowerCase();
  assert(
    repo === 'sabsab93/epolia-back' && digest.test(env.IMAGE_DIGEST),
    'Invalid API image',
  );
  const image = 'ghcr.io/' + repo + '@' + env.IMAGE_DIGEST;
  assert(
    manual || env.TESTED_IMAGE === image,
    'Image differs from the validated build',
  );

  const current = JSON.parse(
    readFileSync('tests/ci/fixtures/api-deployments.json', 'utf8'),
  )[target];
  assert(current?.costInCents === 0, 'Unknown or paid operation');
  const previous = identifyTag(current.version);
  assert(
    !manual || previous.target === 'prod',
    'Expected a stable PROD version',
  );
  assert(
    /^[a-f0-9]{40}$/.test(current.commit) && digest.test(current.digest),
    'Missing rollback reference',
  );
  const clients = manual ? ['Front', 'Admin'] : ['DEV', 'PP', 'Admin'];
  for (const name of clients) {
    assert(version.test(current.clients?.[name]), 'Missing client version');
  }

  const applied = migrations(current.commit);
  const requested = migrations(commit);
  for (const [file, blob] of applied) {
    assert(
      requested.get(file) === blob,
      'Applied migration or provider changed',
    );
  }
  // SQL review belongs to the trusted baseline, never to the candidate branch.
  const pending = [...requested].filter(([name]) => !applied.has(name));
  const blocked = pending
    .filter(([name, blob]) => current.reviewedMigrations?.[name] !== blob)
    .map(([name]) => name);
  const dependencies = clients.map(
    (name) =>
      (['DEV', 'PP'].includes(name) ? 'Front ' : '') +
      name +
      ' ' +
      current.clients[name],
  );
  return {
    target,
    repo,
    tag,
    commit,
    image,
    current,
    dependencies,
    pending,
    blocked,
    planner: git('rev-parse', 'HEAD'),
    runNumber: Number(env.GITHUB_RUN_NUMBER),
  };
}

function simulate(step) {
  assert(step === 'plan' || step === 'apply', 'Unknown step');
  const plan = buildPlan();
  const {
    target,
    tag,
    commit,
    image,
    current,
    dependencies,
    pending,
    blocked,
  } = plan;
  const file = join(env.RUNNER_TEMP, 'api-deployment-plan.json');
  const snapshot = JSON.stringify(plan);
  if (step === 'apply') {
    assert(
      target === 'test' && blocked.length === 0,
      'Apply is restricted to approved test plans',
    );
    assert(
      readFileSync(file, 'utf8') === snapshot,
      'Plan changed. Run Execute Plan again.',
    );
    simulateDevApply(plan);
    return;
  }
  const lines = [
    '### Execute Plan (simulation only)',
    'Current API, clients, cost and rollback are simulated. No deployment or database write.',
    target === 'test'
      ? 'The tag workflow has published or reused a real image in GHCR.'
      : 'The supplied digest is for rehearsal only. No registry check or publication.',
    '- Repository: ' + plan.repo,
    '- Target: ' +
      (target === 'test'
        ? 'DEV API (used by the DEV and PP sites)'
        : 'prod (manual rehearsal, declared image only)'),
    '- Current API: ' + current.version + ' at ' + current.commit,
    '- Requested API: ' + tag + ' at ' + commit,
    '- Image: ' + image,
    '- Clients: ' + dependencies.join(', '),
    '- Rollback: ' +
      current.version +
      ' / ghcr.io/' +
      plan.repo +
      '@' +
      current.digest,
    '- Cost: EUR 0',
    '- Pending migrations: ' + (pending.length || 'none'),
    ...pending.map(([name, blob]) => {
      const status = blocked.includes(name)
        ? '**Review required**'
        : 'Reviewed';
      return `  - ${status} — ${name} (\`${blob}\`)`;
    }),
  ];
  appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  assert(blocked.length === 0, 'Review pending SQL before continuing.');
  writeFileSync(file, snapshot, { flag: 'wx', mode: 0o600 });
}

try {
  simulate(process.argv[2]);
} catch (error) {
  const reason =
    error instanceof assert.AssertionError
      ? error.message
      : 'Missing or invalid plan data';
  const message = 'Simulation blocked: ' + reason;
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, '\n**' + message + '**\n');
  console.error(message);
  process.exitCode = 1;
}
