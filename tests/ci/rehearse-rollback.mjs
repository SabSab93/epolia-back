import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { github, rollback } from '../../scripts/release-rollback.mjs';
import { rollbackFixture } from './fixtures/rollback.mjs';

const step = process.argv[2];
const job = process.env;
const manual = job.GITHUB_EVENT_NAME === 'workflow_dispatch';
assert(manual || job.GITHUB_EVENT_NAME === 'pull_request', 'Unexpected event');
if (manual) {
  assert.equal(job.GITHUB_REF, 'refs/heads/main', 'Select main');
  assert.equal(job.GITHUB_RUN_ATTEMPT, '1', 'Start a new rehearsal');
}

const root = mkdtempSync(join(tmpdir(), 'rollback-rehearsal-'));
const { env, state, api, approve, deliver } = rollbackFixture(
  root,
  job.GITHUB_REPOSITORY,
  'prod',
);
state.prs = [];
Object.assign(env, {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: job.GITHUB_ACTOR,
  GITHUB_SHA: job.GITHUB_SHA,
  GITHUB_RUN_ID: job.GITHUB_RUN_ID,
  DELIVERY: '',
  PLAN: job.PLAN,
});

// Only the manual exercise reads live permissions, main and this run's approval.
// Releases, tags, commits, migrations and comments always stay in the fixture.
async function read(path, method = 'GET') {
  assert.equal(method, 'GET');
  if (
    manual &&
    (path === 'branches/main' ||
      path === 'actions/runs/' + job.GITHUB_RUN_ID + '/approvals' ||
      path.startsWith('collaborators/'))
  )
    return github(path);
  return api(path);
}

function report(message) {
  console.log(message);
  appendFileSync(job.GITHUB_STEP_SUMMARY, message + '\n');
}

if (step === 'verify') {
  const [tag, image, commit, ...contract] = job.RECEIPT.split(' / ');
  assert.equal(tag, 'v0.1.0');
  assert.equal(commit, state.tags[tag]);
  assert.equal(
    ['Delivered ' + tag, image, ...contract].join(' / '),
    state.jobs[1].steps[0].name,
  );
  deliver(3, tag, true);
  state.jobs[3].steps[0].name = 'Restored ' + job.RECEIPT;
  await assert.rejects(
    rollback('plan', env, api, state.inventory),
    /cannot be replayed/,
  );
  report(
    'Verified the restored v0.1.0 receipt, commit and image. Replay blocked. No deployment.',
  );
} else {
  assert(step === 'plan' || step === 'apply');
  report(
    '### Fictional versions only · ' +
      (manual ? 'GitHub approval' : 'Simulated approval on PR'),
  );
  if (step === 'apply') {
    await assert.rejects(
      rollback('apply', env, api, state.inventory),
      /Manual approval required/,
    );
    if (!manual) approve();
  }
  await rollback(step, env, read, state.inventory);
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
  if (step === 'plan') {
    assert.match(summary, /Active: v0\.2\.0/);
    assert.match(summary, /Restore: v0\.1\.0/);
  }
  // Sample commits have no GitHub comparison and PRs require no human action.
  const exercise = summary.replace(
    /\[Review (\d+) commits\]\([^)]+\)/,
    '$1 fictional commits',
  );
  report(
    manual
      ? exercise
      : exercise.replace(
          'Review this plan before approving Execute Apply.',
          'Approval is simulated automatically on this PR.',
        ),
  );
  appendFileSync(job.GITHUB_OUTPUT, readFileSync(env.GITHUB_OUTPUT));
}
