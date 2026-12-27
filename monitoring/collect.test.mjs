import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counts, encode } from './collect.mjs';

const rows = (...codes) => [
  ...codes.map((httpStatus) => ({
    type: 'request',
    data: { httpStatus, wafAction: 'allow', id: 'private' },
  })),
  {
    type: 'summary',
    recordsReturned: codes.length,
    pagination: { hasMore: false },
    excludedIntervals: [],
  },
];
test('protection redirects, limits and errors stay separate', () => {
  assert.deepEqual(counts(rows(302, 401, 429, 503)), {
    requests: 4,
    redirects: 1,
    errors: 1,
    limited: 1,
    denied: 0,
  });
  assert.equal(counts(rows(...Array(19).fill(200), 500)).error_percent, 5);
});
test('no activity differs from absent or incomplete readings', () => {
  assert.equal(counts(rows()).requests, 0);
  assert.deepEqual(counts([]), {});
  for (const change of [
    { pagination: { hasMore: true } },
    { excludedIntervals: [{}] },
    { recordsReturned: 2 },
  ]) {
    const data = rows(200);
    Object.assign(data.at(-1), change);
    assert.deepEqual(counts(data), {});
  }
});
test('only approved aggregate measurements leave the machine', () => {
  const metric = {
    app: 'front',
    env: 'pp',
    key: 'requests',
    value: 1,
    id: 'private',
  };
  assert.equal(encode([metric]), 'epolia,app=front,env=pp requests=1');
  for (const change of [
    { app: 'other' },
    { env: 'dev' },
    { key: 'email' },
    { value: NaN },
  ]) {
    assert.throws(() => encode([{ ...metric, ...change }]));
  }
});

import { latest, target } from './remote.mjs';
test('pipeline tags separate apps and environments', () => {
  assert.equal(target('front', 'pp-v0.1.0-rc0'), 'pp');
  assert.equal(target('admin', 'pp-v0.1.0-rc0'), null);
  assert.equal(target('back', 'test-198'), 'dev');
  assert.equal(target('admin', 'v1.0.2'), 'prod');
  assert.equal(target('back', 'main'), null);
});
test('new pending run hides previous success, failures stay distinct from availability', () => {
  const run = {
    head_branch: 'v1.0.2',
    status: 'completed',
    conclusion: 'success',
  };
  assert.deepEqual(latest('admin', [{ ...run, status: 'waiting' }, run]), []);
  const samples = latest('admin', [{ ...run, conclusion: 'failure' }, run]);
  assert.equal(encode(samples), 'epolia,app=admin,env=prod pipeline_success=0');
});
