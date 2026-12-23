import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkClient } from './release-compatibility.mjs';
import { identifyTag } from './resolve-release-tag.mjs';

const apiChanged = 'DEV API changed during the test';

function fixture(name) {
  return JSON.parse(readFileSync('tests/ci/fixtures/' + name, 'utf8'));
}

function apiReference({ version, commit, digest, lastRun } = {}) {
  assert(identifyTag(version).target === 'test', 'Expected the DEV API');
  assert(
    typeof commit === 'string' &&
      /^[a-f0-9]{40}$/.test(commit) &&
      typeof digest === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(digest) &&
      Number.isSafeInteger(lastRun) &&
      lastRun >= 0,
    'Incomplete API reference',
  );
  return { version, commit, digest, lastRun };
}

function checkRead(client, sample) {
  const front = client === 'Front';
  const { account } = sample;
  assert(
    account?.id === (front ? 'pp-customer' : 'pp-reviewer') &&
      account.emailVerified === true &&
      isDeepStrictEqual(account.roles, [front ? 'CUSTOMER' : 'ADMIN']),
    'Invalid PP test account',
  );
  // The fictitious Admin server reads the review queue on behalf of its client.
  const page = front ? sample.directory : sample.verifications;
  assert(
    Array.isArray(page?.items) &&
      page.items.length === 0 &&
      page.nextCursor === null,
    'Unexpected response for the empty test page',
  );
  return front ? 'directory' : 'verifications via Admin server';
}

function rehearse(client, version) {
  const report = { simulation: true, client, version, status: 'invalid' };
  try {
    const { test: api, requirements } = fixture('api-deployments.json');
    const checks = fixture('pp-checks.json');
    assert(
      api?.costInCents === 0 && api.simulation?.database === 'dev',
      'Expected the shared DEV environment',
    );
    report.expected = apiReference(api);
    report.before = apiReference(checks.before);
    assert(
      isDeepStrictEqual(report.before, report.expected),
      'Unexpected API at start',
    );
    checkClient(client, version, requirements, api.capabilities);
    const sample = checks[client];
    assert(sample?.version === version, 'Unexpected PP interface version');
    try {
      assert(api.simulation.health?.status === 'ok', 'DEV API unavailable');
      report.read = checkRead(client, sample);
    } finally {
      report.after = apiReference(fixture('pp-checks.json').after);
    }
    assert(isDeepStrictEqual(report.before, report.after), apiChanged);
    report.status = 'passed';
  } catch (error) {
    report.reason =
      error instanceof assert.AssertionError
        ? error.message
        : 'Missing or invalid simulation data';
  }
  return report;
}

const [client, version, ...extra] = process.argv.slice(2);
if (
  !['Front', 'Admin'].includes(client) ||
  !/^\d+\.\d+\.\d+$/.test(version) ||
  extra.length
) {
  console.error('Usage: node scripts/simulate-pp-check.mjs Front|Admin x.y.z');
  process.exitCode = 1;
} else {
  const report = rehearse(client, version);
  const directory = join(process.env.RUNNER_TEMP || '.cache', 'pp-checks');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, client + '-' + randomUUID() + '.json');
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  const passed = report.status === 'passed';
  console.log(
    'Simulation PP',
    client,
    version,
    passed ? 'Test réussi' : 'Test à refaire',
  );
  if (report.reason === apiChanged) {
    console.log(
      'Le Back DEV a changé. Relancez seulement le test PP, sans redéployer.',
    );
  }
  console.log('Rapport', path);
  if (!passed) process.exitCode = 1;
}
