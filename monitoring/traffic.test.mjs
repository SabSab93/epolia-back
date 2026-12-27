import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTraffic, decision } from './traffic.mjs';
import { encode } from './collect.mjs';
const now = Date.parse('2026-12-27T09:08:42Z');
const end = Date.parse('2026-12-27T09:05:00Z');
const iso = (n) => new Date(n).toISOString();
const active = (iso(end - 300000) + '/' + iso(now + 600000)).replaceAll(
  '.000Z',
  'Z',
);
function rows(codes) {
  return [
    ...codes.map((httpStatus) => ({
      type: 'request',
      data: { httpStatus, timestamp: iso(end - 1), private: 'hidden' },
    })),
    {
      type: 'summary',
      recordsReturned: codes.length,
      pagination: { hasMore: false },
      excludedIntervals: [],
      timeRange: { start: iso(end - 300000), end: iso(end) },
    },
  ];
}
test('delayed job reads a closed window, only PROD fires by default', () => {
  const data = collectTraffic(
    now,
    () => rows([500, 502, 503, 504, 500, 429, 403, 302]),
    '',
  );
  assert.equal(data.end, end);
  const body = encode(data.samples);
  assert.equal(body.match(/http_incident/g)?.length, 1);
  assert.match(body, /app=admin,env=prod http_incident=1/);
  assert.match(body, /http_4xx=2/);
  assert.match(body, /http_429=1/);
  assert.match(body, /http_redirects=1/);
  assert.doesNotMatch(body, /hidden|timestamp|epolia-admin|@/);
});
test('PP requires an explicit bounded test window covering the sample', () => {
  const signal = (recipe) =>
    collectTraffic(now, () => rows([200]), recipe).samples.filter(
      (s) => s.env === 'pp' && s.key === 'http_incident',
    );
  assert.equal(signal(active)[0].value, 0);
  for (const recipe of [
    active + '/bad',
    active.replaceAll('Z', ''),
    '',
    iso(end) + '/' + iso(now + 1),
    iso(end - 300000) + '/' + iso(now),
    iso(end - 300000) + '/' + iso(now + 86400000),
  ])
    assert.deepEqual(signal(recipe), []);
});
test('idle intervals, low volume and partial recovery cannot resolve incidents', () => {
  for (const args of [
    [0, 0],
    [4, 4],
    [51, 5],
    [2, 3],
    [2, 1],
    [1, null],
  ])
    assert.equal(decision(...args), undefined);
  assert.equal(decision(50, 5), 1);
  assert.equal(decision(1, 0), 0);
});
test('incomplete windows are isolated, never published as zero or recovered', () => {
  for (const change of [
    { pagination: { hasMore: true } },
    { excludedIntervals: [{}] },
    { recordsReturned: 9 },
    { timeRange: {} },
  ]) {
    const data = collectTraffic(now, (p) => {
      const r = rows([]);
      if (p === 'epolia-admin') Object.assign(r.at(-1), change);
      return r;
    });
    assert.deepEqual(data.failed, ['admin-prod']);
    assert.doesNotMatch(encode(data.samples), /prod|incident/);
  }
  assert.equal(
    collectTraffic(now, () => {
      throw Error('private');
    }).samples.length,
    0,
  );
  const r = rows([200]);
  r[0].data.timestamp = iso(end);
  assert.equal(collectTraffic(now, () => r).samples.length, 0);
});

import { cliEnvironment } from './traffic.mjs';
test('OIDC pairs a distinct project with the team and never forwards the metrics key', () => {
  const source = {
    VERCEL_ORG_ID: 'team_example',
    VERCEL_PROJECT_ID: 'wrong',
    GRAFANA_METRICS_WRITE: 'private',
  };
  const ids = new Set();
  for (const project of ['epolia-admin', 'epolia-admin-dev', 'epolia-pp']) {
    const env = cliEnvironment(project, source);
    assert.equal(env.VERCEL_ORG_ID, source.VERCEL_ORG_ID);
    assert.match(env.VERCEL_PROJECT_ID, /^prj_/);
    ids.add(env.VERCEL_PROJECT_ID);
    assert(!('GRAFANA_METRICS_WRITE' in env));
  }
  assert.equal(ids.size, 3);
  assert.throws(() => cliEnvironment('other', source));
  assert.deepEqual(cliEnvironment('epolia-admin', {}), {});
});
