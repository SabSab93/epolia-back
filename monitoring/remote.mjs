import { send } from './collect.mjs';

const sources = [
  ['front', 'epolia-front', 'web-release.yml'],
  ['back', 'epolia-back', 'release-tag.yml'],
  ['admin', 'epolia', 'admin-release.yml'],
];
export function target(app, tag) {
  if (/^v\d+\.\d+\.\d+$/.test(tag)) return 'prod';
  if (app === 'front' && /^pp-v\d+\.\d+\.\d+-rc\d+$/.test(tag)) return 'pp';
  if (app === 'back')
    return /^(test-[a-z0-9-]+|v\d+\.\d+\.\d+-rc\d+)$/.test(tag) ? 'dev' : null;
  return /^dev-[a-z0-9.-]+$/.test(tag) ? 'dev' : null;
}

export function latest(app, runs) {
  const values = new Map();
  for (const run of runs) {
    const env = target(app, run.head_branch);
    if (!env || values.has(env)) continue;
    values.set(env, null);
    if (
      run.status !== 'completed' ||
      !['success', 'failure', 'timed_out'].includes(run.conclusion)
    )
      continue;
    values.set(env, {
      app,
      env,
      key: 'pipeline_success',
      value: Number(run.conclusion === 'success'),
    });
  }
  return [...values.values()].filter(Boolean);
}

if (import.meta.main) {
  const samples = [];
  for (const [app, repo, file] of sources) {
    const url = `https://api.github.com/repos/SabSab93/${repo}/actions/workflows/${file}/runs?event=push&per_page=100`;
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw Error('Actions unavailable: ' + app + ' ' + response.status);
    samples.push(...latest(app, (await response.json()).workflow_runs));
  }
  console.table(samples);
  if (process.argv[2] === '--send' && process.env.GRAFANA_METRICS_WRITE)
    await send(samples);
}
