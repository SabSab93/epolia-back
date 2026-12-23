import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkClients, webClients } from './release-compatibility.mjs';
import { devCandidate } from './simulate-dev-apply.mjs';

function readRunFile(name) {
  return JSON.parse(readFileSync(join(process.env.RUNNER_TEMP, name), 'utf8'));
}

function rehearse(target, name, version, mode, ...extra) {
  assert(webClients(target).includes(name), 'Unknown client for this target');
  assert(
    !extra.length && (mode === undefined || mode === '--after-api'),
    'Unexpected arguments',
  );
  const inventory = JSON.parse(
    readFileSync('tests/ci/fixtures/api-deployments.json', 'utf8'),
  );
  const current = inventory[target];
  assert(current?.costInCents === 0, 'Unknown or paid operation');
  const api = target === 'test' ? 'DEV API (shared by DEV and PP)' : 'PROD API';
  console.log('Simulation only.', api, 'Requested client:', name, version);
  const { requirements } = inventory;
  let active = checkClients(
    target,
    current,
    requirements,
    current.capabilities,
  );
  const previous = current.clients[name];
  console.log('Rollback: API', current.version, current.digest, name, previous);

  if (mode === '--after-api') {
    assert(target === 'test', 'Only the shared DEV API supports --after-api');
    const plan = readRunFile('api-deployment-plan.json');
    const result = readRunFile('api-dev-result.json');
    assert(
      plan.target === target &&
        isDeepStrictEqual(plan.current, current) &&
        isDeepStrictEqual(result, { ...devCandidate(plan), verified: true }) &&
        /^ghcr\.io\/sabsab93\/epolia-back@sha256:[a-f0-9]{64}$/.test(
          result.image,
        ),
      'Expected a verified DEV API switch matching this plan',
    );
    current.version = result.tag;
    current.commit = result.commit;
    current.digest = result.image.split('@')[1];
    current.capabilities = result.capabilities;
    active = checkClients(target, current, requirements, current.capabilities);
  }

  console.log(
    'API in service:',
    api,
    current.version,
    current.commit,
    current.digest,
  );
  try {
    const requested = {
      ...current,
      clients: { ...current.clients, [name]: version },
    };
    const clients = checkClients(
      target,
      requested,
      requirements,
      current.capabilities,
    );
    const served = current.simulation?.clientServed;
    if (served !== 'requested' && served !== 'previous') {
      active = null;
      assert.fail('Unknown served client');
    }
    assert(served === 'requested', 'Client delivery failed');
    active = clients;
  } catch (error) {
    if (mode) console.error('Partial delivery. Verified API stays in service.');
    throw error;
  } finally {
    console.log('Clients in service:', active?.join(', ') ?? 'unverified');
  }
}

try {
  rehearse(...process.argv.slice(2));
} catch (error) {
  const reason =
    error instanceof assert.AssertionError
      ? error.message
      : 'Missing or invalid simulation data';
  console.error('Simulation blocked:', reason, 'No automatic rollback.');
  process.exitCode = 1;
}
