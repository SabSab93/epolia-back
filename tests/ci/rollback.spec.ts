import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'rollback-'));
let id: string;
let directory: string;
const read = (file = 'state.json') =>
  JSON.parse(readFileSync(join(directory, file), 'utf8'));
const edit = (changes: object) =>
  writeFileSync(
    join(directory, 'state.json'),
    JSON.stringify({ ...read(), ...changes }),
  );

function run(...args: string[]) {
  return spawnSync(
    process.execPath,
    ['scripts/simulate-rollback.mjs', ...args],
    {
      env: { RUNNER_TEMP: root },
      encoding: 'utf8',
    },
  );
}
beforeEach(() => {
  id = run('start').stdout.match(/Session: (.*)/)![1];
  directory = join(root, 'rollback', id);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function plan(name: string) {
  const result = run('plan', id, name);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Execute Plan');
  return result.stdout.match(/--confirm (\w+)/)![1];
}
function restore(name: string, token = plan(name)) {
  const result = run('apply', id, name, '--confirm', token);
  expect(result.status).toBe(0);
  return result.stdout;
}

it('blocks the server until the dependent client is restored, then tests both sites and Admin', () => {
  const { active, incident } = read();
  expect(incident).toMatchObject({ health: 'ok', status: 500 });
  expect(run('plan', id, 'api-pp').status).toBe(1);
  expect(run('plan', id, 'api-test').stderr).toContain(
    'requires directory.filters',
  );
  restore('front-dev');
  const output = restore('api-test');
  for (const key of ['front-dev', 'front-pp', 'admin-dev', 'admin-pp'])
    expect(output).toContain(key);
  expect(read().active['api-test'].tag).toBe('v0.0.1-rc0');
  expect(read().active['api-prod']).toEqual(active['api-prod']);
  expect(read().test).toEqual({
    complete: true,
    columns: true,
    schema: active['api-test'].schema,
  });
});

it.each(['admin-dev', 'front-pp', 'admin-pp'])(
  'changes only %s and rejects replay',
  (name) => {
    const before = read().active;
    const token = plan(name);
    restore(name, token);
    const after = read().active;
    expect(after[name].version).toBe('0.1.0');
    expect({ ...after, [name]: before[name] }).toEqual(before);
    expect(run('apply', id, name, '--confirm', token).status).toBe(1);
  },
);

it('requires a new manual confirmation for every PROD simulation', () => {
  restore('front-prod');
  expect(run('plan', id, 'api-prod').stderr).toContain(
    'requires verifications.renewals',
  );
  restore('admin-prod');
  const key = plan('api-prod');
  expect(run('apply', id, 'api-prod', key).status).toBe(1);
  expect(read().active['api-prod'].tag).toBe('v0.0.2');
  restore('api-prod', key);
});

it.each([
  { permission: 'read' },
  { permission: null },
  { artifacts: {} },
  { test: { schema: 'changed', complete: true, columns: true } },
  { test: { complete: false } },
  { active: {} },
  { checks: {} },
])('rejects changed evidence before switching: %p', (changes) => {
  const key = plan('front-pp');
  edit(changes);
  const before = read();
  expect(run('apply', id, 'front-pp', '--confirm', key).status).toBe(1);
  expect(read()).toEqual(before);
});

it('rejects an unavailable build and a different target even with a valid token', () => {
  const key = plan('admin-dev');
  expect(run('apply', id, 'admin-pp', '--confirm', key).status).toBe(1);
  const { artifacts } = read();
  artifacts['admin-dev'].validated = false;
  edit({ artifacts });
  expect(run('plan', id, 'admin-dev').stderr).toContain(
    'Missing validated artifact',
  );
});

it.each(['directory', 'admin-pp', 'ppChanged', 'served'])(
  'retains failed checks after switching: %s',
  (failure) => {
    const { checks } = read();
    if (failure === 'served') edit({ served: 'unknown' });
    else if (failure === 'ppChanged') edit({ ppChanged: true });
    else edit({ checks: { ...checks, [failure]: false } });
    const key = plan('admin-dev');
    const result = run('apply', id, 'admin-dev', '--confirm', key);
    expect(result.status).toBe(1);
    const reports = readdirSync(directory).map((file) => read(file));
    expect(reports.some((report) => report.status === 'unverified')).toBe(true);
    if (failure === 'ppChanged') expect(result.stderr).toContain('Repeat PP');
    if (failure !== 'served')
      expect(read().active['admin-dev'].version).toBe('0.1.0');
  },
);

it('repeats PP checks against the restored version without another switch', () => {
  restore('front-dev');
  edit({ ppChanged: true });
  const key = plan('api-test');
  expect(run('apply', id, 'api-test', '--confirm', key).stderr).toContain(
    'Repeat PP',
  );
  edit({ ppChanged: false });
  const before = read();
  expect(run('check', id, 'api-test').status).toBe(0);
  expect(read()).toEqual(before);
  const reports = readdirSync(directory).map((file) => read(file));
  expect(reports.some((r) => r.pp?.repeat)).toBe(true);
  expect(reports.some((r) => r.pp?.after?.tag === 'v0.0.1-rc0')).toBe(true);
});

it('rejects a stale PP sample and a later incompatible schema on check', () => {
  const { ppSamples } = read();
  ppSamples.Front['0.1.0'] = ppSamples.Front['0.2.0'];
  edit({ ppSamples });
  const key = plan('front-pp');
  expect(run('apply', id, 'front-pp', '--confirm', key).stderr).toContain(
    'Missing PP evidence',
  );
  edit({ test: { ...read().test, complete: false } });
  expect(run('check', id, 'front-pp').stderr).toContain(
    'Incompatible database',
  );
});

it('rechecks all clients on a repeat without switching again', () => {
  const { active } = read();
  restore('front-dev');
  restore('api-test');
  edit({ active: { ...read().active, 'front-dev': active['front-dev'] } });
  expect(run('check', id, 'api-test').stderr).toContain(
    'requires directory.filters',
  );
});
