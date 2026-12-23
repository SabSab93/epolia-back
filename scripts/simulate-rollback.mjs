import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { checkClient, checkRead } from './release-compatibility.mjs';
import { identifyTag } from './resolve-release-tag.mjs';

const root = join(process.env.RUNNER_TEMP || '.cache', 'rollback');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
const inventory = read('tests/ci/fixtures/api-deployments.json');
const samples = read('tests/ci/fixtures/pp-checks.json');
const hash = (data) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
const repos = { api: 'epolia-back', front: 'epolia-front', admin: 'epolia' };
const schema = '388c8b23b29e5a4623456aec0f3946a89c14a6e1';

// These are fictitious deployment receipts, not a list of tags sorted by version.
function receipts() {
  const versions = {};
  for (const target of ['test', 'prod']) {
    const dev = target === 'test';
    const base = inventory[target];
    const api = 'api-' + target;
    const active = {
      tag: dev ? 'v0.0.2-rc0' : 'v0.0.2',
      commit: '7bc5824a52b0a701e2479a70e1044db139fb2424',
      digest: 'sha256:' + hash(api),
      capabilities: dev
        ? base.simulation.candidateCapabilities
        : [...base.simulation.candidateCapabilities, 'verifications.renewals'],
      schema,
    };
    const previous = {
      tag: base.version,
      commit: base.commit,
      digest: base.digest,
      capabilities: base.capabilities,
      schema,
    };
    versions[api] = { active, previous };
    for (const site of dev ? ['dev', 'pp'] : ['prod']) {
      for (const app of ['front', 'admin']) {
        const name = app + '-' + site;
        const release = (version) => {
          const tag =
            site === 'prod'
              ? 'v' + version
              : name === 'front-dev'
                ? 'dev-228-rc' + (version === '0.1.0' ? '0' : '1')
                : site + '-v' + version + '-rc0';
          const commit = hash([name, tag]).slice(0, 40);
          return {
            tag,
            version,
            commit,
            digest: 'sha256:' + hash([name, commit]),
          };
        };
        const current = name === 'front-dev' ? '0.3.0' : '0.2.0';
        versions[name] = {
          active: release(current),
          previous: release('0.1.0'),
        };
      }
    }
  }
  return versions;
}
const releases = receipts();

