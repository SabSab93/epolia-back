import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const env = process.env;
const environment = 'prod-simulation';
// Keep the two authorized GitHub accounts stable across login changes.
const reviewerIds = [167293193, 119158464];

function readGitHub(path) {
  try {
    const response = execFileSync(
      'gh',
      ['api', 'repos/SabSab93/epolia-back/' + path],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    return JSON.parse(response);
  } catch {
    assert.fail('Unable to verify GitHub permissions or approval');
  }
}

// GitHub gates the second job. Recheck the live policy and the review of this
// specific run, including when a repository administrator bypassed the wait.
export function checkProdAccess(step, planner) {
  assert(
    env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_REF_PROTECTED === 'true' &&
      env.GITHUB_SHA === planner &&
      env.GITHUB_RUN_ATTEMPT === '1' &&
      /^\d+$/.test(env.GITHUB_RUN_ID),
    'Start a new simulation from protected main',
  );
  const main = readGitHub('branches/main');
  assert(
    main.protected === true && main.commit.sha === planner,
    'Protected main changed',
  );
  const policy = readGitHub('environments/' + environment);
  const rule = policy.protection_rules.find(
    (item) => item.type === 'required_reviewers',
  );
  assert(
    policy.name === environment &&
      policy.id &&
      rule?.prevent_self_review === false &&
      rule.reviewers.length === reviewerIds.length &&
      reviewerIds.every((id) =>
        rule.reviewers.some(
          ({ type, reviewer }) => type === 'User' && reviewer.id === id,
        ),
      ),
    'Missing or changed approval protection',
  );

  function authorize(id, login) {
    assert(
      rule.reviewers.some(
        ({ type, reviewer }) =>
          type === 'User' && reviewer.id === id && reviewer.login === login,
      ),
      'User not authorized for this simulation',
    );
    const access = readGitHub(
      'collaborators/' + encodeURIComponent(login) + '/permission',
    );
    assert(
      ['admin', 'write'].includes(access.permission),
      'Repository write access required',
    );
  }

  authorize(Number(env.GITHUB_ACTOR_ID), env.GITHUB_ACTOR);
  if (step === 'apply') {
    const reviews = readGitHub(
      'actions/runs/' + env.GITHUB_RUN_ID + '/approvals',
    );
    const review = reviews.find((item) =>
      item.environments.some((entry) => entry.id === policy.id),
    );
    assert(review?.state === 'approved', 'Manual confirmation required');
    authorize(review.user.id, review.user.login);
  }
  return {
    run: env.GITHUB_RUN_ID,
    environment: policy.id,
    actor: env.GITHUB_ACTOR_ID,
  };
}

export function inspectProdImage(repo, tag, commit) {
  const script = fileURLToPath(
    new URL('./inspect-api-image.sh', import.meta.url),
  );
  try {
    return execFileSync('bash', [script, 'ghcr.io/' + repo, tag, commit], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    assert.fail('No verified image for the stable tag and commit');
  }
}
