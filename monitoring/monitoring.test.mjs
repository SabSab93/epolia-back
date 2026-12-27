// Offline acceptance examples for Back #255. No network or provider credentials.
import assert from 'node:assert/strict';
import test from 'node:test';

import { dashboard, report } from './dashboard.mjs';
import { rehearsal } from './alerts.mjs';

test('normal inactivity, DEV closure and active scans stay quiet', () => {
  const check = rehearsal();
  const av = { env: 'DEV', service: 'ClamAV', kind: 'running' };
  for (const state of ['sleep', 'closed', 'unknown'])
    assert.equal(check({ ...av, state }), undefined);
  assert.equal(
    check({ ...av, state: 'running', idleMinutes: 10, scanning: false }),
    undefined,
  );
  assert.equal(check({ ...av, state: 'running', idleMinutes: 13 }), undefined);
  assert.equal(
    check({ ...av, state: 'running', idleMinutes: 13, scanning: true }),
    undefined,
  );
  assert.match(
    check({ ...av, state: 'running', idleMinutes: 13, scanning: false }),
    /Arrêt à vérifier/,
  );
  assert.match(check({ ...av, state: 'sleep' }), /Retour à la normale/);
});

test('quota crossings, repeats, missing values and recovery', () => {
  const check = rehearsal();
  const quota = (used) =>
    check({ env: 'DEV', service: 'Azure', kind: 'quota', used, limit: 100 });
  assert.equal(quota(69), undefined);
  assert.match(quota(70), /70 %/);
  assert.equal(quota(85), undefined);
  assert.match(quota(90), /90 %/);
  assert.equal(quota(null), undefined);
  assert.equal(quota(91), undefined);
  assert.match(quota(63), /Retour à la normale/);
  assert.equal(quota(61), undefined);
});

test('the PP Front shares one DEV API incident while PROD remains independent', () => {
  const check = rehearsal();
  const issue = { service: 'Render', kind: 'incident', state: 'failed' };
  assert.match(check({ ...issue, env: 'PP' }), /DEV · Render/);
  assert.equal(check({ ...issue, env: 'DEV' }), undefined);
  assert.match(check({ ...issue, env: 'PROD' }), /PROD · Render/);
  assert.equal(check({ ...issue, env: 'PROD', state: 'sleep' }), undefined);
  assert.match(
    check({ ...issue, env: 'DEV', state: 'healthy' }),
    /Retour à la normale/,
  );
});

test('a failed delivery can be retried without copying raw fields', () => {
  const check = rehearsal();
  const issue = {
    env: 'DEV',
    service: 'Supabase',
    kind: 'retention',
    state: 'failed',
    extra: 'raw-example@example.invalid',
    file: 'example.pdf',
    token: 'example-token',
  };
  assert.match(check(issue, false), /Échec/);
  assert.equal(
    check(issue),
    'DEV · Supabase · retention · Incident · Contrôler la file de suppression. · https://tinyvan3468.grafana.net/d/epolia-back/epolia-back',
  );
  assert.equal(check(issue), undefined);
  assert.match(check({ ...issue, state: 'healthy' }), /Retour à la normale/);
});

test('keeps daily history, shares the API once and refuses conflicting samples', () => {
  const reading = {
    day: '2026-12-24',
    env: 'DEV',
    metric: 'renderHours',
    used: 72,
    limit: 100,
  };
  const pp = { ...reading, env: 'PP' };
  const csv = report([reading, pp, { ...reading, day: '2026-12-25' }]);
  assert.equal(csv.trim().split('\n').length, 3);
  assert.match(csv.split('\n')[1], /2026-12-25,DEV,Render/);
  assert.throws(() => report([reading, { ...pp, used: 73 }]));
  assert.throws(() => report([{ ...reading, day: '2026-02-31' }]));
});

test('dashboard rejects free text, excludes extra fields and displays missing data', () => {
  const row = {
    day: '2026-12-24',
    env: 'DEV',
    metric: 'storage',
    used: null,
    limit: 100,
    email: 'private@example.invalid',
  };
  const json = JSON.stringify(dashboard([row]));
  assert.doesNotMatch(json, /private|example.invalid|https?:|@/);
  assert.match(json, /Indisponible/);
  assert.throws(() => report([{ ...row, metric: '=unsafe' }]));
  assert.throws(() => report([{ ...row, env: 'person' }]));
  assert.match(report([{ ...row, used: 0 }]), /100.00,OK/);
});

test('independent thresholds, no warning on the way down and no false recovery', () => {
  const check = rehearsal();
  const quota = {
    env: 'DEV',
    service: 'Supabase',
    kind: 'quota',
    used: 90,
    limit: 100,
  };
  assert.match(check({ ...quota, resource: 'storage' }), /90 %/);
  assert.match(check({ ...quota, resource: 'database' }), /90 %/);
  assert.equal(check({ ...quota, resource: 'database', used: 78 }), undefined);
  assert.equal(check({ ...quota, resource: 'database', used: NaN }), undefined);
  assert.match(check({ ...quota, resource: 'database', used: 64 }), /Retour/);
  assert.equal(check({ ...quota, resource: 'storage' }), undefined);
  assert.equal(
    check({ ...quota, resource: 'https://example.invalid' }),
    undefined,
  );
});
