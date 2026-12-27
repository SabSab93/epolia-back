import { execFileSync } from 'node:child_process';
import { counts, send } from './collect.mjs';

const interval = 300000;
const sites = [
  ['front', 'pp', 'epolia-pp'],
  ['admin', 'dev', 'epolia-admin-dev'],
  ['admin', 'prod', 'epolia-admin'],
];

// Omit the decision for silence or partial recovery. A zero is explicit recovery.
export function decision(requests, errors) {
  if (
    !Number.isSafeInteger(requests) ||
    requests <= 0 ||
    !Number.isSafeInteger(errors) ||
    errors < 0 ||
    errors > requests
  )
    return;
  if (errors === 0) return 0;
  if (errors >= 5 && errors * 10 >= requests) return 1;
}

export function aggregate(rows, end, app, env, recipe, now) {
  const start = end - interval;
  const summary = rows.at(-1);
  const result = counts(rows);
  if (
    result.requests === undefined ||
    Date.parse(summary.timeRange?.start) !== start ||
    Date.parse(summary.timeRange?.end) !== end ||
    rows.length !== result.requests + 1
  )
    throw Error('Incomplete window');
  let client = 0;
  for (const { data } of rows.slice(0, -1)) {
    const time = Date.parse(data.timestamp);
    if (!(time >= start && time < end)) throw Error('Invalid timestamp');
    if (data.httpStatus >= 400 && data.httpStatus < 500) client++;
  }
  const values = {
    http_requests: result.requests,
    http_5xx: result.errors,
    http_4xx: client,
    http_redirects: result.redirects,
    http_429: result.limited,
    http_window_end: end / 1000,
  };
  const dates = String(recipe ?? '').split('/');
  const [from, until] = dates.map(Date.parse);
  const active =
    env === 'pp' &&
    dates.length === 2 &&
    dates.every(
      (d) =>
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(d) &&
        Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().replace('.000Z', 'Z') === d,
    ) &&
    from <= start &&
    now < until &&
    until - from <= 86400000;
  const signal = decision(result.requests, result.errors);
  if ((env === 'prod' || active) && signal !== undefined)
    values.http_incident = signal;
  return Object.entries(values).map(([key, value]) => ({
    app,
    env,
    key,
    value,
  }));
}

function read(project, end) {
  const args = [
    'logs',
    'requests',
    '--project',
    project,
    '--since',
    new Date(end - interval).toISOString(),
    '--until',
    new Date(end).toISOString(),
    '--fields',
    'httpStatus,timestamp',
    '--json',
    '--limit',
    '10000',
    '--non-interactive',
  ];
  if (!process.env.VERCEL_ORG_ID) args.push('--scope', 'sabristis-projects');
  const env = { ...process.env };
  delete env.GRAFANA_METRICS_WRITE;
  const raw = execFileSync('vercel', args, {
    env,
    timeout: 20000,
    maxBuffer: 6000000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

export function collectTraffic(
  now = Date.now(),
  reader = read,
  recipe = process.env.EPOLIA_PP_RECIPE,
) {
  // Leave at least a minute for Vercel to finish ingesting the window.
  const end = Math.floor((now - 60000) / interval) * interval;
  const samples = [],
    failed = [];
  for (const [app, env, project] of sites) {
    try {
      samples.push(
        ...aggregate(reader(project, end), end, app, env, recipe, now),
      );
    } catch {
      failed.push(app + '-' + env);
    }
  }
  return { samples, failed, end };
}
if (import.meta.main) {
  const { samples, failed, end } = collectTraffic();
  console.log(
    'Window ended',
    new Date(end).toISOString(),
    'metrics',
    samples.length,
  );
  if (failed.length) {
    console.error('Missing windows', failed.join(', '));
    process.exitCode = 1;
  }
  if (process.argv[2] === '--send' && samples.length) {
    if (!process.env.GRAFANA_METRICS_WRITE)
      throw Error('Missing metrics access');
    await send(samples);
  }
}
