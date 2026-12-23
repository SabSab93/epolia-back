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
  git('commit', '--allow-empty', '-qm', 'next feature commit');
  git(
    'update-ref',
    'refs/remotes/origin/feat/222-test',
    git('rev-parse', 'HEAD'),
  );
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(
  tag: string,
  commit: string,
  changes = {},
  eventName = 'push',
  protectedRef = 'true',
) {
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
      GITHUB_REF_PROTECTED: protectedRef,
      GITHUB_SHA: commit,
      GITHUB_OUTPUT: output,
    },
    encoding: 'utf8',
  });
  return { status: result.status, outputs: readFileSync(output, 'utf8') };
}

const rejected = { status: 1, outputs: '' };

it.each([0, 1])(
  'accepts rc%i on an earlier commit of a pushed feature branch',
  (rc) => {
    const tag = `test-222-rc${rc}`;
    git('tag', tag, feature);
    expect(run(tag, feature)).toEqual({
      status: 0,
      outputs: `target=test\nissue=222\nrc=${rc}\ncommit=${feature}\n`,
    });
  },
);

it.each([
  'test-photo',
  'test-connexion-rc2',
  'test-221',
  'test-api_v1.2',
  'test-' + 'a'.repeat(123),
])('routes a free-form feature tag %s only to DEV', (tag) => {
  git('tag', tag, feature);
  expect(run(tag, feature)).toEqual({
    status: 0,
    outputs: 'target=test\ncommit=' + feature + '\n',
  });
});

it('allows an annotated candidate on main without a feature tag', () => {
  const tag = 'v2.3.4-rc0';
  git('tag', '-a', tag, '-m', 'candidate', main);
  expect(run(tag, main, { after: git('rev-parse', tag) })).toEqual({
    status: 0,
    outputs: `target=test\nversion=v2.3.4\nrc=0\ncommit=${main}\n`,
  });
});

it('allows a stable tag on main without a release branch or a prior candidate', () => {
  git('tag', 'v1.0.0', main);
  expect(run('v1.0.0', main, {}, 'push', 'false')).toEqual(rejected);
  expect(run('v1.0.0', main)).toEqual({
    status: 0,
    outputs: `target=prod\nversion=v1.0.0\ncommit=${main}\n`,
  });
});

it.each([
  ['v3.0.0', 'v3.0.0', 'target=prod\nversion=v3.0.0'],
  ['v4.0.0-rc2', 'v4.0.0', 'target=test\nversion=v4.0.0\nrc=2'],
])(
  'requires the matching release tip for %s outside main',
  (tag, version, fields) => {
    const branch = `refs/remotes/origin/release/${version}`;
    git('tag', tag, feature);
    git('update-ref', 'refs/remotes/origin/release/v9.0.0', feature);
    expect(run(tag, feature)).toEqual(rejected);
    git('update-ref', branch, feature);
    expect(run(tag, feature)).toEqual({
      status: 0,
      outputs: `${fields}\ncommit=${feature}\n`,
    });
    git('update-ref', branch, git('rev-parse', 'HEAD'));
    expect(run(tag, feature)).toEqual(rejected);
  },
);

it.each([
  'Test-229-rc0',
  'test-223-RC1',
  'test-',
  'test-cours/photo',
  'test-Portrait',
  'test-' + 'a'.repeat(124),
  'dev-222-rc0',
  'dev-v2.3.4-rc0',
  'pp-v2.3.4-rc0',
  'v2.3.4-rc',
  'v2.3.4-RC1',
  'v2.3.4-rc01',
  'v2x3x4-rc1',
  'prod-v2.3.4',
  'v02.3.4',
  'folder/v2.3.4',
])('rejects the existing but invalid tag %s', (tag) => {
  git('tag', tag, main);
  expect(run(tag, main)).toEqual(rejected);
});

it('rejects branch events, releases, updates, deletions and mismatched commits', () => {
  const tag = 'test-222-rc2';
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

it('rejects feature commits missing from all branches of the origin repository', () => {
  const local = git('commit-tree', 'HEAD^{tree}', '-m', 'unpublished');
  git('tag', 'test-222-rc3', local);
  expect(run('test-222-rc3', local)).toEqual(rejected);
});
