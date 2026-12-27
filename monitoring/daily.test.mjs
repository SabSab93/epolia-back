import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, forecast } from './daily.mjs';
const row = {
  at: Date.parse('2026-12-27T22:59Z'),
  app: 'back',
  env: 'dev',
  key: 'azure_cost_eur',
  value: 1,
};
test('Paris day boundaries and duplicate cumulative values', () => {
  const days = summarize([
    row,
    { ...row, at: row.at - 1, value: 0.9 },
    { ...row, at: row.at + 60000, value: 2, email: 'hidden' },
  ]);
  assert.deepEqual(
    days.map((r) => [r.day, r.value]),
    [
      ['2026-12-27', 1],
      ['2026-12-28', 2],
    ],
  );
  assert.equal('email' in days[1], false);
  assert.throws(() => summarize([row, { ...row, value: 9 }]));
});
test('projection uses dated observations, rejects resets, missing days and expired credit', () => {
  const first = { day: '2026-12-27', remaining: 99, expiry: '2027-12-24' };
  const last = { ...first, day: '2026-12-29', remaining: 98 };
  assert.deepEqual(forecast(first, last, '2027-01-01'), {
    perDay: 0.5,
    remaining: 96.5,
    days: 2,
    ahead: 3,
  });
  assert.equal(forecast(first, first, '2027-01-01'), null);
  assert.equal(
    forecast(first, { ...last, remaining: 100 }, '2027-01-01'),
    null,
  );
  assert.equal(forecast(first, last, '2028-01-01'), null);
});

import { normalize } from './portals.mjs';
test('shared quotas counted once and credit kept separate from monthly cost', () => {
  const entry = {
    app: 'shared',
    env: 'all',
    key: 'render_hours_percent',
    used: 350,
    limit: 500,
  };
  assert.equal(normalize([entry])[0].value, 70);
  assert.throws(() => normalize([entry, entry]));
  assert.throws(() => normalize([{ ...entry, env: 'pp' }]));
  assert.throws(() => normalize([{ ...entry, limit: null }]));
  assert.throws(() => normalize([{ ...entry, key: 'azure_cost_eur' }]));
  assert.equal(
    normalize([
      { app: 'back', env: 'dev', key: 'azure_cost_eur', used: 0.5 },
    ])[0].value,
    0.5,
  );
});

test('only explicit Azure VM states are recorded and only for DEV', () => {
  const vm = { app: 'back', env: 'dev', key: 'vm_running' };
  for (const used of [0, 1])
    assert.equal(normalize([{ ...vm, used }])[0].value, used);
  for (const used of [null, 2, false, '0', undefined])
    assert.throws(() => normalize([{ ...vm, used }]));
  assert.throws(() => normalize([{ ...vm, used: 1, env: 'prod' }]));
});
