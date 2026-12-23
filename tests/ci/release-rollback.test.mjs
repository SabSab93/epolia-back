import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rollback } from '../../scripts/release-rollback.mjs';

const back = 'SabSab93/epolia-back';
const front = 'SabSab93/epolia-front';
const admin = 'SabSab93/epolia';

function example(t, repo = back, target = 'prod') {
  const root = mkdtempSync(join(tmpdir(), 'release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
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
for (const repo of [back, front, admin]) {
  test(
    repo + ' restores the last verified PROD delivery without a release PR',
    async (t) => {
      const { state, env, run, approve, deliver } = example(t, repo);
      state.prs = [];
      env.DELIVERY = '';
      await run('plan');
      const plan = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
      assert.match(plan, /Active: v0\.2\.0/);
      assert.match(plan, /Restore: v0\.1\.0/);
      assert.match(plan, /Review 5 commits/);
      assert.match(plan, /Delivery `2\.1` · Direct Actions run/);
      await assert.rejects(run('apply'), /approval/);
      assert.doesNotMatch(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /receipt=/);
      approve();
      await run('apply');
      assert.match(
        readFileSync(env.GITHUB_OUTPUT, 'utf8'),
        /receipt=v0\.1\.0 \/ sha256:1+/,
      );
      assert.equal(state.comments.length, 0);
      deliver(3, 'v0.1.0', true);
      await assert.rejects(run('plan'), /cannot be replayed/);
    },
  );
  test(
    repo + ' invalidates a direct plan after a new successful delivery',
    async (t) => {
      const { state, env, run, approve, deliver } = example(t, repo);
      env.DELIVERY = '';
      state.inventory.prod.capabilities.push(
        'directory.map',
        'verifications.renewals',
      );
      await run('plan');
      approve();
      deliver(3, 'v0.3.0');
      await assert.rejects(run('apply'), /Plan changed/);
      assert.doesNotMatch(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /receipt=/);
    },
  );
  test(
    repo +
      ' keeps one link, invalidates the old plan and retires the restored PR',
    async (t) => {
      const { state, run, env, deliver, approve } = example(t, repo);
      await run('refresh');
      await run('refresh');
      assert.equal(state.comments.length, 1);
      assert.equal(state.comments[0].issue_url, '/issues/22');
      assert.match(state.comments[0].body, /2\.1/);
      await run('plan');
      assert.match(
        readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
        /Release PR #22/,
      );
      await assert.rejects(run('apply'), /approval/);
      deliver(3, 'v0.3.0');
      await run('refresh');
      assert.doesNotMatch(state.comments[0].body, /https/);
      assert.equal(state.comments[1].issue_url, '/issues/23');
      await assert.rejects(run('apply'), /Obsolete/);
      env.DELIVERY = '3.1';
      state.inventory.prod.capabilities.push(
        'directory.map',
        'verifications.renewals',
      );
      await run('plan');
      approve();
      await run('apply');
      assert.doesNotMatch(state.comments[1].body, /https/);
      deliver(4, 'v0.2.0', true);
      await run('refresh');
      assert.equal(state.comments.length, 2);
      await assert.rejects(run('apply'), /cannot be replayed/);
    },
  );
}
test('direct PROD rollback retires the active PR shortcut without needing its ID', async (t) => {
  const { state, env, run, approve } = example(t);
  await run('refresh');
  env.DELIVERY = '';
  await run('plan');
  approve();
  await run('apply');
  assert.doesNotMatch(state.comments[0].body, /https/);
});
test('a stale PR shortcut cannot fall back to a direct plan', async (t) => {
  const { state, env, run, approve } = example(t);
  await run('plan');
  approve();
  state.prs = [];
  await assert.rejects(run('apply'), /active release PR/);
  env.DELIVERY = '';
  await assert.rejects(run('apply'), /Plan changed/);
});
test('direct PROD rollback works when GitHub PRs and comments are unavailable', async (t) => {
  const { state, env, api, approve } = example(t);
  env.DELIVERY = '';
  env.GITHUB_EVENT_NAME = 'workflow_dispatch';
  const unavailable = (path, ...args) => {
    if (path.startsWith('pulls?') || path.startsWith('issues/'))
      throw new Error('Comments offline');
    return api(path, ...args);
  };
  await rollback('plan', env, unavailable, state.inventory);
  env.PLAN = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('plan=')[1];
  approve();
  await rollback('apply', env, unavailable, state.inventory);
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
  assert.match(summary, /Could not retire/);
  assert.match(summary, /Restored v0\.1\.0/);
});
test('direct PROD approval must come from an authorized reviewer of this environment', async (t) => {
  const { state, env, run, approve } = example(t);
  env.DELIVERY = '';
  await run('plan');
  approve();
  state.approvals[0].environments[0].name = 'dev-simulation';
  await assert.rejects(run('apply'), /Manual approval required/);
  state.approvals[0].environments[0].name = 'prod-simulation';
  state.approvals[0].user.login = 'visitor';
  await assert.rejects(run('apply'), /Write access required/);
});
test('a direct plan requires two verified deliveries and a new manual run on main', async (t) => {
  const { state, env, run } = example(t);
  env.DELIVERY = '';
  env.GITHUB_REF = 'refs/heads/feature';
  await assert.rejects(run('plan'), /only on main/);
  env.GITHUB_REF = 'refs/heads/main';
  env.GITHUB_RUN_ATTEMPT = '2';
  await assert.rejects(run('plan'), /new manual run/);
  env.GITHUB_RUN_ATTEMPT = '1';
  state.runs.shift();
  await assert.rejects(run('plan'), /Two successful deliveries/);
});
for (const [repo, target] of [
  [back, 'test'],
  [front, 'dev'],
  [front, 'pp'],
  [admin, 'dev'],
  [admin, 'pp'],
]) {
  test(
    repo + ' ' + target + ' requires the plan code and never writes a comment',
    async (t) => {
      const { state, run, env } = example(t, repo, target);
      await run('plan');
      await assert.rejects(run('apply'), /confirmation/);
      env.CONFIRM = env.PLAN;
      await run('plan');
      await run('apply');
      assert.equal(state.comments.length, 0);
      assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /receipt=/);
    },
  );
}
for (const [label, change] of Object.entries({
  feature: (s) => (s.prs[1].head.ref = 'feat/231-fix'),
  fork: (s) => (s.prs[1].head.repo.full_name = 'other'),
  draft: (s) => (s.prs[1].draft = true),
  closed: (s) => (s.prs[1].state = 'closed'),
  wrongCommit: (s) => (s.prs[1].head.sha = 'other'),
  tagOnly: (s) => (s.runs[1].conclusion = 'failure'),
  single: (s) => s.runs.shift(),
  missingPR: (s) => (s.prs = []),
  ambiguous: (s) => s.prs.push(s.prs[1]),
})) {
  test('no link for ' + label, async (t) => {
    const { state, run } = example(t);
    change(state);
    await run('refresh');
    assert.equal(state.comments.length, 0);
    await assert.rejects(run('plan'));
  });
}
for (const [label, change] of Object.entries({
  rights: (s) => (s.permission = 'read'),
  schema: (s) => (s.schema = 'different'),
  moved: (s) => (s.tags['v0.1.0'] = 'changed'),
  missing: (s) => (s.jobs[1].steps = []),
  failed: (s) => (s.jobs[2].conclusion = 'failure'),
  newAttempt: (s) => s.runs[1].run_attempt++,
  clients: (s) => (s.inventory.prod.clients.Front = '0.3.0'),
  backup: (s) => (s.inventory.prod.simulation.backup = 'missing'),
})) {
  for (const source of ['PR', 'Actions']) {
    test(source + ' rechecks ' + label + ' after approval', async (t) => {
      const { state, env, run, approve } = example(t);
      if (source === 'Actions') env.DELIVERY = '';
      await run('plan');
      approve();
      change(state);
      await assert.rejects(run('apply'));
      assert.doesNotMatch(readFileSync(env.GITHUB_OUTPUT, 'utf8'), /receipt=/);
    });
  }
}
test('allows the merged release tip on Back but keeps the Front head rule', async (t) => {
  for (const repo of [back, front]) {
    const { state, run } = example(t, repo);
    const pr = state.prs[1];
    pr.merged_at = '2026-10-01';
    pr.merge_commit_sha = pr.head.sha;
    pr.head.sha = 'other';
    await run('refresh');
    assert.equal(state.comments.length, repo === back ? 1 : 0);
  }
});
test('a failed retry cannot hide the earlier successful restore', async (t) => {
  const { state, deliver, run } = example(t);
  deliver(3, 'v0.1.0', true);
  state.earlier = { ...state.runs[2] };
  Object.assign(state.runs[2], { run_attempt: 2, conclusion: 'failure' });
  await assert.rejects(run('plan'), /cannot be replayed/);
});
test('checks the restored Front version against production capabilities', async (t) => {
  const { deliver, run, env } = example(t, front);
  deliver(3, 'v0.3.0');
  env.DELIVERY = '3.1';
  await assert.rejects(run('plan'), /requires directory.map/);
});
test('stale confirmation never supplies a replacement code', async (t) => {
  const { run, env } = example(t, back, 'test');
  env.CONFIRM = 'old';
  await assert.rejects(run('plan'), /without a code/);
  assert.throws(() => readFileSync(env.GITHUB_OUTPUT), /ENOENT/);
});
test('PR events cannot edit the rollback link directly', async (t) => {
  const { state, env, api } = example(t);
  for (const event of ['pull_request', 'pull_request_target']) {
    env.GITHUB_EVENT_NAME = event;
    await assert.rejects(
      rollback('refresh', env, api, state.inventory),
      /Unexpected refresh/,
    );
  }
  assert.equal(state.comments.length, 0);
});
test('a later release PR can expose and retire a link using trusted main', async (t) => {
  const { state, run } = example(t);
  const pr = state.prs[1];
  pr.draft = true;
  await run('refresh');
  assert.equal(state.comments.length, 0);
  pr.draft = false;
  await run('refresh');
  assert.match(state.comments[0].body, /Rollback/);
  pr.state = 'closed';
  await run('refresh');
  assert.doesNotMatch(state.comments[0].body, /https/);
});
test('a rejected tag with two failed attempts does not hide valid deliveries', async (t) => {
  const { state, deliver, run } = example(t);
  deliver(3, 'V1.0.0');
  state.earlier = { ...state.runs[2], conclusion: 'failure' };
  Object.assign(state.runs[2], { run_attempt: 2, conclusion: 'failure' });
  await run('plan');
});
