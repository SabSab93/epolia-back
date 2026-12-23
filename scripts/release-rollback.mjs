import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkClient, checkClients } from './release-compatibility.mjs';
import { identifyTag } from './resolve-release-tag.mjs';

const workflows = {
  'SabSab93/epolia-back': 'release-tag.yml',
  'SabSab93/epolia-front': 'web-release.yml',
  'SabSab93/epolia': 'admin-release.yml',
};
const marker = '<!-- epolia-active-rollback -->';
const digest = /^(?:ghcr\.io\/sabsab93\/epolia-back@)?sha256:[a-f0-9]{64}$/;
const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const fingerprint = (data) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');

function site(repo, tag) {
  if (stable.test(tag)) return 'prod';
  if (repo.endsWith('-back')) return identifyTag(tag).target;
  if (/^pp-v\d+\.\d+\.\d+-rc\d+$/.test(tag)) return 'pp';
  if (
    repo.endsWith('-front')
      ? /^dev-[1-9]\d*-rc\d+$/.test(tag)
      : /^dev-v\d+\.\d+\.\d+-rc\d+$/.test(tag)
  )
    return 'dev';
  assert.fail('Unexpected release tag');
}

export async function github(path, method = 'GET', body) {
  const response = await fetch(
    'https://api.github.com/repos/' +
      process.env.GITHUB_REPOSITORY +
      '/' +
      path,
    {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: 'Bearer ' + process.env.GH_TOKEN,
        Accept: 'application/vnd.github+json',
      },
      body: body && JSON.stringify({ body }),
    },
  );
  assert(
    response.ok,
    'Unable to verify or update GitHub records (' + response.status + ')',
  );
  return response.json();
}

