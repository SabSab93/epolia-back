import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rollback } from '../../../scripts/release-rollback.mjs';

export const back = 'SabSab93/epolia-back';
export const front = 'SabSab93/epolia-front';
export const admin = 'SabSab93/epolia';

// Synthetic Actions responses shared by the tests and the isolated rehearsal.
export function rollbackFixture(root, repo, target) {
  const env = {
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: repo,
    GITHUB_RUN_ID: '100',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_ACTOR: 'operator',
    GITHUB_OUTPUT: join(root, 'out'),
    GITHUB_STEP_SUMMARY: join(root, 'summary'),
    TARGET: target,
    DELIVERY: target === 'prod' ? '2.1' : '',
  };
  const source =
    repo === back
      ? 'release-tag.yml'
      : repo === front
        ? 'web-release.yml'
        : 'admin-release.yml';
  const full_name = repo;
  const state = {
    runs: [],
    prs: [],
    comments: [],
    approvals: [],
    permission: 'write',
    schema: 'same',
    jobs: {},
    tags: {},
    inventory: JSON.parse(
      readFileSync('tests/ci/fixtures/api-deployments.json'),
    ),
  };
  function deliver(id, tag, restore = false) {
    const commit = String(id).repeat(40);
    const image = 'sha256:' + String(id).repeat(64);
    const contract =
      repo === back ? ' / account,directory,verifications,directory.map' : '';
    if (!restore) state.tags[tag] = commit;
    state.runs.push({
      id,
      event: restore ? 'workflow_dispatch' : 'push',
      path: '.github/workflows/' + (restore ? 'rollback.yml' : source),
      run_attempt: 1,
      head_branch: restore ? 'main' : tag,
      head_sha: commit,
      conclusion: 'success',
      updated_at: '2026-12-0' + id + 'T00:00:00Z',
      display_title: restore ? 'Rollback / ' + target + ' / apply' : 'Release',
    });
    state.jobs[id] = {
      name: 'Execute Apply',
      conclusion: 'success',
      steps: [
        {
          conclusion: 'success',
          name: restore
            ? 'Restored ' +
              tag +
              ' / ' +
              image +
              ' / ' +
              state.tags[tag] +
              contract
            : 'Delivered ' + tag + ' / ' + image + contract,
        },
      ],
    };
    if (!restore)
      state.prs.push({
        number: id + 20,
        head: { ref: 'release/' + tag, repo: { full_name }, sha: commit },
        base: { ref: 'main', repo: { full_name } },
        state: 'open',
      });
  }
  for (const n of [1, 2])
    deliver(
      n,
      target === 'prod'
        ? 'v0.' + n + '.0'
        : target === 'test'
          ? 'test-228-rc' + n
          : target === 'dev' && repo === front
            ? 'dev-228-rc' + n
            : target + '-v0.' + n + '.0-rc0',
    );
  async function api(path, method = 'GET', body) {
    if (method === 'POST') {
      assert.match(path, /^issues\/\d+\/comments$/);
      state.comments.push({
        id: state.comments.length + 1,
        user: { login: 'github-actions[bot]' },
        issue_url: path.replace('/comments', '').replace('issues/', '/issues/'),
        body,
      });
      return;
    }
    if (method === 'PATCH') {
      state.comments.find((c) => c.id === Number(path.split('/').pop())).body =
        body;
      return;
    }
    assert.equal(method, 'GET');
    if (path === 'branches/main') return { commit: { sha: env.GITHUB_SHA } };
    if (path === 'collaborators/visitor/permission')
      return { permission: 'read' };
    if (path.includes('/permission')) return { permission: state.permission };
    if (path.startsWith('actions/workflows/')) {
      const workflow_runs = state.runs.filter((r) =>
        path.includes(r.path.split('/').pop()),
      );
      return { workflow_runs, total_count: workflow_runs.length };
    }
    if (path.includes('/attempts/') && !path.includes('/jobs'))
      return state.earlier;
    if (path.startsWith('contents/'))
      return { content: Buffer.from('{"version":"0.1.0"}').toString('base64') };
    if (path.endsWith('/approvals')) return state.approvals;
    if (path.startsWith('actions/runs/'))
      return { jobs: [state.jobs[path.split('/')[2]]] };
    if (path.startsWith('commits/'))
      return { sha: state.tags[path.split('/').pop()] };
    if (path.startsWith('pulls?')) return state.prs;
    if (path.startsWith('issues/comments?')) return state.comments;
    if (path.startsWith('compare/')) return { status: 'ahead', ahead_by: 5 };
    if (path.startsWith('git/trees/'))
      return {
        truncated: false,
        tree: [
          {
            type: 'tree',
            path: 'prisma/migrations',
            sha: path.startsWith('git/trees/1') ? state.schema : 'same',
          },
        ],
      };
    assert.fail(path);
  }
  async function run(step) {
    env.GITHUB_EVENT_NAME =
      step === 'refresh' ? 'workflow_run' : 'workflow_dispatch';
    await rollback(step, env, api, state.inventory);
    if (step === 'plan')
      env.PLAN = readFileSync(env.GITHUB_OUTPUT, 'utf8')
        .trim()
        .split('plan=')
        .pop();
  }
  return {
    state,
    run,
    env,
    api,
    deliver,
    approve: () =>
      state.approvals.push({
        state: 'approved',
        environments: [{ name: 'prod-simulation' }],
        user: { login: 'reviewer' },
      }),
  };
}
