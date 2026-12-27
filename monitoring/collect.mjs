import { execFileSync } from 'node:child_process';

const projects = [
  ['front', 'pp', 'epolia-pp'],
  ['back', 'dev', 'epolia-dev'],
  ['admin', 'dev', 'epolia-admin-dev'],
  ['admin', 'prod', 'epolia-admin'],
];

export function counts(rows) {
  const requests = rows
    .filter((row) => row.type === 'request')
    .map((row) => row.data);
  const summary = rows.at(-1);
  if (
    summary?.type !== 'summary' ||
    summary.recordsReturned !== requests.length ||
    summary.pagination?.hasMore !== false ||
    summary.excludedIntervals?.length !== 0 ||
    requests.some(
      (r) =>
        !Number.isInteger(r.httpStatus) ||
        r.httpStatus < 100 ||
        r.httpStatus > 599,
    )
  )
    return {};
  const count = (test) => requests.filter(test).length;
  const metrics = {
    requests: requests.length,
    redirects: count((r) => r.httpStatus >= 300 && r.httpStatus < 400),
    errors: count((r) => r.httpStatus >= 500),
    limited: count((r) => r.httpStatus === 429),
  };
  if (requests.length >= 20)
    metrics.error_percent = (100 * metrics.errors) / requests.length;
  if (requests.every((r) => typeof r.wafAction === 'string'))
    metrics.denied = count((r) => r.wafAction === 'deny');
  return metrics;
}

function run(cmd, args) {
  return execFileSync(cmd, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: 30000,
  }).trim();
}

export function collect() {
  const samples = [];
  let databases = [];
  try {
    databases = JSON.parse(
      run(process.env.SUPABASE_BIN || 'supabase', [
        'projects',
        'list',
        '--output',
        'json',
      ]),
    );
  } catch {
    console.warn('Supabase unavailable');
  }
  for (const [app, env, name] of projects) {
    const values = {};
    if (app !== 'front') {
      const matches = databases.filter((p) => p.name === name);
      if (matches.length === 1 && matches[0].status === 'ACTIVE_HEALTHY')
        values.project_healthy = 1;
      if (matches.length === 1 && matches[0].status === 'ACTIVE_UNHEALTHY')
        values.project_healthy = 0;
    }
    if (app !== 'back') {
      try {
        const logs = run('vercel', [
          'logs',
          'requests',
          '--scope',
          'sabristis-projects',
          '--project',
          name,
          '--since',
          '1h',
          '--fields',
          'httpStatus,wafAction,timestamp',
          '--json',
          '--limit',
          '500',
          '--non-interactive',
        ]);
        Object.assign(
          values,
          counts(logs.split('\n').map((line) => JSON.parse(line))),
        );
      } catch {
        console.warn('Requests unavailable', app, env);
      }
    }
    for (const [key, value] of Object.entries(values))
      samples.push({ app, env, key, value });
  }
  return samples;
}

if (import.meta.main) {
  const samples = collect();
  console.table(samples);
  if (process.argv[2] === '--send') await send(samples);
}

export function encode(samples) {
  if (!samples.length) throw Error('No measurements');
  return samples
    .map(({ app, env, key, value }) => {
      if (key === 'pipeline_success') {
        if (
          !['front', 'back', 'admin'].includes(app) ||
          !['dev', 'prod', 'pp'].includes(env) ||
          (env === 'pp' && app !== 'front') ||
          ![0, 1].includes(value)
        )
          throw Error('Invalid pipeline');
      } else {
        const known = projects.some(([a, e]) => a === app && e === env);
        const shared = app === 'shared' && env === 'all';
        const valid =
          (known &&
            app !== 'back' &&
            Number.isSafeInteger(value) &&
            ([
              'http_requests',
              'http_4xx',
              'http_5xx',
              'http_redirects',
              'http_429',
              'http_window_end',
            ].includes(key) ||
              (key === 'http_incident' && env !== 'dev' && value <= 1))) ||
          (known &&
            app !== 'back' &&
            [
              'requests',
              'redirects',
              'errors',
              'limited',
              'denied',
              'error_percent',
            ].includes(key)) ||
          (known &&
            app !== 'front' &&
            ['project_healthy', 'db_percent', 'storage_percent'].includes(
              key,
            )) ||
          (app === 'back' &&
            env === 'dev' &&
            (['azure_remaining_percent', 'azure_cost_eur'].includes(key) ||
              (key === 'vm_running' && [0, 1].includes(value)))) ||
          (shared &&
            [
              'vercel_transfer_percent',
              'render_hours_percent',
              'render_transfer_percent',
            ].includes(key));
        if (!valid || !Number.isFinite(value) || value < 0)
          throw Error('Invalid measurement');
      }
      return `epolia,app=${app},env=${env} ${key}=${value}`;
    })
    .join('\n');
}

export async function send(samples) {
  const body = encode(samples);
  const key =
    process.env.GRAFANA_METRICS_WRITE ||
    run('/usr/bin/security', [
      'find-generic-password',
      '-a',
      'epolia',
      '-s',
      'epolia-grafana-paris',
      '-w',
    ]);
  const response = await fetch(
    'https://prometheus-prod-76-prod-eu-west-8.aws-eu-west-3-0.grafana.net/api/v1/push/influx/write',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'text/plain',
        Authorization:
          'Basic ' + Buffer.from('3884377:' + key).toString('base64'),
      },
      body,
    },
  );
  console.log('Grafana HTTP', response.status);
  if (!response.ok) process.exitCode = 1;
}
