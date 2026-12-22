import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'epolia-tags-'));
const eventFile = join(cwd, 'push.json');
const output = join(cwd, 'output');
const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
const script = resolve('scripts/resolve-release-tag.mjs');
let main: string;
let feature: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

beforeAll(() => {
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('commit', '--allow-empty', '-qm', 'main');
  main = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', main);
  git('commit', '--allow-empty', '-qm', 'feature');
  feature = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/feat/221-test', feature);
  git('commit', '--allow-empty', '-qm', 'local only');
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(tag: string, commit: string, changes = {}, eventName = 'push') {
  const event = {
    ref: `refs/tags/${tag}`,
    after: commit,
    created: true,
    deleted: false,
    forced: false,
    ...changes,
  };
  writeFileSync(eventFile, JSON.stringify(event));
  writeFileSync(output, '');
  const result = spawnSync(process.execPath, [script], {
    cwd,
    env: {
      ...env,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: eventFile,
      GITHUB_REF: event.ref,
      GITHUB_SHA: commit,
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  return { status: result.status, outputs: readFileSync(output, 'utf8') };
}

const rejected = { status: 1, outputs: '' };

it.each([0, 1])('identifies feature candidate rc%i by its issue', (rc) => {
  const tag = `dev-221-rc${rc}`;
  git('tag', tag, feature);
  expect(run(tag, feature)).toEqual({
    status: 0,
    outputs: `target=dev\nissue=221\nrc=${rc}\ncommit=${feature}\n`,
  });
});

it('allows an annotated PP tag on main without any prior DEV tag for the commit', () => {
  const tag = 'pp-v2.3.4-rc0';
  git('tag', '-a', tag, '-m', 'candidate', main);
  expect(run(tag, main, { after: git('rev-parse', tag) })).toEqual({
    status: 0,
    outputs: `target=pp\nversion=v2.3.4\nrc=0\ncommit=${main}\n`,
  });
});

it('rejects a stable tag on main with a matching PP tag but no release branch', () => {
  git('tag', 'pp-v1.0.0-rc0', main);
  git('tag', 'v1.0.0', main);
  expect(run('v1.0.0', main)).toEqual(rejected);
});

it('requires a matching PP tag and the exact release tip, even before merging into main', () => {
  git('tag', 'v3.0.0', feature);
  git('update-ref', 'refs/remotes/origin/release/v3.0.0', main);
  git('tag', 'pp-v3.0.0-rc0', main);
  git('tag', 'pp-v3.0.1-rc0', feature);
  git('tag', 'pp-v3.0.0-rcX', feature);
  expect(run('v3.0.0', feature)).toEqual(rejected);
  git('update-ref', 'refs/remotes/origin/release/v3.0.0', feature);
  expect(run('v3.0.0', feature)).toEqual(rejected);
  git('tag', '-a', 'pp-v3.0.0-rc1', '-m', 'candidate', feature);
  expect(run('v3.0.0', feature)).toEqual({
    status: 0,
    outputs: `target=prod\nversion=v3.0.0\ncommit=${feature}\n`,
  });
  git('update-ref', 'refs/remotes/origin/release/v3.0.0', main);
  expect(run('v3.0.0', feature)).toEqual(rejected);
});

it.each([
  'Dev-222-rc0',
  'dev-223-RC1',
  'dev-v2.3.4-rc0',
  'dev-221',
  'dev-0-rc0',
  'dev-221-rc01',
  'pp-v2.3.4',
  'pp-v2.3.4-rc',
  'pp-v2x3x4-rc1',
  'v2.3.4-rc0',
  'prod-v2.3.4',
  'v02.3.4',
  'folder/v2.3.4',
])('rejects the existing but invalid tag %s', (tag) => {
  git('tag', tag, feature);
  expect(run(tag, feature)).toEqual(rejected);
});

it('rejects branch events, releases, updates, deletions and mismatched commits', () => {
  const tag = 'dev-221-rc2';
  git('tag', tag, feature);
  git('branch', tag, main);
  expect(run(tag, main, { ref: `refs/heads/${tag}` })).toEqual(rejected);
  expect(run(tag, feature, {}, 'release')).toEqual(rejected);
  expect(run(tag, feature, { created: false })).toEqual(rejected);
  expect(run(tag, feature, { forced: true })).toEqual(rejected);
  expect(run(tag, feature, { deleted: true })).toEqual(rejected);
  expect(run(tag, main)).toEqual(rejected);
  expect(run(tag, feature, { after: main })).toEqual(rejected);
  git('tag', '-d', tag);
  expect(run(tag, feature)).toEqual(rejected);
});

it('rejects commits missing from all branches of the origin repository', () => {
  const local = git('rev-parse', 'HEAD');
  git('tag', 'pp-v1.2.3-rc0', local);
  expect(run('pp-v1.2.3-rc0', local)).toEqual(rejected);
});