export async function rollback(step, env, api, inventory) {
  const repo = env.GITHUB_REPOSITORY;
  const workflow = workflows[repo];
  const target = env.TARGET;
  assert(
    (repo.endsWith('-back')
      ? ['test', 'prod']
      : ['dev', 'pp', 'prod']
    ).includes(target),
    'Invalid target',
  );
  const prod = target === 'prod';
  const base = 'https://github.com/' + repo;
  const output = (key, value) =>
    appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  const summary = (message) =>
    appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
  assert(workflow && env.GITHUB_REF === 'refs/heads/main', 'Run only on main');
  assert(
    (await api('branches/main')).commit.sha === env.GITHUB_SHA,
    'Main changed. Start again.',
  );
  async function authorize(login) {
    const access = await api(
      'collaborators/' + encodeURIComponent(login) + '/permission',
    );
    assert(
      ['admin', 'write'].includes(access.permission),
      'Write access required',
    );
  }

  // Read only verified Apply steps, never check out the tag or execute its contents.
  async function recent(file, event) {
    const runs = [];
    for (let page = 1; ; page++) {
      const data = await api(
        'actions/workflows/' +
          file +
          '/runs?event=' +
          event +
          '&per_page=100&page=' +
          page,
      );
      runs.push(...data.workflow_runs);
      if (runs.length === data.total_count) break;
      assert(
        data.workflow_runs.length === 100 && page < 10,
        'Incomplete history. Review deliveries manually.',
      );
    }
    const successful = [];
    for (let run of runs) {
      if (
        run.id === Number(env.GITHUB_RUN_ID) ||
        run.event !== event ||
        run.path !== '.github/workflows/' + file
      )
        continue;
      if (
        event === 'workflow_dispatch' &&
        (run.head_branch !== 'main' ||
          run.display_title !== 'Rollback / ' + target + ' / apply')
      )
        continue;
      // A failed retry must not hide an earlier successful Apply in the same run.
      while (run.conclusion !== 'success' && run.run_attempt > 1) {
        const attempt = run.run_attempt - 1;
        run = await api('actions/runs/' + run.id + '/attempts/' + attempt);
        assert(run.run_attempt === attempt, 'Incomplete attempt history');
      }
      if (
        run.conclusion === 'success' &&
        (event !== 'push' || site(repo, run.head_branch) === target)
      )
        successful.push(run);
    }
    return successful;
  }
  async function receipt(run, kind) {
    const jobs = await api(
      'actions/runs/' +
        run.id +
        '/attempts/' +
        run.run_attempt +
        '/jobs?per_page=100',
    );
    const apply = jobs.jobs.find(
      (j) =>
        j.name.split(' / ').at(-1) === 'Execute Apply' &&
        j.conclusion === 'success',
    );
    const proof = apply?.steps.filter(
      (s) => s.name.startsWith(kind + ' ') && s.conclusion === 'success',
    );
    assert(
      proof?.length === 1,
      'Missing verified Apply receipt. Check the release history.',
    );
    const [tag, image, ...details] = proof[0].name
      .slice(kind.length + 1)
      .split(' / ');
    assert(
      digest.test(image) && site(repo, tag) === target,
      'Invalid build receipt',
    );
    const commit = kind === 'Delivered' ? run.head_sha : details.shift();
    const contract =
      workflow === 'release-tag.yml' ? details.shift() : undefined;
    if (workflow === 'release-tag.yml')
      assert(
        /^[a-z][a-z0-9.,-]*$/.test(contract || ''),
        'Missing API capabilities',
      );
    assert(
      /^[a-f0-9]{40}$/.test(commit) &&
        details.length === 0 &&
        (kind !== 'Delivered' || tag === run.head_branch),
      'Invalid revision',
    );
    assert(
      (await api('commits/refs/tags/' + tag)).sha === commit,
      'Tag changed since Apply',
    );
    return {
      tag,
      image,
      commit,
      contract,
      delivery: run.id + '.' + run.run_attempt,
      restored: kind === 'Restored',
    };
  }
  async function history() {
    const pushes = await recent(workflow, 'push');
    const restores = await recent('rollback.yml', 'workflow_dispatch');
    const runs = [...pushes, ...restores].sort(
      (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
    );
    const result = [];
    for (const [index, run] of runs.entries()) {
      assert(
        run.updated_at !== runs[index + 1]?.updated_at,
        'Ambiguous delivery order',
      );
      const entry = await receipt(
        run,
        run.event === 'push' ? 'Delivered' : 'Restored',
      );
      if (!result.length || result[0].commit !== entry.commit)
        result.push(entry);
      if (result.length === 2 || result[0].restored) break;
    }
    return result;
  }

  async function releasePR(current) {
    const head = 'release/' + current.tag;
    const prs = await api(
      'pulls?state=all&base=main&head=SabSab93:' + head + '&per_page=100',
    );
    const matches = prs.filter(
      (pr) =>
        pr.head.repo?.full_name === repo &&
        pr.base.repo.full_name === repo &&
        pr.base.ref === 'main' &&
        pr.head.ref === head &&
        !pr.draft &&
        (pr.state === 'open' || pr.merged_at) &&
        (pr.head.sha === current.commit ||
          (workflow !== 'web-release.yml' &&
            pr.merged_at &&
            pr.merge_commit_sha === current.commit)),
    );
    return matches.length === 1 ? matches[0].number : null;
  }

  async function synchronize(pr, active, previous) {
    const body = pr
      ? [
          marker,
          '### Rollback · Simulation PROD',
          '',
          '**' + repo + '** · `' + active.tag + '` → `' + previous.tag + '`',
          '',
          '[Rollback — ouvrir GitHub Actions](' +
            base +
            '/actions/workflows/rollback.yml#delivery-' +
            active.delivery +
            ')',
          '',
          'Copier cet identifiant avant d’ouvrir le lien. Dans **Run workflow**, garder `main`, choisir `prod`, coller l’identifiant dans **Delivery ID** et laisser **Confirmation** vide. Le clic ne déploie rien.',
          '',
          '`' + active.delivery + '`',
          '',
          'Lire **Execute Plan** avant de confirmer dans **Review deployments**.',
        ].join('\n')
      : null;
    const existing = [];
    for (let page = 1; ; page++) {
      const rows = await api('issues/comments?per_page=100&page=' + page);
      existing.push(
        ...rows.filter(
          (c) =>
            c.user.login === 'github-actions[bot]' &&
            c.body?.startsWith(marker),
        ),
      );
      if (rows.length < 100) break;
    }
    let linked = false;
    for (const comment of existing) {
      const keep = pr && !linked && comment.issue_url.endsWith('/issues/' + pr);
      if (keep) linked = true;
      const desired = keep
        ? body
        : '<!-- epolia-retired-rollback -->\nSimulation expirée. Consulter la dernière livraison validée.';
      if (comment.body !== desired)
        await api('issues/comments/' + comment.id, 'PATCH', desired);
    }
    if (pr && !linked) await api('issues/' + pr + '/comments', 'POST', body);
  }

  if (step === 'refresh') {
    assert(
      env.GITHUB_EVENT_NAME === 'workflow_run' && prod,
      'Unexpected refresh',
    );
    try {
      const [current, previous] = await history();
      const pr =
        current && previous && !current.restored
          ? await releasePR(current)
          : null;
      await synchronize(pr, current, previous);
    } catch (error) {
      await synchronize(null);
      throw error;
    }
    return;
  }
  assert(
    ['plan', 'apply'].includes(step) &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.GITHUB_RUN_ATTEMPT === '1',
    'Start a new manual run on main',
  );
  await authorize(env.GITHUB_ACTOR);
  const [current, previous] = await history();
  assert(
    current && previous && !current.restored,
    'Two successful deliveries required. A restored release cannot be replayed.',
  );
  // Direct Actions runs rely on the verified delivery history alone.
  // A supplied shortcut must still match its delivery and active release PR.
  let pr = null;
  if (env.DELIVERY) {
    assert(prod, 'Delivery ID is only for a PROD release PR');
    assert(
      env.DELIVERY === current.delivery,
      'Obsolete delivery. Start a new plan from Actions.',
    );
    pr = await releasePR(current);
    assert(pr, 'No matching active release PR. Start a new plan from Actions.');
  }
  const test = prod ? 'prod' : 'test';
  const baseline = inventory[test];
  assert(
    baseline.costInCents === 0 &&
      (prod
        ? baseline.simulation.backup === 'ready'
        : baseline.simulation.database === 'dev'),
    'Unknown target or backup',
  );
  const capabilities = previous.contract?.split(',') ?? baseline.capabilities;
  const clients = checkClients(
    test,
    baseline,
    inventory.requirements,
    capabilities,
  );
  if (!previous.contract) {
    const product = workflow === 'web-release.yml' ? 'Front' : 'Admin';
    const version =
      product === 'Front' && target === 'dev'
        ? JSON.parse(
            Buffer.from(
              (await api('contents/package.json?ref=' + previous.commit))
                .content,
              'base64',
            ),
          ).version
        : previous.tag.replace(/^(dev-|pp-)?v/, '').split('-')[0];
    clients.push(
      'Restore ' +
        checkClient(product, version, inventory.requirements, capabilities),
    );
  }
  const diff = await api('compare/' + previous.commit + '...' + current.commit);
  assert(diff.status === 'ahead', 'Expected the previous validated ancestor');
  if (workflow === 'release-tag.yml') {
    async function schema(commit) {
      const tree = await api('git/trees/' + commit + '?recursive=1');
      const migrations = tree.tree.find(
        (f) => f.type === 'tree' && f.path === 'prisma/migrations',
      );
      assert(!tree.truncated && migrations?.sha, 'Missing Prisma history');
      return migrations.sha;
    }
    assert(
      (await schema(previous.commit)) === (await schema(current.commit)),
      'Prisma history differs. Do not reverse migrations.',
    );
  }
  const plan = {
    repo,
    target,
    current,
    previous,
    pr,
    actor: env.GITHUB_ACTOR,
    main: env.GITHUB_SHA,
    clients,
    baseline,
  };
  const key = fingerprint(plan);
  const approvals = async () =>
    (await api('actions/runs/' + env.GITHUB_RUN_ID + '/approvals')).filter(
      (a) =>
        a.state === 'approved' &&
        a.environments.some((e) => e.name === 'prod-simulation'),
    );
  if (step === 'plan') {
    if (prod) assert(!(await approvals()).length, 'Expected a new approval');
    if (env.CONFIRM)
      assert(
        !prod && env.CONFIRM === key,
        'Stale plan. Use Run workflow without a code.',
      );
    summary(
      [
        '## Execute Plan · Simulation only',
        repo + ' / ' + target,
        '- Active: ' +
          current.tag +
          ' · ' +
          current.commit +
          ' · ' +
          current.image,
        '- Restore: ' +
          previous.tag +
          ' · ' +
          previous.commit +
          ' · ' +
          previous.image,
        '- [Review ' +
          diff.ahead_by +
          ' commits](' +
          base +
          '/compare/' +
          previous.commit +
          '...' +
          current.commit +
          ')',
        '- Simulated compatibility: ' + clients.join(', '),
        '- No deployment, database write or reverse migration.',
        prod
          ? 'Delivery `' +
            current.delivery +
            '` · ' +
            (pr ? 'Release PR #' + pr : 'Direct Actions run') +
            '. Review this plan before approving Execute Apply.'
          : env.CONFIRM
            ? 'Confirmation accepted. Execute Apply will simulate the rollback.'
            : 'Use Run workflow on main with the same account, target and confirmation code `' +
              key +
              '`.',
      ].join('\n'),
    );
    output('plan', key);
    return;
  }
  assert(env.PLAN === key, 'Plan changed. Start again.');
  if (prod) {
    const reviews = await approvals();
    assert(reviews.length === 1, 'Manual approval required');
    await authorize(reviews[0].user.login);
    // The recorded restore blocks replay even if GitHub comments are unavailable.
    try {
      await synchronize(null);
    } catch {
      summary(
        'Could not retire the PR shortcut. Check the release comments.\n',
      );
    }
  } else assert(env.CONFIRM === key, 'Manual confirmation required');
  output(
    'receipt',
    [previous.tag, previous.image, previous.commit, previous.contract]
      .filter(Boolean)
      .join(' / '),
  );
  summary(
    '## Execute Apply · Simulation only\nRestored ' +
      previous.tag +
      ' in ' +
      repo +
      ' / ' +
      target +
      '. No host or database changed.',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const inventory = JSON.parse(
    readFileSync(
      new URL('../tests/ci/fixtures/api-deployments.json', import.meta.url),
    ),
  );
  await rollback(process.argv[2], process.env, github, inventory).catch(
    (error) => {
      const reason =
        error instanceof assert.AssertionError
          ? error.message
          : 'Cannot verify release evidence';
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '**Rollback blocked** — ' + reason + '\n',
      );
      console.error(reason);
      process.exitCode = 1;
    },
  );
}
