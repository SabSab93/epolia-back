import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { identifyTag } from './resolve-release-tag.mjs';

const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function webClients(target) {
  assert(target === 'test' || target === 'prod', 'Unknown API target');
  return target === 'test' ? ['DEV', 'PP', 'Admin'] : ['Front', 'Admin'];
}

export function checkClient(name, release, requirements, capabilities) {
  assert(Array.isArray(capabilities), 'Unknown API capabilities');
  const site = name === 'DEV' || name === 'PP';
  const product = site ? 'Front' : name;
  assert(
    typeof release === 'string' && version.test(release),
    'Missing client version',
  );
  const label = (site ? 'Front ' : '') + name + ' ' + release;
  const required = requirements?.[product]?.[release];
  assert(
    Array.isArray(required) &&
      required.length &&
      required.every(
        (item) => typeof item === 'string' && /^[a-z][a-z0-9.-]*$/.test(item),
      ),
    'Unknown requirements for ' + label,
  );
  for (const feature of required) {
    assert(capabilities.includes(feature), label + ' requires ' + feature);
  }
  return label + ' (' + required.join(', ') + ')';
}

// Both web sites use the same Front contract, possibly at different versions.
export function checkClients(target, current, requirements, capabilities) {
  assert(identifyTag(current.version).target === target, 'Wrong API target');
  assert(
    /^[a-f0-9]{40}$/.test(current.commit) &&
      /^sha256:[a-f0-9]{64}$/.test(current.digest),
    'Missing rollback reference',
  );
  const { installedMobile } = current;
  assert(
    Array.isArray(installedMobile) && installedMobile.length,
    'Missing installed mobile versions',
  );

  const check = (name, release) =>
    checkClient(name, release, requirements, capabilities);
  return [
    ...webClients(target).map((name) => check(name, current.clients?.[name])),
    ...installedMobile.map((release) => check('Mobile', release)),
  ];
}

export function checkRead(client, sample) {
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
