import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fixtures = 'tests/ci/fixtures';
const cwd = mkdtempSync(join(tmpdir(), 'epolia-pp-'));
const reports = join(cwd, 'pp-checks');
const script = resolve('scripts/simulate-pp-check.mjs');
const inventory = readFileSync(join(fixtures, 'api-deployments.json'), 'utf8');
const samples = JSON.parse(
  readFileSync(join(fixtures, 'pp-checks.json'), 'utf8'),
);

beforeAll(() => {
  mkdirSync(join(cwd, fixtures), { recursive: true });
  mkdirSync(reports);
  writeFileSync(join(cwd, fixtures, 'api-deployments.json'), inventory);
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(...args: string[]) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { RUNNER_TEMP: cwd },
    encoding: 'utf8',
  });
}

function check(client: string, changes = {}, version = '0.2.0') {
  const file = join(cwd, fixtures, 'pp-checks.json');
  const data = JSON.stringify({ ...samples, ...changes });
  writeFileSync(file, data);
  const previous = new Set(readdirSync(reports));
  const result = run(client, version);
  const created = readdirSync(reports).filter((name) => !previous.has(name));
  expect(created).toHaveLength(1);
  const raw = readFileSync(join(reports, created[0]), 'utf8');
  const report = JSON.parse(raw);
  if (report.reason === 'DEV API changed during the test') {
    expect(result.stdout).toContain(
      'Relancez seulement le test PP, sans redéployer.',
    );
  }
  expect(result.status).toBe(report.status === 'passed' ? 0 : 1);
  expect(result.stdout + result.stderr + raw).not.toContain('private-marker');
  expect(readFileSync(file, 'utf8')).toBe(data);
  expect(
    readFileSync(join(cwd, fixtures, 'api-deployments.json'), 'utf8'),
  ).toBe(inventory);
  expect(readdirSync(cwd).sort()).toEqual(['pp-checks', 'tests']);
  return report;
}

it.each([
  ['Front', 'Admin', 'directory'],
  ['Admin', 'Front', 'verifications via Admin server'],
])('checks only %s PP on the shared DEV API', (client, other, read) => {
  const report = check(client, { [other]: null });
  expect(report).toMatchObject({
    client,
    version: '0.2.0',
    status: 'passed',
    simulation: true,
    read,
    expected: samples.before,
    before: samples.before,
    after: samples.after,
  });
  expect(report).not.toHaveProperty('account');
});

it.each([
  { commit: 'a'.repeat(40) },
  { digest: 'sha256:' + 'c'.repeat(64) },
  { version: 'test-photo' },
  { lastRun: 1 },
])('invalidates a changed API %p and keeps both observations', (change) => {
  const after = { ...samples.after, ...change };
  expect(check('Front', { after })).toMatchObject({
    status: 'invalid',
    before: samples.before,
    after,
    reason: 'DEV API changed during the test',
  });
});

it('retains the invalid report when the user runs the test again', () => {
  const count = readdirSync(reports).length;
  expect(check('Admin', { after: null }).status).toBe('invalid');
  expect(check('Admin').status).toBe('passed');
  expect(readdirSync(reports)).toHaveLength(count + 2);
});

it.each([
  { before: { ...samples.before, version: 'test-other' } },
  { before: { ...samples.before, commit: 'private-marker' } },
  { before: null },
  { before: { ...samples.before, version: 'v1.0.0' } },
  { Front: { ...samples.Front, account: samples.Admin.account } },
  { Front: { ...samples.Front, directory: null } },
  { Front: { ...samples.Front, version: '0.1.0' } },
])('rejects unusable Front evidence %p', (changes) => {
  const report = check('Front', changes);
  expect(report.status).toBe('invalid');
  expect(report).not.toHaveProperty('read');
});

it('rejects an incompatible client before the account check', () => {
  expect(check('Front', {}, '0.3.0').reason).toContain(
    'requires directory.filters',
  );
});

it('cannot use a Front account or an unavailable queue for Admin', () => {
  for (const changes of [
    { account: samples.Front.account },
    { verifications: null },
  ]) {
    expect(
      check('Admin', { Admin: { ...samples.Admin, ...changes } }).status,
    ).toBe('invalid');
  }
});

it('rejects any other target or extra deployment arguments', () => {
  for (const args of [
    ['prod', '0.2.0'],
    ['Front', '0.2.0', 'apply'],
  ]) {
    expect(run(...args).status).toBe(1);
  }
});