function start() {
  const id = randomUUID();
  const directory = join(root, id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const active = {};
  const artifacts = {};
  for (const [name, { active: current, previous }] of Object.entries(
    releases,
  )) {
    active[name] = current;
    artifacts[name] = { digest: previous.digest, validated: true };
  }
  write(join(directory, 'state.json'), {
    active,
    artifacts,
    permission: 'write',
    test: { schema, complete: true, columns: true },
    prod: { schema, complete: true, columns: true },
    checks: {
      health: 'ok',
      directory: 200,
      account: true,
      'front-dev': true,
      'admin-dev': true,
      'front-pp': true,
      'admin-pp': true,
      'front-prod': true,
      'admin-prod': true,
    },
    incident: { site: 'front-dev', status: 500, health: 'ok' },
    served: 'requested',
    ppSamples: Object.fromEntries(
      ['Front', 'Admin'].map((product) => [
        product,
        {
          '0.1.0': { ...samples[product], version: '0.1.0' },
          '0.2.0': samples[product],
        },
      ]),
    ),
    ppChanged: false,
  });
  console.log(
    'Simulation only. Incident after delivery: Front DEV returned HTTP 500 despite healthy API.',
  );
  console.log('Session:', id);
  console.log('Targets:', Object.keys(releases).join(', '));
}

function plan(state, name) {
  assert(Object.hasOwn(releases, name), 'Unknown target');
  const [app, site] = name.split('-');
  const target = site === 'prod' ? 'prod' : 'test';
  const { active, previous } = releases[name];
  assert(
    ['admin', 'write'].includes(state.permission),
    'Write access required',
  );
  assert.deepEqual(state.active[name], active, 'Release is no longer active');
  assert.deepEqual(
    state.artifacts[name],
    { digest: previous.digest, validated: true },
    'Missing validated artifact',
  );
  assert(
    /^sha256:[0-9a-f]{64}$/.test(previous.digest) &&
      /^[a-f0-9]{40}$/.test(previous.commit) &&
      active.commit !== previous.commit &&
      active.digest !== previous.digest,
    'Invalid previous release',
  );
  const next = { ...state.active, [name]: previous };
  const { api, clients } = compatible(state, target, next);
  const features = (r) =>
    app === 'api'
      ? r.capabilities
      : inventory.requirements[app === 'front' ? 'Front' : 'Admin'][r.version];
  return {
    repository: 'SabSab93/' + repos[app],
    name,
    active,
    previous,
    api: api.tag,
    clients,
    removed: features(active).filter(
      (feature) => !features(previous).includes(feature),
    ),
    incident: state.incident,
    database: 'unchanged',
    cost: 0,
  };
}

function compatible(state, target, next) {
  const base = inventory[target];
  assert(
    base.costInCents === 0 &&
      (target === 'test'
        ? base.simulation.database === 'dev'
        : base.simulation.backup === 'ready'),
    'Unknown target, cost or backup',
  );
  const api = next['api-' + target];
  const known = releases['api-' + target];
  assert(
    [known.active, known.previous].some((r) => hash(r) === hash(api)),
    'Unknown API build',
  );
  assert(identifyTag(api.tag).target === target, 'Unexpected API');
  const db = state[target];
  assert(
    db.complete === true &&
      db.columns === true &&
      db.schema === schema &&
      api.schema === db.schema,
    'Incompatible database. No migration or restore allowed.',
  );
  const clients = [];
  for (const env of target === 'test' ? ['dev', 'pp'] : ['prod']) {
    for (const product of ['Front', 'Admin']) {
      const key = product.toLowerCase() + '-' + env;
      const client = next[key];
      assert(
        [releases[key].active, releases[key].previous].some(
          (r) => hash(r) === hash(client),
        ),
        'Unknown client build',
      );
      clients.push(
        env +
          ' ' +
          checkClient(
            product,
            client.version,
            inventory.requirements,
            api.capabilities,
          ),
      );
    }
  }
  assert(base.installedMobile?.length, 'Unknown installed applications');
  for (const version of base.installedMobile)
    clients.push(
      checkClient('Mobile', version, inventory.requirements, api.capabilities),
    );
  return { api, clients };
}

function verify(state, name, report) {
  const { checks } = state;
  assert.deepEqual(
    state.active[name],
    releases[name].previous,
    'Rollback not observed',
  );
  assert(state.served === 'requested', 'Restored build not observed');
  assert(
    checks.health === 'ok' &&
      checks.directory === 200 &&
      checks.account === true,
    'API smoke test failed',
  );
  report.verified = ['health', 'directory', 'account'];
  const prod = name.endsWith('-prod');
  compatible(state, prod ? 'prod' : 'test', state.active);
  for (const env of prod ? ['prod'] : ['dev', 'pp']) {
    for (const product of ['Front', 'Admin']) {
      const key = product.toLowerCase() + '-' + env;
      assert(checks[key] === true, 'Failed check: ' + key);
      if (env === 'pp') {
        const version = state.active[key].version;
        const sample = state.ppSamples[product][version];
        assert(
          sample?.version === version,
          'Missing PP evidence for ' + key + ' ' + version,
        );
        checkRead(product, sample);
      }
      report.verified.push(key + ' ' + state.active[key].tag);
    }
  }
  if (!prod) {
    report.pp = {
      before: state.active['api-test'],
      after: state.ppChanged === false ? state.active['api-test'] : null,
      repeat: state.ppChanged !== false,
    };
    assert(
      !report.pp.repeat,
      'API changed. Repeat PP checks without redeploying.',
    );
  }
}

function run(step, id, name, confirm, token, ...extra) {
  if (step === 'start' && !id) return start();
  assert(
    /^[a-f0-9-]{36}$/.test(id) && !extra.length,
    'Invalid session or arguments',
  );
  const dir = join(root, id);
  const path = join(dir, 'state.json');
  const lock = join(dir, 'busy');
  write(lock, step);
  const report = { simulation: true, step, name, status: 'blocked' };
  try {
    const state = read(path);
    if (step === 'check') {
      assert(
        Object.hasOwn(releases, name) && !confirm && !token,
        'Unknown check',
      );
      report.status = 'unverified';
      verify(state, name, report);
      report.status = 'verified';
      console.log('Verified without redeploying', report.verified.join(', '));
      return;
    }
    const change = plan(state, name);
    report.change = change;
    const key = hash({ id, change, state, inventory, samples });
    const snapshot = join(dir, key + '.plan.json');
    if (step === 'plan') {
      assert(!confirm && !token, 'Review the plan before confirming');
      console.log(
        'Execute Plan (simulation only)',
        JSON.stringify(change, null, 2),
      );
      if (!existsSync(snapshot)) write(snapshot, change);
      else assert.deepEqual(read(snapshot), change, 'Plan changed');
      console.log(
        'node scripts/simulate-rollback.mjs apply',
        id,
        name,
        '--confirm',
        key,
      );
      report.status = 'planned';
      return;
    }
    assert(
      step === 'apply' && confirm === '--confirm' && token === key,
      'Missing confirmation or stale plan',
    );
    assert.deepEqual(read(snapshot), change, 'Plan changed');
    renameSync(snapshot, join(dir, key + '.used.json'));
    console.log('Execute Apply (simulation only)', name, change.previous.tag);
    // Keep an unverified switch visible if a later probe fails.
    report.status = 'unverified';
    if (state.served === 'requested') state.active[name] = change.previous;
    else delete state.active[name];
    write(path + '.new', state);
    renameSync(path + '.new', path);
    verify(state, name, report);
    report.status = 'verified';
    console.log('Verified', report.verified.join(', '));
  } catch (error) {
    report.reason =
      error instanceof assert.AssertionError
        ? error.message
        : 'Missing or invalid rehearsal data';
    throw new Error(report.reason);
  } finally {
    unlinkSync(lock);
    write(join(dir, randomUUID() + '.json'), report);
  }
}
try {
  run(...process.argv.slice(2));
} catch (error) {
  console.error('Simulation stopped.', error.message, 'No automatic rollback.');
  process.exitCode = 1;
}
