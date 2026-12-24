import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, resolveRelease } from './resolve-release-tag.mjs';
import { checkClients } from './release-compatibility.mjs';
import { prepareRenderDev, simulateDevApply } from './simulate-dev-apply.mjs';
import { checkProdAccess, inspectProdImage } from './prod-simulation.mjs';

const env = process.env;
const digest = /^sha256:[0-9a-f]{64}$/;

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

function buildPlan(step) {
  const { tag, target, commit } = resolveRelease();
  const production = target === 'prod';
  assert(
    env.CHECKS === 'success' && commit === env.TESTED_COMMIT,
    'Unverified commit',
  );
  const repo = env.GITHUB_REPOSITORY.toLowerCase();
  assert(repo === 'sabsab93/epolia-back', 'Invalid API repository');
  const planner = git('rev-parse', 'HEAD');
  const authorization = production ? checkProdAccess(step, planner) : undefined;
  const imageDigest = production
    ? inspectProdImage(repo, tag, commit)
    : env.IMAGE_DIGEST;
  assert(digest.test(imageDigest), 'Invalid API image');
  const image = 'ghcr.io/' + repo + '@' + imageDigest;
  assert(
    env.TESTED_IMAGE === image && env.IMAGE_DIGEST === imageDigest,
    'Image differs from the validated build',
  );

  const inventory = JSON.parse(
    readFileSync('tests/ci/fixtures/api-deployments.json', 'utf8'),
  );
  const current = inventory[target];
  assert(current?.costInCents === 0, 'Unknown or paid operation');
  checkClients(target, current, inventory.requirements, current.capabilities);
  const dependencies = checkClients(
    target,
    current,
    inventory.requirements,
    current.simulation?.candidateCapabilities,
  );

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
    planner,
    authorization,
    render: production
      ? undefined
      : prepareRenderDev(current.simulation.render?.source, commit, image),
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    runNumber: Number(env.GITHUB_RUN_NUMBER),
  };
}

function simulate(step) {
  assert(step === 'plan' || step === 'apply', 'Unknown step');
  const plan = buildPlan(step);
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
  // The protected job runs on a different runner. Only pass the plan fingerprint.
  const fingerprint = createHash('sha256').update(snapshot).digest('hex');
  if (step === 'apply') {
    assert(
      blocked.length === 0 && env.APPROVED_PLAN === fingerprint,
      'Plan changed. Re-run all jobs for this tag.',
    );
  }
  if (step === 'apply' && target === 'prod') {
    assert(
      current.simulation.backup === 'ready',
      'Simulated backup unavailable',
    );
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      [
        '### Execute Apply — PROD (simulation only)',
        'Manual approval and unchanged plan verified for ' +
          tag +
          ' at ' +
          commit,
        '- Verified image: ' + image,
        '- Simulated backup ready. Rollback: ' +
          current.version +
          ' / ' +
          current.digest,
        '- Simulation complete. No backup, migration or deployment performed.',
        '',
      ].join('\n'),
    );
    return;
  }
  if (step === 'apply') {
    writeFileSync(file, snapshot, { mode: 0o600 });
    simulateDevApply(plan);
    return;
  }
  const lines = [
    '### Execute Plan (simulation only)',
    'Current API, clients, cost and rollback are simulated. No deployment or database write.',
    target === 'test'
      ? 'Only tag pushes publish or reuse an image in GHCR. PR simulations build locally.'
      : 'Read-only image check. A database backup is required before deployment (simulated only).',
    '- Repository: ' + plan.repo,
    '- Target: ' +
      (target === 'test'
        ? 'DEV API (used by the DEV and PP sites)'
        : 'PROD simulation. Review this plan before approving Execute Apply.'),
    '- Current API: ' + current.version + ' at ' + current.commit,
    '- Requested API: ' + tag + ' at ' + commit,
    '- Image: ' + image,
    ...(plan.render
      ? [
          `- Render rehearsal only: ${plan.render.method} ${plan.render.service} via ${plan.render.via} (${plan.render.query ?? JSON.stringify(plan.render.body)})`,
          '- The source is fictitious. No Render credentials or requests.',
        ]
      : []),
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
  if (target === 'prod') {
    assert(
      current.simulation.backup === 'ready',
      'Simulated backup unavailable',
    );
  } else {
    writeFileSync(file, snapshot, { flag: 'wx', mode: 0o600 });
  }
  appendFileSync(env.GITHUB_OUTPUT, 'plan=' + fingerprint + '\n');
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
